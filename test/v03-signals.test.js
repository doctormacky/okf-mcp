"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { normalizeV03Signals } = require("../src/signals");

test("v0.3 malformed verification events fail closed without promoting trust", () => {
  const frontmatter = {
    generated: { by: "agent/researcher", at: "2026-12-01T00:00:00Z" },
    verified: [
      { by: "human:reviewer", at: "2026-12-02T00:00:00Z" },
      { by: "not an actor", at: "2026-12-03T00:00:00Z" },
    ],
  };
  const normalized = normalizeV03Signals({ frontmatter }, { asOf: "2026-12-17T00:00:00Z" });

  assert.equal(normalized.verificationValid, false);
  assert.equal(normalized.verifiedEvents.length, 1);
  assert.equal(normalized.currentVerifiedEvents.length, 0);
  assert.equal(normalized.trustTier, "unverified");
  assert.ok(normalized.diagnostics.some((entry) => entry.code === "invalid_verified_actor"));
  assert.equal(frontmatter.verified[1].by, "not an actor");
});

test("v0.3 stale verification events do not confer trust after content generation", () => {
  const normalized = normalizeV03Signals({
    frontmatter: {
      generated: { by: "agent/researcher", at: "2026-12-03T00:00:00Z" },
      verified: [{ by: "human:reviewer", at: "2026-12-02T00:00:00Z" }],
    },
  }, { asOf: "2026-12-17T00:00:00Z" });

  assert.equal(normalized.verificationValid, true);
  assert.equal(normalized.currentVerifiedEvents.length, 0);
  assert.equal(normalized.trustTier, "unverified");
});
