---
name: okf-v03-migration
description: Use this skill when checking whether an undeclared OKF bundle is ready for an explicit v0.3 version declaration, diagnosing migration blockers, or requesting a single review-only root index.md declaration proposal for human approval.
---

# Prepare an explicit OKF v0.3 version declaration

This skill checks an undeclared bundle and, when eligible, requests one review-only proposal to add the version declaration to the bundle root `index.md`. It does not convert legacy metadata, rewrite concepts, or accept proposals. The checker is read-only; proposal creation writes a migration manifest and proposal to the proposal store, and only explicit acceptance modifies the Bundle. See [references/version-declaration.md](references/version-declaration.md) for the detailed rules and response fields.

## Version Rule

The only accepted declaration is the quoted YAML string `"0.3"`:

```yaml
okf_version: "0.3"
```

An unquoted YAML numeric 0.3 is parsed as a number and explicitly rejected with `unsupported_okf_version`. Arrays, null, booleans, empty strings, and every other scalar are rejected as well. A bundle declared `"0.1"`, `"0.2"`, or any other version is unsupported; this skill does not convert across versions.

Only the bundle-root `index.md` may declare `okf_version`. Nested `index.md` files and all `log.md` files must not carry frontmatter.

## Check And Classify

Call `check_v03_migration` before proposing anything. It is read-only (`readOnly: true`, `writesPerformed: false`), creates no proposals, and writes no files. Read the nested `readiness` fields instead of top-level flags:

- `readiness.alreadyDeclared`
- `readiness.versionDeclaration`
- `readiness.rootIndexPresent`

Use the returned classification:

- `v0.3`: the bundle is already declared and valid (`readiness.alreadyDeclared: true`, `readiness.versionDeclaration: false`); this is a legal no-op and must not create a proposal.
- `blocked`: stop, report every blocker, and do not propose or work around it.
- `undeclared`: proceed only when the report has no blockers and `readiness.versionDeclaration: true` (which also requires `readiness.rootIndexPresent: true`).

Blockers include unsupported version declarations; error-severity conformance or v0.3 diagnostics on non-reserved documents and concepts; reserved-document conformance errors other than an unsupported version; root index errors; project diagnostics that are errors or invalidate the project; any `asset_*` warning; externally supplied blockers; case-normalized ID, alias, or alias/ID collisions; and a missing root `index.md`.

## Propose Only The Version Declaration

The proposal and acceptance tools require an authoring-enabled MCP server started with `--authoring`; otherwise those tools are unavailable.

For an eligible `undeclared` bundle (`readiness.versionDeclaration: true`), call `okf_propose_v03_migration`. On success it returns `{ created: true, manifest, proposals }` and persists one migration manifest and one proposal in the proposal store. This admission step writes proposal-store files, but it does not modify any Bundle file.

The plan fields are nested at `manifest.plan.versionDeclaration`, not on the proposal:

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

The actual `proposals[0]` record is a `migration_index` proposal and has no `kind` field. Confirm its key fields:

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

The stored record also carries normal proposal metadata, the candidate Markdown, and validation fields. Retain `proposals[0].id` for review and acceptance. If `created` is false, do not request acceptance: `noChange: true` is a legal no-op; otherwise report the blockers from `plan.report.blockers`.

The proposal must preserve the existing root `title`, `description`, `license`, extension fields, and complete Markdown body. It must not create concept proposals, rewrite or convert concepts, alter IDs or aliases, or modify Bundle files. Only accepting the proposal modifies the Bundle.

Legacy `timestamp` and `Citations` fields are not converted, produce no proposal or blocker, and do not establish v0.3 verification or trust.

## Human Acceptance And Revalidation

Show the proposed diff for human review. A person must explicitly accept the proposal by calling `okf_accept_proposal` with `proposals[0].id` on an authoring-enabled MCP server (`--authoring`). The migration tools never accept proposals on their own.

Acceptance revalidates the `migration_index` proposal and checks the current root `index.md` revision. Only a successful explicit acceptance writes the Bundle's root `index.md`; a conflict or validation failure does not modify the Bundle.

After acceptance, run full bundle validation again. Report OKF v0.3 conformance only when that validation succeeds. Report the bundle, classification, blockers or no-op status, proposal ID, acceptance state, and final validation result.
