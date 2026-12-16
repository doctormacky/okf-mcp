"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");

const { buildIndex } = require("../src/indexer");
const {
  QueryActionError,
  createQueryActionService,
} = require("../src/query-actions");
const { SQLiteQueryRepository } = require("./sqlite-query-repository");

function write(root, relativePath, text) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, "utf8");
}

function orderObjectMarkdown() {
  return [
    "---",
    "type: ObjectType",
    "title: 订单",
    "x-cto-ontology:",
    "  id: retail.Order",
    "  key: id",
    "  properties:",
    "    id:",
    "      type: string",
    "      required: true",
    "    customerId:",
    "      type: string",
    "      required: true",
    "    status:",
    "      type: string",
    "      required: true",
    "      enum: [paid, cancelled]",
    "    amountFen:",
    "      type: integer",
    "      required: true",
    "x-cto-binding:",
    "  source: retail_demo",
    "  dataset: orders",
    "  fields:",
    "    id: order_id",
    "    customerId: customer_id",
    "    status: order_status",
    "    amountFen: amount_fen",
    "---",
    "",
    "# 订单",
    "",
  ].join("\n");
}

function createSqliteFixture(t, options) {
  const config = options || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okf-query-actions-"));
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE orders (
      order_id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      order_status TEXT NOT NULL,
      amount_fen INTEGER NOT NULL
    );
    INSERT INTO orders (order_id, customer_id, order_status, amount_fen) VALUES
      ('O1', 'C1', 'paid', 12900),
      ('O2', 'C1', 'paid', 3500),
      ('O3', 'C1', 'cancelled', 9900),
      ('O4', 'C2', 'paid', 5000);
  `);
  t.after(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  write(root, "index.md", "---\nokf_version: '0.3'\n---\n\n# Orders\n\n- [Orders](objects/orders.md)\n");
  write(root, "objects/orders.md", config.markdown || orderObjectMarkdown());
  const index = buildIndex([{ id: "retail", root }]);
  assert.equal(index.conformant, true);
  return {
    root,
    db,
    index,
    repository: new SQLiteQueryRepository(db),
  };
}

function makePolicy(options) {
  const config = options || {};
  return {
    async authorizeQuery(context) {
      if (context.principal === "user:denied") {
        return { allow: false, reason: "Principal is not allowed to query orders.", code: "denied" };
      }
      const result = {
        allow: true,
        fields: config.allowedFields || ["id", "customerId", "status", "amountFen"],
        ...(config.filterFields ? { filterFields: config.filterFields } : {}),
        ...(config.maxLimit ? { maxLimit: config.maxLimit } : {}),
      };
      if (context.principal === "user:row-limited" && config.rowFilters) {
        result.rowFilters = config.rowFilters;
      }
      return result;
    },
  };
}

test("query_objects uses trusted bindings, binds values, and paginates deterministically", async (t) => {
  const fixture = createSqliteFixture(t);
  const repository = {
    calls: [],
    async query(plan) {
      this.calls.push(structuredClone(plan));
      return fixture.repository.query(plan);
    },
  };
  const service = createQueryActionService({
    index: fixture.index,
    queryRepository: repository,
    policy: makePolicy(),
    principal: "user:reader",
    cursorSecret: "test-cursor-secret",
  });

  const first = await service.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "status", "amountFen"],
    limit: 2,
  });
  assert.deepEqual(first.fields, ["id", "status", "amountFen"]);
  assert.deepEqual(first.rows.map((row) => row.id), ["O1", "O2"]);
  assert.equal(first.hasMore, true);
  assert.equal(typeof first.nextCursor, "string");
  assert.equal(repository.calls[0].dataset, "orders");
  assert.deepEqual(repository.calls[0].fields.map((field) => field.column), [
    "order_id",
    "order_status",
    "amount_fen",
  ]);
  assert.equal(repository.calls[0].limit, 3);

  const second = await service.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "status", "amountFen"],
    limit: 2,
    cursor: first.nextCursor,
  });
  assert.deepEqual(second.rows.map((row) => row.id), ["O3", "O4"]);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextCursor, null);

  const injected = await service.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    filters: [{ field: "id", operator: "eq", value: "O1' OR '1'='1" }],
  });
  assert.deepEqual(injected.rows, []);
  assert.equal(repository.calls.at(-1).filters[0].value, "O1' OR '1'='1");
  assert.equal(repository.calls.at(-1).dataset, "orders");
});

test("query_objects rejects unauthorized fields and applies row filters from policy", async (t) => {
  const fixture = createSqliteFixture(t);
  const restricted = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy({ allowedFields: ["id", "status", "amountFen"] }),
    principal: "user:reader",
  });
  await assert.rejects(
    () => restricted.queryObjects({
      typeId: "retail.Order",
      fields: ["id", "customerId"],
    }),
    (error) => error instanceof QueryActionError && error.code === "field_not_authorized",
  );

  const rowLimited = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy({
      rowFilters: [{ field: "id", operator: "eq", value: "O2" }],
    }),
    principal: "user:row-limited",
  });
  const result = await rowLimited.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    limit: 10,
  });
  assert.deepEqual(result.rows, [{ id: "O2", amountFen: 3500 }]);

  const filterWithoutProjection = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy({
      allowedFields: ["id", "amountFen"],
      filterFields: ["id", "amountFen", "status"],
    }),
    principal: "user:reader",
  });
  const nonProjectedFilter = await filterWithoutProjection.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    filters: [{ field: "status", operator: "eq", value: "paid" }],
    limit: 10,
  });
  assert.deepEqual(nonProjectedFilter.rows, [
    { id: "O1", amountFen: 12900 },
    { id: "O2", amountFen: 3500 },
    { id: "O4", amountFen: 5000 },
  ]);

  const filterNotAuthorized = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy({ allowedFields: ["id", "amountFen"] }),
    principal: "user:reader",
  });
  await assert.rejects(
    () => filterNotAuthorized.queryObjects({
      typeId: "retail.Order",
      fields: ["id", "amountFen"],
      filters: [{ field: "status", operator: "eq", value: "paid" }],
    }),
    (error) => error instanceof QueryActionError && error.code === "field_not_authorized",
  );

  const rowFilterOnHiddenField = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: {
      async authorizeQuery() {
        return {
          allow: true,
          fields: ["id", "amountFen"],
          rowFilters: [{ field: "customerId", operator: "eq", value: "C1" }],
        };
      },
    },
    principal: "user:reader",
  });
  const hiddenRowFilterResult = await rowFilterOnHiddenField.queryObjects({
    typeId: "retail.Order",
    fields: ["id", "amountFen"],
    limit: 10,
  });
  assert.deepEqual(hiddenRowFilterResult.rows, [
    { id: "O1", amountFen: 12900 },
    { id: "O2", amountFen: 3500 },
    { id: "O3", amountFen: 9900 },
  ]);

  const denied = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:denied",
  });
  await assert.rejects(
    () => denied.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "policy_denied",
  );

  const incompletePolicy = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: { async authorizeQuery() { return { allow: true }; } },
    principal: "user:reader",
  });
  await assert.rejects(
    () => incompletePolicy.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "invalid_policy_decision",
  );
});

test("query_objects enforces limits, cursor binding, and fail-closed dependencies", async (t) => {
  const fixture = createSqliteFixture(t);
  const limited = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy({ maxLimit: 2 }),
    principal: "user:reader",
    cursorSecret: "test-cursor-secret",
  });
  await assert.rejects(
    () => limited.queryObjects({ typeId: "retail.Order", limit: 3 }),
    (error) => error instanceof QueryActionError && error.code === "limit_exceeds_maximum",
  );
  const page = await limited.queryObjects({ typeId: "retail.Order", limit: 2 });
  assert.equal(page.hasMore, true);

  const otherPrincipal = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:row-limited",
    cursorSecret: "test-cursor-secret",
  });
  await assert.rejects(
    () => otherPrincipal.queryObjects({
      typeId: "retail.Order",
      limit: 2,
      cursor: page.nextCursor,
    }),
    (error) => error instanceof QueryActionError && error.code === "cursor_mismatch",
  );
  await assert.rejects(
    () => limited.queryObjects({ typeId: "retail.Order", limit: 1, cursor: page.nextCursor }),
    (error) => error instanceof QueryActionError && error.code === "cursor_mismatch",
  );
  const tampered = `${page.nextCursor.slice(0, -2)}xx`;
  await assert.rejects(
    () => limited.queryObjects({ typeId: "retail.Order", limit: 2, cursor: tampered }),
    (error) => error instanceof QueryActionError && error.code === "invalid_cursor",
  );
  await assert.rejects(
    () => limited.queryObjects({ typeId: "retail.Order", limit: 1, sql: "SELECT * FROM orders" }),
    (error) => error instanceof QueryActionError && error.code === "unexpected_input",
  );

  const withoutPolicy = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    principal: "user:reader",
  });
  await assert.rejects(
    () => withoutPolicy.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "policy_unavailable",
  );

  const withoutRepository = createQueryActionService({
    index: fixture.index,
    policy: makePolicy(),
    principal: "user:reader",
  });
  await assert.rejects(
    () => withoutRepository.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "query_repository_unavailable",
  );
  await assert.rejects(
    () => limited.queryObjects({ typeId: "retail.Unknown" }),
    (error) => error instanceof QueryActionError && error.code === "unknown_object_type",
  );
});

test("query_objects rejects unsafe identifiers from an untrusted Bundle mapping", async (t) => {
  const unsafeMarkdown = orderObjectMarkdown().replace("dataset: orders", "dataset: orders; DROP TABLE orders");
  const fixture = createSqliteFixture(t, { markdown: unsafeMarkdown });
  const service = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:reader",
  });
  await assert.rejects(
    () => service.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "invalid_bundle_mapping",
  );
});

test("query_objects requires an explicitly declared v0.3 Bundle", async (t) => {
  const fixture = createSqliteFixture(t);
  fs.writeFileSync(path.join(fixture.root, "index.md"), "# Orders\n\n- [Orders](objects/orders.md)\n", "utf8");
  const undeclaredIndex = buildIndex([{ id: "retail", root: fixture.root }]);
  const service = createQueryActionService({
    index: undeclaredIndex,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:reader",
  });
  await assert.rejects(
    () => service.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "unsupported_bundle_version",
  );
});

test("query_objects rejects array, numeric, null, and empty okf_version declarations", async (t) => {
  const fixture = createSqliteFixture(t);
  for (const declaration of [
    'okf_version: ["0.3"]',
    "okf_version: 0.3",
    "okf_version: null",
    'okf_version: ""',
  ]) {
    write(
      fixture.root,
      "index.md",
      `---\n${declaration}\n---\n\n# Orders\n\n- [Orders](objects/orders.md)\n`,
    );
    const index = buildIndex([{ id: "retail", root: fixture.root }]);
    assert.equal(index.bundles[0].versionStatus, "unsupported", declaration);
    const service = createQueryActionService({
      index,
      queryRepository: fixture.repository,
      policy: makePolicy(),
      principal: "user:reader",
    });
    await assert.rejects(
      () => service.queryObjects({ typeId: "retail.Order" }),
      (error) => error instanceof QueryActionError && error.code === "unsupported_bundle_version",
      declaration,
    );
  }
});

test("query_objects requires a stable key and binds cursors to the current physical mapping", async (t) => {
  const noKey = createSqliteFixture(t, {
    markdown: orderObjectMarkdown().replace("  key: id\n", ""),
  });
  const noKeyService = createQueryActionService({
    index: noKey.index,
    queryRepository: noKey.repository,
    policy: makePolicy(),
    principal: "user:reader",
  });
  await assert.rejects(
    () => noKeyService.queryObjects({ typeId: "retail.Order" }),
    (error) => error instanceof QueryActionError && error.code === "invalid_bundle_mapping",
  );

  const fixture = createSqliteFixture(t);
  const firstService = createQueryActionService({
    index: fixture.index,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:reader",
    cursorSecret: "same-secret-across-generations",
  });
  const page = await firstService.queryObjects({ typeId: "retail.Order", limit: 1 });
  const altered = orderObjectMarkdown().replace("dataset: orders", "dataset: other_orders");
  write(fixture.root, "objects/orders.md", altered);
  const changedIndex = buildIndex([{ id: "retail", root: fixture.root }]);
  const secondService = createQueryActionService({
    index: changedIndex,
    queryRepository: fixture.repository,
    policy: makePolicy(),
    principal: "user:reader",
    cursorSecret: "same-secret-across-generations",
  });
  await assert.rejects(
    () => secondService.queryObjects({ typeId: "retail.Order", limit: 1, cursor: page.nextCursor }),
    (error) => error instanceof QueryActionError && error.code === "cursor_mismatch",
  );
});
