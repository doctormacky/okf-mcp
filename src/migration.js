"use strict";

const { V03_VERSION, classifyOkfVersion } = require("./parser");

function normalizePath(value) {
  return String(value || "").replace(/\\/g, "/");
}

function documentsFrom(source) {
  if (Array.isArray(source)) {
    return source;
  }
  if (source && Array.isArray(source.documents)) {
    return source.documents;
  }
  if (source && source.index && Array.isArray(source.index.documents)) {
    return source.index.documents;
  }
  return [];
}

function sourceIndex(source) {
  return source && source.index && Array.isArray(source.index.documents)
    ? source.index
    : (source || {});
}

function documentIdentity(doc) {
  return String((doc && (doc.uri || doc.pathUri || doc.path)) || "<unknown>");
}

function documentSummary(doc) {
  return {
    uri: documentIdentity(doc),
    path: normalizePath(doc && doc.path),
  };
}

function issue(code, message, details) {
  return Object.assign({
    code,
    severity: "error",
    message,
  }, details || {});
}

function issueKey(entry) {
  return [
    entry.code,
    entry.bundle,
    entry.path || entry.uri,
    entry.value,
    entry.message,
  ].map((value) => String(value || "")).join("\u0000");
}

function uniqueIssues(entries) {
  const seen = new Set();
  return entries.filter((entry) => {
    const key = issueKey(entry);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function discoverCollisions(documents, options) {
  const ids = new Map();
  const aliases = new Map();
  const collisions = [];

  documents.filter((doc) => !doc.reserved).forEach((doc) => {
    const frontmatter = doc.frontmatter || {};
    const id = String(frontmatter.id || doc.uri || doc.pathUri || "").trim();
    if (id) {
      const normalized = id.toLowerCase();
      if (!ids.has(normalized)) {
        ids.set(normalized, { value: id, documents: [] });
      }
      ids.get(normalized).documents.push(documentSummary(doc));
    }
    const docAliases = Array.isArray(doc.uriAliases) ? doc.uriAliases : [];
    new Set(docAliases.map((value) => String(value).trim()).filter(Boolean)).forEach((alias) => {
      const normalized = alias.toLowerCase();
      if (!aliases.has(normalized)) {
        aliases.set(normalized, { value: alias, documents: [] });
      }
      aliases.get(normalized).documents.push(documentSummary(doc));
    });
  });

  ids.forEach((entry) => {
    if (entry.documents.length > 1) {
      collisions.push({ kind: "id", value: entry.value, documents: entry.documents, origin: "discovered" });
    }
  });
  aliases.forEach((entry, key) => {
    if (entry.documents.length > 1) {
      collisions.push({ kind: "alias", value: entry.value, documents: entry.documents, origin: "discovered" });
    }
    if (ids.has(key)) {
      const idEntry = ids.get(key);
      const documentUris = new Set(entry.documents.map((doc) => doc.uri));
      const crossDocuments = idEntry.documents.filter((doc) => !documentUris.has(doc.uri));
      if (crossDocuments.length) {
        collisions.push({
          kind: "alias_id",
          value: entry.value,
          documents: entry.documents.concat(crossDocuments),
          origin: "discovered",
        });
      }
    }
  });

  [
    ["id", options && options.idCollisions],
    ["alias", options && options.aliasCollisions],
  ].forEach(([kind, entries]) => {
    (Array.isArray(entries) ? entries : []).forEach((entry) => {
      collisions.push(typeof entry === "string"
        ? { kind, value: entry, documents: [], origin: "provided" }
        : Object.assign({ kind, documents: [], origin: "provided" }, entry || {}));
    });
  });
  return collisions;
}

function referenceKind(resource) {
  const value = String(resource || "");
  if (/^https?:\/\//i.test(value)) {
    return "external_url";
  }
  if (value.startsWith("/")) {
    return "bundle_absolute";
  }
  if (value.startsWith("./") || value.startsWith("../") || value.includes("/")) {
    return "relative_path";
  }
  return "opaque";
}

function collectReferencedAssets(documents) {
  const assets = [];
  const seen = new Set();
  function add(doc, field, kind, resource, extra) {
    if (typeof resource !== "string" || !resource.trim()) {
      return;
    }
    const entry = Object.assign({
      uri: documentIdentity(doc),
      path: normalizePath(doc.path),
      field,
      kind,
      resource: resource.trim(),
      referenceKind: referenceKind(resource),
    }, extra || {});
    const key = [entry.uri, field, entry.resource, entry.sourceId || ""].join("\u0000");
    if (!seen.has(key)) {
      seen.add(key);
      assets.push(entry);
    }
  }
  documents.filter((doc) => !doc.reserved).forEach((doc) => {
    const fm = doc.frontmatter || {};
    add(doc, "resource", "concept_resource", fm.resource);
    (Array.isArray(fm.sources) ? fm.sources : []).forEach((source, index) => {
      if (source && typeof source === "object") {
        add(doc, `sources[${index}].resource`, "source", source.resource, { sourceId: source.id || null });
      }
    });
    add(doc, "computation", "computation", fm.computation);
    add(doc, "executor.resource", "executor", fm.executor && fm.executor.resource);
    add(doc, "attester.resource", "attester", fm.attester && fm.attester.resource);
  });
  return assets;
}

function resolveBundle(documents, options) {
  const requested = options && options.bundle ? String(options.bundle) : "";
  const bundleIds = Array.from(new Set(documents.map((doc) => doc && doc.bundle).filter(Boolean).map(String)));
  if (requested) {
    return requested;
  }
  if (bundleIds.length > 1) {
    throw new TypeError("checkV03Migration requires options.bundle when documents contain multiple bundles.");
  }
  return bundleIds[0] || "bundle";
}

function checkV03Migration(source, options) {
  const config = options || {};
  const allDocuments = documentsFrom(source);
  const bundle = resolveBundle(allDocuments, config);
  const documents = allDocuments.filter((doc) => !doc.bundle || String(doc.bundle) === bundle);
  const index = sourceIndex(source);
  const rootIndex = documents.find((doc) => normalizePath(doc.path) === "index.md") || null;
  const rootFrontmatter = (rootIndex && rootIndex.frontmatter) || {};
  const version = classifyOkfVersion(rootFrontmatter);
  const declaredVersion = version.declared
    ? String(version.value === null || version.value === undefined ? "" : version.value)
    : null;
  const blockers = [];

  if (version.declared && !version.supported) {
    blockers.push(issue(
      "unsupported_okf_version",
      `Declared okf_version ${declaredVersion || "<empty>"} is unsupported. Only the quoted string okf_version: "0.3" is accepted; an undeclared bundle is eligible for a review-only admission proposal, and no cross-version compatibility is provided.`,
      {
        bundle,
        path: rootIndex && rootIndex.path ? normalizePath(rootIndex.path) : "index.md",
        declaredVersion,
        targetVersion: V03_VERSION,
      },
    ));
  }

  documents.filter((doc) => !doc.reserved).forEach((doc) => {
    const summary = documentSummary(doc);
    (doc.conformanceDiagnostics || []).filter((entry) => entry.severity === "error").forEach((entry) => {
      blockers.push(issue(
        entry.code || "conformance_error",
        entry.message || "Conformance error blocks OKF v0.3 admission.",
        Object.assign({ bundle }, summary),
      ));
    });
    (doc.v03Diagnostics || []).filter((entry) => entry.severity === "error").forEach((entry) => {
      blockers.push(issue(
        entry.code || "invalid_v03_metadata",
        entry.message || "Invalid OKF v0.3 metadata blocks admission.",
        Object.assign({ bundle }, summary),
      ));
    });
  });

  documents.filter((doc) => doc.reserved).forEach((doc) => {
    (doc.conformanceDiagnostics || []).filter((entry) => (
      entry.severity === "error" && entry.code !== "unsupported_okf_version"
    )).forEach((entry) => {
      blockers.push(issue(
        entry.code || "conformance_error",
        entry.message || "Reserved resource conformance error blocks OKF v0.3 admission.",
        {
          bundle,
          path: normalizePath(doc.path),
          uri: documentIdentity(doc),
        },
      ));
    });
  });

  const indexErrors = Array.isArray(index.errors) ? index.errors : [];
  indexErrors.filter((entry) => (
    entry.code !== "unsupported_okf_version"
    && (!entry.bundle || String(entry.bundle) === bundle)
  )).forEach((entry) => {
    blockers.push(issue(
      entry.code || "index_error",
      entry.message || "Index error blocks OKF v0.3 admission.",
      Object.assign({ bundle }, entry),
    ));
  });
  (Array.isArray(index.diagnostics) ? index.diagnostics : []).filter((entry) => (
    (!entry.bundle || String(entry.bundle) === bundle)
    && entry.code !== "unsupported_okf_version"
    && (entry.invalidatesProject || entry.severity === "error")
  )).forEach((entry) => {
    blockers.push(issue(
      entry.code || "project_validation_error",
      entry.message || "Project validation error blocks OKF v0.3 admission.",
      Object.assign({ bundle }, entry),
    ));
  });
  (Array.isArray(index.warnings) ? index.warnings : []).filter((entry) => (
    (!entry.bundle || String(entry.bundle) === bundle)
    && String(entry.code || "").startsWith("asset_")
  )).forEach((entry) => {
    blockers.push(issue(
      entry.code,
      entry.message || "Referenced asset error blocks OKF v0.3 admission.",
      Object.assign({ bundle }, entry),
    ));
  });
  (Array.isArray(config.blockers) ? config.blockers : []).forEach((entry) => {
    blockers.push(typeof entry === "string"
      ? issue("provided_blocker", entry, { bundle })
      : issue(
        entry.code || "provided_blocker",
        entry.message || "Provided admission blocker.",
        Object.assign({ bundle }, entry),
      ));
  });

  const collisions = discoverCollisions(documents, config);
  collisions.forEach((collision) => {
    blockers.push(issue(
      `${collision.kind}_collision`,
      `OKF v0.3 admission is blocked by ${collision.kind.replace(/_/g, "/")} collision: ${collision.value || "<unknown>"}`,
      { bundle, value: collision.value, documents: collision.documents, origin: collision.origin },
    ));
  });

  const rootIndexPresent = Boolean(rootIndex);
  if (!rootIndexPresent) {
    blockers.push(issue(
      "missing_root_index",
      "A bundle-root index.md is required before declaring OKF v0.3.",
      { bundle, path: "index.md" },
    ));
  }

  const uniqueBlockers = uniqueIssues(blockers);
  const supportedVersion = !version.declared || version.supported;
  let classification;
  if (uniqueBlockers.length) {
    classification = "blocked";
  } else if (version.supported) {
    classification = "v0.3";
  } else {
    classification = "undeclared";
  }

  return {
    bundle,
    targetVersion: V03_VERSION,
    declaredVersion,
    classification,
    supportedVersion,
    rootIndexPresent,
    collisions,
    referencedAssets: collectReferencedAssets(documents),
    blockers: uniqueBlockers,
    readiness: {
      alreadyDeclared: version.supported && uniqueBlockers.length === 0,
      rootIndexPresent,
      versionDeclaration: !version.declared && rootIndexPresent && uniqueBlockers.length === 0,
    },
    readOnly: true,
    writesPerformed: false,
  };
}

function buildV03MigrationPlan(source, options) {
  const report = checkV03Migration(source, options);
  let versionDeclaration = null;
  if (report.readiness.versionDeclaration) {
    versionDeclaration = {
      kind: "bundle_version_declaration",
      sequence: 1,
      operation: "propose_reserved_index_update",
      target: { bundle: report.bundle, path: "index.md" },
      frontmatter: { okf_version: V03_VERSION },
      prerequisites: [],
      requiresExplicitApproval: true,
    };
  }
  const steps = versionDeclaration ? [versionDeclaration] : [];
  return {
    targetVersion: V03_VERSION,
    classification: report.classification,
    supportedVersion: report.supportedVersion,
    noChange: report.readiness.alreadyDeclared,
    ready: Boolean(versionDeclaration),
    report,
    versionDeclaration,
    steps,
    proposals: steps.slice(),
    writesPerformed: false,
    proposalsCreated: false,
    proposalsAccepted: false,
  };
}

module.exports = {
  V03_VERSION,
  buildV03MigrationPlan,
  checkV03Migration,
};
