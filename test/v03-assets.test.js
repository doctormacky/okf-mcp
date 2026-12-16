"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { collectAssetReferences } = require("../src/assets");
const { getGraph } = require("../src/graph");
const { buildIndex, validateIndex } = require("../src/indexer");
const { REMOTE_INVENTORY_PATHS, fetchGitHubBundle } = require("../src/remote");

function tempRoot(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix || "okf-v03-assets-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, relativePath, content) {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content);
  return absolutePath;
}

function withFrontmatter(lines, body) {
  return ["---", ...lines, "---", "", body, ""].join("\n");
}

function concept(lines, body) {
  return withFrontmatter(["type: Concept", ...lines], body);
}

function gitBlobSha(content) {
  const header = Buffer.from(`blob ${content.length}\0`, "utf8");
  return crypto.createHash("sha1").update(header).update(content).digest("hex");
}

function remoteBundleMock(fileSpecs, options) {
  const config = Object.assign({
    owner: "acme",
    repo: "catalog",
    root: "okf/bundle",
    rawBase: "https://raw.example/",
  }, options || {});
  const contentByPath = new Map();
  const metadataByPath = new Map();
  const explicitDirectories = new Set();
  const directories = new Set([config.root]);

  function addAncestorDirectories(relativePath) {
    let directory = path.posix.dirname(`${config.root}/${relativePath}`);
    while (directory && directory.length >= config.root.length) {
      directories.add(directory);
      if (directory === config.root) {
        break;
      }
      directory = path.posix.dirname(directory);
    }
  }

  fileSpecs.forEach((spec) => {
    const fullPath = `${config.root}/${spec.path}`;
    if (spec.directory === true) {
      explicitDirectories.add(fullPath);
      addAncestorDirectories(spec.path);
      return;
    }
    const content = Buffer.isBuffer(spec.content) ? spec.content : Buffer.from(String(spec.content || ""), "utf8");
    contentByPath.set(fullPath, content);
    metadataByPath.set(fullPath, spec);
    addAncestorDirectories(spec.path);
  });

  const rawFetches = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.startsWith(`https://api.github.com/repos/${config.owner}/${config.repo}/commits/`)) {
      return { ok: true, json: async () => ({ sha: "a".repeat(40) }) };
    }
    if (target.startsWith(`https://api.github.com/repos/${config.owner}/${config.repo}/contents/`)) {
      const parsed = new URL(target);
      const apiPath = decodeURIComponent(parsed.pathname.split("/contents/")[1] || "");
      const entries = [];

      directories.forEach((directory) => {
        if (directory === config.root || path.posix.dirname(directory) !== apiPath) {
          return;
        }
        entries.push({
          type: "dir",
          name: path.posix.basename(directory),
          path: directory,
        });
      });

      contentByPath.forEach((content, fullPath) => {
        if (path.posix.dirname(fullPath) !== apiPath) {
          return;
        }
        const spec = metadataByPath.get(fullPath) || {};
        const entry = {
          type: spec.type === "symlink" ? "symlink" : "file",
          name: path.posix.basename(fullPath),
          path: fullPath,
          size: content.length,
          sha: gitBlobSha(content),
          download_url: `${config.rawBase}${fullPath}`,
        };
        if (spec.mode !== undefined) {
          entry.mode = spec.mode;
        }
        entries.push(entry);
      });

      return { ok: true, json: async () => entries };
    }
    if (target.startsWith(config.rawBase)) {
      const fullPath = target.slice(config.rawBase.length);
      rawFetches.push(fullPath);
      const content = contentByPath.get(fullPath);
      return {
        ok: content !== undefined,
        status: content === undefined ? 404 : 200,
        statusText: content === undefined ? "Not Found" : "OK",
        arrayBuffer: async () => (content || Buffer.alloc(0)),
      };
    }
    return { ok: false, status: 404, statusText: "Not Found" };
  };

  return { fetch: fetchImpl, rawFetches };
}

function linkEdge(index, source, href) {
  return index.edges.find((edge) => (
    edge.kind === "markdown_link" && edge.source === source && edge.href === href
  ));
}

test("bundle-root index accepts extension keys and still validates known metadata", (t) => {
  const root = tempRoot(t);
  write(root, "index.md", withFrontmatter([
    "okf_version: \"0.3\"",
    "title: Retail",
    "description: Retail bundle metadata.",
    "license: CC-BY-4.0",
    "x-owner: data-team",
    "x-runtime:",
    "  mode: shadow",
  ], "# Retail\n\n- [Store](store.md)"));
  write(root, "store.md", concept([], "# Store"));

  const index = buildIndex([{ id: "retail", root }], { strictLinks: true });
  const validation = validateIndex(index);

  assert.equal(index.errors.length, 0);
  assert.equal(index.bundles[0].versionStatus, "understood");
  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, true);
  assert.deepEqual(validation.diagnostics, []);

  const invalidRoot = tempRoot(t);
  write(invalidRoot, "index.md", withFrontmatter([
    "okf_version: \"0.2\"",
    "title:",
    "  nested: not-a-scalar",
    "x-owner: data-team",
  ], "# Invalid\n\n- [Store](store.md)"));
  write(invalidRoot, "store.md", concept([], "# Store"));

  const invalidIndex = buildIndex([{ id: "invalid", root: invalidRoot }]);
  const invalidValidation = validateIndex(invalidIndex);
  const invalidCodes = new Set(invalidValidation.diagnostics.map((entry) => entry.code));

  assert.equal(invalidValidation.conformant, false);
  assert.equal(invalidCodes.has("reserved_index_invalid_metadata"), true);
  assert.equal(invalidCodes.has("unsupported_okf_version"), true);

  const nestedRoot = tempRoot(t);
  write(nestedRoot, "section/index.md", withFrontmatter([
    "title: Nested index",
  ], "# Section\n\n- [Child](child.md)"));
  write(nestedRoot, "section/child.md", concept([], "# Child"));

  const nestedIndex = buildIndex([{ id: "nested", root: nestedRoot }]);
  assert.equal(
    validateIndex(nestedIndex).diagnostics.some((entry) => entry.code === "reserved_index_frontmatter_not_allowed"),
    true,
  );
});

test("collectAssetReferences ignores non-concept Markdown while preserving kindless objects", () => {
  const frontmatter = {
    resource: "references/data.txt",
    sources: [{ resource: "references/source.txt" }],
    computation: "references/compute.sql",
  };
  const base = {
    bundle: "demo",
    path: "notes.md",
    uri: "okf://demo/notes.md",
    frontmatter,
  };

  assert.deepEqual(collectAssetReferences(Object.assign({ kind: "document" }, base)), []);
  assert.deepEqual(collectAssetReferences(Object.assign({ kind: "reserved" }, base)), []);
  assert.deepEqual(
    collectAssetReferences(Object.assign({ kind: "document", signals: frontmatter }, base, {
      frontmatter: {},
    })),
    [],
  );

  const kindless = collectAssetReferences(Object.assign({}, base, {
    frontmatter: { resource: "references/data.txt" },
  }));
  assert.deepEqual(kindless.map((entry) => entry.value), ["references/data.txt"]);
});

test("local asset links resolve relative and from the bundle root under strict validation", (t) => {
  const root = tempRoot(t);
  write(root, "references/purchase-policy.txt", "Purchase policy\n");
  write(root, "references/schema.json", "{\"type\":\"object\"}\n");
  write(root, "references/review.json", "{\"approved\":true}\n");
  write(root, "references/index.md", [
    "# References",
    "",
    "- [Purchase policy](purchase-policy.txt)",
    "- [Schema](/references/schema.json)",
    "",
  ].join("\n"));
  write(root, "concepts/reader.md", concept([], [
    "# Reader",
    "",
    "See the [review](../references/review.json) and [root policy](/references/purchase-policy.txt).",
  ].join("\n")));

  const index = buildIndex([{ id: "demo", root }], { strictLinks: true });
  const validation = validateIndex(index);

  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, true);
  assert.equal(index.warnings.some((entry) => entry.code === "broken_link"), false);
  assert.equal(index.concepts.some((doc) => doc.path === "concepts/reader.md"), true);
  assert.equal(index.concepts.some((doc) => doc.path.startsWith("references/")), false);

  const referenceIndex = "okf://demo/references/index.md";
  const reader = "okf://demo/concepts/reader";
  assert.deepEqual(linkEdge(index, referenceIndex, "purchase-policy.txt"), {
    source: referenceIndex,
    target: "okf-asset://demo/references/purchase-policy.txt",
    kind: "markdown_link",
    text: "Purchase policy",
    href: "purchase-policy.txt",
    broken: false,
  });
  assert.equal(linkEdge(index, referenceIndex, "/references/schema.json").target, "okf-asset://demo/references/schema.json");
  assert.equal(linkEdge(index, reader, "../references/review.json").target, "okf-asset://demo/references/review.json");
  assert.equal(linkEdge(index, reader, "/references/purchase-policy.txt").target, "okf-asset://demo/references/purchase-policy.txt");
  assert.equal(index.byUri.has("okf-asset://demo/references/purchase-policy.txt"), false);
  assert.equal(index.byAssetUri.size, 0);
  assert.equal(index.byAssetKey.size, 0);
  assert.equal(index.assets.length, 0);
});

test("missing assets remain broken and outside-root links are never read as bundle targets", (t) => {
  const container = tempRoot(t);
  const root = path.join(container, "bundle");
  fs.mkdirSync(root, { recursive: true });
  write(container, "outside.txt", "must stay outside\n");
  write(root, "concept.md", concept([], [
    "# Concept",
    "",
    "[Missing relative](references/missing.txt)",
    "",
    "[Missing root](/references/missing.json)",
    "",
    "[Outside](../outside.txt)",
    "",
    "[Outside root](/../outside.txt)",
  ].join("\n")));

  const index = buildIndex([{ id: "demo", root }], { strictLinks: true });
  const validation = validateIndex(index);
  const broken = index.warnings.filter((entry) => entry.code === "broken_link");
  const outside = index.warnings.filter((entry) => entry.code === "link_outside_root");

  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, false);
  assert.deepEqual(
    broken.map((entry) => entry.target).sort(),
    ["references/missing.json", "references/missing.txt"],
  );
  assert.deepEqual(
    outside.map((entry) => entry.href).sort(),
    ["../outside.txt", "/../outside.txt"],
  );
  assert.equal(index.edges.some((edge) => edge.href === "../outside.txt"), false);
  assert.equal(index.edges.some((edge) => edge.href === "/../outside.txt"), false);
  assert.equal(index.edges.some((edge) => edge.target && edge.target.includes("outside.txt")), false);
});

test("hidden paths, excluded paths, and symlinks remain unavailable to link resolution", (t) => {
  const container = tempRoot(t);
  const root = path.join(container, "bundle");
  write(root, ".secret.txt", "hidden file\n");
  write(root, ".hidden/secret.md", concept([], "# Hidden"));
  write(root, "excluded/secret.txt", "excluded\n");
  write(root, "real-target.txt", "visible\n");
  write(root, "real-dir/inside.txt", "visible dir\n");
  fs.symlinkSync("real-target.txt", path.join(root, "linked.txt"), "file");
  fs.symlinkSync("real-dir", path.join(root, "linked-dir"), "dir");
  write(root, "concept.md", concept([], [
    "# Concept",
    "",
    "[Hidden file](.secret.txt)",
    "",
    "[Hidden directory](.hidden/secret.md)",
    "",
    "[Hidden index](.hidden/)",
    "",
    "[Excluded](excluded/secret.txt)",
    "",
    "[Symlink file](linked.txt)",
    "",
    "[Symlink path](linked-dir/inside.txt)",
    "",
    "[Symlink directory](linked-dir/)",
    "",
    "[Real file](real-target.txt)",
    "",
    "[Real directory](real-dir/)",
  ].join("\n")));

  const index = buildIndex([{
    id: "demo",
    root,
    exclude: ["excluded/**"],
  }], { strictLinks: true });
  const brokenHrefs = index.warnings
    .filter((entry) => entry.code === "broken_link")
    .map((entry) => entry.href)
    .sort();

  assert.deepEqual(brokenHrefs, [
    ".hidden/",
    ".hidden/secret.md",
    ".secret.txt",
    "excluded/secret.txt",
    "linked-dir/",
    "linked-dir/inside.txt",
    "linked.txt",
  ]);
  assert.equal(index.documents.some((doc) => doc.path === ".hidden/secret.md"), false);
  assert.equal(linkEdge(index, "okf://demo/concept", "real-target.txt").broken, false);
  assert.equal(linkEdge(index, "okf://demo/concept", "real-target.txt").target, "okf-asset://demo/real-target.txt");
  assert.equal(linkEdge(index, "okf://demo/concept", "real-dir/").broken, false);
  assert.equal(index.assets.length, 0);
  assert.equal(validateIndex(index).conformant, true);
  assert.equal(validateIndex(index).validForProject, false);
});

test("non-concept Markdown contributes no source assets, relations, or graph edges", (t) => {
  const root = tempRoot(t);
  write(root, "references/untouched.txt", "not a concept asset reference\n");
  write(root, "references/source.txt", "not a concept source\n");
  write(root, "notes.md", withFrontmatter([
    "title: Notes",
    "resource: references/untouched.txt",
    "sources:",
    "  - resource: references/source.txt",
    "relations:",
    "  - type: impossible",
    "    target: okf://demo/missing",
  ], [
    "# Notes",
    "",
    "This is not a concept. [Reader](concept.md) and [Missing](references/missing.txt).",
  ].join("\n")));
  write(root, "readme.md", "# Readme\n\nLink to [Reader](concept.md).\n");
  write(root, "concept.md", concept([], [
    "# Reader",
    "",
    "See [Notes](notes.md) and [Readme](readme.md).",
  ].join("\n")));

  const index = buildIndex([{ id: "demo", root }], { strictLinks: true });
  const validation = validateIndex(index);
  const graph = getGraph(index, { includeAssets: true });

  assert.equal(index.concepts.length, 1);
  assert.equal(index.concepts[0].path, "concept.md");
  assert.equal(index.byUri.has("okf://demo/notes.md"), false);
  assert.equal(index.byUri.has("okf://demo/readme.md"), false);
  assert.equal(index.byPathUri.get("okf://demo/notes.md").kind, "document");
  assert.equal(index.byPathUri.get("okf://demo/notes.md").valid, false);
  assert.equal(index.assets.length, 0);
  assert.equal(index.byAssetKey.size, 0);
  assert.equal(index.byAssetUri.size, 0);
  assert.equal(index.warnings.some((entry) => (
    (entry.path === "notes.md" || entry.path === "readme.md")
    && ["broken_link", "link_outside_root"].includes(entry.code)
  )), false);
  assert.equal(index.errors.some((entry) => (
    entry.path === "notes.md"
    && ["invalid_relation_type", "broken_relation"].includes(entry.code)
  )), false);
  assert.equal(index.edges.some((edge) => (
    edge.source === "okf://demo/notes.md" || edge.source === "okf://demo/readme.md"
  )), false);
  assert.equal(linkEdge(index, "okf://demo/concept", "notes.md").broken, false);
  assert.equal(linkEdge(index, "okf://demo/concept", "readme.md").broken, false);
  assert.deepEqual(graph.nodes.map((node) => node.id), ["okf://demo/concept"]);
  assert.equal(graph.edges.some((edge) => (
    edge.source === "okf://demo/notes.md"
    || edge.source === "okf://demo/readme.md"
    || edge.target === "okf://demo/notes.md"
    || edge.target === "okf://demo/readme.md"
  )), false);
  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, true);
});

test("directory links resolve to nested indexes when present and stay valid otherwise", (t) => {
  const root = tempRoot(t);
  write(root, "index.md", "# Bundle\n\n- [Reader](concepts/reader.md)\n");
  write(root, "concepts/reader.md", concept([], [
    "# Reader",
    "",
    "[Root](/)",
    "",
    "[With index](../with-index/)",
    "",
    "[With index no slash](../with-index)",
    "",
    "[Empty directory](../empty/)",
  ].join("\n")));
  write(root, "with-index/index.md", "# With Index\n\n- [Reader](../concepts/reader.md)\n");
  fs.mkdirSync(path.join(root, "empty"), { recursive: true });

  const index = buildIndex([{ id: "demo", root }], { strictLinks: true });
  const reader = "okf://demo/concepts/reader";

  assert.equal(index.warnings.some((entry) => entry.code === "broken_link"), false);
  assert.equal(linkEdge(index, reader, "/").target, "okf://demo/index.md");
  assert.equal(linkEdge(index, reader, "../with-index/").target, "okf://demo/with-index/index.md");
  assert.equal(linkEdge(index, reader, "../with-index").target, "okf://demo/with-index/index.md");
  assert.equal(linkEdge(index, reader, "../empty/").target, "okf://demo/empty");
  assert.equal(linkEdge(index, reader, "../empty/").broken, false);
  assert.equal(index.byUri.has("okf://demo/empty"), false);
  assert.equal(index.byPathUri.has("okf://demo/empty"), false);
  assert.equal(validateIndex(index).validForProject, true);
});

test("remote inventory validates asset and directory links without downloading inert files", async () => {
  const mock = remoteBundleMock([
    {
      path: "index.md",
      content: withFrontmatter([
        "okf_version: \"0.3\"",
        "x-owner: data-team",
      ], [
        "# Remote",
        "",
        "- [Reader](concepts/reader.md)",
        "- [Policy](references/policy.txt)",
        "- [Schema](/references/schema.json)",
        "- [References](/references/)",
      ].join("\n")),
    },
    {
      path: "concepts/reader.md",
      content: concept([], [
        "# Reader",
        "",
        "[Policy](../references/policy.txt)",
        "",
        "[Schema](/references/schema.json)",
        "",
        "[Guides](../guides/)",
        "",
        "[References](../references/)",
      ].join("\n")),
    },
    {
      path: "guides/index.md",
      content: "# Guides\n\n- [Reader](../concepts/reader.md)\n",
    },
    {
      path: "notes.md",
      content: withFrontmatter([
        "title: Notes",
        "resource: artifacts/unused.bin",
        "sources:",
        "  - resource: references/source.txt",
      ], "# Notes\n\n[Reader](concepts/reader.md)"),
    },
    { path: "references/policy.txt", content: "policy\n" },
    { path: "references/schema.json", content: "{}\n" },
    { path: "references/nested/note.txt", content: "nested\n" },
    { path: "references/source.txt", content: "source\n" },
    { path: "artifacts/unused.bin", content: Buffer.from([0, 1, 2, 3]) },
  ]);
  const bundle = await fetchGitHubBundle({
    id: "remote",
    url: "https://github.com/acme/catalog/tree/main/okf/bundle",
  }, { fetch: mock.fetch });

  assert.equal(bundle.documents.length, 4);
  assert.equal(bundle.assets.length, 0);
  assert.equal(bundle.remoteSource.unresolvedReferences.length, 0);
  assert.equal(mock.rawFetches.every((filePath) => filePath.toLowerCase().endsWith(".md")), true);
  assert.equal(mock.rawFetches.includes("okf/bundle/references/policy.txt"), false);
  assert.equal(mock.rawFetches.includes("okf/bundle/references/schema.json"), false);
  assert.equal(mock.rawFetches.includes("okf/bundle/artifacts/unused.bin"), false);

  const inventory = bundle[REMOTE_INVENTORY_PATHS];
  assert.equal(Object.getOwnPropertyDescriptor(bundle, REMOTE_INVENTORY_PATHS).enumerable, false);
  assert.equal(inventory.files.has("references/policy.txt"), true);
  assert.equal(inventory.files.has("references/schema.json"), true);
  assert.equal(inventory.directories.has(""), true);
  assert.equal(inventory.directories.has("references"), true);
  assert.equal(inventory.directories.has("guides"), true);

  const index = buildIndex([bundle], { strictLinks: true });
  const validation = validateIndex(index);
  const rootIndex = "okf://remote/index.md";
  const reader = "okf://remote/concepts/reader";

  assert.equal(index.bundles[0][REMOTE_INVENTORY_PATHS], inventory);
  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, true);
  assert.equal(index.warnings.some((entry) => entry.code === "broken_link"), false);
  assert.equal(linkEdge(index, rootIndex, "references/policy.txt").target, "okf-asset://remote/references/policy.txt");
  assert.equal(linkEdge(index, rootIndex, "/references/schema.json").target, "okf-asset://remote/references/schema.json");
  assert.equal(linkEdge(index, rootIndex, "/references/").target, "okf://remote/references");
  assert.equal(linkEdge(index, reader, "../references/policy.txt").target, "okf-asset://remote/references/policy.txt");
  assert.equal(linkEdge(index, reader, "../guides/").target, "okf://remote/guides/index.md");
  assert.equal(linkEdge(index, reader, "../references/").target, "okf://remote/references");
  assert.equal(index.assets.length, 0);
  assert.equal(index.byAssetUri.size, 0);
  assert.equal(index.byUri.has("okf://remote/notes.md"), false);
  assert.equal(index.byPathUri.get("okf://remote/notes.md").kind, "document");
});

test("remote inventory keeps missing, hidden, symlink, and excluded targets broken", async () => {
  const mock = remoteBundleMock([
    { path: "index.md", content: "# Remote\n\n- [Reader](concepts/reader.md)\n" },
    {
      path: "concepts/reader.md",
      content: concept([], [
        "# Reader",
        "",
        "[Policy](../references/policy.txt)",
        "",
        "[Missing](../references/missing.txt)",
        "",
        "[Hidden directory](../.hidden/secret.txt)",
        "",
        "[Hidden file](../.secret.txt)",
        "",
        "[Symlink file](../linked.txt)",
        "",
        "[Symlink mode](../mode-link.txt)",
        "",
        "[Symlink directory](../linked-dir/)",
        "",
        "[Excluded](../excluded/secret.txt)",
      ].join("\n")),
    },
    { path: "references/policy.txt", content: "policy\n" },
    { path: ".hidden/secret.txt", content: "hidden\n" },
    { path: ".secret.txt", content: "hidden root\n" },
    { path: "linked.txt", type: "symlink", content: "real.txt" },
    { path: "mode-link.txt", content: "real.txt", mode: "120000" },
    { path: "linked-dir", type: "symlink", content: "" },
    { path: "excluded/secret.txt", content: "excluded\n" },
  ]);
  const bundle = await fetchGitHubBundle({
    id: "remote",
    url: "https://github.com/acme/catalog/tree/main/okf/bundle",
    exclude: ["excluded/**"],
  }, { fetch: mock.fetch });
  const inventory = bundle[REMOTE_INVENTORY_PATHS];

  assert.equal(inventory.files.has("references/policy.txt"), true);
  assert.equal(inventory.files.has(".hidden/secret.txt"), false);
  assert.equal(inventory.files.has(".secret.txt"), false);
  assert.equal(inventory.files.has("linked.txt"), false);
  assert.equal(inventory.files.has("mode-link.txt"), false);
  assert.equal(inventory.files.has("linked-dir"), false);
  assert.equal(inventory.directories.has(".hidden"), false);
  assert.equal(mock.rawFetches.every((filePath) => filePath.toLowerCase().endsWith(".md")), true);

  const index = buildIndex([bundle], { strictLinks: true });
  const validation = validateIndex(index);
  const reader = "okf://remote/concepts/reader";
  const brokenHrefs = index.warnings
    .filter((entry) => entry.code === "broken_link")
    .map((entry) => entry.href)
    .sort();

  assert.deepEqual(brokenHrefs, [
    "../.hidden/secret.txt",
    "../.secret.txt",
    "../excluded/secret.txt",
    "../linked-dir/",
    "../linked.txt",
    "../mode-link.txt",
    "../references/missing.txt",
  ]);
  assert.equal(linkEdge(index, reader, "../references/policy.txt").broken, false);
  assert.equal(linkEdge(index, reader, "../references/policy.txt").target, "okf-asset://remote/references/policy.txt");
  assert.equal(linkEdge(index, reader, "../linked.txt").broken, true);
  assert.equal(linkEdge(index, reader, "../linked-dir/").broken, true);
  assert.equal(validation.conformant, true);
  assert.equal(validation.validForProject, false);
});
