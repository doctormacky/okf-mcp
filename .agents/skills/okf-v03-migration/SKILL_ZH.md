---
name: okf-v03-migration
description: Use this skill when checking whether an undeclared OKF bundle is ready for an explicit v0.3 version declaration, diagnosing migration blockers, or requesting a single review-only root index.md declaration proposal for human approval.
---

# 为未声明 Bundle 准备显式 OKF v0.3 版本声明

此技能检查未声明版本的 Bundle，并在满足条件时只申请一个供人工复核的提案，将版本声明添加到 Bundle 根 `index.md`。它不转换旧元数据、不重写 Concept，也不接受提案。检查器只读；提出提案时会把迁移 manifest 和提案写入 proposal store，只有明确接受提案才会修改 Bundle。详细规则和返回字段见 [references/version-declaration.md](references/version-declaration.md)。

## 版本规则

唯一可接受的声明是带引号的 YAML 字符串 `"0.3"`：

```yaml
okf_version: "0.3"
```

未加引号的 YAML 数字 0.3 会被解析为数字，并以 `unsupported_okf_version` 明确拒绝。数组、null、布尔值、空字符串及其他标量同样被拒绝。已声明 `"0.1"`、`"0.2"` 或其他版本的 Bundle 均不受支持；本技能不进行跨版本转换。

只有 Bundle 根 `index.md` 可以声明 `okf_version`。嵌套 `index.md` 和所有 `log.md` 都不得带 frontmatter。

## 检查与分类

提出任何提案前先调用 `check_v03_migration`。它只读（`readOnly: true`、`writesPerformed: false`），不会创建提案或写入任何文件。读取嵌套的 `readiness` 字段，而不是顶层同名字段：

- `readiness.alreadyDeclared`
- `readiness.versionDeclaration`
- `readiness.rootIndexPresent`

根据返回的分类处理：

- `v0.3`：Bundle 已声明且有效（`readiness.alreadyDeclared: true`、`readiness.versionDeclaration: false`），属于合法 no-op，不得创建提案。
- `blocked`：停止，报告全部阻断项，不提出提案，也不绕过阻断。
- `undeclared`：仅当报告没有阻断项且 `readiness.versionDeclaration: true`（同时要求 `readiness.rootIndexPresent: true`）时才能继续。

阻断项包括：不受支持的版本声明；非保留文档和 Concept 上的 error 级规范或 v0.3 诊断；除版本不受支持以外的保留文档规范错误；根索引错误；error 级或使项目失效的项目诊断；任何 `asset_*` warning；调用方提供的阻断项；按大小写归一化后的 ID、alias 或 alias/ID 冲突；缺少根 `index.md`。

## 只提出版本声明

调用 `okf_propose_v03_migration` 和 `okf_accept_proposal` 的 MCP server 必须以 `--authoring` 启动；未启用 authoring 时这些工具不可用。

仅对符合条件的 `undeclared` Bundle（`readiness.versionDeclaration: true`）调用 `okf_propose_v03_migration`。成功时返回 `{ created: true, manifest, proposals }`，并在 proposal store 中持久化一个迁移 manifest 和一个提案。此准入步骤会写入 proposal store 文件，但不会修改任何 Bundle 文件。

计划字段位于 `manifest.plan.versionDeclaration`，不属于该提案：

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

真正的 `proposals[0]` 是一个 `migration_index` 提案，并没有 `kind` 字段。确认它的关键字段：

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

存储记录还包含常规提案元数据、候选 Markdown 和校验字段。保留 `proposals[0].id` 供复核和接受使用。如果 `created` 为 false，不得请求接受：`noChange: true` 是合法 no-op；否则报告 `plan.report.blockers` 中的阻断项。

提案必须保留现有根 `title`、`description`、`license`、扩展字段和完整 Markdown 正文。它不得创建 Concept 提案、重写或转换 Concept、修改 ID 或 alias，也不得修改 Bundle 文件。只有接受提案才会修改 Bundle。

旧 `timestamp` 和 `Citations` 字段不会被转换，不会产生提案或阻断项，也不构成 v0.3 verification 或 trust。

## 人工接受与重新验证

将提案 diff 展示给人工复核。必须由人明确接受，并在启用了 `--authoring` 的 MCP server 上调用 `okf_accept_proposal`，传入 `proposals[0].id`。迁移工具本身从不接受提案。

接受 `migration_index` 提案时会重新校验该提案，并检查当前根 `index.md` 的 revision。只有明确接受成功后才写入 Bundle 的根 `index.md`；发生冲突或校验失败时不会修改 Bundle。

接受后再次运行完整 Bundle 校验。只有校验成功后才能报告符合 OKF v0.3。报告 Bundle、分类、阻断项或 no-op 状态、提案 ID、接受状态和最终校验结果。
