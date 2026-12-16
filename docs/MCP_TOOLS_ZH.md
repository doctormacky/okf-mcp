# MCP 工具参考

[English](MCP_TOOLS.md) · [简体中文](MCP_TOOLS_ZH.md)

> okf-mcp 在 **stdio** 与本地 **Streamable HTTP**（`mcp --http`）使用**相同启动参数**时，暴露**完全相同的工具名、schema 与 payload**。自动化测试（`test/mcp-http-parity.test.js`、`test/hosted-mode.test.js`、`test/root-mode.test.js`）校验传输一致性、hosted 模式与 profile 边界。

工具集取决于启动 profile：

- **29 项基础目录**：stdio、本地 HTTP 与 hosted 均有。
- **33 项**：本地 stdio/HTTP 使用 `--root` 或 `--project` 时，自动额外启用 4 项 authoring 辅助工具。
- **42 项**：本地 stdio/HTTP 开启全部可选 flag 时的完整目录。
- **Hosted**：固定为 29 项基础目录，不等同于 33 项的本地默认目录。

软件版本 `0.9.0` 与 OKF 格式版本相互独立。运行时只支持 **OKF v0.3**。未声明版本的 Bundle 仍可做基础索引与校验；只有 `query_objects` 要求 Bundle 根 `index.md` 显式声明精确字符串 `okf_version: "0.3"`。

不同 profile 的差异在于传输、认证与允许的启动参数：

| 传输 | 命令 | 认证 |
| --- | --- | --- |
| **stdio** | `okf --root <bundle> mcp` | 本地进程，无 HTTP |
| **HTTP（开发）** | `okf --root <bundle> mcp --http` | 无认证；默认仅 loopback |
| **hosted HTTP** | `okf hosted --root <bundle>` | `/mcp` 需 Bearer `OKF_READ_TOKEN` |

**Resources：** 各 profile 还通过 `okf-documents` 资源模板（`okf://{+locator}`）暴露 Markdown 文档。

OKF v0.3 对象、溯源、动作、迁移参数案例及宿主集成契约（中文）：[OKF_V03_MCP_TOOLS_ZH.md](OKF_V03_MCP_TOOLS_ZH.md)。

---

## 工具 Profile（启用条件）

完整目录为 **29 项基础工具 + 4 项本地辅助工具 + 9 项 flag 门控工具 = 42 项工具**。

| Profile | 启动命令 / 参数 | 数量 | 在 29 项基础目录之外启用的工具 |
| --- | --- | --- | --- |
| **基础目录（hosted）** | `okf hosted --root <bundle>` | 29 | — |
| **本地默认（`--root`）** | `okf --root <bundle> mcp`，可加 `--http` | 33 | `okf_validate_concept`、`okf_suggest_concept_path`、`okf_list_proposals`、`okf_get_proposal` |
| **本地默认（`--project`）** | `okf --project <okf.project.yaml> mcp`，可加 `--http` | 33 | 与 `--root` 相同的 4 项 authoring 辅助工具 |
| **Proposal 编写** | 在本地 `--root` 或 `--project` 上加 `--authoring` | 38 | `okf_propose_concept`、`okf_propose_update`、`okf_propose_v03_migration`、`okf_accept_proposal`、`okf_reject_proposal` |
| **计算 Proposal** | 加 `--authoring --allow-computation-authoring` | 39 | `okf_propose_attested_computation` |
| **Live 批量写入** | 加 `--write --actor <actor>` | 35 | `okf_validate_changes`、`okf_apply_changes` |
| **运行时远程加载** | 加 `--allow-remote-tool` | 34 | `load_remote_bundle` |
| **全部可选 flag** | 本地 `--root` 或 `--project` 开启上述全部 flag | 42 | 9 项 flag 门控工具的并集 |

表中单组 flag 的数量，表示在 33 项本地默认目录上只增加该组 flag 时的总数。`--authoring` 与 `--allow-computation-authoring` 需要本地 `--root` 或 `--project` 提供的 authoring service。`--git-commit` 是 `--write --actor <actor>` 的可选修饰项，不额外增加工具。

Hosted **拒绝** `--authoring`、`--write`、`--actor`、`--git-commit`、`--allow-remote-tool` 与 `--allow-computation-authoring`，始终只注册 **29 项工具**，也不会自动附加 4 项本地辅助工具。

数据库 Bundle 的 NL2SQL 场景通常使用基础读取目录即可：Agent 检索概念、读取 business 语义，不通过 MCP 写入。

---

## 基础工具目录（29 项；stdio、本地 HTTP 与 hosted 均有）

以下 29 项定义在所有 profile 中注册。对象查询、数据溯源与动作能力默认**失败关闭**，必须由嵌入宿主注入依赖与策略；注册工具本身不会创建业务连接器。

### 发现与检索

| 工具 | 作用 |
| --- | --- |
| `list_bundles` | 列出已加载的本地/远程 Bundle 及计数 |
| `list_concepts` | 概念摘要列表；支持文本 query 与过滤 |
| `search_concepts` | BM25 排序检索；支持 lifecycle、tag、relation、frontmatter 过滤 |
| `get_concept` | 读取单个概念：frontmatter、正文、链接、signals、资产、git 源 |
| `list_types` | 按 `type` 统计概念数 |
| `list_tags` | 按 tag 统计 |
| `list_relation_types` | 统计图中 typed relation |
| `list_edge_kinds` | 统计语义边与扩展边 |
| `list_remote_bundles` | 内存中远程 Bundle 元数据 |

**`get_concept` 定位方式**（三选一）：

- `id` — 可移植的无扩展名 Concept ID
- `uri` — 规范 `okf://…` URI
- `bundle` + `path` — Bundle id 与相对 Markdown 路径

### 图与溯源

| 工具 | 作用 |
| --- | --- |
| `get_graph` | 有界节点与边，可过滤 |
| `get_neighbors` | 某概念的入边/出边 |
| `get_subgraph` | 从种子 URI 向外遍历 |
| `find_paths` | 两概念间有界路径 |
| `graph_summary` | Bundle、概念、边、类型、tag、健康度汇总 |
| `export_graph` | 导出 JSON / Graphviz DOT / Mermaid |
| `get_provenance` | 追踪概念溯源，或经授权的数据对象/计算结果来源链；绝不拉取外部资源 |

### 对象查询与注册动作

| 工具 | 作用 |
| --- | --- |
| `query_objects` | 通过注入的仓库查询一个已声明且经策略授权的 OKF 对象类型 |
| `list_actions` | 列出当前主体与对象可用的已注册动作 |
| `preview_action` | 校验并记录有时限的动作预览，不执行动作 |
| `execute_action` | 仅凭经授权的预览与幂等键执行已注册动作 |
| `get_action_status` | 读取提交主体所属操作的当前状态 |

### 校验与准入

| 工具 | 作用 |
| --- | --- |
| `validate_bundle` | 单 Bundle 或全索引的 OKF 一致性；未声明版本也可做基础校验 |
| `validate_project` | 一致性 + 项目有效性 + 结构化诊断 |
| `check_v03_migration` | 只读检查未声明版本 Bundle 是否可准入精确 v0.3 声明 |

### 资产与静态计算

| 工具 | 作用 |
| --- | --- |
| `read_bundle_asset` | 读取已索引 Bundle 资产并校验 digest |
| `read_git_source` | 从映射的 checkout 读取 pinned `sources[].git` |
| `inspect_attested_computation` | 静态检查 Attested Computation 合约；不执行计算 |
| `prepare_attested_computation` | 参数 digest 准备；不回显参数值 |
| `check_computation_receipt` | 仅检查 receipt 字段名；不认证、不持久化 |

---

## 本地辅助工具（`--root` 或 `--project`；共 33 项）

`--root` 与 `--project` 都会自动创建本地 authoring store，并在 29 项基础目录上额外启用以下 4 项工具。Hosted 没有 authoring service，不注册这些工具。

| 工具 | 作用 |
| --- | --- |
| `okf_validate_concept` | 校验候选概念，不写文件 |
| `okf_suggest_concept_path` | 由 type + title 建议安全路径 |
| `okf_list_proposals` | 列出某 Bundle 已存 proposal |
| `okf_get_proposal` | 读取单个 proposal 及候选内容、校验结果 |

## Flag 门控工具（仅本地 stdio/HTTP；全开共 42 项）

### Proposal 编写（`--authoring`；+5）

需要本地 `--root` 或 `--project` 服务。

| 工具 | 作用 |
| --- | --- |
| `okf_propose_concept` | 创建可审阅的新概念 proposal |
| `okf_propose_update` | 创建可审阅的更新 proposal |
| `okf_propose_v03_migration` | 为未声明且就绪的 Bundle 创建仅限审核的准入 proposal |
| `okf_accept_proposal` | 重新校验并接受已审阅的 proposal，写入 Bundle |
| `okf_reject_proposal` | 拒绝已审阅的 proposal |

### 计算 Proposal（`--authoring --allow-computation-authoring`；+1）

| 工具 | 作用 |
| --- | --- |
| `okf_propose_attested_computation` | 创建一个协调型、仅限审阅的计算 proposal |

### Live 批量写入（`--write --actor <actor>`；+2）

| 工具 | 作用 |
| --- | --- |
| `okf_validate_changes` | 校验 1–100 条结构化 create/update 操作 |
| `okf_apply_changes` | 将校验通过的批次写入本地 Bundle |

### 运行时远程加载（`--allow-remote-tool`；+1）

| 工具 | 作用 |
| --- | --- |
| `load_remote_bundle` | 拉取公开 GitHub Markdown 树到内存只读索引 |

---

## 对象查询、溯源与动作契约

六个工具名保持固定。新增对象类型、指标或动作时通过 ID 选择定义，不为每个对象或动作新增一个 MCP 工具。六者都注册在 29 项基础目录中，但业务能力默认**失败关闭**，直到宿主注入可信服务与策略。

### `query_objects`

参数：

- `typeId` — 必填，已声明的对象类型 ID。
- `fields` — 可选，1–50 个已声明属性名的数组；省略时由策略选择投影。
- `filters` — 可选，最多 20 条结构化 `{ field, operator, value }` 过滤。
- `limit` — 1–200 的整数，默认 50，并进一步受策略 `maxLimit` 限制。
- `cursor` — 可选，上一页返回的不透明 HMAC 签名游标。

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

边界：

- 该类型必须唯一对应一个有效、非 reserved、同时包含 `x-cto-ontology` 与 `x-cto-binding` 的对象概念。`x-cto-ontology` 要求 `id`、稳定 `key` 和已声明 `properties`；`x-cto-binding` 包含可选 `source` 元数据以及 `dataset` 和 `fields`。`dataset` 与映射的物理列名必须是简单 SQL 标识符，所有映射属性都必须已声明，稳定键也必须已映射。
- 对象所属 Bundle 必须在根 `index.md` 显式声明精确的 `okf_version: "0.3"`；否则返回 `unsupported_bundle_version`。未声明版本的 Bundle 仍可做基础索引与校验，但不能做对象查询。仅精确带引号字符串 `"0.3"` 被识别；数值 `0.3` 不被识别。
- `policy.authorizeQuery({ principal, operation, typeId, object, fields, filters })` 必须返回 `allow: true` 或 `allowed: true` 及授权 `fields`。它还可提供 `filterFields`（默认投影字段）、`orderFields`（必须包含稳定 key，默认投影字段）、`maxLimit`（上限 200）与可信服务端生成的 `rowFilters`（可使用未暴露给用户筛选的隐藏绑定字段）。
- 支持的操作符为 `eq`、`ne`、`contains`、`in`、`gt`、`gte`、`lt`、`lte`、`isNull`、`isNotNull`。`in` 要求 1–100 个标量值的非空数组；`isNull`/`isNotNull` 拒绝非空值；其他操作符要求有限标量。
- 仓库收到规范化计划，包含 `dataset`、选中列、用户过滤、策略 `rowFilters`、稳定键 `orderBy`、`limit: limit + 1`、`offset` 与 `principal`。查询值必须参数绑定；标识符校验与安全引用仍是仓库责任。
- 行中仅返回策略授权并选中的字段；`hasMore` 由 `limit + 1` 判断。HMAC 游标绑定映射、主体、投影、过滤、行过滤、limit、来源/数据集、排序与类型；查询范围变化会返回 `cursor_mismatch`。
- 仓库没有生产 SQL repository。`test/sqlite-query-repository.js` 仅是契约夹具；服务绝不回退到任意 SQL 或命令执行。

### `get_provenance`

Schema 使用 `anyOf`，三种模式互斥：

1. **`{ uri }`** — 追踪已索引概念/来源链。可选 `maxDepth` 为 0–10（默认 3）、`maxNodes` 为 1–1000（默认 100）、`includeExternal` 只记录外部/不透明叶节点而不抓取。结果包含 `root`、`requestedUri`、`nodes`、`edges`、`cycles`、`unresolved`、`truncated` 与 `externalFetched: false`。
2. **`{ typeId, objectId }`** — 追踪经授权的数据对象。依赖 `policy.authorizeProvenance` 与 `provenanceProvider.getObjectProvenance`。返回 `kind: "data_object"`、`principal`、有界 `chain` 与 `truncated`。共享 schema 允许 `maxNodes` 最大到 1000，但此运行时上限为 500。
3. **`{ resultId }`** — 追踪经授权的计算结果。依赖 `policy.authorizeProvenance` 与 `provenanceProvider.getResultProvenance`。不能与 `typeId`/`objectId` 混用，返回 `kind: "computation_result"`、`principal`、有界 `chain` 与 `truncated`（运行时 `maxNodes` 上限 500）。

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

参数：必填 `typeId` 与 `objectId`。

```json
{
  "typeId": "retail.Order",
  "objectId": "O1"
}
```

服务通过 `objectRepository.get` 读取对象并校验身份，要求 `policy.authorizeAction`；被策略拒绝的动作，或 adapter 缺少 `preview` 或 `execute` 任一实现的动作都会被省略。服务可调用可选的 `adapter.check`。结果返回允许的动作契约、`available` 状态或原因以及 `objectVersion`。

### `preview_action`

参数：必填 `actionId` 与 `objectId`；可选 `inputs` 对象。

```json
{
  "actionId": "retail.cancelOrder",
  "objectId": "O1",
  "inputs": { "reason": "customer request" }
}
```

服务只校验该动作已声明的输入，拒绝未知或缺失字段、类型错误、enum 不匹配、数值 min/max 越界、字符串长度边界与数组项数边界。随后校验对象身份、`policy.authorizeAction`、可选 `adapter.check`，并调用只读 `adapter.preview`。它**绝不执行动作**。

保存的预览绑定服务端 UUID `previewId`、`principal`、`objectVersion`、`inputDigest`、impact、`requiredApprovals` 与过期时间。若 adapter 返回 `requiredApprovals`，它必须是数组。默认预览 TTL 为 60 秒，宿主可配置上限为 15 分钟。

### `execute_action`

参数：必填 `previewId` 与 `idempotencyKey`；Schema 设置 `additionalProperties: false`，拒绝 SQL、脚本、URL、endpoint 或任何额外字段。

```json
{
  "previewId": "<preview_action 返回的 previewId>",
  "idempotencyKey": "cancel-O1-001"
}
```

MCP 标注为 `readOnlyHint: false`、`destructiveHint: true`、`idempotentHint: true`、`openWorldHint: false`。标注只是客户端提示；服务与业务 adapter 负责强制安全。

- `idempotencyKey` 必须为 1–128 个字符，匹配 `^[A-Za-z0-9._:-]+$`。
- 预览必须属于当前主体。服务在领取预览前重新校验预览/输入摘要、过期时间、当前对象版本/状态、`authorizeAction`、`authorizeActionExecution` 与可选 adapter 前置条件，并紧邻领取前重复输入/过期/对象栅栏；领取后、调用 adapter 前还会再次检查输入、过期与对象状态。
- 若预览的 `requiredApprovals` 非空，`authorizeActionExecution` 必须显式返回 `approved: true`，且不得返回 `allow: false` 或 `allowed: false`；否则返回 `action_policy_denied`。
- 幂等键作用域为 `(principal, actionId, idempotencyKey)`，以 SHA-256 哈希保存。相同预览复用相同 key 会重放同一 `operationId`，返回 `replayed: true`，不再调用 adapter；相同预览换 key 返回 `idempotency_conflict`，原因 `preview_already_consumed`；同一作用域内的 key 配不同预览也返回 `idempotency_conflict`。
- 操作状态为 `accepted`、`running`、`succeeded`、`failed`，终态受保护。业务 adapter 仍须在后端实施权限、事务与跨进程幂等。

### `get_action_status`

参数：必填 `operationId`。

```json
{
  "operationId": "<execute_action 返回的 operationId>"
}
```

只有提交主体可读取该操作；其他主体返回 `operation_not_found`。调用还需 `policy.authorizeActionStatus`。对于非终态操作，可选的 `adapter.getStatus` 可刷新状态、结果或错误；终态不可被覆盖。

---

## 宿主注入与失败关闭

`createMcpServer(bundleArgs, options)` 与 `createState(bundleArgs, options)` 接受宿主注入依赖：

```text
queryActionService, queryRepository, policy, auditStore,
actionAuditStore, actionStateStore, actionDefinitions, actionAdapters,
objectRepository, provenanceProvider, previewTtlMs, clock,
principal, principalProvider, cursorSecret
```

宿主关键职责：

- `principalProvider` 或可信固定 `principal` 必须由服务端派生身份。默认 provider 读取 `context.http.authInfo.subject`；MCP 参数绝不作为身份来源。没有服务端派生主体的 stdio/本地调用会返回 `principal_required`。
- 注入 `queryRepository`、`policy`、`objectRepository`、`provenanceProvider`、服务端注册的 `actionDefinitions` 与 `actionAdapters`，并提供所需方法（`query`、`authorizeQuery`、`authorizeProvenance`、`authorizeAction`、`authorizeActionExecution`、`authorizeActionStatus`、`get`、`getObjectProvenance`、`getResultProvenance`、`preview`、`execute`，以及可选 `check`/`getStatus`）。
- 注入持久化 `actionStateStore`（含原子 `claimIdempotency`）、`actionAuditStore`（或兼容回退名 `auditStore`），以及可选 `previewTtlMs`、`clock` 与 `cursorSecret`。跨重启分页需固定 `cursorSecret`。
- 注册工具不会注册连接器。仓库、策略、对象仓库、溯源 provider、动作定义/adapter、状态存储或审计存储缺失时均失败关闭。内置 CLI 与 hosted profile 不注册生产业务连接器或可执行业务写 adapter，绝不回退到任意 SQL 或命令。

## SQLite 存储与测试边界

`SQLiteActionStateStore` 使用 Node `node:sqlite`，可传入文件路径或已有 `DatabaseSync` 实例。它使用 `BEGIN IMMEDIATE` 与 `busy_timeout = 5000`，原子维护预览、幂等 claim、操作、预览消费与审计事件。它是可选、可注入的宿主组件；CLI 不会自动配置它。

`test/` 下的 `SQLiteQueryRepository` 与零售订单动作 adapter 仅是契约夹具。仓库没有生产查询仓库，也没有内置可执行业务 adapter。定向自测：

```bash
node --test   test/query-actions.test.js   test/mcp-query-actions.test.js   test/sqlite-action-state-store.test.js   test/action-reliability.test.js   test/migration.test.js   test/root-mode.test.js
```

## OKF v0.3 准入与迁移

运行时只支持 **OKF v0.3**。软件包版本 `0.9.0` 与格式版本独立。

- `check_v03_migration { bundle? }` 为只读检查。仅加载一个根时 `bundle` 可省略；多根必须传入。已声明 v0.3 时为 no-op。显式 `0.1`、`0.2`、数值 `0.3` 或其他非 0.3 标量报 `unsupported_okf_version` 并阻止准入；数组、null/空值或对象型声明属于非法 reserved index 元数据，报 `reserved_index_invalid_okf_version`，而不是 `unsupported_okf_version`。未声明且就绪的 Bundle 报告 `readiness.versionDeclaration: true`。
- 缺少根 `index.md`、无效概念或项目校验、无效 v0.3 元数据、ID/别名碰撞、引用资产错误或传入 blocker 都会阻止准入。
- `okf_propose_v03_migration { bundle?, message? }` 仅在本地 `--root` 或 `--project` 配合 `--authoring` 时可用。它只适用于未声明版本且就绪的 Bundle，最多创建一个 `okf-v0.3-admission` manifest 与一个仅用于审阅的 `migration_index` proposal，并且只向根 `index.md` 添加精确 `okf_version: "0.3"`，保留原有根元数据与完整正文。它绝不接受 proposal，也不转换概念元数据。已声明 v0.3 时返回 `noChange: true`。
- 接受 proposal 必须由人通过 `okf_accept_proposal` 单独审阅，服务会重新校验候选。没有 v0.2 迁移入口或跨版本兼容路径。

v0.3 准入检查与仅限声明的提案请使用 [okf-v03-migration Skill](../.agents/skills/okf-v03-migration/)。

---

## 问数场景：Agent 最常用的工具

当已加载的数据库 Bundle 含物理 binding，并可能含 Business 语义时：

```text
list_bundles          → 确认 Bundle 已加载
search_concepts       → 找 dataset、query、business 术语
get_concept           → 读完整 dataset / query / relationship 语义
get_neighbors         → 沿 business join 扩展
validate_bundle       → 变更后检查 Bundle 健康
```

示例（stdio 与 HTTP 参数相同）：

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

Bundle 文件变更后需**重启或重载 MCP**，索引才会收录新概念。

---

## 客户端配置

请优先按 Git 源码安装，见 [OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md)。

### stdio（Cursor / Claude Desktop）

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

### Streamable HTTP — 本地开发

```bash
okf --root /path/to/bundle mcp --http --host 127.0.0.1 --port 8765
# MCP 端点：http://127.0.0.1:8765/mcp
```

### Streamable HTTP — hosted（生产）

```bash
export OKF_READ_TOKEN="<read-token>"
export OKF_ROLLOUT_TOKEN="<rollout-token>"
okf hosted --root /path/to/catalog --host 127.0.0.1 --port 8765
# MCP 端点：http://127.0.0.1:8765/mcp
# 请求头：Authorization: Bearer <OKF_READ_TOKEN>
```

知识发布走 **`okf knowledge`** CLI + `/v1/rollout/*` REST（见 `okf-knowledge-publisher` Skill），**不走** MCP 写工具。

---

## 一致性说明

| 对比 | 结果 |
| --- | --- |
| stdio 与本地 `mcp --http`（相同 flag） | 工具、Resources 与 payload 完全一致 |
| hosted 与本地 `--root` 或 `--project` 默认 | **不同** — hosted 暴露 29 项；本地默认暴露 33 项，多出 4 项 authoring 辅助工具 |
| hosted 与本地开启 authoring/write/remote flag | **不同** — hosted 省略全部 9 项 flag 门控工具 |
| 29 项基础目录 | hosted 与本地均注册这些工具定义；查询/动作业务能力在未注入宿主依赖时仍失败关闭 |

29 项基础目录虽相同，但 **hosted 不等同于本地默认 `--root` 或 `--project` profile**。若需本地 authoring 或写入工具，请使用对应 flag 启动本地 stdio/HTTP。若需团队共享已发布知识，使用 **hosted 只读 MCP** + **`okf knowledge submit`** 写入。

另见：

- [OKF v0.3 MCP 工具契约与参数案例（中文）](OKF_V03_MCP_TOOLS_ZH.md)
- [OKF v0.3 唯一参考包](../okf/bundles/okf-mcp/) 及其 [MCP 接口概念](../okf/bundles/okf-mcp/interfaces/mcp-tools.md)
- [okf-v03-migration Skill](../.agents/skills/okf-v03-migration/)
