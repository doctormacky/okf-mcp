"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  canonicalJson,
  createQueryActionService,
  sha256Hex,
} = require("../src/query-actions");
const { SQLiteActionStateStore } = require("../src/sqlite-action-state-store");

const ACTION_ID = "retail.cancelOrder";
const PRINCIPAL = "user:operator";
const QUERY_ACTIONS_PATH = path.resolve(__dirname, "../src/query-actions.js");
const SQLITE_STORE_PATH = path.resolve(__dirname, "../src/sqlite-action-state-store.js");

const ACTION_DEFINITION = {
  id: ACTION_ID,
  typeId: "retail.Order",
  title: "Cancel order",
  description: "Cancel a paid order.",
  adapter: "retailOrderService",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      reason: { type: "string", minLength: 1, maxLength: 200 },
    },
    required: ["reason"],
  },
};

function makeTempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okf-action-reliability-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function baseObject(version) {
  return {
    typeId: "retail.Order",
    objectId: "O1",
    version: version || "v1",
    values: {
      id: "O1",
      customerId: "C1",
      status: "paid",
      amountFen: 12900,
    },
  };
}

function makeObjectRepository(initialObject) {
  let object = structuredClone(initialObject || baseObject());
  return {
    calls: [],
    current() {
      return structuredClone(object);
    },
    set(next) {
      object = structuredClone(next);
    },
    async get() {
      this.calls.push(structuredClone(object));
      return structuredClone(object);
    },
  };
}

function makePolicy(overrides) {
  const config = overrides || {};
  const calls = {
    action: [],
    execution: [],
    status: [],
  };
  return {
    calls,
    async authorizeAction(context) {
      calls.action.push(structuredClone(context));
      return config.authorizeAction
        ? config.authorizeAction(context, calls)
        : { allow: true };
    },
    async authorizeActionExecution(context) {
      calls.execution.push(structuredClone(context));
      return config.authorizeActionExecution
        ? config.authorizeActionExecution(context, calls)
        : { allow: true };
    },
    async authorizeActionStatus(context) {
      calls.status.push(structuredClone(context));
      return config.authorizeActionStatus
        ? config.authorizeActionStatus(context, calls)
        : { allow: true };
    },
  };
}

function makeAdapter(overrides) {
  const config = overrides || {};
  const calls = {
    check: [],
    preview: [],
    execute: [],
    getStatus: [],
  };
  return {
    calls,
    async check(context) {
      calls.check.push(structuredClone(context));
      return config.check
        ? config.check(context, calls)
        : { allowed: true };
    },
    async preview(context) {
      calls.preview.push(structuredClone(context));
      return config.preview
        ? config.preview(context, calls)
        : {
          changes: [{ field: "status", from: context.object.values.status, to: "cancelled" }],
          requiredApprovals: [],
        };
    },
    async execute(context) {
      calls.execute.push(structuredClone(context));
      return config.execute
        ? config.execute(context, calls)
        : { status: "succeeded", result: { affectedRows: 1 } };
    },
    async getStatus(context) {
      calls.getStatus.push(structuredClone(context));
      return config.getStatus
        ? config.getStatus(context, calls)
        : { status: "running" };
    },
  };
}

function openHarness(options) {
  const config = options || {};
  const stateStore = new SQLiteActionStateStore(config.databasePath);
  const objectRepository = config.objectRepository || makeObjectRepository();
  const policy = config.policy || makePolicy();
  const adapter = config.adapter || makeAdapter();
  const auditEvents = [];
  const auditStore = config.auditStore || {
    async append(entry) {
      auditEvents.push(entry);
    },
  };
  const service = createQueryActionService({
    actionDefinitions: [ACTION_DEFINITION],
    actionAdapters: { [ACTION_DEFINITION.adapter]: adapter },
    actionStateStore: stateStore,
    actionAuditStore: auditStore,
    objectRepository,
    policy,
    principal: PRINCIPAL,
    previewTtlMs: config.previewTtlMs,
    clock: config.clock,
  });
  return {
    stateStore,
    service,
    objectRepository,
    policy,
    adapter,
    auditEvents,
    auditStore,
  };
}

function operationKey(idempotencyKey, actionId) {
  return sha256Hex(canonicalJson([PRINCIPAL, actionId || ACTION_ID, idempotencyKey]));
}

test("requiredApprovals require explicit policy approval bound to previewId, digest, and approvals", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  let executionDecision = { allow: true };
  const requiredApprovals = ["manager", "finance"];
  const policy = makePolicy({
    authorizeActionExecution() {
      return executionDecision;
    },
  });
  const adapter = makeAdapter({
    preview() {
      return {
        changes: [{ field: "status", from: "paid", to: "cancelled" }],
        requiredApprovals,
      };
    },
  });
  const harness = openHarness({ databasePath, policy, adapter });
  t.after(() => harness.stateStore.close());
  const context = { principal: PRINCIPAL };

  const preview = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "customer request" },
  }, context);
  assert.deepEqual(preview.requiredApprovals, requiredApprovals);

  const deniedDecisions = [
    { allow: true },
    { allow: true, approved: false },
    { allow: false, approved: true },
    { allowed: false, approved: true },
  ];
  for (const decision of deniedDecisions) {
    executionDecision = decision;
    await assert.rejects(
      () => harness.service.executeAction({
        previewId: preview.previewId,
        idempotencyKey: "approval-check",
      }, context),
      (error) => error.code === "action_policy_denied",
    );
  }
  assert.equal(adapter.calls.execute.length, 0);
  assert.equal(harness.stateStore.getPreviewClaim(preview.previewId), null);

  executionDecision = { approved: true };
  const executed = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "approval-check",
  }, context);
  assert.equal(executed.status, "succeeded");
  assert.equal(adapter.calls.execute.length, 1);

  const expectedDigest = sha256Hex(canonicalJson({
    previewId: preview.previewId,
    inputDigest: preview.inputDigest,
  }));
  const executionContext = policy.calls.execution.at(-1);
  assert.equal(executionContext.previewId, preview.previewId);
  assert.equal(executionContext.digest, expectedDigest);
  assert.equal(executionContext.previewDigest, expectedDigest);
  assert.equal(executionContext.inputDigest, preview.inputDigest);
  assert.deepEqual(executionContext.requiredApprovals, requiredApprovals);
  assert.equal(executionContext.preview.previewId, preview.previewId);
  assert.deepEqual(executionContext.preview.requiredApprovals, requiredApprovals);
  assert.deepEqual(
    harness.stateStore.getOperation(executed.operationId).requiredApprovals,
    requiredApprovals,
  );
});

test("same-key replays reuse the operation and a different key is rejected for the same preview", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const harness = openHarness({ databasePath });
  t.after(() => harness.stateStore.close());
  const context = { principal: PRINCIPAL };

  const preview = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "customer request" },
  }, context);
  const first = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "cancel-001",
  }, context);
  assert.equal(first.status, "succeeded");
  assert.equal(first.replayed, false);

  const replay = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "cancel-001",
  }, context);
  assert.equal(replay.operationId, first.operationId);
  assert.equal(replay.status, "succeeded");
  assert.equal(replay.replayed, true);
  assert.equal(harness.adapter.calls.execute.length, 1);

  await assert.rejects(
    () => harness.service.executeAction({
      previewId: preview.previewId,
      idempotencyKey: "cancel-002",
    }, context),
    (error) => error.code === "idempotency_conflict"
      && error.details
      && error.details.reason === "preview_already_consumed",
  );
  assert.equal(harness.adapter.calls.execute.length, 1);
});

test("SQLite claims are single-use across processes for different keys", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const seed = openHarness({ databasePath });
  const context = { principal: PRINCIPAL };
  const preview = await seed.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "cross-process conflict" },
  }, context);
  seed.stateStore.close();

  const runnerPath = writeWorkerScript(root);
  const keys = ["race-1", "race-2", "race-3", "race-4"];
  const results = await runConcurrentWorkers(t, runnerPath, keys.map((idempotencyKey) => ({
    queryActionsPath: QUERY_ACTIONS_PATH,
    sqliteStorePath: SQLITE_STORE_PATH,
    databasePath,
    definition: ACTION_DEFINITION,
    object: baseObject(),
    principal: PRINCIPAL,
    previewId: preview.previewId,
    idempotencyKey,
  })));

  const successes = results.filter((result) => result.ok);
  const failures = results.filter((result) => !result.ok);
  assert.equal(successes.length, 1, JSON.stringify(results));
  assert.equal(failures.length, keys.length - 1);
  failures.forEach((failure) => {
    assert.equal(failure.code, "idempotency_conflict");
    assert.equal(failure.details.reason, "preview_already_consumed");
  });
  assert.equal(results.filter((result) => result.executed).length, 1);

  const winnerIndex = results.findIndex((result) => result.ok);
  const winnerKey = keys[winnerIndex];
  const winnerOperationId = successes[0].result.operationId;
  const reopened = new SQLiteActionStateStore(databasePath);
  t.after(() => reopened.close());
  assert.equal(reopened.getPreviewClaim(preview.previewId).operationId, winnerOperationId);
  assert.equal(reopened.getOperation(winnerOperationId).status, "succeeded");
  const winnerIdempotency = reopened.getIdempotency(operationKey(winnerKey));
  assert.equal(winnerIdempotency.result.operationId, winnerOperationId);
  assert.equal(winnerIdempotency.result.status, "succeeded");
  keys.filter((key) => key !== winnerKey).forEach((key) => {
    assert.equal(reopened.getIdempotency(operationKey(key)), null);
  });
});

test("same-key concurrent processes claim once and converge to the persisted terminal state", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const seed = openHarness({ databasePath });
  const context = { principal: PRINCIPAL };
  const preview = await seed.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "cross-process replay" },
  }, context);
  seed.stateStore.close();

  const runnerPath = writeWorkerScript(root);
  const idempotencyKey = "shared-key";
  const results = await runConcurrentWorkers(t, runnerPath, [1, 2, 3].map(() => ({
    queryActionsPath: QUERY_ACTIONS_PATH,
    sqliteStorePath: SQLITE_STORE_PATH,
    databasePath,
    definition: ACTION_DEFINITION,
    object: baseObject(),
    principal: PRINCIPAL,
    previewId: preview.previewId,
    idempotencyKey,
  })));

  assert.ok(results.every((result) => result.ok), JSON.stringify(results));
  assert.equal(new Set(results.map((result) => result.result.operationId)).size, 1);
  assert.equal(results.filter((result) => result.executed).length, 1);
  const operationId = results[0].result.operationId;

  const reopened = new SQLiteActionStateStore(databasePath);
  t.after(() => reopened.close());
  assert.equal(reopened.getOperation(operationId).status, "succeeded");
  assert.equal(reopened.getIdempotency(operationKey(idempotencyKey)).result.status, "succeeded");
});

test("a failed started audit prevents business execution and persists the failure", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const audits = [];
  const harness = openHarness({
    databasePath,
    auditStore: {
      async append(entry) {
        if (entry.event === "action_execution_started") {
          const error = new Error("audit sink unavailable");
          error.code = "audit_sink_unavailable";
          throw error;
        }
        audits.push(entry);
      },
    },
  });
  t.after(() => harness.stateStore.close());
  const context = { principal: PRINCIPAL };

  const preview = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "audit must start first" },
  }, context);
  const failed = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "audit-failure",
  }, context);

  assert.equal(failed.status, "failed");
  assert.equal(failed.replayed, false);
  assert.equal(harness.adapter.calls.execute.length, 0);
  assert.equal(harness.adapter.calls.getStatus.length, 0);

  const stored = harness.stateStore.getOperation(failed.operationId);
  assert.equal(stored.status, "failed");
  assert.equal(stored.error, "audit_sink_unavailable");
  assert.equal(
    harness.stateStore.getIdempotency(operationKey("audit-failure")).result.status,
    "failed",
  );
  const failedAudit = audits.find((entry) => entry.event === "action_execution_failed");
  assert.ok(failedAudit);
  assert.equal(failedAudit.operationId, failed.operationId);
  assert.equal(failedAudit.stage, "audit_started");
  assert.equal(audits.some((entry) => entry.event === "action_execution_started"), false);

  const status = await harness.service.getActionStatus({ operationId: failed.operationId }, context);
  assert.equal(status.status, "failed");
  assert.equal(status.error, "audit_sink_unavailable");

  const replay = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "audit-failure",
  }, context);
  assert.equal(replay.operationId, failed.operationId);
  assert.equal(replay.status, "failed");
  assert.equal(replay.replayed, true);
  assert.equal(harness.adapter.calls.execute.length, 0);
});

test("async status changes are persisted and survive restart for status and replay", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const objectRepository = makeObjectRepository();
  const adapter = makeAdapter({
    execute() {
      return { status: "running" };
    },
    getStatus() {
      return {
        status: "succeeded",
        result: { affectedRows: 1 },
      };
    },
  });
  const harness = openHarness({ databasePath, objectRepository, adapter });
  const context = { principal: PRINCIPAL };

  const preview = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "async status" },
  }, context);
  const executed = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "async-status",
  }, context);
  assert.equal(executed.status, "running");

  const queried = await harness.service.getActionStatus({ operationId: executed.operationId }, context);
  assert.equal(queried.status, "succeeded");
  assert.deepEqual(queried.result, { affectedRows: 1 });
  assert.equal(adapter.calls.getStatus.length, 1);
  assert.equal(harness.stateStore.getOperation(executed.operationId).status, "succeeded");
  assert.equal(
    harness.stateStore.getIdempotency(operationKey("async-status")).result.status,
    "succeeded",
  );

  const secondQuery = await harness.service.getActionStatus({ operationId: executed.operationId }, context);
  assert.equal(secondQuery.status, "succeeded");
  assert.equal(adapter.calls.getStatus.length, 1);
  harness.stateStore.close();

  const restartedAdapter = makeAdapter({
    getStatus() {
      throw new Error("terminal status must not query adapter");
    },
    execute() {
      throw new Error("replay must not execute adapter");
    },
  });
  const restarted = openHarness({
    databasePath,
    objectRepository,
    adapter: restartedAdapter,
  });
  t.after(() => restarted.stateStore.close());

  const restartedStatus = await restarted.service.getActionStatus({
    operationId: executed.operationId,
  }, context);
  assert.equal(restartedStatus.status, "succeeded");
  assert.deepEqual(restartedStatus.result, { affectedRows: 1 });
  assert.equal(restartedAdapter.calls.getStatus.length, 0);

  const replay = await restarted.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "async-status",
  }, context);
  assert.equal(replay.operationId, executed.operationId);
  assert.equal(replay.status, "succeeded");
  assert.equal(replay.replayed, true);
  assert.equal(restartedAdapter.calls.execute.length, 0);

  await assert.rejects(
    () => restarted.service.executeAction({
      previewId: preview.previewId,
      idempotencyKey: "different-after-restart",
    }, context),
    (error) => error.code === "idempotency_conflict",
  );
});

test("execution rejects tampered input digests, stale versions, and expired previews before claiming", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  let now = new Date("2026-12-17T00:00:00.000Z");
  let changeObjectOnCheck = false;
  let expireOnCheck = false;
  const objectRepository = makeObjectRepository(baseObject("v1"));
  const adapter = makeAdapter({
    async check() {
      if (changeObjectOnCheck) {
        objectRepository.set(baseObject("v2"));
      }
      if (expireOnCheck) {
        now = new Date(now.getTime() + 5000);
      }
      return { allowed: true };
    },
  });
  const harness = openHarness({
    databasePath,
    objectRepository,
    adapter,
    previewTtlMs: 1000,
    clock: () => new Date(now),
  });
  t.after(() => harness.stateStore.close());
  const context = { principal: PRINCIPAL };

  const tampered = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "original input" },
  }, context);
  const storedPreview = harness.stateStore.getPreview(tampered.previewId);
  harness.stateStore.putPreview(Object.assign({}, storedPreview, {
    inputs: { reason: "tampered input" },
  }));
  await assert.rejects(
    () => harness.service.executeAction({
      previewId: tampered.previewId,
      idempotencyKey: "tampered-input",
    }, context),
    (error) => error.code === "preview_input_mismatch",
  );
  assert.equal(harness.adapter.calls.execute.length, 0);
  assert.equal(harness.stateStore.getPreviewClaim(tampered.previewId), null);

  objectRepository.set(baseObject("v1"));
  const stale = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "version check" },
  }, context);
  changeObjectOnCheck = true;
  await assert.rejects(
    () => harness.service.executeAction({
      previewId: stale.previewId,
      idempotencyKey: "stale-before-claim",
    }, context),
    (error) => error.code === "preview_stale",
  );
  assert.equal(harness.adapter.calls.execute.length, 0);
  assert.equal(harness.stateStore.getPreviewClaim(stale.previewId), null);

  changeObjectOnCheck = false;
  objectRepository.set(baseObject("v1"));
  const expiring = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "expiry check" },
  }, context);
  expireOnCheck = true;
  await assert.rejects(
    () => harness.service.executeAction({
      previewId: expiring.previewId,
      idempotencyKey: "expired-before-claim",
    }, context),
    (error) => error.code === "preview_expired",
  );
  assert.equal(harness.adapter.calls.execute.length, 0);
  assert.equal(harness.stateStore.getPreviewClaim(expiring.previewId), null);
});

test("version changes after claim are rechecked before business execution and persisted as failed", async (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const objectRepository = makeObjectRepository(baseObject("v1"));
  let harness;
  harness = openHarness({
    databasePath,
    objectRepository,
    auditStore: {
      async append(entry) {
        harness.auditEvents.push(entry);
        if (entry.event === "action_execution_started") {
          objectRepository.set(baseObject("v2"));
        }
      },
    },
  });
  t.after(() => harness.stateStore.close());
  const context = { principal: PRINCIPAL };

  const preview = await harness.service.previewAction({
    actionId: ACTION_ID,
    objectId: "O1",
    inputs: { reason: "post-claim version check" },
  }, context);
  const failed = await harness.service.executeAction({
    previewId: preview.previewId,
    idempotencyKey: "stale-after-claim",
  }, context);

  assert.equal(failed.status, "failed");
  assert.equal(harness.adapter.calls.execute.length, 0);
  const stored = harness.stateStore.getOperation(failed.operationId);
  assert.equal(stored.status, "failed");
  assert.equal(stored.error, "preview_stale");
  assert.equal(
    harness.stateStore.getIdempotency(operationKey("stale-after-claim")).result.status,
    "failed",
  );
  const claim = harness.stateStore.getPreviewClaim(preview.previewId);
  assert.equal(claim.operationId, failed.operationId);
});

test("SQLite state protects terminal states and rejects status regression", (t) => {
  const root = makeTempRoot(t);
  const databasePath = path.join(root, "actions.sqlite");
  const store = new SQLiteActionStateStore(databasePath);
  let storeClosed = false;
  t.after(() => {
    if (!storeClosed) store.close();
  });

  const accepted = {
    operationId: "operation-terminal",
    previewId: "preview-terminal",
    actionId: ACTION_ID,
    objectId: "O1",
    principal: PRINCIPAL,
    status: "accepted",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
  const claimed = store.claimIdempotency("terminal-key", {
    previewId: accepted.previewId,
    payloadDigest: "terminal-digest",
    result: {
      operationId: accepted.operationId,
      actionId: ACTION_ID,
      objectId: "O1",
      status: "accepted",
      replayed: false,
    },
    operation: accepted,
  });
  assert.equal(claimed.claimed, true);

  store.putOperation(Object.assign({}, accepted, {
    status: "running",
    updatedAt: "2026-12-17T00:00:01.000Z",
  }));
  assert.equal(store.getOperation(accepted.operationId).status, "running");

  store.putOperation(Object.assign({}, accepted, {
    status: "succeeded",
    result: { affectedRows: 1 },
    updatedAt: "2026-12-17T00:00:02.000Z",
  }));
  const regressed = [];
  for (const status of ["succeeded", "failed", "accepted", "running"]) {
    regressed.push(store.putOperation(Object.assign({}, accepted, {
      status,
      result: status === "succeeded" ? { affectedRows: 99 } : undefined,
      error: status === "failed" ? "late_failure" : undefined,
      updatedAt: "2026-12-17T00:00:03.000Z",
    })));
  }
  assert.ok(regressed.every((saved) => saved.status === "succeeded" && saved.result.affectedRows === 1));
  const terminal = store.getOperation(accepted.operationId);
  assert.equal(terminal.status, "succeeded");
  assert.deepEqual(terminal.result, { affectedRows: 1 });
  assert.equal(store.getIdempotency("terminal-key").result.status, "succeeded");
  store.putIdempotency("terminal-key", {
    payloadDigest: "different-digest",
    result: { operationId: "operation-other", status: "failed", replayed: false },
  });
  store.putIdempotency("terminal-key", {
    payloadDigest: "same-status-different-digest",
    result: { operationId: "operation-other", actionId: "other", objectId: "O9", status: "succeeded", replayed: true },
  });
  assert.deepEqual(store.getIdempotency("terminal-key"), {
    payloadDigest: "terminal-digest",
    result: {
      operationId: accepted.operationId,
      actionId: ACTION_ID,
      objectId: "O1",
      status: "succeeded",
      replayed: false,
    },
  });

  store.claimIdempotency("result-only-key", {
    previewId: "preview-result-only",
    payloadDigest: "result-only-digest",
    result: {
      operationId: "operation-result-only",
      actionId: ACTION_ID,
      objectId: "O1",
      status: "accepted",
      replayed: false,
    },
  });
  assert.equal(store.getPreviewClaim("preview-result-only").operationId, "operation-result-only");

  const runningOperation = {
    operationId: "operation-running",
    previewId: "preview-running",
    actionId: ACTION_ID,
    objectId: "O1",
    principal: PRINCIPAL,
    status: "accepted",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
  store.claimIdempotency("running-key", {
    previewId: runningOperation.previewId,
    payloadDigest: "running-digest",
    result: {
      operationId: runningOperation.operationId,
      actionId: ACTION_ID,
      objectId: "O1",
      status: "accepted",
      replayed: false,
    },
    operation: runningOperation,
  });
  store.putOperation(Object.assign({}, runningOperation, { status: "running" }));
  const blockedAccepted = store.putOperation(Object.assign({}, runningOperation, { status: "accepted" }));
  assert.equal(blockedAccepted.status, "running");
  assert.equal(store.getOperation(runningOperation.operationId).status, "running");
  assert.equal(store.getIdempotency("running-key").result.status, "running");

  store.close();
  storeClosed = true;
  const reopened = new SQLiteActionStateStore(databasePath);
  t.after(() => reopened.close());
  assert.equal(reopened.getOperation(accepted.operationId).status, "succeeded");
  assert.equal(reopened.getIdempotency("terminal-key").result.status, "succeeded");
  assert.equal(reopened.getOperation(runningOperation.operationId).status, "running");
  assert.equal(reopened.getIdempotency("running-key").result.status, "running");
});

function writeWorkerScript(root) {
  const scriptPath = path.join(root, "action-worker.js");
  fs.writeFileSync(scriptPath, [
    "\"use strict\";",
    "const config = JSON.parse(process.argv[2]);",
    "const { createQueryActionService } = require(config.queryActionsPath);",
    "const { SQLiteActionStateStore } = require(config.sqliteStorePath);",
    "const stateStore = new SQLiteActionStateStore(config.databasePath);",
    "let executed = false;",
    "const adapter = {",
    "  async check() { return { allowed: true }; },",
    "  async preview() { throw new Error('preview should not be called by worker'); },",
    "  async execute() {",
    "    executed = true;",
    "    await new Promise((resolve) => setTimeout(resolve, 100));",
    "    return { status: 'succeeded', result: { affectedRows: 1 } };",
    "  },",
    "};",
    "const service = createQueryActionService({",
    "  actionDefinitions: [config.definition],",
    "  actionAdapters: { [config.definition.adapter]: adapter },",
    "  actionStateStore: stateStore,",
    "  actionAuditStore: { async append() {} },",
    "  objectRepository: { async get() { return config.object; } },",
    "  policy: {",
    "    async authorizeAction() { return { allow: true }; },",
    "    async authorizeActionExecution() { return { allow: true }; },",
    "    async authorizeActionStatus() { return { allow: true }; },",
    "  },",
    "  principal: config.principal,",
    "});",
    "function finish(payload) {",
    "  process.send(payload, () => {",
    "    stateStore.close();",
    "    process.exit(0);",
    "  });",
    "}",
    "process.on('message', async (message) => {",
    "  if (!message || message.type !== 'go') return;",
    "  try {",
    "    const result = await service.executeAction({",
    "      previewId: config.previewId,",
    "      idempotencyKey: config.idempotencyKey,",
    "    });",
    "    finish({ type: 'result', ok: true, result, executed });",
    "  } catch (error) {",
    "    finish({",
    "      type: 'result',",
    "      ok: false,",
    "      code: error && error.code,",
    "      message: error && error.message,",
    "      details: error && error.details,",
    "      executed,",
    "    });",
    "  }",
    "});",
    "process.send({ type: 'ready' });",
    "",
  ].join("\n"), "utf8");
  return scriptPath;
}

function spawnWorker(scriptPath, config) {
  const child = spawn(process.execPath, [scriptPath, JSON.stringify(config)], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stdout = "";
  let stderr = "";
  let settled = false;
  let readyResolve;
  let readyReject;
  let resultResolve;
  let resultReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const result = new Promise((resolve, reject) => {
    resultResolve = resolve;
    resultReject = reject;
  });
  function fail(error) {
    if (settled) return;
    settled = true;
    readyReject(error);
    resultReject(error);
  }
  child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  child.on("error", fail);
  child.on("message", (message) => {
    if (!message) return;
    if (message.type === "ready") {
      readyResolve();
    } else if (message.type === "result" && !settled) {
      settled = true;
      resultResolve(message);
    }
  });
  child.on("exit", (code, signal) => {
    if (!settled) {
      fail(new Error(`worker exited early (${code || signal}): ${stderr || stdout}`));
    }
  });
  return {
    child,
    ready,
    result,
    start() {
      child.send({ type: "go" });
    },
  };
}

async function runConcurrentWorkers(t, scriptPath, configs) {
  const workers = configs.map((config) => spawnWorker(scriptPath, config));
  t.after(() => {
    workers.forEach((worker) => {
      if (worker.child.exitCode === null) worker.child.kill("SIGKILL");
    });
  });
  await Promise.all(workers.map((worker) => worker.ready));
  workers.forEach((worker) => worker.start());
  return Promise.all(workers.map((worker) => worker.result));
}
