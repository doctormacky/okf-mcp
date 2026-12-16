# okf-mcp

[English](README.md) · [简体中文](README_zh.md)

**Open Knowledge Format (OKF) v0.3** 的本地运行时：校验 Bundle、检索概念、通过 **MCP** 提供知识与经授权的领域能力，并用 [dbexplain](https://github.com/IamWWT/dbexplain) 生成**数据库 Bundle**，供 Agent **问数 / NL2SQL** 使用。

版本边界严格区分：

- **软件 / 包版本：** `0.9.0`（见 `package.json` 与 `okf --version`）
- **知识格式：** 仅 OKF v0.3。对象查询要求 Bundle 根 `index.md` 显式声明精确字符串 `okf_version: "0.3"`；未声明版本的 Bundle 仍可做基础索引、校验，并可进入 v0.3 准入检查。
- **外部 dbexplain CLI：** `>= v0.1.11`，用于生成数据库 Bundle 与探测。

已声明的 OKF `0.1`、`0.2` 或其他非 `0.3` 标量都会被拒绝并返回 `unsupported_okf_version`；`okf_version` 为数组、空值 `null`、空字符串或对象时，属于无效的 reserved index 元数据，返回 `reserved_index_invalid_okf_version`。本运行时不是跨版本读取器。对象查询、溯源、动作与迁移契约详见 [docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md)。

> 基于 [mfdaves/okf-mcp](https://github.com/mfdaves/okf-mcp) fork（MIT）。本 fork 扩展：认证 **Streamable HTTP MCP**、不可变知识代际、`okf dbexplain`、有界对象查询与动作契约，以及内置 Agent Skills。

---

## 你能用到什么

| 组件 | 作用 |
| --- | --- |
| **`okf` CLI** | 校验、检索、同步数据库 Bundle、发布知识 |
| **MCP 服务** | Agent 检索 OKF 概念；宿主集成部署还可提供经授权的对象查询、溯源与服务端注册动作 |
| **内置 Skills** | 引导 sync、business 补全、NL2SQL、知识发布与 OKF v0.3 准入 |

运行时本身**不需要**数据库服务器、向量库或 Embedding 服务。对象查询与动作工具还需要宿主注入仓库、策略、adapter 与状态/审计存储，才能连接业务系统。

---

## 依赖

| 依赖 | 用途 | 安装 |
| --- | --- | --- |
| **Node.js ≥ 22** | 运行 `okf` / MCP | [nodejs.org](https://nodejs.org/) |
| **[dbexplain ≥ v0.1.11](https://github.com/IamWWT/dbexplain)** | `okf dbexplain sync`、business Skill 探库 | 接受兼容的更高版本；确保 `dbexplain` 在 `PATH` |
| **`.env.dbexplain`**（或 DSN） | dbexplain 连库 | 用户自行维护；Skill 不读取或修改该文件 |
| **Git** | 源码安装 | tarball 部署时可不用 |

检查环境：

```bash
node --version          # v22+
command -v dbexplain && dbexplain --version
okf --version           # 软件版本，当前为 0.9.0
```

---

## 快速开始（数据库知识与问数）

CLI 和各 Skill 是独立能力，按任务需要安装：

```text
okf CLI / MCP        → 校验、索引和提供知识
okf-dbexplain        → 生成或刷新物理事实
okf-bundle-business  → 增补或纠正 Business 知识
okf-nl2sql           → 查询真实数据并返回可追溯结果
```

### 1. 安装 okf-mcp

```bash
git clone https://github.com/doctormacky/okf-mcp.git
cd okf-mcp
npm ci
npm link                    # 可选：把 okf 注册到 PATH
okf --version               # 0.9.0
```

本次请以 Git 源码安装为准；不要假设 npm 包已经包含这些 OKF v0.3 工具。延伸的安装、更新与回滚步骤见 [docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md)。

### 2. 同步物理层（Skill 或 CLI）

先准备 dbexplain（[releases](https://github.com/IamWWT/dbexplain)），然后：

```text
$okf-dbexplain
请检查 prod-main，并 sync 到 /data/okf/my-database
```

或手动执行：

```bash
okf dbexplain check --include prod-main
okf dbexplain sync \
  --include prod-main \
  --bundle-root /data/okf/my-database \
  --generated-at 2026-08-26T09:00:00Z \
  --dry-run
# 审阅 plan → 用 --expect-plan <digest> apply
okf dbexplain validate --bundle-root /data/okf/my-database
```

### 3. 补 business 语义

```text
$okf-bundle-business
Bundle: /data/okf/my-database
需求：给客户数据集增加 buyer 别名，并投影订单状态字段注释中的显式枚举。
请先盘点已有 Business 并提案，确认后再写入。
```

写入后：

```bash
okf dbexplain overlay-index --bundle-root /data/okf/my-database
okf dbexplain validate --bundle-root /data/okf/my-database
```

Skill 说明：[docs/SKILLS_ZH.md](docs/SKILLS_ZH.md)。

### 4. 挂载 MCP 客户端

见下文 [MCP 模式](#mcp-模式)。Bundle 文件变更后需重启或重新加载服务。

---

## 内置 Agent Skills

Skill 位于 `.agents/skills/`。在 Cursor、Codex 等 Agent Host 中注册后即可调用。

| Skill | 什么时候用 | 示例说法 |
| --- | --- | --- |
| **[okf-dbexplain](.agents/skills/okf-dbexplain/)** | 首次或刷新**物理事实** Bundle | `$okf-dbexplain 把 prod-main sync 到 /data/okf/my-db` |
| **[okf-bundle-business](.agents/skills/okf-bundle-business/)** | 在 query-ready Bundle 上增补或纠正 Business 知识 | `$okf-bundle-business 给 Customers 增加 buyer 别名` |
| **[okf-nl2sql](.agents/skills/okf-nl2sql/)** | 基于 MCP 知识执行只读 SQL 并返回真实结果 | `$okf-nl2sql 上个月各门店退款后的净销售额是多少` |
| **[okf-knowledge-publisher](.agents/skills/okf-knowledge-publisher/)** | 通过 `okf knowledge` + hosted MCP 发布或更新中心知识 | `$okf-knowledge-publisher 把 workspace 发布到服务器` |
| **[okf-v03-migration](.agents/skills/okf-v03-migration/)** | 通过仅限版本声明的审核提案，让未声明版本的 Bundle 准入 OKF v0.3 | `$okf-v03-migration 检查 /data/catalog 是否可声明 OKF v0.3` |

`okf-v03-migration` 不转换旧元数据，也不重写概念。它只检查未声明版本的 Bundle 是否就绪，并可提案仅在根 `index.md` 增加精确的 `okf_version: "0.3"`；已声明 `0.1`、`0.2` 的 Bundle 会被拒绝。提案必须由人显式接受。

每个 Skill 可单独安装或任意组合，不假设其他 Skill 已安装；组合方式由用户或 Agent Host 决定。

完整说明：[docs/SKILLS_ZH.md](docs/SKILLS_ZH.md) · [docs/SKILLS.md](docs/SKILLS.md)

---

## MCP 模式

在**相同启动参数**下，stdio 与 Streamable HTTP 暴露**相同工具集**。数据库 NL2SQL 场景通常使用基础只读目录即可。Hosted 暴露 29 项基础目录，并不等同于带 Project 辅助工具的 33 项本地默认目录。

完整工具列表：[docs/MCP_TOOLS_ZH.md](docs/MCP_TOOLS_ZH.md) · [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md)

参数案例与宿主集成契约（中文）：[docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md)

| 形态 | 命令 | 适用 |
| --- | --- | --- |
| **stdio MCP** | `okf --root <bundle> mcp` | Cursor、Claude Desktop、本地 IDE Agent |
| **Streamable HTTP（开发）** | `okf --root <bundle> mcp --http` | 本地 HTTP 客户端调试（默认 loopback） |
| **Streamable HTTP（hosted）** | `okf hosted --root <bundle>` | 团队服务；Bearer 认证 + 不可变知识代际 |

### 工具（29 项基础目录，含 hosted）

| 类别 | 工具 |
| --- | --- |
| **发现** | `list_bundles`、`list_concepts`、`search_concepts`、`get_concept`、`list_types`、`list_tags`、`list_relation_types`、`list_edge_kinds`、`list_remote_bundles` |
| **图与溯源** | `get_graph`、`get_neighbors`、`get_subgraph`、`find_paths`、`graph_summary`、`export_graph`、`get_provenance` |
| **对象查询** | `query_objects` |
| **注册动作** | `list_actions`、`preview_action`、`execute_action`、`get_action_status` |
| **校验与准入** | `validate_bundle`、`validate_project`、`check_v03_migration` |
| **资产与计算** | `read_bundle_asset`、`read_git_source`、`inspect_attested_computation`、`prepare_attested_computation`、`check_computation_receipt` |

**Resources：** `okf-documents` 模板可通过 `okf://` URI 读取已索引的 Markdown 概念。

**目录数量边界：** 上表是 hosted 暴露的 **29 项基础目录**。本地 stdio/HTTP 使用 `--root` 或 `--project` 时会自动启用 authoring store，并额外提供 `okf_validate_concept`、`okf_suggest_concept_path`、`okf_list_proposals`、`okf_get_proposal`，共 **33 项**。全部可选 flag 开启时，再增加 5 项编写工具（`okf_propose_concept`、`okf_propose_update`、`okf_accept_proposal`、`okf_reject_proposal`、`okf_propose_v03_migration`）、1 项计算提案（`okf_propose_attested_computation`）、2 项 Live 批量写入（`okf_validate_changes`、`okf_apply_changes`）和 `load_remote_bundle`，共 **42 项**。Hosted 拒绝这些 flag，保持 29 项。

**对象查询、溯源与动作边界：** `query_objects`、数据对象/计算结果模式的 `get_provenance` 以及动作工具虽在默认目录中注册，但业务能力默认**失败关闭**。嵌入宿主通过 `createMcpServer(bundleArgs, options)` 或 `createState(bundleArgs, options)` 注入依赖：可信身份派生、策略、查询/对象仓库、溯源 provider、服务端注册的动作定义/adapter，以及持久化动作状态/审计存储。主体必须由服务端派生；默认 provider 读取 `context.http.authInfo.subject`，绝不从 MCP 参数取身份。没有注入主体的 stdio 宿主会返回 `principal_required`。仓库没有默认生产查询仓库、没有默认可执行业务 adapter，也不会退化为任意 SQL 或命令。

`query_objects` 要求 Bundle 显式声明精确的 `okf_version: "0.3"`，且只接受一个有效、非 reserved、同时包含 `x-cto-ontology` 与 `x-cto-binding` 的对象定义；策略必须批准投影字段、可筛选字段、稳定键排序、行过滤与最大行数。查询值由仓库绑定为参数。未声明版本的 Bundle 仍可用于基础索引与校验，但不能做对象查询。

`get_provenance` 有三种模式：`uri` 追踪已索引概念/来源链；`typeId` + `objectId` 追踪经授权的数据对象；`resultId` 追踪经授权的计算结果。它绝不拉取外部资源。数据对象与计算结果模式依赖宿主注入的溯源 provider 与策略。

`list_actions` 只返回服务端注册、策略允许且对当前主体与对象可见的动作。`preview_action` 校验输入、权限、当前对象状态与可选 adapter 前置条件，然后记录有时限的预览，不执行动作。`execute_action` 只接受 `{ previewId, idempotencyKey }`，绝不接受 SQL、脚本、URL 或 endpoint。它的 MCP 标注是 `readOnlyHint: false`、`destructiveHint: true`、`idempotentHint: true`、`openWorldHint: false`；标注只是客户端提示，实际授权、审批、预览过期、对象版本、单次消费和幂等重试由服务与业务 adapter 共同强制。预览要求审批时，执行策略必须显式返回 `approved: true`。幂等键的作用域是 `(principal, actionId, idempotencyKey)`。复用同一 `previewId` 与 `idempotencyKey` 会重放同一 `operationId` 并返回 `replayed: true`，不会再次调用 adapter；同一预览换 key，或同一作用域内的 key 用不同预览，都会返回 `idempotency_conflict`。业务 adapter 仍须在后端实施权限、事务与跨进程幂等。`get_action_status` 仅限提交主体并经状态策略授权。

`SQLiteActionStateStore`（Node `node:sqlite`）是可选、可注入的持久化存储，保存预览、操作、幂等领取与审计事件；CLI 不会自动配置它。`test/` 下的 `SQLiteQueryRepository` 与零售动作 adapter 只是契约测试夹具。

**迁移：** `check_v03_migration` 只读，只接受未声明版本且已就绪的 Bundle；已声明 v0.3 时为 no-op，已声明 `0.1`、`0.2` 或其他版本会报 `unsupported_okf_version`。在本地 `--authoring` 下，`okf_propose_v03_migration` 可为未声明且就绪的 Bundle 最多创建一条仅用于审阅的根 `index.md` 提案及一个 `okf-v0.3-admission` manifest。它只添加精确的 `okf_version: "0.3"`，保留原有根元数据与完整正文，绝不接受提案，也不转换概念元数据。详见 [okf-v03-migration](.agents/skills/okf-v03-migration/)。

**NL2SQL 流程：** `$okf-nl2sql` 调用 `search_concepts` → `get_concept` → `get_neighbors`，再结合 business 知识、物理 binding 与 Saved Queries 组装 SQL；仅必要时回退到有界 dbexplain 探测。

可选文件写入/authoring 工具（`okf_propose_*`、`okf_apply_changes`、`load_remote_bundle`）仅在**本地 stdio/HTTP** 且开启额外 flag 时可用；**hosted 省略这些工具**。知识发布使用 `okf knowledge` CLI，不走 MCP 写入。

### stdio（本地 Agent）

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

执行 `npm link` 后：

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

配置了 Bundle root 且不带子命令时，默认也会启动 stdio MCP。

### hosted（Streamable HTTP + rollout）

认证企业模式：MCP 位于 **`/mcp`**，发布 API 位于 **`/v1/rollout/*`**。

```bash
export OKF_READ_TOKEN="<read-token>"
export OKF_ROLLOUT_TOKEN="<rollout-token>"
okf hosted --root /path/to/catalog --host 127.0.0.1 --port 8765
# → http://127.0.0.1:8765/mcp
```

用 **`okf-knowledge-publisher`** Skill 完成 download → dry-run → submit。其他 Agent 通过该 MCP URL 消费已发布知识，并带 `Authorization: Bearer $OKF_READ_TOKEN`。

仅本机调试可用的无认证 HTTP：

```bash
okf --root /path/to/bundle mcp --http --host 127.0.0.1 --port 8765
```

超过 localhost 的使用场景优先选择 **`hosted`**。

---

## 常用 CLI 检查

```bash
okf --root /path/to/bundle validate
okf --root /path/to/bundle search "order state"
okf --root /path/to/bundle concept business/datasets/my-dataset
okf dbexplain inspect --include prod-main
okf dbexplain validate --bundle-root /path/to/database-bundle
```

未声明版本的 Bundle 请走 v0.3 准入流程，不要手改版本元数据：

```text
$okf-v03-migration 检查 /path/to/bundle 是否已准备好声明 OKF v0.3
```

---

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/MCP_TOOLS_ZH.md](docs/MCP_TOOLS_ZH.md) / [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) | MCP 工具 — 传输一致性、profile、完整目录与参数契约 |
| [docs/OKF_V03_MCP_TOOLS_ZH.md](docs/OKF_V03_MCP_TOOLS_ZH.md) | OKF v0.3 对象查询、溯源、动作与迁移契约及案例 |
| [docs/SKILLS_ZH.md](docs/SKILLS_ZH.md) / [docs/SKILLS.md](docs/SKILLS.md) | 内置 Skills — 使用时机与方法 |
| [docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md](docs/OKF_CLI_SOURCE_INSTALL_UPDATE_ZH.md) | 安装、`npm link`、更新、Skill 注册 |
| [docs/USER_GUIDE_ZH.md](docs/USER_GUIDE_ZH.md) | 完整用户手册（hosted、knowledge、MCP 工具、v0.3 流程） |
| [docs/source-runtime-deployment.md](docs/source-runtime-deployment.md) | 不可变运行包、安装、宿主集成与回滚 |
| [okf/bundles/okf-mcp/](okf/bundles/okf-mcp/) | 产品自描述 OKF Bundle（唯一 v0.3 参考包路径） |

---

## 开发

```bash
npm ci
npm test
npm run self:validate
```

---

## 许可证

MIT — 见 [LICENSE](LICENSE)。保留上游 [mfdaves/okf-mcp](https://github.com/mfdaves/okf-mcp) 贡献者署名。
