"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { SQLiteActionStateStore } = require("../src/sqlite-action-state-store");

test("SQLite action state persists previews, operations, idempotency, and audit events", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "okf-action-state-"));
  const databasePath = path.join(root, "actions.sqlite");
  const first = new SQLiteActionStateStore(databasePath);
  t.after(() => {
    first.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const preview = {
    previewId: "preview-1",
    actionId: "retail.cancelOrder",
    principal: "user:operator",
    expiresAt: "2026-12-17T01:00:00.000Z",
    inputDigest: "digest",
  };
  const operation = {
    operationId: "operation-1",
    actionId: "retail.cancelOrder",
    objectId: "O1",
    principal: "user:operator",
    status: "accepted",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
  first.putPreview(preview);
  first.putOperation(operation);
  first.append({
    at: "2026-12-17T00:00:00.000Z",
    principal: "user:operator",
    event: "preview_created",
    previewId: "preview-1",
  });
  const claimed = first.claimIdempotency("key-hash", {
    payloadDigest: "payload-digest",
    result: { operationId: "operation-1", status: "accepted" },
  });
  assert.equal(claimed.claimed, true);
  assert.equal(first.claimIdempotency("key-hash", {
    payloadDigest: "payload-digest",
    result: { operationId: "operation-2", status: "accepted" },
  }).claimed, false);
  const reopened = new SQLiteActionStateStore(databasePath);
  assert.equal(reopened.getPreview("preview-1").actionId, "retail.cancelOrder");
  assert.equal(reopened.getOperation("operation-1").principal, "user:operator");
  assert.deepEqual(reopened.getIdempotency("key-hash"), {
    payloadDigest: "payload-digest",
    result: { operationId: "operation-1", status: "accepted" },
  });
  assert.equal(reopened.listAudit("user:operator", 10)[0].event, "preview_created");
  assert.deepEqual(reopened.listAudit("user:other", 10), []);
  reopened.close();
});
