"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { normalizeV03Signals } = require("../src/signals");

function codes(result) {
  return new Set(result.diagnostics.map((entry) => entry.code));
}

test("normalizes native provenance, generation, current verification, and lifecycle without mutating raw values", () => {
  const frontmatter = {
    type: "Metric",
    resource: "https://example.test/metrics/revenue",
    sources: [
      {
        id: "policy",
        resource: "references/policy.md",
        title: "Revenue policy",
        author: "team:finance",
        usage_count: 42,
        last_modified: "2026-07-31",
        "x-source": "preserved",
      },
    ],
    usage_window: { from: "2026-07-01", to: "2026-07-31", note: "preserved" },
    generated: {
      by: "reference_agent/gemini-2.5-pro",
      at: "2026-08-01T09:00:00Z",
      "x-generator": "preserved",
    },
    verified: { by: "human:reviewer", at: "2026-08-02T10:30:00+02:00", note: "preserved" },
    status: "deprecated",
    stale_after: "2026-08-11",
    "x-extension": { nested: true },
  };
  const snapshot = structuredClone(frontmatter);
  const result = normalizeV03Signals({ frontmatter, body: "# Metric" }, { asOf: "2026-08-11" });

  assert.deepEqual(frontmatter, snapshot);
  assert.equal(result.raw, frontmatter);
  assert.equal(result.resource, frontmatter.resource);
  assert.equal(result.sourcesOrigin, "native");
  assert.equal(result.sources[0].valid, true);
  assert.equal(result.sources[0]["x-source"], "preserved");
  assert.deepEqual(result.sources[0].usageWindow, frontmatter.usage_window);
  assert.deepEqual(result.usageWindow, frontmatter.usage_window);
  assert.equal(result.generatedOrigin, "native");
  assert.equal(result.generated.valid, true);
  assert.equal(result.generated.by, "reference_agent/gemini-2.5-pro");
  assert.equal(result.generated.at, "2026-08-01T09:00:00Z");
  assert.equal(result.generated["x-generator"], "preserved");
  assert.deepEqual(result.verifiedEvents, [frontmatter.verified]);
  assert.deepEqual(result.currentVerifiedEvents, [frontmatter.verified]);
  assert.notEqual(result.verifiedEvents[0], frontmatter.verified);
  assert.equal(result.verificationValid, true);
  assert.equal(result.trustTier, "human-reviewed");
  assert.equal(result.status, "deprecated");
  assert.equal(result.statusKnown, true);
  assert.equal(result.statusProvided, true);
  assert.equal(result.currentKnowledge, false);
  assert.equal(result.staleAfter, "2026-08-11");
  assert.equal(result.freshness, "stale");
  assert.deepEqual(result.diagnostics, []);
});

test("normalizes native provenance and generation without legacy fallback when values are empty or malformed", () => {
  const empty = normalizeV03Signals({
    type: "Metric",
    sources: [],
    generated: { by: "process:refresh", at: "2026-08-01T00:00:00Z" },
    timestamp: "2025-01-01T00:00:00Z",
  }, {
    body: "# Metric\n\n# Citations\n- https://legacy.example/source",
    asOf: "2026-08-11",
  });
  assert.equal(empty.sourcesOrigin, "none");
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.generatedOrigin, "native");
  assert.equal(empty.generated.valid, true);
  assert.equal(empty.generated.at, "2026-08-01T00:00:00Z");
  assert.deepEqual(empty.diagnostics, []);

  const malformed = normalizeV03Signals({
    type: "Metric",
    sources: "bad",
    generated: "bad",
    timestamp: "2025-01-01T00:00:00Z",
  }, {
    body: "# Citations\n- https://legacy.example/source",
    asOf: "2026-08-11",
  });
  assert.equal(malformed.sourcesOrigin, "native");
  assert.deepEqual(malformed.sources, []);
  assert.equal(malformed.generatedOrigin, "native");
  assert.equal(malformed.generated, null);
  assert.equal(malformed.raw.timestamp, "2025-01-01T00:00:00Z");
  assert.deepEqual([...codes(malformed)].sort(), [
    "invalid_generated",
    "invalid_sources",
  ]);
});

test("does not fall back to legacy Citations or timestamp in v0.3", () => {
  const result = normalizeV03Signals({
    type: "Metric",
    timestamp: "2026-05-28T22:53:05+00:00",
  }, {
    body: [
      "# Metric",
      "",
      "```markdown",
      "# Citations",
      "- https://ignored.example",
      "```",
      "",
      "# Citations",
      "- [Policy](https://example.test/policy)",
      "- `references/local.md`",
      "",
      "# Notes",
      "- https://not-a-citation.example",
    ].join("\n"),
    asOf: "2026-08-11",
  });

  assert.equal(result.sourcesOrigin, "none");
  assert.deepEqual(result.sources, []);
  assert.equal(result.generatedOrigin, "none");
  assert.equal(result.generated, null);
  assert.equal(result.raw.timestamp, "2026-05-28T22:53:05+00:00");
  assert.deepEqual(result.diagnostics, []);
});

test("derives exactly three trust tiers from current verification events and fails malformed verification closed", () => {
  const absent = normalizeV03Signals({ type: "Metric" }, { asOf: "2026-08-11" });
  assert.equal(absent.verificationValid, true);
  assert.equal(absent.trustTier, "unverified");
  assert.deepEqual(absent.verifiedEvents, []);
  assert.deepEqual(absent.currentVerifiedEvents, []);

  const machine = normalizeV03Signals({
    type: "Metric",
    verified: [
      { by: "process:nightly", at: "2026-08-10T02:00:00Z" },
      { by: "reference_agent/gemini-2.5-pro", at: "2026-08-10T03:00:00Z" },
    ],
  }, { asOf: "2026-08-11" });
  assert.equal(machine.trustTier, "machine-confirmed");
  assert.equal(machine.currentVerifiedEvents.length, 2);

  const human = normalizeV03Signals({
    type: "Metric",
    verified: [
      { by: "process:nightly", at: "2026-08-10T02:00:00Z" },
      { by: "human:alice", at: "2026-08-10T03:00:00Z" },
    ],
  }, { asOf: "2026-08-11" });
  assert.equal(human.trustTier, "human-reviewed");
  assert.equal(human.currentVerifiedEvents.length, 2);

  const stale = normalizeV03Signals({
    type: "Metric",
    generated: { by: "reference_agent/gemini-2.5-pro", at: "2026-08-11T00:00:00Z" },
    verified: [{ by: "human:alice", at: "2026-08-10T03:00:00Z" }],
  }, { asOf: "2026-08-11" });
  assert.equal(stale.verificationValid, true);
  assert.equal(stale.verifiedEvents.length, 1);
  assert.deepEqual(stale.currentVerifiedEvents, []);
  assert.equal(stale.trustTier, "unverified");

  const boundary = normalizeV03Signals({
    type: "Metric",
    generated: { by: "reference_agent/gemini-2.5-pro", at: "2026-08-10T03:00:00Z" },
    verified: [{ by: "human:alice", at: "2026-08-10T03:00:00Z" }],
  }, { asOf: "2026-08-11" });
  assert.equal(boundary.currentVerifiedEvents.length, 1);
  assert.equal(boundary.trustTier, "human-reviewed");

  const validEvent = { by: "human:alice", at: "2026-08-10T03:00:00Z" };
  const malformed = normalizeV03Signals({
    type: "Metric",
    verified: [
      validEvent,
      { by: "human:bob", at: "not-a-datetime" },
    ],
  }, { asOf: "2026-08-11" });
  assert.equal(malformed.verificationValid, false);
  assert.equal(malformed.trustTier, "unverified");
  assert.deepEqual(malformed.verifiedEvents, [validEvent]);
  assert.notEqual(malformed.verifiedEvents[0], validEvent);
  assert.deepEqual(malformed.currentVerifiedEvents, []);
  assert.equal(codes(malformed).has("invalid_verified_at"), true);

  const invalidActor = normalizeV03Signals({
    type: "Metric",
    verified: { by: "human:", at: "2026-08-10T03:00:00Z" },
  }, { asOf: "2026-08-11" });
  assert.equal(invalidActor.verificationValid, false);
  assert.equal(invalidActor.trustTier, "unverified");
  assert.deepEqual(invalidActor.verifiedEvents, []);
  assert.deepEqual(invalidActor.currentVerifiedEvents, []);
  assert.equal(codes(invalidActor).has("invalid_verified_actor"), true);
});

test("defaults lifecycle, excludes unknown status from current knowledge, and computes freshness on UTC boundaries", () => {
  const defaults = normalizeV03Signals({ type: "Metric" }, { asOf: "2026-08-10" });
  assert.equal(defaults.status, "stable");
  assert.equal(defaults.statusKnown, true);
  assert.equal(defaults.statusProvided, false);
  assert.equal(defaults.currentKnowledge, true);
  assert.equal(defaults.staleAfter, null);
  assert.equal(defaults.freshness, "unspecified");

  const fresh = normalizeV03Signals({ type: "Metric", stale_after: "2026-08-11" }, { asOf: "2026-08-10" });
  assert.equal(fresh.freshness, "fresh");
  const boundary = normalizeV03Signals({ type: "Metric", stale_after: "2026-08-11" }, { asOf: "2026-08-11" });
  assert.equal(boundary.freshness, "stale");
  const utcDate = normalizeV03Signals({ type: "Metric" }, { asOf: "2026-08-11T00:30:00+02:00" });
  assert.equal(utcDate.asOf, "2026-08-10T22:30:00.000Z");

  const malformed = normalizeV03Signals({
    type: "Metric",
    status: "archived",
    stale_after: "2026-02-30",
  }, { asOf: "2026-08-11" });
  assert.equal(malformed.status, "archived");
  assert.equal(malformed.statusKnown, false);
  assert.equal(malformed.statusProvided, true);
  assert.equal(malformed.currentKnowledge, false);
  assert.equal(malformed.staleAfter, "2026-02-30");
  assert.equal(malformed.freshness, "invalid");
  assert.deepEqual([...codes(malformed)].sort(), ["invalid_stale_after", "invalid_status"]);
  assert.throws(() => normalizeV03Signals({ type: "Metric" }, { asOf: "not-a-date" }), /asOf/);
});

test("normalizes source credibility and usage windows with soft diagnostics", () => {
  const result = normalizeV03Signals({
    type: "Metric",
    sources: [
      {
        id: "good",
        resource: "https://example.test/good",
        usage_count: 3,
        last_modified: "2026-08-01",
        usage_window: { from: "2026-08-01", to: "2026-08-10" },
      },
      {
        id: "bad-signals",
        resource: "https://example.test/bad-signals",
        usage_count: -1,
        last_modified: "2026-02-30",
      },
      { id: "missing-resource", usage_count: -1, last_modified: "2026-02-30" },
      "not-a-mapping",
    ],
    usage_window: { from: "2026-08-10", to: "2026-08-01" },
  }, { asOf: "2026-08-11" });

  assert.deepEqual(result.sources.map((entry) => entry.resource), [
    "https://example.test/good",
    "https://example.test/bad-signals",
  ]);
  assert.equal(result.sources[0].valid, true);
  assert.deepEqual(result.sources[0].usageWindow, { from: "2026-08-01", to: "2026-08-10" });
  assert.equal(result.sources[1].valid, true);
  assert.equal(result.sources[1].usage_count, -1);
  assert.equal(result.sources[1].last_modified, "2026-02-30");
  assert.equal(result.sources[1].usageWindow, null);
  assert.equal(result.usageWindow, null);
  assert.deepEqual([...codes(result)].sort(), [
    "invalid_source_entry",
    "invalid_source_last_modified",
    "invalid_source_usage_count",
    "invalid_usage_window",
    "missing_source_resource",
  ]);
});

test("extracts a structurally ready inline Attested Computation", () => {
  const frontmatter = {
    type: "Attested Computation",
    runtime: "bigquery",
    parameters: [
      { name: "year", type: "integer", required: true, note: "preserved" },
    ],
    executor: {
      resource: "references/skills/run-on-bq.md",
      receipt: ["job_id", "executed_sql", "result"],
    },
    attester: { resource: "references/attesters/sql-equality.py" },
  };
  const body = [
    "# Attested Revenue",
    "",
    "# Computation",
    "",
    "```sql",
    "SELECT SUM(amount)",
    "FROM revenue",
    "WHERE fiscal_year = @year",
    "```",
    "",
    "Policy prose.",
  ].join("\n");
  const result = normalizeV03Signals({ frontmatter, body }, { asOf: "2026-08-11" });

  assert.equal(result.computation.ready, true);
  assert.equal(result.computation.runtime, "bigquery");
  assert.deepEqual(result.computation.parameters, frontmatter.parameters);
  assert.deepEqual(result.computation.computation, {
    mode: "inline",
    language: "sql",
    content: "SELECT SUM(amount)\nFROM revenue\nWHERE fiscal_year = @year",
    closed: true,
    sectionLine: 3,
    startLine: 5,
    endLine: 9,
  });
  assert.deepEqual(result.diagnostics, []);
});

test("extracts file computations and diagnoses conflicting inline content", () => {
  const contract = {
    type: "Attested Computation",
    runtime: "postgres",
    computation: "references/computations/revenue.sql",
    executor: { resource: "references/run.md", receipt: ["query_id", "executed_sql", "result"] },
    attester: { resource: "references/attest.py" },
  };
  const file = normalizeV03Signals(contract, { body: "# Revenue", asOf: "2026-08-11" });
  assert.equal(file.computation.ready, true);
  assert.deepEqual(file.computation.computation, {
    mode: "file",
    path: "references/computations/revenue.sql",
  });
  assert.deepEqual(file.diagnostics, []);

  const conflict = normalizeV03Signals(contract, {
    body: "# Computation\n\n```sql\nSELECT 1\n```",
    asOf: "2026-08-11",
  });
  assert.equal(conflict.computation.ready, false);
  assert.deepEqual(conflict.computation.computation, {
    mode: "file",
    path: "references/computations/revenue.sql",
  });
  assert.deepEqual([...codes(conflict)], ["conflicting_computation_sources"]);
});

test("computation readiness fails structurally without affecting non-computation concepts", () => {
  const invalid = normalizeV03Signals({
    type: "Attested Computation",
    parameters: [
      { name: "year", type: "integer", required: true },
      { name: "year", type: "integer", required: true },
    ],
    executor: { resource: "", receipt: ["result", "result"] },
    attester: {},
  }, {
    body: "# Computation\n\n```sql\nSELECT 1",
    asOf: "2026-08-11",
  });
  assert.equal(invalid.computation.ready, false);
  assert.deepEqual(invalid.computation.parameters, [
    { name: "year", type: "integer", required: true },
  ]);
  assert.equal(invalid.computation.executor.valid, false);
  assert.equal(invalid.computation.attester.valid, false);
  assert.equal(invalid.computation.computation, null);
  assert.deepEqual([...codes(invalid)].sort(), [
    "duplicate_computation_parameter",
    "duplicate_executor_receipt_field",
    "missing_attester_resource",
    "missing_computation_runtime",
    "missing_executor_resource",
    "unclosed_inline_computation",
  ]);

  const ordinary = normalizeV03Signals({ type: "Metric", runtime: "ignored" }, { asOf: "2026-08-11" });
  assert.equal(ordinary.computation, null);
  assert.deepEqual(ordinary.diagnostics, []);
});

test("extracts inline computation from Computation headings at any ATX level and ignores pseudo headings", () => {
  const contract = {
    type: "Attested Computation",
    runtime: "python",
    executor: { resource: "references/run.md", receipt: ["result"] },
    attester: { resource: "references/attest.py" },
  };

  const subheading = normalizeV03Signals(contract, {
    body: [
      "## Computation",
      "",
      "```python",
      "print('subheading')",
      "```",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(subheading.computation.ready, true);
  assert.equal(subheading.computation.computation.content, "print('subheading')");

  const result = normalizeV03Signals(contract, {
    body: [
      "## Computation",
      "```sql",
      "SELECT 'ignored'",
      "```",
      "# Notes",
      "```markdown",
      "# Computation",
      "```",
      "# Computation",
      "~~~python",
      "print('used')",
      "~~~",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(result.computation.ready, false);
  assert.equal(result.computation.computation.content, "SELECT 'ignored'");
  assert.deepEqual(result.computation.inline, {
    sectionCount: 2,
    blocks: [
      {
        language: "sql",
        content: "SELECT 'ignored'",
        closed: true,
        sectionLine: 1,
        startLine: 2,
        endLine: 4,
      },
      {
        language: "python",
        content: "print('used')",
        closed: true,
        sectionLine: 9,
        startLine: 10,
        endLine: 12,
      },
    ],
  });
  assert.deepEqual([...codes(result)].sort(), [
    "multiple_inline_computation_blocks",
    "multiple_inline_computation_sections",
  ]);
});

test("CommonMark structure excludes quoted and outer-fence pseudo headings and v0.3 ignores body citations", () => {
  const provenance = normalizeV03Signals({ type: "Metric" }, {
    body: [
      "````markdown",
      "```",
      "# Citations",
      "- https://inside-fence.example",
      "````",
      "",
      "> # Citations",
      ">",
      "> - https://inside-quote.example",
      "",
      "# Citations #",
      "- https://kept.example",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(provenance.sourcesOrigin, "none");
  assert.deepEqual(provenance.sources, []);

  const contract = {
    type: "Attested Computation",
    runtime: "python",
    executor: { resource: "references/run.md", receipt: ["result"] },
    attester: { resource: "references/attest.py" },
  };
  const quoted = normalizeV03Signals(contract, {
    body: "> # Computation\n\n```python\nprint('not owned by the quote')\n```",
    asOf: "2026-08-11",
  });
  assert.equal(quoted.computation.ready, false);
  assert.equal(quoted.computation.computation, null);
  assert.equal(quoted.computation.inline.sectionCount, 0);
  assert.deepEqual(quoted.computation.inline.blocks, []);
  assert.deepEqual([...codes(quoted)], ["missing_computation"]);

  const closingHash = normalizeV03Signals(contract, {
    body: "# Computation #\n\n```python\nprint('accepted')\n```",
    asOf: "2026-08-11",
  });
  assert.equal(closingHash.computation.ready, true);
  assert.equal(closingHash.computation.computation.content, "print('accepted')");

  const indented = normalizeV03Signals(contract, {
    body: "# Computation\n\n    ```python\n    print('not fenced')\n    ```",
    asOf: "2026-08-11",
  });
  assert.equal(indented.computation.ready, false);
  assert.equal(indented.computation.computation, null);
  assert.deepEqual(indented.computation.inline.blocks, []);
  assert.equal(codes(indented).has("unclosed_inline_computation"), false);
  assert.deepEqual([...codes(indented)], ["missing_computation"]);
});

test("ignores indented computation examples, selects the first fenced block, and retains unclosed-fence diagnostics", () => {
  const contract = {
    type: "Attested Computation",
    runtime: "python",
    executor: { resource: "references/run.md", receipt: ["result"] },
    attester: { resource: "references/attest.py" },
  };

  const mixed = normalizeV03Signals(contract, {
    body: [
      "# Computation",
      "",
      "    ```python",
      "    print('indented example')",
      "    ```",
      "",
      "```python",
      "print('fenced computation')",
      "```",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(mixed.computation.ready, true);
  assert.deepEqual(mixed.computation.computation, {
    mode: "inline",
    language: "python",
    content: "print('fenced computation')",
    closed: true,
    sectionLine: 1,
    startLine: 7,
    endLine: 9,
  });
  assert.equal(mixed.computation.inline.blocks.length, 1);
  assert.deepEqual(mixed.diagnostics, []);

  const fileContract = Object.assign({}, contract, {
    computation: "references/computations/revenue.sql",
  });
  const file = normalizeV03Signals(fileContract, {
    body: [
      "# Computation",
      "",
      "The sanctioned SQL is stored in the file.",
      "",
      "    SELECT 1 AS example",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(file.computation.ready, true);
  assert.deepEqual(file.computation.computation, {
    mode: "file",
    path: "references/computations/revenue.sql",
  });
  assert.deepEqual(file.computation.inline.blocks, []);
  assert.deepEqual(file.diagnostics, []);

  const unclosed = normalizeV03Signals(contract, {
    body: [
      "# Computation",
      "",
      "```python",
      "print('unterminated')",
    ].join("\n"),
    asOf: "2026-08-11",
  });
  assert.equal(unclosed.computation.ready, false);
  assert.equal(unclosed.computation.computation, null);
  assert.deepEqual(unclosed.computation.inline.blocks, [
    {
      language: "python",
      content: "print('unterminated')",
      closed: false,
      sectionLine: 1,
      startLine: 3,
      endLine: 4,
    },
  ]);
  assert.deepEqual([...codes(unclosed)], ["unclosed_inline_computation"]);
});

test("strict ISO helpers reject impossible dates, timezone-less datetimes, and incomplete RFC 3339 times", () => {
  const leap = normalizeV03Signals({ type: "Metric", stale_after: "2024-02-29" }, { asOf: "2024-02-28" });
  assert.equal(leap.freshness, "fresh");

  const impossibleDate = normalizeV03Signals({ type: "Metric", stale_after: "2025-02-29" }, { asOf: "2025-02-28" });
  assert.equal(impossibleDate.freshness, "invalid");
  assert.equal(codes(impossibleDate).has("invalid_stale_after"), true);

  const zoned = normalizeV03Signals({
    type: "Metric",
    generated: { by: "process:refresh", at: "2026-08-11T10:00:00+02:00" },
  }, { asOf: "2026-08-11" });
  assert.equal(zoned.generated.valid, true);

  const secondsPrecision = normalizeV03Signals({
    type: "Metric",
    generated: { by: "process:refresh", at: "2026-08-11T10:00:00Z" },
  }, { asOf: "2026-08-11" });
  assert.equal(secondsPrecision.generated.valid, true);

  const fractionalSeconds = normalizeV03Signals({
    type: "Metric",
    generated: { by: "process:refresh", at: "2026-08-11T10:00:00.123456Z" },
  }, { asOf: "2026-08-11" });
  assert.equal(fractionalSeconds.generated.valid, true);

  for (const at of [
    "2026-08-11T10:00:00",
    "2026-02-30T10:00:00Z",
    "2026-08-11T10:00Z",
  ]) {
    const invalid = normalizeV03Signals({
      type: "Metric",
      generated: { by: "process:refresh", at },
    }, { asOf: "2026-08-11" });
    assert.equal(invalid.generated.valid, false);
    assert.equal(codes(invalid).has("invalid_generated_at"), true);
  }
});
