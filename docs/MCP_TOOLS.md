# MCP Tools Reference

[English](MCP_TOOLS.md) · [简体中文](MCP_TOOLS_ZH.md)

> okf-mcp exposes **identical tool names, schemas, and payloads** on **stdio** and local **Streamable HTTP** (`mcp --http`) when started with the **same flags**. Automated tests (`test/mcp-http-parity.test.js`, `test/hosted-mode.test.js`, `test/root-mode.test.js`) cover transport parity, hosted mode, and profile boundaries.

Tool availability depends on the running profile:

- **29-tool base catalog** — registered on stdio, local HTTP, and hosted.
- **33 tools** — local stdio/HTTP started with `--root` or `--project` automatically adds four authoring helpers.
- **42 tools** — local stdio/HTTP with all optional flags enabled.
- **Hosted** — always the 29-tool base catalog; it does not match the 33-tool local default profile.

Software version `0.9.0` is independent of the OKF format version. Runtime format support is **OKF v0.3 only**. Undeclared Bundles remain usable for basic indexing and validation; only `query_objects` requires the Bundle root `index.md` to declare the exact string `okf_version: "0.3"`.

What differs across profiles is transport, authentication, and which flags are accepted:

| Transport | Command | Auth |
| --- | --- | --- |
| **stdio** | `okf --root <bundle> mcp` | Local process; no HTTP |
| **HTTP (dev)** | `okf --root <bundle> mcp --http` | Unauthenticated; loopback only by default |
| **hosted HTTP** | `okf hosted --root <bundle>` | Bearer `OKF_READ_TOKEN` on `/mcp` |

**Resources:** every profile also exposes Markdown documents through the `okf-documents` resource template (`okf://{+locator}`).

OKF v0.3 object, provenance, action, and migration examples plus the host-integration contract (Chinese): [OKF_V03_MCP_TOOLS_ZH.md](OKF_V03_MCP_TOOLS_ZH.md).

---

## Tool profiles (what gets enabled)

The complete catalog is **29 base tools + 4 local helpers + 9 flag-gated tools = 42 tools**.

| Profile | Start command / flags | Count | Tools beyond the 29-tool base catalog |
| --- | --- | --- | --- |
| **Base catalog (hosted)** | `okf hosted --root <bundle>` | 29 | — |
| **Local default (`--root`)** | `okf --root <bundle> mcp` or add `--http` | 33 | `okf_validate_concept`, `okf_suggest_concept_path`, `okf_list_proposals`, `okf_get_proposal` |
| **Local default (`--project`)** | `okf --project <okf.project.yaml> mcp` or add `--http` | 33 | Same four authoring helpers as `--root` |
| **Proposal authoring** | add `--authoring` to local `--root` or `--project` | 38 | `okf_propose_concept`, `okf_propose_update`, `okf_propose_v03_migration`, `okf_accept_proposal`, `okf_reject_proposal` |
| **Computation proposals** | add `--authoring --allow-computation-authoring` | 39 | `okf_propose_attested_computation` |
| **Live batch writes** | add `--write --actor <actor>` | 35 | `okf_validate_changes`, `okf_apply_changes` |
| **Runtime remote load** | add `--allow-remote-tool` | 34 | `load_remote_bundle` |
| **All optional flags** | local `--root` or `--project` with all flags above | 42 | Union of the nine flag-gated tools |

Counts for flag rows show the total when that flag group is the only addition to the 33-tool local default. `--authoring` and `--allow-computation-authoring` require a local `--root` or `--project` authoring service. `--git-commit` is an optional modifier for `--write --actor <actor>` and does not add a tool.

Hosted **rejects** `--authoring`, `--write`, `--actor`, `--git-commit`, `--allow-remote-tool`, and `--allow-computation-authoring`; it always registers exactly **29 tools** and never adds the four local helpers.

For database Bundle NL2SQL, the base read catalog is usually enough: agents search concepts and read business semantics instead of writing through MCP.

---

## Base tool catalog (29 tools; stdio, local HTTP, and hosted)

These 29 definitions are registered in every profile. Query, data-provenance, and action capabilities remain fail-closed unless the embedding host injects the required services; registering a tool does not create a business connector.

### Discovery & search

| Tool | Purpose |
| --- | --- |
| `list_bundles` | List loaded local and remote Bundles with counts |
| `list_concepts` | List concept summaries; optional text query and filters |
| `search_concepts` | Ranked BM25 search with lifecycle, tag, relation, and frontmatter filters |
| `get_concept` | Read one concept: frontmatter, body, links, signals, assets, git sources |
| `list_types` | Count concepts by `type` |
| `list_tags` | Count concepts by tag |
| `list_relation_types` | Count typed relations in the graph |
| `list_edge_kinds` | Count semantic and extension edge kinds |
| `list_remote_bundles` | Metadata for in-memory remote bundles |

**Locator for `get_concept`:** pass any one of:

- `id` — portable extensionless concept ID
- `uri` — canonical `okf://…` URI
- `bundle` + `path` — bundle id and relative Markdown path

### Graph & provenance

| Tool | Purpose |
| --- | --- |
| `get_graph` | Bounded nodes and edges with optional filters |
| `get_neighbors` | Incoming/outgoing edges for one concept |
| `get_subgraph` | Traverse outward from seed URI(s) |
| `find_paths` | Bounded paths between two concepts |
| `graph_summary` | Bundle, concept, edge, type, tag, and health counts |
| `export_graph` | Export as JSON, Graphviz DOT, or Mermaid |
| `get_provenance` | Trace concept provenance or authorized data-object/computation-result lineage; never fetches external resources |

### Object query & registered actions

| Tool | Purpose |
| --- | --- |
| `query_objects` | Query one declared and policy-authorized OKF object type through an injected repository |
| `list_actions` | List registered actions allowed for one object and the current principal |
| `preview_action` | Validate and record a time-limited preview without executing |
| `execute_action` | Execute a registered action only from an authorized preview and idempotency key |
| `get_action_status` | Read status for an operation owned by the submitting principal |

### Validation & admission

| Tool | Purpose |
| --- | --- |
| `validate_bundle` | OKF conformance for one bundle or the full index; undeclared Bundles may still validate |
| `validate_project` | Conformance, project validity, and structured diagnostics |
| `check_v03_migration` | Read-only check of whether an undeclared Bundle is ready for an exact v0.3 declaration |

### Assets & static computation

| Tool | Purpose |
| --- | --- |
| `read_bundle_asset` | Read an indexed bundle asset with digest verification |
| `read_git_source` | Read pinned `sources[].git` from a mapped checkout |
| `inspect_attested_computation` | Static contract inspection; never executes computation |
| `prepare_attested_computation` | Parameter digest preparation; values are not echoed |
| `check_computation_receipt` | Receipt field-name check only; never attests or persists |

---

## Local helper tools (`--root` or `--project`; 33 total)

Both `--root` and `--project` automatically create the local authoring store and add these four tools to the 29-tool base catalog. Hosted does not have an authoring service and does not register them.

| Tool | Purpose |
| --- | --- |
| `okf_validate_concept` | Validate a candidate concept without writing |
| `okf_suggest_concept_path` | Suggest a safe path from type and title |
| `okf_list_proposals` | List stored proposals for a Bundle |
| `okf_get_proposal` | Read one proposal, including candidate content and validation result |

## Flag-gated tools (local stdio/HTTP only; up to 42 total)

### Proposal authoring (`--authoring`; +5)

Requires a local `--root` or `--project` server.

| Tool | Purpose |
| --- | --- |
| `okf_propose_concept` | Create a reviewable new-concept proposal |
| `okf_propose_update` | Create a reviewable update proposal |
| `okf_propose_v03_migration` | Create a review-only admission proposal for an undeclared ready Bundle |
| `okf_accept_proposal` | Revalidate and accept a reviewed proposal into the Bundle |
| `okf_reject_proposal` | Reject a reviewed proposal |

### Computation proposals (`--authoring --allow-computation-authoring`; +1)

| Tool | Purpose |
| --- | --- |
| `okf_propose_attested_computation` | Create one coordinated, review-only computation proposal |

### Live batch writes (`--write --actor <actor>`; +2)

| Tool | Purpose |
| --- | --- |
| `okf_validate_changes` | Validate 1–100 structured create/update operations |
| `okf_apply_changes` | Apply a validated batch to a local Bundle |

### Runtime remote load (`--allow-remote-tool`; +1)

| Tool | Purpose |
| --- | --- |
| `load_remote_bundle` | Fetch a public GitHub Markdown tree into the in-memory read-only index |

---

## Object query, provenance, and action contracts

The six tool names are fixed. Additional object types, metrics, or actions are selected by ID rather than by adding one MCP tool per object. All six are registered in the 29-tool base catalog, but their business capabilities fail closed until a host injects trusted services and policy.

### `query_objects`

Arguments:

- `typeId` — required declared object type ID.
- `fields` — optional array of 1–50 declared property names. When omitted, policy selects the projection.
- `filters` — optional array of up to 20 structured `{ field, operator, value }` predicates.
- `limit` — integer 1–200, default 50, further limited by policy `maxLimit`.
- `cursor` — optional opaque HMAC-signed cursor returned by a previous page.

```json
{
  "typeId": "retail.Order",
  "fields": ["id", "amountFen"],
  "filters": [
    { "field": "status", "operator": "eq", "value": "paid" }
  ],
  "limit": 1
}
```

Boundaries:

- The type must resolve to exactly one valid, non-reserved object concept containing both `x-cto-ontology` and `x-cto-binding`. `x-cto-ontology` requires `id`, a stable `key`, and declared `properties`. `x-cto-binding` has optional `source` metadata plus `dataset` and `fields`; `dataset` and mapped physical column names must be simple SQL identifiers, every mapped property must be declared, and the stable key must be mapped.
- The object's Bundle must explicitly declare the exact root value `okf_version: "0.3"`; otherwise the call returns `unsupported_bundle_version`. Undeclared Bundles remain eligible for basic indexing and validation, but not object queries. Only an exact quoted string `"0.3"` is understood; numeric `0.3` is not.
- `policy.authorizeQuery({ principal, operation, typeId, object, fields, filters })` must return `allow: true` or `allowed: true` plus authorized `fields`. It may also supply `filterFields` (default: projected fields), `orderFields` (must include the stable key; default: projected fields), `maxLimit` (clamped to 200), and trusted server-generated `rowFilters` (which may use hidden bound fields not exposed for user filtering).
- Supported operators are `eq`, `ne`, `contains`, `in`, `gt`, `gte`, `lt`, `lte`, `isNull`, and `isNotNull`. `in` requires a non-empty array of 1–100 scalar values; `isNull`/`isNotNull` reject a non-null value; other operators require a finite scalar.
- The repository receives a normalized plan containing `dataset`, selected columns, user filters, policy `rowFilters`, stable-key `orderBy`, `limit: limit + 1`, `offset`, and `principal`. Query values must be bound as parameters. Identifier validation and safe quoting remain the repository's responsibility.
- Rows contain only policy-authorized selected fields; `hasMore` comes from the `limit + 1` fetch. The HMAC cursor binds the mapping, principal, projection, filters, row filters, limit, source/dataset, ordering, and type; changing the query scope returns `cursor_mismatch`.
- No production SQL repository is included. `test/sqlite-query-repository.js` is a contract fixture only; the service never falls back to arbitrary SQL or command execution.

### `get_provenance`

The schema uses `anyOf`; the three modes are mutually exclusive:

1. **`{ uri }`** — trace indexed concept/source provenance. Optional `maxDepth` is 0–10 (default 3), `maxNodes` is 1–1000 (default 100), and `includeExternal` records external/opaque leaves without fetching them. The result includes `root`, `requestedUri`, `nodes`, `edges`, `cycles`, `unresolved`, `truncated`, and `externalFetched: false`.
2. **`{ typeId, objectId }`** — trace an authorized data object. Requires `policy.authorizeProvenance` and `provenanceProvider.getObjectProvenance`. Returns `kind: "data_object"`, `principal`, a bounded `chain`, and `truncated`. The shared schema allows `maxNodes` up to 1000, but this runtime caps it at 500.
3. **`{ resultId }`** — trace an authorized computation result. Requires `policy.authorizeProvenance` and `provenanceProvider.getResultProvenance`. It cannot be mixed with `typeId`/`objectId` and returns `kind: "computation_result"`, `principal`, a bounded `chain`, and `truncated` (runtime `maxNodes` cap 500).

```json
{
  "uri": "okf://retail/objects/order",
  "maxDepth": 3,
  "maxNodes": 100,
  "includeExternal": false
}
```

```json
{
  "typeId": "retail.Order",
  "objectId": "O1",
  "maxNodes": 100
}
```

```json
{
  "resultId": "run-001",
  "maxNodes": 100
}
```

### `list_actions`

Arguments: required `typeId` and `objectId`.

```json
{
  "typeId": "retail.Order",
  "objectId": "O1"
}
```

The service reads and identity-checks the object through `objectRepository.get`, requires `policy.authorizeAction`, and omits actions denied by policy or whose adapter lacks either `preview` or `execute`. It may call optional `adapter.check`. The result returns the allowed action contracts, `available` state or reason, and `objectVersion`.

### `preview_action`

Arguments: required `actionId` and `objectId`; optional `inputs` object.

```json
{
  "actionId": "retail.cancelOrder",
  "objectId": "O1",
  "inputs": { "reason": "customer request" }
}
```

The service validates only the action's declared inputs, rejecting unknown or missing fields, wrong types, enum mismatches, numeric minimum/maximum violations, string length bounds, and array item-count bounds. It then verifies object identity, `policy.authorizeAction`, and optional `adapter.check`, and invokes the read-only `adapter.preview`. It **never executes the action**.

The saved preview binds a server UUID `previewId`, `principal`, `objectVersion`, `inputDigest`, impact, `requiredApprovals`, and expiry. If the adapter returns `requiredApprovals`, it must be an array. Default preview TTL is 60 seconds; host configuration is capped at 15 minutes.

### `execute_action`

Arguments: required `previewId` and `idempotencyKey`; the schema sets `additionalProperties: false` and rejects SQL, scripts, URLs, endpoints, or any extra field.

```json
{
  "previewId": "<previewId returned by preview_action>",
  "idempotencyKey": "cancel-O1-001"
}
```

MCP annotations are exactly `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, and `openWorldHint: false`. Annotations are client hints only; the service and business adapter enforce safety.

- `idempotencyKey` must be 1–128 characters matching `^[A-Za-z0-9._:-]+$`.
- The preview must belong to the current principal. Before claiming it, the service revalidates the preview/input digest, expiry, current object version/state, `authorizeAction`, `authorizeActionExecution`, and optional adapter preconditions, then repeats the input/expiry/object fence immediately before the claim. It checks input, expiry, and object state again after the claim before calling the adapter.
- If the preview has non-empty `requiredApprovals`, `authorizeActionExecution` must explicitly return `approved: true` and must not return `allow: false` or `allowed: false`; otherwise the call fails with `action_policy_denied`.
- Idempotency is scoped to `(principal, actionId, idempotencyKey)`, stored as a SHA-256 hash. Reusing the same preview and key replays the same `operationId` with `replayed: true` without calling the adapter again. The same preview with a different key returns `idempotency_conflict` with `reason: "preview_already_consumed"`; a different preview with the same scoped key returns `idempotency_conflict`.
- Operation statuses are `accepted`, `running`, `succeeded`, and `failed`; terminal states are protected. Business adapters still must enforce backend authorization, transactions, and cross-process idempotency.

### `get_action_status`

Arguments: required `operationId`.

```json
{
  "operationId": "<operationId returned by execute_action>"
}
```

Only the submitting principal may read an operation; another principal receives `operation_not_found`. The call also requires `policy.authorizeActionStatus`. For non-terminal operations, an optional `adapter.getStatus` may refresh state, result, or error; terminal operations cannot be overwritten.

---

## Host injection and fail-closed behavior

`createMcpServer(bundleArgs, options)` and `createState(bundleArgs, options)` accept host-injected dependencies:

```text
queryActionService, queryRepository, policy, auditStore,
actionAuditStore, actionStateStore, actionDefinitions, actionAdapters,
objectRepository, provenanceProvider, previewTtlMs, clock,
principal, principalProvider, cursorSecret
```

Key host responsibilities:

- `principalProvider` or a trusted fixed `principal` must derive identity on the server. The default provider reads `context.http.authInfo.subject`; MCP arguments are never used as identity. Without a server-derived principal, stdio/local calls fail with `principal_required`.
- Inject `queryRepository`, `policy`, `objectRepository`, `provenanceProvider`, server-registered `actionDefinitions`, and `actionAdapters` with the required methods (`query`, `authorizeQuery`, `authorizeProvenance`, `authorizeAction`, `authorizeActionExecution`, `authorizeActionStatus`, `get`, `getObjectProvenance`, `getResultProvenance`, `preview`, `execute`, and optional `check`/`getStatus`).
- Inject durable `actionStateStore` (including atomic `claimIdempotency`), `actionAuditStore` (or `auditStore` fallback), and optional `previewTtlMs`, `clock`, and `cursorSecret`. `cursorSecret` should be fixed across restarts when pagination must survive a restart.
- Tool registration does not register connectors. Missing repositories, policy, object repository, provenance provider, action definitions/adapters, state store, or audit store fails closed. Built-in CLI and hosted profiles register no production business connector or executable business write adapter and never fall back to arbitrary SQL or commands.

## SQLite storage and test boundaries

`SQLiteActionStateStore` uses Node `node:sqlite` and accepts either a file path or an existing `DatabaseSync` instance. It uses `BEGIN IMMEDIATE` and `busy_timeout = 5000` to atomically maintain previews, idempotency claims, operations, preview consumption, and audit events. It is an optional, host-injectable component; the CLI does not configure it automatically.

`SQLiteQueryRepository` and the retail order action adapter under `test/` are contract fixtures only. This repository contains no production query repository or built-in executable business adapter. Targeted checks:

```bash
node --test   test/query-actions.test.js   test/mcp-query-actions.test.js   test/sqlite-action-state-store.test.js   test/action-reliability.test.js   test/migration.test.js   test/root-mode.test.js
```

## OKF v0.3 admission and migration

The runtime supports **OKF v0.3 only**. Package version `0.9.0` is separate from the format version.

- `check_v03_migration { bundle? }` is read-only. `bundle` is optional only when one root is loaded; multiple roots require it. Already-declared v0.3 is a no-op. An explicit `0.1`, `0.2`, numeric `0.3`, or other non-0.3 scalar reports `unsupported_okf_version` and blocks admission. Array, null/empty, or object declarations are invalid reserved index metadata and report `reserved_index_invalid_okf_version` instead of `unsupported_okf_version`. An undeclared ready Bundle reports `readiness.versionDeclaration: true`.
- Admission is blocked by missing root `index.md`, invalid concepts or project validation, invalid v0.3 metadata, ID/alias collisions, referenced asset errors, or supplied blockers.
- `okf_propose_v03_migration { bundle?, message? }` is local-only and requires `--authoring` with `--root` or `--project`. It applies only to an undeclared, ready Bundle, creates at most one `okf-v0.3-admission` manifest and one review-only `migration_index` proposal, and adds only exact `okf_version: "0.3"` to root `index.md` while preserving existing root metadata and the complete body. It never accepts the proposal and never converts concept metadata. Already-declared v0.3 returns `noChange: true`.
- Acceptance must be a separate explicit human review through `okf_accept_proposal`, which revalidates the candidate. There is no v0.2 migration entry point or cross-version compatibility path.

Use the [okf-v03-migration Skill](../.agents/skills/okf-v03-migration/) for admission checks and review-only proposals.

---

## Database NL2SQL: tools agents use most

When a loaded database Bundle contains physical bindings and may contain Business semantics:

```text
list_bundles          → confirm bundle is loaded
search_concepts       → find datasets, queries, business terms
get_concept           → read full dataset / query / relationship semantics
get_neighbors         → follow declared business joins
validate_bundle       → check Bundle health after changes
```

Example (stdio or HTTP — same arguments):

```json
{
  "name": "search_concepts",
  "arguments": {
    "query": "token usage",
    "pathPrefix": "business/",
    "limit": 10
  }
}
```

```json
{
  "name": "get_concept",
  "arguments": {
    "uri": "okf://my-database/business/datasets/token-usage.md"
  }
}
```

Restart or reload MCP after Bundle file changes so the index picks up new concepts.

---

## Client configuration

Install the CLI from the Git source first; see [OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md).

### stdio (Cursor / Claude Desktop)

```json
{
  "mcpServers": {
    "okf": {
      "command": "okf",
      "args": ["--root", "/absolute/path/to/bundle", "mcp"]
    }
  }
}
```

### Streamable HTTP — local dev

```bash
okf --root /path/to/bundle mcp --http --host 127.0.0.1 --port 8765
# MCP endpoint: http://127.0.0.1:8765/mcp
```

### Streamable HTTP — hosted (production)

```bash
export OKF_READ_TOKEN="<read-token>"
export OKF_ROLLOUT_TOKEN="<rollout-token>"
okf hosted --root /path/to/catalog --host 127.0.0.1 --port 8765
# MCP endpoint: http://127.0.0.1:8765/mcp
# Header: Authorization: Bearer <OKF_READ_TOKEN>
```

Publishing knowledge uses **`okf knowledge`** CLI + `/v1/rollout/*` REST (see `okf-knowledge-publisher` Skill), not MCP write tools.

---

## Parity guarantee

| Comparison | Result |
| --- | --- |
| stdio vs local `mcp --http` with the same flags | Identical tools, resources, and payloads |
| hosted vs local `--root` or `--project` default | **Different** — hosted exposes 29 tools; local defaults expose 33 with four authoring helpers |
| hosted vs local authoring/write/remote flags | **Different** — hosted omits all nine flag-gated tools |
| 29-tool base catalog | Same tool definitions on hosted and local profiles; query/action business capabilities still fail closed without host injection |

The 29-tool base catalog is shared, but **hosted is not equivalent to the default local `--root` or `--project` profile**. If you need local authoring or write tools, use local stdio/HTTP with the required flags. For team-wide published knowledge, use **hosted read MCP** plus **`okf knowledge submit`** for writes.

See also:

- [OKF v0.3 MCP tool contracts and examples (Chinese)](OKF_V03_MCP_TOOLS_ZH.md)
- [OKF v0.3 reference package](../okf/bundles/okf-mcp/) and its [MCP interface concept](../okf/bundles/okf-mcp/interfaces/mcp-tools.md)
- [okf-v03-migration Skill](../.agents/skills/okf-v03-migration/)
