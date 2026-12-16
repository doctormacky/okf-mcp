---
id: okf://okf-mcp/workflows/v03-migration
type: OKF Workflow
title: OKF v0.3 Migration
description: Propose a version declaration for a validated, undeclared bundle.
tags: [okf, migration, proposals, validation]
relations:
  - type: depends_on
    target: okf://okf-mcp/runtime/file-concept-store
  - type: checked_by
    target: okf://okf-mcp/policies/authoring-safety
  - type: configured_by
    target: repo://src/migration.js
  - type: checked_by
    target: repo://test/migration.test.js
---

# OKF v0.3 Migration

Run `okf --root <bundle> migrate check` or call `check_v03_migration`. Only an undeclared bundle with an existing root index and no blockers can enter the workflow. A valid declaration of `okf_version: "0.3"` needs no change. Older versions and non-string declarations are unsupported. Resolve validation errors, identity collisions and referenced asset problems before proceeding.

Use `okf --root <bundle> migrate preview` for a read-only plan. With local `--authoring`, `okf_propose_v03_migration` saves a manifest and one `migration_index` proposal. Inspect the candidate: only the root version is added, preserving metadata, extensions and body. No concept, citation or timestamp is converted.

After explicit human review, pass the proposal ID to `okf_accept_proposal`. Revalidate using `okf --root <bundle> --strict-links validate` and confirm that the next check needs no change.
