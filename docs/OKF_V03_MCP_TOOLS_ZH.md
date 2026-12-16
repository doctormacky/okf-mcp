# OKF v0.3 本体 MCP 工具契约

本文档描述本地 okf-mcp 对 OKF v0.3 Bundle 的支持和六个通用 MCP 工具。软件包版本 `0.9.0` 与知识格式版本相互独立，`package.json` 中的软件包版本不代表 OKF 格式版本。

## 1. 版本和 Bundle 规则

运行时只把 Bundle 根 `index.md` 中解析为 YAML 字符串的 `okf_version: "0.3"` 识别为 OKF v0.3。基础校验（如 `validate_bundle`）允许未声明版本：未声明 `okf_version` 且没有其他结构错误的 Bundle 可以通过基础校验。`query_objects` 采用更严格的规则，要求对象类型所在 Bundle 显式声明且识别为 `"0.3"`；未声明时返回 `unsupported_bundle_version`。

显式声明 `0.1`、`0.2`、数值 `0.3` 或其他非 `"0.3"` 值没有兼容路径，返回 `unsupported_okf_version`；`null`、空字符串、数组或对象等无效声明返回 `reserved_index_invalid_okf_version`，对象查询同样拒绝。普通 Markdown 文件缺少 `type` 时作为非概念文档跳过，不会被当成对象。

本体对象使用项目扩展字段 `x-cto-ontology`，物理绑定使用 `x-cto-binding`。OKF 允许消费者保留扩展字段；它们不是 OKF v0.3 核心字段，也不由格式本身规定 SQL 执行。MCP 运行时只把已声明、已绑定并经权限策略批准的对象字段交给查询仓库。

## 2. 六个稳定工具

工具名保持固定，增加对象、指标或动作时通过 ID 选择定义，不为每个指标或动作生成一个 MCP 工具。

| 工具 | 核心参数 | 返回内容 |
| --- | --- | --- |
| query_objects | 必填 `typeId`；可选 `fields`、结构化 `filters`、`limit`（1–200，默认 50）、`cursor` | 一页对象实例、字段列表、`hasMore` 及不透明签名游标 `nextCursor` |
| get_provenance | `uri`，或 `typeId + objectId`，或 `resultId`；可选 `maxNodes`，概念模式另支持 `maxDepth`（0–10）和 `includeExternal` | 概念来源子图，或经授权的数据对象/计算结果来源链 |
| list_actions | 必填 `typeId`、`objectId` | 当前主体可见的已注册动作、参数契约、前置条件可用状态及 `objectVersion` |
| preview_action | 必填 `actionId`、`objectId`；可选 `inputs` | 影响预览、对象版本、输入摘要、`previewId`、`requiredApprovals` 和过期时间；不会执行动作 |
| execute_action | 必填 `previewId`、`idempotencyKey` | `operationId`、`actionId`、`objectId`、状态和 `replayed` 标记 |
| get_action_status | 必填 `operationId` | 仅限所属主体的操作状态、结果或错误摘要 |

`execute_action` 的输入 Schema 不接受 SQL、脚本、URL 或 endpoint。`idempotencyKey` 必须是 1–128 个安全 ASCII 字符，匹配 `[A-Za-z0-9._:-]+`。动作执行工具带有 MCP `destructiveHint`；该标注是客户端提示，实际授权必须在策略和业务 adapter 中执行。

### 2.1 参数示例

以下均为 MCP `tools/call` 的 `arguments`，对象、字段、动作和结果命名与 `test/mcp-query-actions.test.js` 的零售测试一致。

1. `query_objects`：按逻辑字段查询 `retail.Order`。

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

`fields` 最多 50 个；`filters` 最多 20 条，操作符为 `eq`、`ne`、`contains`、`in`、`gt`、`gte`、`lt`、`lte`、`isNull`、`isNotNull`，其中 `in` 接收 1–100 个标量值。翻页时保持 `typeId`、`fields`、`filters`、`limit` 不变，并将上一页响应的 `nextCursor` 作为下一页请求的 `cursor` 入参；任何范围变化都会返回 `cursor_mismatch`。

2. `get_provenance` 的三种模式（互斥，不要混传参数）：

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

`uri` 模式读取本地索引中的概念和 source 关系，`maxNodes` 上限 1000，不会抓取外部资源；`includeExternal: true` 只把外部/不透明叶子作为记录返回。`typeId + objectId` 模式返回 `kind: "data_object"`，`resultId` 模式返回 `kind: "computation_result"`；这两种模式只接受 `maxNodes`（实现上限 500），并要求 `policy.authorizeProvenance` 与 `provenanceProvider`。

3. `list_actions`：

```json
{
  "typeId": "retail.Order",
  "objectId": "O1"
}
```

4. `preview_action`：

```json
{
  "actionId": "retail.cancelOrder",
  "objectId": "O1",
  "inputs": { "reason": "customer request" }
}
```

`inputs` 必须符合服务端注册动作的参数 Schema；示例中额外的 `sql`、`endpoint` 等未知字段会在调用 adapter 前被拒绝。

5. `execute_action`：

```json
{
  "previewId": "<preview_action 返回的 previewId>",
  "idempotencyKey": "cancel-O1-001"
}
```

6. `get_action_status`：

```json
{
  "operationId": "<execute_action 返回的 operationId>"
}
```

## 3. 字段映射

零售测试中的对象定义与物理绑定节选如下：

```yaml
type: ObjectType
title: Order
x-cto-ontology:
  id: retail.Order
  key: id
  properties:
    id: { type: string, required: true }
    customerId: { type: string, required: true }
    status: { type: string, required: true, enum: [paid, cancelled] }
    amountFen: { type: integer, required: true }
x-cto-binding:
  source: retail_demo
  dataset: orders
  fields: { id: order_id, customerId: customer_id, status: order_status, amountFen: amount_fen }
```

| Bundle 声明 | MCP / 查询计划映射 |
| --- | --- |
| `x-cto-ontology.id` | `typeId`，例如 `retail.Order` |
| `x-cto-ontology.properties` | `fields`、`filters[].field` 使用的逻辑属性名及类型声明；只有已授权字段可用于投影或过滤 |
| `x-cto-ontology.key` | 稳定排序键；必须已声明并绑定到物理列 |
| `x-cto-binding.source` | `plan.source`（来源标识，可为空） |
| `x-cto-binding.dataset` | `plan.dataset` |
| `x-cto-binding.fields.<字段>` | 逻辑属性到物理列的映射，生成 `plan.fields[].column`、`plan.filters[].column` 和 `plan.orderBy.column` |
| MCP `filters` / 策略 `rowFilters` | 归一化为 `plan.filters` / `plan.rowFilters`；值只作为参数绑定，不拼接 SQL |
| 查询仓库返回 | `rows` 中每行按逻辑属性名返回，例如 `{ "id": "O1", "amountFen": 12900 }` |

`dataset` 和每个物理列名必须是简单标识符 `[A-Za-z_][A-Za-z0-9_]*`；每个绑定属性必须在 `properties` 中声明，`key` 必须绑定，且至少有一个已绑定属性。MCP 输入只使用逻辑属性名，查询仓库只执行服务端生成的结构化计划，并负责参数绑定及标识符校验/引用。

策略 `authorizeQuery` 需要返回允许标记及 `fields`；它还可返回 `filterFields`（默认同 `fields`）、`orderFields`（默认同 `fields`，必须包含对象 key）、`rowFilters` 和 `maxLimit`（最多 200）。请求字段必须属于授权投影，过滤字段必须属于授权过滤字段。

## 4. 宿主依赖名

`createMcpServer(bundleArgs, options)` 与 `createState`／`createStateAsync` 接受以下查询和动作依赖：

```js
{
  queryActionService,   // 可选：整体替换内置 QueryActionService
  queryRepository,      // query(plan)
  policy,               // authorizeQuery / authorizeProvenance / authorizeAction / authorizeActionExecution / authorizeActionStatus
  objectRepository,     // get({ typeId, objectId }) => { typeId, objectId, values, version? }
  actionDefinitions,    // Array<{ id, typeId, adapter, title?, description?, parameters?, constraints? }>
  actionAdapters,       // { [adapterId]: { preview, execute, check?, getStatus? } }
  provenanceProvider,   // getObjectProvenance / getResultProvenance
  actionStateStore,     // preview、幂等和 operation 的持久化存储；claimIdempotency 必须原子领取
  actionAuditStore,     // append(auditEvent)
  auditStore,           // actionAuditStore 的兼容回退名
  principal,            // 可信的固定身份
  principalProvider,    // (context) => subject；HTTP 默认读取 context.http.authInfo.subject
  previewTtlMs,         // 预览有效期，默认 60000 ms，最大 900000 ms
  clock,                // () => Date 或 Date，用于预览和审计时间
  cursorSecret,         // 游标 HMAC 密钥；未提供时使用每进程随机密钥，跨重启分页需固定该值
}
```

`actionStateStore` 需提供 `getPreview`/`putPreview`、`getIdempotency`/`claimIdempotency`/`putIdempotency`、`getOperation`/`putOperation` 等方法；`SQLiteActionStateStore` 是内置的持久化状态/审计实现，可传入 SQLite 文件路径或现有 `DatabaseSync`。`actionAuditStore` 在 `preview_action` 和 `execute_action` 中是必需依赖。

策略需返回 `allow: true` 或 `allowed: true`（`authorizeQuery` 还要返回 `fields`）；缺少策略、仓库、对象定义、字段授权、认证主体、动作 adapter、状态存储或审计存储时，调用失败关闭。`principal` 与 `principalProvider` 都是服务端可信身份来源，不能由模型参数自行声明。

## 5. 审批和幂等范围

审批由动作 adapter 的只读 `preview` 产生：`impact.requiredApprovals` 是可选字段，提供时必须为数组，省略时默认为 `[]`，并在 `preview_action` 响应中返回。执行时 `policy.authorizeActionExecution` 会收到主体、动作、对象版本、输入、`previewId`、预览摘要、`inputDigest` 和 `requiredApprovals`。当 `requiredApprovals` 非空时，策略必须显式返回 `approved: true`，且不能同时为 `allow: false` 或 `allowed: false`；否则返回 `action_policy_denied`。服务不运行独立审批流，也不自动批准；`requiredApprovals` 会写入操作记录并传给 adapter。

预览与主体、`actionId`、`objectId`、`objectVersion`、归一化输入、`inputDigest` 和有效期绑定。`execute_action` 在调用 adapter 前重新校验权限、输入摘要、有效期、当前对象版本和前置条件：过期返回 `preview_expired`，对象已变化返回 `preview_stale`；其他主体无法使用该预览或读取该操作（返回 `preview_not_found`／`operation_not_found`）。`get_action_status` 还会调用 `policy.authorizeActionStatus`。

幂等键的服务端作用域是 `principal + actionId + idempotencyKey` 的摘要（不包含 `objectId`），载荷摘要是 `previewId + inputDigest`。同一主体、动作、幂等键和相同预览/载荷的重试返回既有 `operationId`，标记 `replayed: true`，不会再次调用 adapter；相同作用域但不同预览/输入，或同一预览换用不同幂等键，均返回 `idempotency_conflict`（后者带 `preview_already_consumed`）。不同主体或不同动作拥有独立键空间。`claimIdempotency` 必须原子领取；adapter 还会收到 `idempotencyKey` 和 `operationId`，必须在业务后端再次实施权限、事务和幂等，防止跨进程重试产生重复副作用。

操作状态为 `accepted`、`running`、`succeeded` 或 `failed`。adapter 可实现可选的 `getStatus`；`get_action_status` 会对非终态操作查询并持久化更新后的状态、结果或错误摘要。

## 6. 测试命令与界限

下面的定向测试覆盖版本声明、严格对象查询、字段映射、分页与权限、六个 MCP 工具、三种溯源模式、审批、幂等、预览失效和 SQLite 状态存储：

    node --test test/conformance.test.js test/query-actions.test.js test/mcp-query-actions.test.js test/action-reliability.test.js test/sqlite-action-state-store.test.js

完整仓库回归：

    npm test

`test/sqlite-query-repository.js` 中的 `SQLiteQueryRepository` 和零售动作 adapter 只用于验证契约，不代表已经连接订单或其他生产业务服务；仓库没有为业务数据库内置通用生产连接器，也没有默认注册可写业务 adapter。`get_provenance` 从不抓取外部资源；`execute_action` 的 `destructiveHint` 只是客户端提示。生产开放对象查询或动作前，宿主仍须提供经审核的查询仓库与业务 adapter、认证主体、授权策略、原子幂等状态存储和审计存储。
