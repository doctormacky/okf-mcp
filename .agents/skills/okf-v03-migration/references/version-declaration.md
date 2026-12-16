# OKF v0.3 version declaration rules

## Accepted declaration

Only a YAML string equal to `"0.3"` is accepted in the bundle-root `index.md` frontmatter:

```yaml
okf_version: "0.3"
```

An unquoted YAML numeric 0.3 is parsed as a number and rejected with `unsupported_okf_version`. Arrays, null, booleans, empty strings, and all other values are rejected as well. Declared `"0.1"`, `"0.2"`, and other version strings are unsupported. This flow is not a cross-version converter.

Version declaration belongs only to the bundle-root `index.md`. Nested `index.md` files and every `log.md` must not have frontmatter.

## Classification and readiness

`check_v03_migration` is read-only (`readOnly: true`, `writesPerformed: false`); it creates no proposals and writes no files. Read its nested `readiness` fields, not top-level flags:

- `readiness.alreadyDeclared`
- `readiness.versionDeclaration`
- `readiness.rootIndexPresent`

The returned `classification` has three outcomes:

- `v0.3`: an exact supported declaration with no blockers. `readiness.alreadyDeclared: true` and `readiness.versionDeclaration: false`. This is a legal no-op, and no proposal is created.
- `blocked`: one or more blockers exist. Report them and stop. Do not propose even when a version is already declared.
- `undeclared`: no version is declared and no blockers exist. `readiness.alreadyDeclared: false`, `readiness.versionDeclaration: true`, and `readiness.rootIndexPresent: true`; the bundle is eligible for one review-only declaration proposal.

## Blockers

The checker blocks admission for any of the following:

- an unsupported version declaration, including `"0.1"`, `"0.2"`, other strings, and unquoted YAML numeric values;
- an error-severity conformance diagnostic on a non-reserved document or concept;
- an error-severity v0.3 diagnostic on a non-reserved document or concept;
- a reserved-document conformance error other than an unsupported version;
- any root index `errors` entry;
- a project diagnostic that is an error or sets `invalidatesProject`;
- any `asset_*` warning;
- any blocker supplied by the caller;
- a case-normalized ID, alias, or alias/ID collision;
- a missing root `index.md`.

## Authoring capability and response contract

The proposal and acceptance tools require an MCP server started with `--authoring`; otherwise they are unavailable. `check_v03_migration` does not require this flag.

For an eligible `undeclared` bundle (`readiness.versionDeclaration: true`), `okf_propose_v03_migration` writes one migration manifest and one proposal to the proposal store. It does not modify Bundle files. On success it returns:

```text
{ created: true, manifest, proposals }
```

The plan contract is nested at `manifest.plan.versionDeclaration`, not on the proposal:

```json
{
  "kind": "bundle_version_declaration",
  "sequence": 1,
  "operation": "propose_reserved_index_update",
  "target": { "bundle": "<bundle-id>", "path": "index.md" },
  "frontmatter": { "okf_version": "0.3" },
  "prerequisites": [],
  "requiresExplicitApproval": true
}
```

The actual `proposals[0]` record is a `migration_index` proposal. It has no `kind` field; do not look for `kind`, `sequence`, `operation`, or `requiresExplicitApproval` on `proposals[0]`. Its key fields are:

```json
{
  "op": "migration_index",
  "bundle": "<bundle-id>",
  "path": "index.md",
  "id": "<proposal-id>",
  "frontmatter": { "okf_version": "0.3" },
  "prerequisites": []
}
```

The stored record also carries normal proposal metadata, the candidate Markdown, and validation fields. When creation is not performed, the tool returns `created: false` with `plan` (and `noChange: true` for a legal no-op); do not submit that result for acceptance.

The proposal must preserve the existing root `title`, `description`, `license`, extension fields, and complete Markdown body. It creates no concept proposals, does not rewrite or convert concepts, does not alter IDs or aliases, and does not modify Bundle files. Only explicit acceptance modifies the Bundle.

Legacy `timestamp` and `Citations` fields are not converted, produce no proposal or blocker, and do not establish v0.3 verification or trust.

## Human acceptance and revalidation

A person must inspect the proposed diff and explicitly accept the proposal by calling `okf_accept_proposal` with `proposals[0].id` on an authoring-enabled server (`--authoring`). The migration tools themselves never accept proposals.

When accepting a `migration_index` proposal, the store checks prerequisites, the current root `index.md` revision, and reserved-index migration validation. Only successful explicit acceptance writes the Bundle file, replacing the root `index.md`; a conflict or validation failure does not modify the Bundle.

After acceptance, rerun full Bundle validation (conformance and project validation for the bundle). Report OKF v0.3 conformance only when that validation passes. If acceptance fails or is not performed, report that state and do not claim v0.3 conformance.
