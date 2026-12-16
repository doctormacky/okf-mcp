# okf-mcp v0.9.0 中文使用手册

> 当前软件 / 包版本为 `0.9.0`（见 `package.json` 与 `okf --version`）；知识格式仅支持 OKF v0.3，两者严格分开。
> 生产部署请固定到经过验证的完整 Git Commit SHA。仓库唯一 OKF v0.3 参考包为 [okf/bundles/okf-mcp/](../okf/bundles/okf-mcp/)。

## 1. 产品角色

`okf-mcp` 可以承担三个角色：

| 角色 | 作用 |
| --- | --- |
| MCP 服务器 | 向 Agent 提供知识搜索、读取、图查询与溯源；宿主集成部署还可提供经授权的对象查询与服务端注册动作 |
| OKF Publisher | 通过 Skill 和 CLI 安全更新知识库 |
| Agent 知识源 | 让业务 Agent 通过 MCP Streamable HTTP 使用知识 |

推荐架构：

```text
发布者
  -> okf knowledge CLI
  -> Rollout API
  -> 不可变 Generation
  -> MCP 索引
  -> Agent 通过 /mcp 查询
```

读写 Token 分开：

```text
OKF_READ_TOKEN      Agent 查询知识
OKF_ROLLOUT_TOKEN   发布者下载和提交知识
```

两个 Token 必须非空且不同。

## 2. v0.9.0 主要能力

- 仅 OKF v0.3；对象查询要求 Bundle 根 `index.md` 显式声明精确字符串 `okf_version: "0.3"`，未声明版本仍可基础索引、校验并进入 v0.3 准入。
- 认证 `hosted` 模式。
- MCP Streamable HTTP。
- 在相同启动参数下，stdio 与本地 Streamable HTTP 暴露相同工具集；Hosted 固定暴露 29 项基础目录，本地默认 33 项，全部可选 flag 开启时为 42 项。
- 有界对象查询、溯源与服务端注册动作契约，业务能力由宿主注入并默认失败关闭。
- 不可变 Generation 和原子发布。
- `okf knowledge` 发布 CLI。
- 内置 `okf-knowledge-publisher` Skill。
- 服务端 dry-run 和有界 Diff。
- Preview 绑定、Revision 冲突检查和幂等重试。
- 发布失败恢复和损坏 Generation 回退。

---

## 3. 安装

### 3.1 环境要求

- Node.js 22 或更高版本
- Git
- 一个 OKF Bundle 目录
- 使用数据库 Bundle 或数据库 Skill 时，`dbexplain >= v0.1.11` 必须已安装到 `PATH`

### 3.2 从源码安装

```bash
git clone https://github.com/doctormacky/okf-mcp.git
cd okf-mcp

# 生产环境请替换为经过验证的完整 Commit SHA
git checkout <commit-sha>

npm ci
npm test
npm run self:validate
npm run package:smoke
npm run pack:check
```

查看版本：

```bash
node bin/okf-mcp.js --version
```

预期输出：

```text
0.9.0
```

`0.9.0` 是软件 / 包版本，不是知识格式版本；当前知识格式仅支持 OKF v0.3。请以 Git 源码安装为准，不要假设 npm 包已经包含这些 OKF v0.3 工具。

### 3.3 配置 `okf` 命令

可以直接执行源码：

```bash
node /opt/okf-mcp/bin/okf-mcp.js --help
```

也可以创建 `/usr/local/bin/okf`：

```bash
#!/usr/bin/env bash
set -euo pipefail
exec node /opt/okf-mcp/bin/okf-mcp.js "$@"
```

验证：

```bash
okf --version
okf knowledge --help
```

没有内部 npm Registry 时，可以在构建机完成验证，再分发包含 `node_modules` 的源码运行目录。详细步骤见 [源码部署说明](source-runtime-deployment.md)。

---

## 4. 准备 OKF Bundle

最小可运行目录只包含两个文件：

```text
/data/catalog/
├── index.md
└── workflows/
    └── cancel-order.md
```

Bundle 根 `index.md`：

```markdown
---
okf_version: "0.3"
---

# Catalog

- [Cancel Order](workflows/cancel-order.md)
```

概念文件 `workflows/cancel-order.md`：

```markdown
---
type: Workflow
title: Cancel Order
description: 订单取消流程。
tags: [orders, cancellation]
---

# Cancel Order

只有未履约订单可以取消。
```

基本规则：

- 普通概念文件必须有 YAML frontmatter。
- `type` 不能为空。
- 路径必须位于 Bundle 内。
- 不要使用隐藏路径、`../` 或符号链接。
- `okf_version` 只能声明在 Bundle 根 `index.md`，且必须使用带引号的精确字符串 `"0.3"`；未加引号的数值 `0.3` 会被拒绝。
- 未声明版本的 Bundle 仍可做基础索引与校验，并可进入 v0.3 准入检查，但对象查询必须显式声明精确的 `okf_version: "0.3"`。
- 已声明的 `0.1`、`0.2` 或其他非 `0.3` 标量会返回 `unsupported_okf_version`；`okf_version` 为数组、`null`、空字符串或对象时返回 `reserved_index_invalid_okf_version`。本运行时不是跨版本读取器。

验证：

```bash
okf --root /data/catalog --strict-links validate
```

未声明版本的 Bundle 不要手改版本元数据：先用 [okf-v03-migration](../.agents/skills/okf-v03-migration/) 或只读 `check_v03_migration` 检查是否就绪；在本地 `--authoring` 下，`okf_propose_v03_migration` 最多创建一条仅用于审阅的根 `index.md` 提案，保留原有根元数据与正文，不转换概念元数据，且必须由人显式接受。详细契约见 [OKF v0.3 MCP 工具及契约](OKF_V03_MCP_TOOLS_ZH.md)。

多个 Bundle 可以使用 `okf.project.yaml`：

```yaml
project: EnterpriseKnowledge
strictLinks: false

bundles:
  - id: app
    root: bundles/app
  - id: data
    root: bundles/data
```

```bash
okf --project /data/knowledge/okf.project.yaml validate
```

---

# 角色一：部署 MCP 服务器

## 5. 启动 Hosted 服务

生产环境推荐使用 `hosted`。它在同一进程中提供：

- MCP Streamable HTTP
- 知识发布 API
- 不可变 Generation
- 当前活动索引

单 Bundle：

```bash
export OKF_READ_TOKEN='请替换为高强度读Token'
export OKF_ROLLOUT_TOKEN='请替换为高强度写Token'

okf hosted --root /data/catalog \
  --host 127.0.0.1 \
  --port 8790
```

Project 模式：

```bash
okf hosted --project /data/knowledge/okf.project.yaml \
  --host 127.0.0.1 \
  --port 8790
```

Hosted 不允许同时启用：

```text
--authoring
--write
--git-commit
--allow-remote-tool
--allow-computation-authoring
```

## 6. Hosted 端点

| 路径 | 用途 | Token |
| --- | --- | --- |
| `/mcp` | MCP Streamable HTTP | 读 Token |
| `/v1/rollout/snapshot` | 下载活动快照 | 读或写 Token |
| `/v1/rollout/status` | 查看当前 Revision | 读或写 Token |
| `/v1/rollout/dry-run` | 服务端预览 | 写 Token |
| `/v1/rollout/submit` | 发布知识 | 写 Token |
| `/health` | 健康检查 | 无 |

健康检查：

```bash
curl http://127.0.0.1:8790/health
```

Token 规则：

- MCP 只接受 `OKF_READ_TOKEN`。
- `OKF_ROLLOUT_TOKEN` 不能调用 MCP。
- dry-run 和 submit 只接受写 Token。
- Token 不要写入 Git、Bundle、Skill 或命令参数。

## 7. TLS 和反向代理

内置 Hosted 服务只提供 HTTP。生产环境建议让它绑定 `127.0.0.1`，再通过 Nginx 或企业网关提供 HTTPS。

Nginx 示例：

```nginx
location / {
    proxy_pass http://127.0.0.1:8790;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Authorization $http_authorization;
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

## 8. 其他 MCP 模式

本地 stdio：

```bash
okf --root /data/catalog mcp
```

本机 Streamable HTTP 测试：

```bash
okf --root /data/catalog mcp --http \
  --host 127.0.0.1 \
  --port 8766
```

地址：

```text
http://127.0.0.1:8766/mcp
```

`mcp --http` 没有 Hosted 的认证和发布 API，不建议用于生产。非 Loopback 地址默认被拒绝；`--insecure-http` 会关闭该保护。

## 9. MCP Tools

在相同启动参数下，stdio 与本地 Streamable HTTP 暴露相同工具集。Hosted 固定暴露 **29 项基础目录**；本地 stdio/HTTP 使用 `--root` 或 `--project` 时默认 **33 项**；全部可选 flag 开启时最多 **42 项**。Hosted 拒绝这些 flag，保持 29 项。

### 9.1 29 项基础目录（含 Hosted）

| 类别 | 工具 |
| --- | --- |
| **发现** | `list_bundles`、`list_concepts`、`search_concepts`、`get_concept`、`list_types`、`list_tags`、`list_relation_types`、`list_edge_kinds`、`list_remote_bundles` |
| **图与溯源** | `get_graph`、`get_neighbors`、`get_subgraph`、`find_paths`、`graph_summary`、`export_graph`、`get_provenance` |
| **对象查询** | `query_objects` |
| **注册动作** | `list_actions`、`preview_action`、`execute_action`、`get_action_status` |
| **校验与准入** | `validate_bundle`、`validate_project`、`check_v03_migration` |
| **资产与计算** | `read_bundle_asset`、`read_git_source`、`inspect_attested_computation`、`prepare_attested_computation`、`check_computation_receipt` |

**Resources：** `okf-documents` 模板可通过 `okf://` URI 读取已索引的 Markdown 概念。

### 9.2 33/42 项本地扩展

本地 `--root` 或 `--project` 启动时会自动启用 authoring store，并额外提供 `okf_validate_concept`、`okf_suggest_concept_path`、`okf_list_proposals`、`okf_get_proposal`，共 **33 项**。

全部可选 flag 开启时，再增加 9 项：

- 5 项编写工具：`okf_propose_concept`、`okf_propose_update`、`okf_accept_proposal`、`okf_reject_proposal`、`okf_propose_v03_migration`；
- 1 项计算提案：`okf_propose_attested_computation`；
- 2 项 Live 批量写入：`okf_validate_changes`、`okf_apply_changes`；
- 1 项运行时远程加载：`load_remote_bundle`。

合计 **42 项**。这些写入与运行时加载工具仅在本地 stdio/HTTP 且开启对应 flag 时可用；Hosted 拒绝这些 flag，并省略全部本地扩展，保持 **29 项**。

### 9.3 六工具使用边界

`query_objects`、数据对象/计算结果模式的 `get_provenance` 以及动作工具虽在默认目录中注册，但业务能力默认**失败关闭**。嵌入宿主通过 `createMcpServer(bundleArgs, options)` 或 `createState(bundleArgs, options)` 注入可信主体派生、策略、查询/对象仓库、溯源 provider、服务端注册的动作定义/adapter，以及持久化动作状态/审计存储。主体必须由服务端派生；默认 provider 读取 `context.http.authInfo.subject`，绝不从 MCP 参数取身份。没有注入主体的 stdio 宿主会返回 `principal_required`。仓库没有默认生产查询仓库、没有默认可执行业务 adapter，也不会退化为任意 SQL 或命令。

- **`query_objects`**：要求 Bundle 根 `index.md` 显式声明精确字符串 `okf_version: "0.3"`，且只接受一个有效、非 reserved、同时包含 `x-cto-ontology` 与 `x-cto-binding` 的对象定义；策略必须批准投影字段、可筛选字段、稳定键排序、行过滤与最大行数。查询值由仓库绑定为参数。未声明版本的 Bundle 可用于基础索引与校验，但不能执行对象查询。
- **`get_provenance`**：支持三种模式。`uri` 追踪已索引概念/来源链；`typeId` + `objectId` 追踪经授权的数据对象；`resultId` 追踪经授权的计算结果。它不拉取外部资源；数据对象与计算结果模式依赖宿主注入的溯源 provider 与策略。
- **`list_actions`**：只返回服务端注册、策略允许且对当前主体与对象可见的动作。
- **`preview_action`**：校验输入、权限、当前对象状态与可选 adapter 前置条件，然后记录有时限的预览，不执行动作。
- **`execute_action`**：只接受 `{ previewId, idempotencyKey }`，绝不接受 SQL、脚本、URL 或 endpoint。MCP 标注为 `readOnlyHint: false`、`destructiveHint: true`、`idempotentHint: true`、`openWorldHint: false`；标注只是客户端提示，授权、审批、预览过期、对象版本、单次消费和幂等重试由服务与业务 adapter 共同强制。预览要求审批时，执行策略必须显式返回 `approved: true`。幂等键作用域为 `(principal, actionId, idempotencyKey)`；同一 `previewId` 与 `idempotencyKey` 重放同一 `operationId` 并返回 `replayed: true`，不会再次调用 adapter；同一预览换 key，或同一作用域内 key 用不同预览，都会返回 `idempotency_conflict`。业务 adapter 仍须在后端实施权限、事务与跨进程幂等。
- **`get_action_status`**：仅限提交主体并经状态策略授权，返回对应 `operationId` 的状态、结果或错误摘要。

`SQLiteActionStateStore`（Node `node:sqlite`）是可选、可注入的持久化存储，保存预览、操作、幂等领取与审计事件；CLI 不会自动配置它。`test/` 下的 `SQLiteQueryRepository` 与零售动作 adapter 只是契约测试夹具。

### 9.4 OKF v0.3 版本准入

`check_v03_migration` 只读，只接受未声明版本且已就绪的 Bundle；已声明 v0.3 时为 no-op，已声明 `0.1`、`0.2` 或其他版本会报 `unsupported_okf_version`。在本地 `--authoring` 下，`okf_propose_v03_migration` 可为未声明且就绪的 Bundle 最多创建一条仅用于审阅的根 `index.md` 提案及一个 `okf-v0.3-admission` manifest。它只添加精确的 `okf_version: "0.3"`，保留原有根元数据与完整正文，绝不接受提案，也不转换概念元数据。提案必须由人显式接受。详见 [okf-v03-migration](../.agents/skills/okf-v03-migration/) 与 [OKF v0.3 MCP 工具及契约](OKF_V03_MCP_TOOLS_ZH.md)。

知识发布统一使用 `okf knowledge` CLI，不走 MCP 写入。

---

# 角色二：发布 OKF 知识

## 10. 发布流程

内置 Skill：

```text
.agents/skills/okf-knowledge-publisher/SKILL.md
```

标准流程：

```text
download
  -> enrich
  -> server dry-run
  -> explicit confirmation
  -> submit
  -> MCP verify
```

## 11. 下载当前知识

```bash
export OKF_ROLLOUT_TOKEN='publisher-write-token'

okf knowledge download \
  --url https://knowledge.internal.example \
  --out ./okf-work
```

多个 Bundle 时：

```bash
okf knowledge download \
  --url https://knowledge.internal.example \
  --bundle app \
  --out ./okf-work
```

工作区会生成 `.okf-knowledge.json`，用于保存 Revision、Preview 和幂等信息。它不保存 Token，也不要手工修改。

## 12. 编辑知识

在工作区中创建、修改或删除 Markdown 文件。

注意：

- 删除文件表示请求删除远端概念。
- 不要使用符号链接。
- 不要编造来源、Schema、URL 或业务事实。
- 保留不认识的 frontmatter 扩展字段。

## 13. 服务端 Dry-run

```bash
okf knowledge submit \
  --workspace ./okf-work \
  --dry-run
```

服务端会返回：

- 新增、修改和删除的文件
- OKF 验证结果
- 有界 `diffText`
- Preview ID
- Candidate Digest
- Preview 过期时间

默认限制：

```text
每文件 Diff 最多 8 KiB
总 Diff 最多 64 KiB
Preview 有效期 15 分钟
```

如果 Diff 被截断，应额外检查完整文件。

## 14. 确认并提交

```bash
okf knowledge submit \
  --workspace ./okf-work \
  --preview-id <preview-id> \
  --message "补充订单取消流程"
```

CLI 会再次显示服务端 Diff，并要求输入 `y` 或 `yes`。

如果 Preview 后工作区发生变化，需要重新 dry-run。

自动化可以显式使用 `--yes`，但它不会绕过 Preview、Revision、Digest、验证或幂等检查。

## 15. 处理 409 冲突

收到 `409 Conflict` 时：

1. 停止提交。
2. 重新下载最新快照。
3. 合并本地修改。
4. 重新 dry-run。
5. 重新人工确认。
6. 使用新的 Preview 提交。

不要强制覆盖。当前没有 `--force`，也没有服务器端自动合并。

## 16. 发布后验证

查看状态：

```bash
okf knowledge status \
  --url https://knowledge.internal.example \
  --bundle app \
  --json
```

然后通过 MCP 调用：

```text
get_concept
search_concepts
get_neighbors 或 get_graph
```

如果 submit 已成功但 MCP 暂时不可用，不要重复提交。记录已发布 Revision，稍后重新验证。

---

# 角色三：配置 Agent 使用知识

## 17. Streamable HTTP 配置

不同 Agent 平台的配置格式可能不同。常见形式：

```json
{
  "mcpServers": {
    "okf": {
      "transport": "streamable-http",
      "url": "https://knowledge.internal.example/mcp",
      "headers": {
        "Authorization": "Bearer <OKF_READ_TOKEN>"
      }
    }
  }
}
```

有些客户端不需要 `transport` 字段，请以客户端文档为准。

必须满足：

- URL 指向 `/mcp`。
- 使用 MCP Streamable HTTP。
- 请求带 `Authorization: Bearer <OKF_READ_TOKEN>`。
- 不要给业务 Agent 配置 `OKF_ROLLOUT_TOKEN`。

## 18. stdio 配置

```json
{
  "mcpServers": {
    "okf": {
      "command": "node",
      "args": [
        "/absolute/path/to/okf-mcp/bin/okf-mcp.js",
        "--root",
        "/absolute/path/to/catalog",
        "mcp"
      ]
    }
  }
}
```

## 19. 推荐查询顺序

```text
list_bundles
  -> search_concepts 或 list_concepts
  -> get_concept
  -> get_neighbors 或 get_graph
  -> get_provenance
```

MCP 客户端会自动处理初始化、工具发现和资源读取，不建议用普通 `curl` 手工模拟完整 MCP 会话。

---

## 20. Generation 和备份

Hosted 使用不可变 Generation 提供知识，不会持续读取原始 Bundle Root。

默认目录：

```text
Root 模式:    <root父目录>/.<root目录名>.okf-generations
Project 模式: <project-root>/.okf-generations
```

发布时会验证完整候选，然后原子切换活动 Generation 和 MCP 索引。

注意：

- 当前 Hosted CLI 默认不会把发布内容回写到原始 Bundle Root。
- 备份和状态检查应以 Generation Store 为准。
- 活动 Generation 损坏时会尝试回退。
- 全部 Generation 损坏时 Hosted 拒绝启动。
- 默认保留数量有限，不能替代正式备份。

## 21. 数据库直接生成 OKF Bundle

安装并配置 dbexplain v0.1.11 或更高版本后，先检查运行时和配置选择。兼容的
未来版本无需更新 okf-mcp；CLI/JSON 契约变化时会返回 issue 地址。Agent 不读取
`.env.dbexplain` 内容；显式配置文件通过子进程环境变量传递：

```bash
dbexplain --version
okf dbexplain --help
okf dbexplain inspect --include prod-main
okf dbexplain check --include prod-main
```

配置中的每个 SQL DSN 都必须有唯一且稳定的 `?label=`。一个同步可以选择多个
label，生成一个专用 Bundle。首版 query-ready 生成支持 MySQL、PostgreSQL、
GaussDB、SQLite 和 Oracle；其他数据库类型会在写入前失败。

先做不写文件的预览：

```bash
okf dbexplain sync \
  --include prod-main \
  --bundle-root /data/okf/prod-database \
  --generated-at 2026-08-25T09:00:00Z \
  --dry-run
```

确认 `changes`、声明/推断关系数量、Observation 刷新数和 OKF 验证结果后，用原
参数和 `planDigest` 写入：

```bash
okf dbexplain sync \
  --include prod-main \
  --bundle-root /data/okf/prod-database \
  --generated-at 2026-08-25T09:00:00Z \
  --expect-plan sha256:<plan-digest>

okf dbexplain validate --bundle-root /data/okf/prod-database
```

apply 会重新采集。只有运行指标变化时 Observation 使用最新值；结构或关系变化
会返回 `planChanged: true` 并保持旧 Bundle 不变，需要重新 dry-run 和确认。

生成结果的核心边界：

- 表路径为 `tables/<label>/<namespace>/<table>.md`，仅在碰撞时追加 hash。
- Table 带 binding v2、方言化 source 和逐列 SQL 标识符；声明 FK 带结构化 Join
  模板和机械校验的 cardinality。
- 推断引用是 `draft` 且未验证，不是批准的业务 Join。
- 行数、容量、运行统计和诊断与 Table Schema 分离。
- 消失对象保留并标记 `deprecated`，再次出现时恢复原身份。
- 不保存原始 JSON、DSN、主机、凭据、Sample Rows 或配置内容。
- 物理目录按 label/database 生成分层 reserved indexes；overlay 只生成空索引，模板留在 Skills，避免污染 MCP 搜索。
- `semantic.profile: dbexplain-okf-v1` 是原样保存的扩展；同一知识同时投影到现有 `relations` 和 Markdown body，通用 okf-mcp 无需理解数据库字段。
- Agent 生成的 Saved Query 必须先经 `dbexplain execute` 成功执行并由用户确认，再记录 SQL digest verification；结果行不进入 Bundle。
- 物理事实同步、Business 知识丰富和真实问数是可独立安装的能力；任何 Skill 都不假设其它 Skill 已安装。

## 22. 常见错误

| 错误 | 原因 | 处理 |
| --- | --- | --- |
| `401` | 没有 Token | 配置正确的 Token |
| `403` | Token 错误或角色不对 | MCP 用读 Token，发布用写 Token |
| `409` | Revision、Preview 或幂等冲突 | 重新下载并 dry-run |
| `422` | Preview、Digest、路径或验证失败 | 按错误详情修复 |
| `404` | Bundle、Preview 或资源不存在 | 用 `list_bundles` 核对 |
| Preview expired | 超过 15 分钟 | 重新 dry-run |
| Diff truncated | Diff 超过限制 | 检查完整文件 |
| MCP 无法连接 | URL、TLS、代理或 Token 错误 | 检查 `/mcp` 和读 Token |
| 修改 Root 不生效 | Hosted 不监听 Root | 使用 Publisher 流程 |
| Hosted 拒绝启动 | Generation 损坏 | 从备份恢复 |
| 请求过大 | 超过 8 MiB | 减少内容或拆分 Bundle |

## 23. 生产检查清单

- [ ] 固定到完整 Git Commit SHA。
- [ ] `npm test` 通过。
- [ ] `npm run self:validate` 通过。
- [ ] `npm run package:smoke` 通过。
- [ ] `npm run pack:check` 通过。
- [ ] Hosted 绑定 Loopback，并通过 HTTPS 暴露。
- [ ] 读写 Token 非空且不同。
- [ ] Agent 只有读 Token。
- [ ] Publisher 只有写 Token。
- [ ] Generation Store 已备份。
- [ ] submit 后 MCP 能读取新内容。
- [ ] 重启后仍使用相同活动 Revision。

## 24. 当前限制

- Hosted 是单进程、单写入者服务。
- 不支持多个写实例共享 Generation Store。
- 不支持分布式锁和服务器端自动合并。
- 请求体默认上限为 8 MiB。
- 一次候选最多 5000 个 Markdown 文件。
- 没有内置 TLS。
- 没有向量数据库或 Embedding 服务。
- Hosted 不开放 MCP 写工具和运行时远程 Bundle 加载。
- Attested Computation 仅做静态检查，不执行计算。

## 25. 版本和上游

当前软件 / 包版本：

```text
0.9.0
```

该版本号来自 `package.json` 与 `okf --version`，不是知识格式版本。知识格式仅支持 OKF v0.3：Bundle 根 `index.md` 可用精确字符串 `okf_version: "0.3"` 显式声明；未声明版本仍可做基础索引、校验并进入 v0.3 准入，但对象查询必须显式声明。已声明的 `0.1`、`0.2` 或其他非 `0.3` 标量会返回 `unsupported_okf_version`；数组、空值、空字符串或对象会返回 `reserved_index_invalid_okf_version`。

外部 `dbexplain` CLI 使用独立的版本边界：数据库 Bundle 生成与探测要求 `dbexplain >= v0.1.11`。

仓库唯一 OKF v0.3 参考包为 [okf/bundles/okf-mcp/](../okf/bundles/okf-mcp/)。生产部署请使用 `0.9.0 + 完整 Git Commit SHA`。

本 fork 基于：

```text
https://github.com/mfdaves/okf-mcp
```

项目继续遵循 MIT License，并保留原项目及贡献者署名。
