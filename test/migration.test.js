"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  V03_VERSION,
  buildV03MigrationPlan,
  checkV03Migration,
} = require("../src/migration");

function rootIndex(version, extra) {
  const frontmatter = Object.assign({}, extra || {});
  if (version !== undefined) {
    frontmatter.okf_version = version;
  }
  return {
    bundle: "finance",
    path: "index.md",
    uri: "okf://finance/index.md",
    pathUri: "okf://finance/index.md",
    reserved: true,
    valid: true,
    frontmatter,
    body: "# Finance\n\n- [Revenue](revenue.md)\n",
  };
}

function concept(path, frontmatter, body, extra) {
  const pathUri = `okf://finance/${path}`;
  return Object.assign({
    bundle: "finance",
    path,
    uri: frontmatter.id || pathUri,
    pathUri,
    reserved: false,
    valid: true,
    frontmatter,
    body: body || "",
  }, extra || {});
}

test("migration contract requires an exact OKF v0.3 declaration and rejects other declared versions", () => {
  assert.equal(V03_VERSION, "0.3");

  for (const version of ["0.1", "0.2", "0.4", " 0.3 "]) {
    const report = checkV03Migration({ documents: [rootIndex(version)] });
    assert.equal(report.targetVersion, "0.3");
    assert.equal(report.declaredVersion, version);
    assert.equal(report.supportedVersion, false);
    assert.equal(report.classification, "blocked");
    assert.equal(report.blockers.some((entry) => entry.code === "unsupported_okf_version"), true);
    const plan = buildV03MigrationPlan({ documents: [rootIndex(version)] });
    assert.equal(plan.ready, false);
    assert.equal(plan.noChange, false);
    assert.equal(plan.versionDeclaration, null);
    assert.deepEqual(plan.steps, []);
  }
});

test("direct migration inputs block declared non-v0.3 values without proposing changes", () => {
  const unsupportedValues = [
    ["array", ["0.3"]],
    ["number", 0.3],
    ["boolean", false],
    ["null", null],
    ["empty string", ""],
    ["object", { version: "0.3" }],
  ];
  unsupportedValues.forEach(([label, version]) => {
    const source = { documents: [rootIndex(version)] };
    const report = checkV03Migration(source);
    assert.equal(report.classification, "blocked", label);
    assert.equal(report.supportedVersion, false, label);
    assert.equal(report.readiness.alreadyDeclared, false, label);
    assert.equal(report.readiness.versionDeclaration, false, label);
    assert.equal(
      report.blockers.some((entry) => entry.code === "unsupported_okf_version"),
      true,
      label,
    );

    const plan = buildV03MigrationPlan(source);
    assert.equal(plan.ready, false, label);
    assert.equal(plan.noChange, false, label);
    assert.equal(plan.versionDeclaration, null, label);
    assert.deepEqual(plan.steps, [], label);
    assert.deepEqual(plan.proposals, [], label);
  });
});

test("declared v0.3 bundle is a valid no-op with no migration proposal", () => {
  const report = checkV03Migration({
    documents: [rootIndex("0.3"), concept("metric.md", { type: "Metric" })],
  });
  assert.equal(report.supportedVersion, true);
  assert.equal(report.classification, "v0.3");
  assert.deepEqual(report.blockers, []);
  assert.equal(report.readiness.alreadyDeclared, true);
  assert.equal(report.readiness.versionDeclaration, false);

  const plan = buildV03MigrationPlan({
    documents: [rootIndex("0.3"), concept("metric.md", { type: "Metric" })],
  });
  assert.equal(plan.noChange, true);
  assert.equal(plan.ready, false);
  assert.equal(plan.versionDeclaration, null);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.proposals, []);
  assert.equal(plan.writesPerformed, false);
  assert.equal(plan.proposalsCreated, false);
});

test("undeclared bundle preview proposes only an exact v0.3 root declaration", () => {
  const legacyBody = [
    "# Revenue",
    "",
    "# Citations",
    "",
    "- [Revenue policy](https://example.test/revenue-policy)",
    "",
  ].join("\n");
  const legacy = concept("metrics/revenue.md", {
    type: "Metric",
    timestamp: "2026-05-28T22:53:05+00:00",
  }, legacyBody);
  const source = {
    documents: [
      rootIndex(undefined, {
        title: "Finance",
        description: "Finance knowledge",
        license: "CC-BY-4.0",
        "x-owner": "finance",
      }),
      legacy,
    ],
  };
  const snapshot = JSON.stringify(source);

  const report = checkV03Migration(source);
  assert.equal(report.classification, "undeclared");
  assert.equal(report.supportedVersion, true);
  assert.equal(report.readiness.versionDeclaration, true);
  assert.deepEqual(report.blockers, []);

  const plan = buildV03MigrationPlan(source);
  assert.equal(plan.ready, true);
  assert.equal(plan.noChange, false);
  assert.equal(plan.versionDeclaration.kind, "bundle_version_declaration");
  assert.equal(plan.versionDeclaration.sequence, 1);
  assert.equal(plan.versionDeclaration.operation, "propose_reserved_index_update");
  assert.deepEqual(plan.versionDeclaration.target, { bundle: "finance", path: "index.md" });
  assert.deepEqual(plan.versionDeclaration.frontmatter, { okf_version: "0.3" });
  assert.deepEqual(plan.versionDeclaration.prerequisites, []);
  assert.equal(plan.versionDeclaration.requiresExplicitApproval, true);
  assert.equal(plan.steps.length, 1);
  assert.deepEqual(plan.steps[0], plan.versionDeclaration);
  assert.equal(Object.prototype.hasOwnProperty.call(plan, "conceptProposals"), false);
  assert.equal(JSON.stringify(source), snapshot);
  assert.equal(plan.writesPerformed, false);
  assert.equal(plan.proposalsCreated, false);
  assert.equal(plan.proposalsAccepted, false);
});

test("legacy timestamp and Citations do not create migration proposals or blockers", () => {
  const legacy = concept("legacy.md", {
    type: "Metric",
    timestamp: "not-a-date",
  }, "# Legacy\n\n# Citations\n\n- unparseable citation\n");
  const plan = buildV03MigrationPlan({
    documents: [rootIndex(), legacy],
  });
  assert.equal(plan.ready, true);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].kind, "bundle_version_declaration");
  assert.equal(JSON.stringify(plan).includes("concept_update"), false);
  assert.equal(JSON.stringify(plan).includes("generated.at"), false);
});

test("missing root, invalid documents, project errors, assets, and collisions block admission", () => {
  const missingRoot = checkV03Migration({ documents: [concept("metric.md", { type: "Metric" })] });
  assert.equal(missingRoot.classification, "blocked");
  assert.equal(missingRoot.blockers.some((entry) => entry.code === "missing_root_index"), true);
  assert.deepEqual(buildV03MigrationPlan({ documents: [concept("metric.md", { type: "Metric" })] }).steps, []);

  const invalidDoc = concept("invalid.md", { type: "Metric" }, "", {
    conformanceDiagnostics: [{ code: "invalid_document", severity: "error", message: "invalid document" }],
    v03Diagnostics: [{ code: "invalid_v03_metadata", severity: "error", message: "invalid metadata" }],
  });
  const invalid = checkV03Migration({
    documents: [rootIndex(), invalidDoc],
    errors: [{ code: "project_error", message: "bad project", invalidatesProject: true }],
    diagnostics: [{ code: "project_diagnostic", message: "bad diagnostic", invalidatesProject: true }],
    warnings: [{ code: "asset_missing", message: "missing asset" }],
  }, { blockers: ["manual review required"] });
  for (const code of [
    "invalid_document",
    "invalid_v03_metadata",
    "project_error",
    "project_diagnostic",
    "asset_missing",
    "provided_blocker",
  ]) {
    assert.equal(invalid.blockers.some((entry) => entry.code === code), true, code);
  }

  const duplicateA = concept("a.md", { id: "okf://finance/shared", type: "Metric" });
  const duplicateB = concept("b.md", { id: "okf://finance/shared", type: "Metric" });
  const collision = checkV03Migration({ documents: [rootIndex(), duplicateA, duplicateB] });
  assert.equal(collision.blockers.some((entry) => entry.code === "id_collision"), true);
  assert.equal(collision.collisions.some((entry) => entry.kind === "id"), true);
});

test("checker reports shared unsupported-version diagnostics once and keeps the bundle read-only", () => {
  const diagnostic = {
    code: "unsupported_okf_version",
    severity: "error",
    layer: "conformance",
    bundle: "finance",
    path: "index.md",
    message: "This runtime accepts OKF v0.3 bundles only; declared okf_version was 0.2.",
  };
  const root = Object.assign(rootIndex("0.2"), {
    conformanceDiagnostics: [diagnostic],
  });
  const source = {
    documents: [root],
    errors: [Object.assign({ invalidatesProject: true }, diagnostic)],
    diagnostics: [diagnostic],
  };
  const snapshot = JSON.stringify(source);
  const report = checkV03Migration(source);
  assert.equal(report.blockers.filter((entry) => entry.code === "unsupported_okf_version").length, 1);
  assert.equal(report.readOnly, true);
  assert.equal(report.writesPerformed, false);
  assert.equal(JSON.stringify(source), snapshot);
});
