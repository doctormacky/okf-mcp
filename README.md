# okf-mcp

[English](README.md) · [简体中文](README_zh.md)

Local runtime for **Open Knowledge Format (OKF) v0.3**: validate bundles, search concepts, expose knowledge and authorized domain capabilities over **MCP**, and build **database Bundles** from [dbexplain](https://github.com/IamWWT/dbexplain) for agent NL2SQL.

Version boundaries are intentionally separate:

- **Software/package version:** `0.9.0` (`package.json` and `okf --version`)
- **Knowledge format:** OKF v0.3 only. Object queries require the Bundle root `index.md` to explicitly declare the exact string `okf_version: "0.3"`. Undeclared Bundles can still be indexed and validated for basic use and checked for v0.3 admission.
- **External dbexplain CLI:** `>= v0.1.11` for database Bundle generation and probes

Declared OKF `0.1`, `0.2`, or another non-`0.3` scalar is rejected with `unsupported_okf_version`. Array, null/empty, or object values for `okf_version` are invalid reserved index metadata and produce `reserved_index_invalid_okf_version`. The runtime is not a cross-version reader. For the object query, provenance, action, and migration contracts, see [docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md).

> Fork of [mfdaves/okf-mcp](https://github.com/mfdaves/okf-mcp) (MIT). Enterprise rollout extensions: hosted Streamable HTTP MCP, immutable knowledge generations, `okf dbexplain`, bounded object query and action contracts, and bundled Agent Skills.

---

## What you get

| Piece | Role |
| --- | --- |
| **`okf` CLI** | Validate, search, sync database Bundles, publish knowledge |
| **MCP server** | Agents retrieve OKF concepts; host-integrated deployments can expose authorized object queries, provenance, and registered actions |
| **Built-in Skills** | Guided workflows for sync, business overlays, NL2SQL, publishing, and OKF v0.3 admission |

No database server, vector DB, or embeddings are required for the runtime itself. Object query and action tools also need host-injected repositories, policy, adapters, and state/audit stores before they can operate on business systems.

---

## Prerequisites

| Dependency | Required for | Install |
| --- | --- | --- |
| **Node.js ≥ 22** | `okf` / MCP | [nodejs.org](https://nodejs.org/) |
| **[dbexplain ≥ v0.1.11](https://github.com/IamWWT/dbexplain)** | `okf dbexplain sync`, business Skill probes | Newer compatible releases are accepted; put `dbexplain` on `PATH` |
| **`.env.dbexplain`** (or DSN) | dbexplain connectivity | User-maintained; Skills never read or edit it |
| **Git** | Source install | Optional for tarball deploy |

Check:

```bash
node --version          # v22+
command -v dbexplain && dbexplain --version
okf --version           # software version, currently 0.9.0
```

---

## Quick start (database knowledge and querying)

The CLI and Skills are independent capabilities. Install the ones needed for a task:

```text
okf CLI / MCP       → validate, index, and serve knowledge
okf-dbexplain       → generate or refresh physical facts
okf-bundle-business → add or correct Business knowledge
okf-nl2sql          → query real data and return traceable results
```

### 1. Install okf-mcp

```bash
git clone https://github.com/doctormacky/okf-mcp.git
cd okf-mcp
npm ci
npm link                    # optional: register `okf` on PATH
okf --version               # 0.9.0
```

Install from Git source for this revision; do not assume an npm package already contains these OKF v0.3 tools. Extended install, update, and rollback guide (Chinese): [docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md).

### 2. Sync physical layer (Skill or CLI)

Prepare dbexplain ([releases](https://github.com/IamWWT/dbexplain)), then:

```text
$okf-dbexplain
Inspect prod-main and sync to /data/okf/my-database
```

Or manually:

```bash
okf dbexplain check --include prod-main
okf dbexplain sync \
  --include prod-main \
  --bundle-root /data/okf/my-database \
  --generated-at 2026-08-26T09:00:00Z \
  --dry-run
# review plan → apply with --expect-plan <digest>
okf dbexplain validate --bundle-root /data/okf/my-database
```

### 3. Add business semantics

```text
$okf-bundle-business
Bundle: /data/okf/my-database
Task: add buyer aliases to Customers and project explicit order-state codes
from the column comment. Inventory and propose before writing.
```

After writes:

```bash
okf dbexplain overlay-index --bundle-root /data/okf/my-database
okf dbexplain validate --bundle-root /data/okf/my-database
```

Skill details: [docs/SKILLS.md](docs/SKILLS.md).

### 4. Connect an MCP client

See [MCP modes](#mcp-modes) below. Restart or reload after Bundle changes.

---

## Built-in Agent Skills

Skills live under `.agents/skills/`. Register them in your agent host (Cursor, Codex, etc.).

| Skill | When to use | You say (example) |
| --- | --- | --- |
| **[okf-dbexplain](.agents/skills/okf-dbexplain/)** | First-time or refresh **physical** Bundle from dbexplain | `$okf-dbexplain sync prod-main to /data/okf/my-db` |
| **[okf-bundle-business](.agents/skills/okf-bundle-business/)** | Add or correct Business knowledge in a query-ready Bundle | `$okf-bundle-business add buyer aliases to Customers` |
| **[okf-nl2sql](.agents/skills/okf-nl2sql/)** | Execute read-only SQL from MCP knowledge and return real data | `$okf-nl2sql show net sales after refunds by store last month` |
| **[okf-knowledge-publisher](.agents/skills/okf-knowledge-publisher/)** | Publish/update **central** OKF knowledge via `okf knowledge` + hosted MCP | `$okf-knowledge-publisher publish workspace to server` |
| **[okf-v03-migration](.agents/skills/okf-v03-migration/)** | Admit an undeclared Bundle to OKF v0.3 through a review-only version declaration | `$okf-v03-migration check whether /data/catalog can declare OKF v0.3` |

`okf-v03-migration` does not convert legacy metadata or concepts. It checks whether an undeclared Bundle is ready and can propose adding only exact `okf_version: "0.3"` to root `index.md`; declared `0.1` and `0.2` Bundles are rejected. A person must explicitly accept the proposal.

Each Skill may be installed alone or in any combination and does not assume the
others exist. Composition is a user or Agent Host decision.

Full reference: [docs/SKILLS.md](docs/SKILLS.md) · [docs/SKILLS_ZH.md](docs/SKILLS_ZH.md)

---

## MCP modes

stdio and Streamable HTTP expose **the same tools** when started with the **same flags**. For database NL2SQL, the base read-only catalog is usually enough. Hosted exposes the 29-tool base catalog; it does not match the 33-tool local default catalog that includes project helpers.

Full tool catalog: [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) · [docs/MCP_TOOLS_ZH.md](docs/MCP_TOOLS_ZH.md)

Parameter examples and host integration contract (Chinese): [docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md)

| Mode | Command | Best for |
| --- | --- | --- |
| **stdio MCP** | `okf --root <bundle> mcp` | Cursor, Claude Desktop, local IDE agents |
| **Streamable HTTP (dev)** | `okf --root <bundle> mcp --http` | Local HTTP client testing (loopback) |
| **Streamable HTTP (hosted)** | `okf hosted --root <bundle>` | Team server; bearer auth + immutable generations |

### Tools (29-tool base catalog, including hosted)

| Category | Tools |
| --- | --- |
| **Discovery** | `list_bundles`, `list_concepts`, `search_concepts`, `get_concept`, `list_types`, `list_tags`, `list_relation_types`, `list_edge_kinds`, `list_remote_bundles` |
| **Graph & provenance** | `get_graph`, `get_neighbors`, `get_subgraph`, `find_paths`, `graph_summary`, `export_graph`, `get_provenance` |
| **Object query** | `query_objects` |
| **Registered actions** | `list_actions`, `preview_action`, `execute_action`, `get_action_status` |
| **Validation & admission** | `validate_bundle`, `validate_project`, `check_v03_migration` |
| **Assets / computation** | `read_bundle_asset`, `read_git_source`, `inspect_attested_computation`, `prepare_attested_computation`, `check_computation_receipt` |

**Resources:** `okf-documents` template — read any indexed Markdown concept by `okf://` URI.

**Catalog boundaries:** the table above contains the **29-tool base catalog** exposed by hosted. A local stdio/HTTP server started with `--root` or `--project` automatically adds `okf_validate_concept`, `okf_suggest_concept_path`, `okf_list_proposals`, and `okf_get_proposal`, for **33 tools total**. Enabling every optional flag adds five authoring tools (`okf_propose_concept`, `okf_propose_update`, `okf_accept_proposal`, `okf_reject_proposal`, `okf_propose_v03_migration`), one computation proposal (`okf_propose_attested_computation`), two live batch-write tools (`okf_validate_changes`, `okf_apply_changes`), and `load_remote_bundle`, for **42 tools total**. Hosted rejects those flags and remains at 29 tools.

**Object query, provenance, and action boundary:** `query_objects`, data-object/computation-result `get_provenance`, and the action tools are registered in the default catalog, but their business capabilities are **fail-closed**. Embedding hosts inject dependencies through `createMcpServer(bundleArgs, options)` or `createState(bundleArgs, options)`: trusted principal derivation, policy, query/object repositories, provenance provider, server-registered action definitions/adapters, and durable action state/audit stores. Principals must be server-derived; the default provider reads `context.http.authInfo.subject`, and MCP arguments are never used as identity. A stdio host without an injected principal fails with `principal_required`. There is no default production query repository, no default executable business adapter, and no fallback to arbitrary SQL or commands.

`query_objects` requires an explicitly declared exact `okf_version: "0.3"` Bundle, a single valid non-reserved object definition with both `x-cto-ontology` and `x-cto-binding`, and policy authorization for projected fields, filterable fields, stable-key ordering, row filters, and maximum limit. Repository values are bound as query parameters. Undeclared Bundles remain usable for basic indexing and validation, but not object queries.

`get_provenance` has three modes: `uri` traces indexed concept/source provenance; `typeId` + `objectId` traces an authorized data object; `resultId` traces an authorized computation result. It never fetches external resources. Data-object and computation-result modes require host-injected provenance dependencies and policy.

`list_actions` returns only server-registered, policy-allowed actions for the current principal and object. `preview_action` validates inputs, policy, current object state, and optional adapter preconditions, then records a time-limited preview without executing. `execute_action` accepts only `{ previewId, idempotencyKey }`, never SQL, scripts, URLs, or endpoints. It is annotated `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, and `openWorldHint: false`; annotations are client hints, while the service and business adapter enforce authorization, approval, preview expiry, object version, single-use consumption, and idempotent retries. If the preview requires approvals, execution policy must explicitly return `approved: true`. Idempotency keys are scoped to `(principal, actionId, idempotencyKey)`. Reusing the same `previewId` and `idempotencyKey` replays the same `operationId` with `replayed: true` without calling the adapter again; a different key for the same preview or a different preview with the same scoped key returns `idempotency_conflict`. Business adapters must still enforce backend authorization, transactions, and cross-process idempotency. `get_action_status` is restricted to the submitting principal and policy.

`SQLiteActionStateStore` (Node `node:sqlite`) is an optional host-injectable durable store for previews, operations, idempotency claims, and audit events; the CLI does not configure it automatically. `SQLiteQueryRepository` and the retail action adapter under `test/` are contract-test fixtures only.

**Migration:** `check_v03_migration` is read-only and accepts only an undeclared, ready Bundle. Already-declared v0.3 is a no-op; declared `0.1`, `0.2`, or other versions produce `unsupported_okf_version`. With local `--authoring`, `okf_propose_v03_migration` creates at most one review-only root `index.md` proposal for an undeclared, ready Bundle and an `okf-v0.3-admission` manifest. It adds only exact `okf_version: "0.3"`, preserves existing root metadata and body, never accepts the proposal, and never converts concept metadata. See [okf-v03-migration](.agents/skills/okf-v03-migration/).

**NL2SQL workflow:** `$okf-nl2sql` calls `search_concepts` → `get_concept` →
`get_neighbors`, then assembles SQL from business knowledge, physical bindings,
and Saved Queries. It falls back to bounded dbexplain discovery only when needed.

Optional file-writing/authoring tools (`okf_propose_*`, `okf_apply_changes`, `load_remote_bundle`) are available on **local stdio/HTTP only** with extra flags; **hosted omits them**. Knowledge publishing uses `okf knowledge` CLI, not MCP writes.

### stdio (local agent)

```json
{
  "mcpServers": {
    "okf": {
      "command": "node",
      "args": [
        "/absolute/path/to/okf-mcp/bin/okf-mcp.js",
        "--root",
        "/absolute/path/to/your/bundle",
        "mcp"
      ]
    }
  }
}
```

Or after `npm link`:

```json
{
  "mcpServers": {
    "okf": {
      "command": "okf",
      "args": ["--root", "/absolute/path/to/your/bundle", "mcp"]
    }
  }
}
```

Default with no subcommand also starts stdio MCP when a bundle root is configured.

### hosted (Streamable HTTP + rollout)

Authenticated enterprise profile: MCP at **`/mcp`**, rollout API at **`/v1/rollout/*`**.

```bash
export OKF_READ_TOKEN="<read-token>"
export OKF_ROLLOUT_TOKEN="<rollout-token>"
okf hosted --root /path/to/catalog --host 127.0.0.1 --port 8765
# → http://127.0.0.1:8765/mcp
```

Use **`okf-knowledge-publisher`** Skill to download → dry-run → submit snapshots. Other agents consume published knowledge through this MCP URL with `Authorization: Bearer $OKF_READ_TOKEN`.

Standalone unauthenticated HTTP (dev only):

```bash
okf --root /path/to/bundle mcp --http --host 127.0.0.1 --port 8765
```

Prefer **`hosted`** for anything beyond localhost.

---

## Common CLI checks

```bash
okf --root /path/to/bundle validate
okf --root /path/to/bundle search "order state"
okf --root /path/to/bundle concept business/datasets/my-dataset
okf dbexplain inspect --include prod-main
okf dbexplain validate --bundle-root /path/to/database-bundle
```

For an undeclared Bundle, use the v0.3 admission workflow rather than editing version metadata by hand:

```text
$okf-v03-migration check whether /path/to/bundle is ready for OKF v0.3
```

---

## Documentation

| Doc | Content |
| --- | --- |
| [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) / [docs/MCP_TOOLS_ZH.md](docs/MCP_TOOLS_ZH.md) | MCP tools — transport parity, profiles, full catalog, parameter contracts |
| [docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md) | OKF v0.3 object query, provenance, action, and migration contracts with examples |
| [docs/SKILLS.md](docs/SKILLS.md) / [docs/SKILLS_ZH.md](docs/SKILLS_ZH.md) | Built-in Skills — when & how |
| [docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md) | Install, `npm link`, update, Skills registration |
| [docs/USER_GUIDE_ZH.md](docs/USER_GUIDE_ZH.md) | Full user manual (hosted, knowledge, MCP tools, v0.3 workflows) |
| [docs/source-runtime-deployment.md](docs/source-runtime-deployment.md) | Immutable runtime packaging, installation, host integration, rollback |
| [okf/bundles/okf-mcp/](okf/bundles/okf-mcp/) | Product reference OKF bundle (sole v0.3 reference package path) |

---

## Development

```bash
npm ci
npm test
npm run self:validate
```

---

## License

MIT — see [LICENSE](LICENSE). Upstream [mfdaves/okf-mcp](https://github.com/mfdaves/okf-mcp) contributors remain credited.
