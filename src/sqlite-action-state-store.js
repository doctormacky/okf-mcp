"use strict";

const { DatabaseSync } = require("node:sqlite");

const TERMINAL_STATUSES = new Set(["succeeded", "failed"]);

function encode(value) {
  return JSON.stringify(value);
}

function decode(value) {
  return value === null || value === undefined ? null : JSON.parse(value);
}

function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(status);
}

function canReplaceStatus(current, next) {
  if (isTerminalStatus(current)) return false;
  if (current === next) return true;
  if (current === "running" && next === "accepted") return false;
  return true;
}

class SQLiteActionStateStore {
  constructor(databaseOrPath) {
    this.ownsDatabase = typeof databaseOrPath === "string";
    this.database = this.ownsDatabase ? new DatabaseSync(databaseOrPath) : databaseOrPath;
    if (!this.database || typeof this.database.exec !== "function" || typeof this.database.prepare !== "function") {
      throw new TypeError("SQLiteActionStateStore requires a database path or DatabaseSync instance.");
    }
    this.database.exec([
      "PRAGMA foreign_keys = ON;",
      "PRAGMA busy_timeout = 5000;",
      "CREATE TABLE IF NOT EXISTS okf_action_previews (preview_id TEXT PRIMARY KEY, principal TEXT NOT NULL, action_id TEXT NOT NULL, expires_at TEXT NOT NULL, payload TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS okf_action_idempotency (key_hash TEXT PRIMARY KEY, payload_digest TEXT NOT NULL, result TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS okf_action_operations (operation_id TEXT PRIMARY KEY, principal TEXT NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS okf_action_preview_claims (preview_id TEXT PRIMARY KEY, key_hash TEXT NOT NULL UNIQUE, operation_id TEXT UNIQUE, payload_digest TEXT NOT NULL, claimed_at TEXT NOT NULL);",
      "CREATE TABLE IF NOT EXISTS okf_action_audit (sequence INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, principal TEXT NOT NULL, event TEXT NOT NULL, payload TEXT NOT NULL);",
      "CREATE INDEX IF NOT EXISTS okf_action_operation_principal ON okf_action_operations(principal);",
      "CREATE INDEX IF NOT EXISTS okf_action_audit_principal ON okf_action_audit(principal, sequence);",
    ].join("\n"));
  }

  withTransaction(work) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch (_rollbackError) { /* transaction already closed */ }
      throw error;
    }
  }

  putPreview(record) {
    this.database.prepare(
      "INSERT INTO okf_action_previews (preview_id, principal, action_id, expires_at, payload) VALUES (?, ?, ?, ?, ?) "
      + "ON CONFLICT(preview_id) DO UPDATE SET principal = excluded.principal, action_id = excluded.action_id, expires_at = excluded.expires_at, payload = excluded.payload",
    ).run(record.previewId, record.principal, record.actionId, record.expiresAt, encode(record));
  }

  getPreview(previewId) {
    const row = this.database.prepare("SELECT payload FROM okf_action_previews WHERE preview_id = ?").get(previewId);
    return row ? decode(row.payload) : null;
  }

  getPreviewClaim(previewId) {
    const row = this.database.prepare(
      "SELECT preview_id, key_hash, operation_id, payload_digest, claimed_at FROM okf_action_preview_claims WHERE preview_id = ?",
    ).get(previewId);
    if (!row) return null;
    return {
      previewId: row.preview_id,
      keyHash: row.key_hash,
      operationId: row.operation_id,
      payloadDigest: row.payload_digest,
      claimedAt: row.claimed_at,
    };
  }

  getIdempotency(keyHash) {
    const row = this.database.prepare("SELECT payload_digest, result FROM okf_action_idempotency WHERE key_hash = ?").get(keyHash);
    return row ? { payloadDigest: row.payload_digest, result: decode(row.result) } : null;
  }

  putIdempotency(keyHash, entry) {
    this.withTransaction(() => {
      const existing = this.getIdempotency(keyHash);
      if (existing
        && !canReplaceStatus(existing.result && existing.result.status, entry.result && entry.result.status)) {
        return;
      }
      this.database.prepare(
        "INSERT INTO okf_action_idempotency (key_hash, payload_digest, result) VALUES (?, ?, ?) "
        + "ON CONFLICT(key_hash) DO UPDATE SET payload_digest = excluded.payload_digest, result = excluded.result",
      ).run(keyHash, entry.payloadDigest, encode(entry.result));
    });
  }

  claimIdempotency(keyHash, entry) {
    return this.withTransaction(() => {
      const existing = this.getIdempotency(keyHash);
      if (existing) {
        return { claimed: false, record: existing };
      }
      if (entry && entry.previewId) {
        const previewClaim = this.getPreviewClaim(entry.previewId);
        if (previewClaim) {
          return {
            claimed: false,
            conflict: true,
            reason: "preview_already_consumed",
            operationId: previewClaim.operationId,
          };
        }
        const keyClaim = this.database.prepare(
          "SELECT preview_id FROM okf_action_preview_claims WHERE key_hash = ?",
        ).get(keyHash);
        if (keyClaim) {
          return { claimed: false, conflict: true, reason: "idempotency_already_claimed" };
        }
        const operationId = entry.operation && entry.operation.operationId
          || entry.operationId
          || (entry.result && entry.result.operationId)
          || null;
        const claimedAt = entry.claimedAt
          || (entry.operation && (entry.operation.createdAt || entry.operation.updatedAt))
          || new Date().toISOString();
        this.database.prepare(
          "INSERT INTO okf_action_preview_claims (preview_id, key_hash, operation_id, payload_digest, claimed_at) VALUES (?, ?, ?, ?, ?)",
        ).run(entry.previewId, keyHash, operationId, entry.payloadDigest, claimedAt);
      }
      this.database.prepare("INSERT INTO okf_action_idempotency (key_hash, payload_digest, result) VALUES (?, ?, ?)")
        .run(keyHash, entry.payloadDigest, encode(entry.result));
      if (entry.operation) {
        this.putOperationRecord(entry.operation, true);
      }
      return { claimed: true };
    });
  }

  putOperation(operation) {
    return this.withTransaction(() => this.putOperationRecord(operation, true));
  }

  putOperationRecord(operation, syncIdempotency) {
    const existingRow = this.database.prepare(
      "SELECT payload FROM okf_action_operations WHERE operation_id = ?",
    ).get(operation.operationId);
    const existing = existingRow ? decode(existingRow.payload) : null;
    let saved = operation;
    if (existing && !canReplaceStatus(existing.status, operation.status)) {
      saved = existing;
    } else {
      this.database.prepare(
        "INSERT INTO okf_action_operations (operation_id, principal, updated_at, payload) VALUES (?, ?, ?, ?) "
        + "ON CONFLICT(operation_id) DO UPDATE SET principal = excluded.principal, updated_at = excluded.updated_at, payload = excluded.payload",
      ).run(operation.operationId, operation.principal, operation.updatedAt, encode(operation));
    }
    if (syncIdempotency) {
      this.syncIdempotencyForOperation(saved);
    }
    return saved;
  }

  syncIdempotencyForOperation(operation) {
    const claim = this.database.prepare(
      "SELECT key_hash FROM okf_action_preview_claims WHERE operation_id = ?",
    ).get(operation.operationId);
    if (!claim) return;
    const row = this.database.prepare(
      "SELECT result FROM okf_action_idempotency WHERE key_hash = ?",
    ).get(claim.key_hash);
    if (!row) return;
    const result = decode(row.result);
    if (!result || typeof result !== "object" || Array.isArray(result)) return;
    if (!canReplaceStatus(result.status, operation.status)) return;
    const synchronized = Object.assign({}, result, {
      operationId: operation.operationId,
      actionId: operation.actionId,
      objectId: operation.objectId,
      status: operation.status,
    });
    this.database.prepare("UPDATE okf_action_idempotency SET result = ? WHERE key_hash = ?")
      .run(encode(synchronized), claim.key_hash);
  }

  getOperation(operationId) {
    const row = this.database.prepare("SELECT payload FROM okf_action_operations WHERE operation_id = ?").get(operationId);
    return row ? decode(row.payload) : null;
  }

  append(entry) {
    this.database.prepare("INSERT INTO okf_action_audit (at, principal, event, payload) VALUES (?, ?, ?, ?)")
      .run(entry.at, entry.principal, entry.event, encode(entry));
  }

  listAudit(principal, limit) {
    const boundedLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 1000)) : 100;
    return this.database.prepare(
      "SELECT payload FROM okf_action_audit WHERE principal = ? ORDER BY sequence DESC LIMIT ?",
    ).all(principal, boundedLimit).map((row) => decode(row.payload));
  }

  close() {
    if (this.ownsDatabase) this.database.close();
  }
}

module.exports = { SQLiteActionStateStore };
