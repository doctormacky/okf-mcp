"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");

const { buildIndex } = require("../src/indexer");
const { createQueryActionService } = require("../src/query-actions");
const { SQLiteActionStateStore } = require("../src/sqlite-action-state-store");
const { connectMcp, callJson } = require("./mcp-client");
const { SQLiteQueryRepository } = require("./sqlite-query-repository");

function write(root, relativePath, text) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
}

function orderConcept() {
  return [
    "---",
    "type: ObjectType",
    "title: Order",
    "x-cto-ontology:",
    "  id: retail.Order",
    "  key: id",
    "  properties:",
    "    id: { type: string, required: true }",
    "    customerId: { type: string, required: true }",
    "    status: { type: string, required: true, enum: [paid, cancelled] }",
    "    amountFen: { type: integer, required: true }",
    "x-cto-binding:",
    "  source: retail_demo",
    "  dataset: orders",
    "  fields: { id: order_id, customerId: customer_id, status: order_status, amountFen: amount_fen }",
    "---",
    "",
    "# Order",
    "",
  ].join("\n");
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okf-mcp-ontology-"));
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE orders (order_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, order_status TEXT NOT NULL, amount_fen INTEGER NOT NULL);");
  db.prepare("INSERT INTO orders VALUES (?, ?, ?, ?)").run("O1", "C1", "paid", 12900);
  db.prepare("INSERT INTO orders VALUES (?, ?, ?, ?)").run("O2", "C1", "paid", 3500);
  write(root, "index.md", "---\nokf_version: '0.3'\n---\n\n# Retail\n\n- [Order](objects/order.md)\n");
  write(root, "objects/order.md", orderConcept());
  const index = buildIndex([{ id: "retail", root }]);
  assert.equal(index.conformant, true, JSON.stringify(index.diagnostics));
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const repository = new SQLiteQueryRepository(db);
  const actionStateStore = new SQLiteActionStateStore(db);
  const audits = [];
  const policy = {
    authorizeQuery: async () => ({ allow: true, fields: ["id", "customerId", "status", "amountFen"] }),
    authorizeProvenance: async () => ({ allow: true }),
    authorizeAction: async ({ principal }) => ({ allow: principal === "user:operator" }),
    authorizeActionExecution: async ({ principal }) => ({ allow: principal === "user:operator" }),
    authorizeActionStatus: async ({ principal }) => ({ allow: principal === "user:operator" }),
  };
  const objectRepository = {
    async get({ typeId, objectId }) {
      if (typeId !== "retail.Order") return null;
      const row = db.prepare("SELECT order_id, customer_id, order_status, amount_fen FROM orders WHERE order_id = ?").get(objectId);
      if (!row) return null;
      return {
        typeId,
        objectId,
        version: String(row.order_status),
        values: { id: row.order_id, customerId: row.customer_id, status: row.order_status, amountFen: row.amount_fen },
      };
    },
  };
  const adapterCalls = [];
  const actionAdapter = {
    async check({ object }) {
      return object.values.status === "paid"
        ? { allowed: true }
        : { allowed: false, reason: "Only paid orders can be cancelled." };
    },
    async preview({ object, inputs }) {
      return {
        changes: [{ field: "status", from: object.values.status, to: "cancelled" }],
        reason: inputs.reason,
        requiredApprovals: [],
      };
    },
    async execute({ object, operationId, idempotencyKey }) {
      adapterCalls.push({ objectId: object.objectId, operationId, idempotencyKey });
      const result = db.prepare("UPDATE orders SET order_status = 'cancelled' WHERE order_id = ? AND order_status = 'paid'").run(object.objectId);
      if (result.changes !== 1) return { status: "failed", error: "precondition_conflict" };
      return { status: "succeeded", result: { affectedRows: result.changes } };
    },
  };
  const actionDefinitions = [{
    id: "retail.cancelOrder",
    typeId: "retail.Order",
    title: "Cancel order",
    description: "Cancel a paid order while preserving its amount.",
    adapter: "retailOrderService",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { reason: { type: "string", minLength: 1, maxLength: 200 } },
      required: ["reason"],
    },
  }];
  const provenanceProvider = {
    async getObjectProvenance({ objectId }) {
      return { chain: [{ kind: "object", id: objectId, sourceVersion: "schema-v1" }] };
    },
    async getResultProvenance({ resultId }) {
      return { chain: [{ kind: "result", id: resultId, sourceVersion: "schema-v1" }] };
    },
  };
  return {
    root,
    db,
    index,
    repository,
    audits,
    adapterCalls,
    options: {
      queryRepository: repository,
      objectRepository,
      policy,
      actionDefinitions,
      actionAdapters: { retailOrderService: actionAdapter },
      provenanceProvider,
      actionStateStore,
      actionAuditStore: {
        async append(entry) {
          audits.push(entry);
          actionStateStore.append(entry);
        },
      },
      principal: "user:operator",
      cursorSecret: "test-mcp-cursor-secret",
    },
  };
}

test("MCP advertises and invokes the standard object query and provenance tools", async (t) => {
  const data = fixture(t);
  const { client } = await connectMcp(t, ["retail=" + data.root], data.options);
  const listed = await client.listTools();
  const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
  for (const name of ["query_objects", "get_provenance", "list_actions", "preview_action", "execute_action", "get_action_status"]) {
    assert.ok(byName.has(name), "missing standard tool " + name);
  }
  assert.equal(byName.get("get_provenance").inputSchema.anyOf.length, 3);
  assert.equal(byName.get("execute_action").annotations.destructiveHint, true);
  assert.deepEqual(byName.get("execute_action").inputSchema.required.sort(), ["idempotencyKey", "previewId"]);
  assert.equal(byName.get("execute_action").inputSchema.additionalProperties, false);

  const query = await callJson(client, "query_objects", {
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    filters: [{ field: "status", operator: "eq", value: "paid" }],
    limit: 1,
  });
  assert.equal(query.payload.rows.length, 1);
  assert.equal(query.payload.rows[0].amountFen, 12900);
  assert.equal(query.payload.hasMore, true);
  assert.equal(typeof query.payload.nextCursor, "string");
  const nextQuery = await callJson(client, "query_objects", {
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    filters: [{ field: "status", operator: "eq", value: "paid" }],
    limit: 1,
    cursor: query.payload.nextCursor,
  });
  assert.equal(nextQuery.payload.rows.length, 1);
  assert.equal(nextQuery.payload.rows[0].id, "O2");
  assert.equal(nextQuery.payload.rows[0].amountFen, 3500);
  assert.equal(nextQuery.payload.hasMore, false);
  assert.equal(nextQuery.payload.nextCursor, null);

  const conceptProvenance = await callJson(client, "get_provenance", {
    uri: "okf://retail/objects/order",
    maxDepth: 3,
    maxNodes: 100,
    includeExternal: false,
  });
  assert.equal(conceptProvenance.payload.root, "okf://retail/objects/order");
  assert.equal(conceptProvenance.payload.requestedUri, "okf://retail/objects/order");
  assert.equal(conceptProvenance.payload.nodes.length, 1);
  assert.equal(conceptProvenance.payload.nodes[0].id, "okf://retail/objects/order");
  assert.equal(conceptProvenance.payload.nodes[0].kind, "concept");
  assert.equal(conceptProvenance.payload.nodes[0].title, "Order");
  assert.equal(conceptProvenance.payload.externalFetched, false);

  const provenance = await callJson(client, "get_provenance", { typeId: "retail.Order", objectId: "O1" });
  assert.equal(provenance.payload.kind, "data_object");
  assert.equal(provenance.payload.chain[0].sourceVersion, "schema-v1");
  const resultProvenance = await callJson(client, "get_provenance", { resultId: "run-001" });
  assert.equal(resultProvenance.payload.kind, "computation_result");
  assert.equal(resultProvenance.payload.chain[0].id, "run-001");
});

test("MCP action tools bind preview, authorization, idempotency, and status to one principal", async (t) => {
  const data = fixture(t);
  const { client } = await connectMcp(t, ["retail=" + data.root], data.options);

  const list = await callJson(client, "list_actions", { typeId: "retail.Order", objectId: "O1" });
  assert.equal(list.payload.actions.length, 1);
  assert.equal(list.payload.actions[0].id, "retail.cancelOrder");

  const badInputs = await client.callTool({
    name: "preview_action",
    arguments: { actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "duplicate", sql: "DELETE FROM orders" } },
  });
  assert.equal(badInputs.isError, true);

  const preview = await callJson(client, "preview_action", {
    actionId: "retail.cancelOrder",
    objectId: "O1",
    inputs: { reason: "customer request" },
  });
  assert.equal(preview.payload.impact.changes[0].to, "cancelled");
  assert.ok(preview.payload.expiresAt);

  const missingKey = await client.callTool({ name: "execute_action", arguments: { previewId: preview.payload.previewId } });
  assert.equal(missingKey.isError, true);
  const arbitraryCommand = await client.callTool({
    name: "execute_action",
    arguments: {
      previewId: preview.payload.previewId,
      idempotencyKey: "unsafe-command",
      sql: "DROP TABLE orders",
      endpoint: "https://untrusted.example/execute",
    },
  });
  assert.equal(arbitraryCommand.isError, true);
  assert.equal(data.adapterCalls.length, 0);

  const executed = await callJson(client, "execute_action", {
    previewId: preview.payload.previewId,
    idempotencyKey: "cancel-O1-001",
  });
  assert.equal(executed.payload.status, "succeeded");
  assert.equal(executed.payload.replayed, false);
  assert.equal(data.adapterCalls.length, 1);

  const replay = await callJson(client, "execute_action", {
    previewId: preview.payload.previewId,
    idempotencyKey: "cancel-O1-001",
  });
  assert.equal(replay.payload.operationId, executed.payload.operationId);
  assert.equal(replay.payload.replayed, true);
  assert.equal(data.adapterCalls.length, 1);

  const status = await callJson(client, "get_action_status", { operationId: executed.payload.operationId });
  assert.equal(status.payload.status, "succeeded");
  assert.equal(status.payload.result.affectedRows, 1);
  assert.ok(data.audits.some((entry) => entry.event === "action_execution_started"));
  assert.ok(data.audits.some((entry) => entry.event === "action_execution_accepted"));
  assert.equal(data.db.prepare("SELECT order_status FROM orders WHERE order_id = 'O1'").get().order_status, "cancelled");
});

test("action service denies unknown adapters, stale previews, and cross-principal status reads", async (t) => {
  const data = fixture(t);
  const service = createQueryActionService(Object.assign({}, data.options, { index: data.index }));
  const context = { principal: "user:operator" };
  const unavailable = createQueryActionService(Object.assign({}, data.options, {
    index: data.index,
    actionAdapters: {},
  }));
  await assert.rejects(
    () => unavailable.previewAction({ actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "x" } }, context),
    (error) => error.code === "action_adapter_unavailable",
  );

  const preview = await service.previewAction({ actionId: "retail.cancelOrder", objectId: "O2", inputs: { reason: "x" } }, context);
  data.db.prepare("UPDATE orders SET order_status = 'cancelled' WHERE order_id = 'O2'").run();
  await assert.rejects(
    () => service.executeAction({ previewId: preview.previewId, idempotencyKey: "stale-preview" }, context),
    (error) => error.code === "preview_stale",
  );

  const fresh = await service.previewAction({ actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "x" } }, context);
  const executed = await service.executeAction({ previewId: fresh.previewId, idempotencyKey: "owner-check" }, context);
  await assert.rejects(
    () => service.getActionStatus({ operationId: executed.operationId }, { principal: "user:other" }),
    (error) => error.code === "operation_not_found",
  );
});

test("actions fail closed for denied policy, failed preconditions, expired previews, and conflicting keys", async (t) => {
  const data = fixture(t);
  const context = { principal: "user:operator" };
  const denied = createQueryActionService(Object.assign({}, data.options, {
    index: data.index,
    policy: Object.assign({}, data.options.policy, {
      authorizeAction: async () => ({ allow: false, reason: "role_missing" }),
    }),
  }));
  await assert.rejects(
    () => denied.previewAction({ actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "x" } }, context),
    (error) => error.code === "action_policy_denied",
  );

  const failedPrecondition = createQueryActionService(Object.assign({}, data.options, {
    index: data.index,
    actionAdapters: {
      retailOrderService: Object.assign({}, data.options.actionAdapters.retailOrderService, {
        check: async () => ({ allowed: false, reason: "order already shipped" }),
      }),
    },
  }));
  await assert.rejects(
    () => failedPrecondition.previewAction({ actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "x" } }, context),
    (error) => error.code === "action_precondition_failed",
  );

  let now = new Date("2026-12-17T00:00:00.000Z");
  const expiring = createQueryActionService(Object.assign({}, data.options, {
    index: data.index,
    previewTtlMs: 1000,
    clock: () => new Date(now),
  }));
  const expiredPreview = await expiring.previewAction({
    actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "x" },
  }, context);
  now = new Date(now.getTime() + 1001);
  await assert.rejects(
    () => expiring.executeAction({ previewId: expiredPreview.previewId, idempotencyKey: "expired" }, context),
    (error) => error.code === "preview_expired",
  );

  const service = createQueryActionService(Object.assign({}, data.options, { index: data.index }));
  const firstPreview = await service.previewAction({
    actionId: "retail.cancelOrder", objectId: "O1", inputs: { reason: "first payload" },
  }, context);
  const first = await service.executeAction({ previewId: firstPreview.previewId, idempotencyKey: "same-key" }, context);
  assert.equal(first.status, "succeeded");
  const secondPreview = await service.previewAction({
    actionId: "retail.cancelOrder", objectId: "O2", inputs: { reason: "different payload" },
  }, context);
  await assert.rejects(
    () => service.executeAction({ previewId: secondPreview.previewId, idempotencyKey: "same-key" }, context),
    (error) => error.code === "idempotency_conflict",
  );
});
