# CLI 工作流参考

## 对象与权限

- **Definition 和 Revision**。Definition 持有目前对外使用的 Revision。Revision 保存不可变配置。每次草稿、发布和回滚都从服务端重新读取 `generation`。模型可继承平台默认路由，也可固定供应商、供应商版本与模型 ID。
- **工具与 Skill**。内置工具、已发布外部工具和客户端工具是不同来源。外部工具绑定已发布版本 ID，Skill 按 `skillId + version` 固定。hoox 里运行的领域 Skill 负责业务方法，开发客户端里的 `hoox-admin` Skill 负责后台操作。
- **Tenant 与 Run**。工作区是租户边界。Run 创建时固定 Agent Revision，Attempt 表示一次实际执行。通过 Playground 或评测生成的 Run 和真实用户流量可分别观测。历史筛查只处理终态的 `normal` 和 `api` Run。

使用个人空间工作流授权创建的 Agent 在发布后可由该空间的公开 API Key 显式选择。验收使用隔离空间已获授权的集成 Key，先创建带 `agentDefinitionId` 的 Thread，再创建 Run。对话数据使用合成内容，保留正常来源 `api`。工作台当前绑定的 Agent 由开发者在后台决定。

## 常用操作

运行 `hoox --help` 查当前版本支持的子命令。写请求用 `--input <file.json>`，文件字段以 [管理 API OpenAPI](https://github.com/hooxing/hoox/blob/main/docs/reference/openapi/admin-v1.json) 为准。查询参数用 `--query 字段=值`。也可用 [Agent YAML 格式](https://github.com/hooxing/hoox/blob/main/docs/reference/agent-configuration.md)。

| 动作 | 命令 |
| --- | --- |
| 看权限和目录 | `hoox auth status`、`hoox agent list`、`hoox catalog models`、`hoox catalog tools`、`hoox catalog workspaces` |
| 试跑 | `hoox playground start --input playground.json`，用 `hoox playground status <tenantId> <runId> --wait` 等回执。 |
| 评测 | `hoox eval create --input suite.json`，接着用 `hoox eval save-cases <suiteId> --input cases.json` 保存合成用例。`hoox eval start <suiteId> --input launch.json --json` 固定 `expectedContentVersion`、目标 Revision 与并发。单批次读取 `data.batchId`，多批次按 `data.batchIds` 逐个执行 `hoox eval status <suiteId> <batchId> --wait`，再用 `hoox eval results <suiteId>` 比较矩阵。 |
| 发布与回滚 | `hoox agent revisions <definitionId>` 读当前状态。`hoox agent publish <definitionId> <revisionId> --input publish.json`，或给 `rollback` 传当时保存的历史 Revision。`publish.json` 的 `expectedGeneration` 从最新读请求取得。 |
| Run 诊断 | `hoox runs list --input filter.json` 明确指定空间、Agent 和时间窗。`hoox runs get <tenantId> <runId>` 看 Attempt 和失败阶段。`hoox runs content <tenantId> <runId>` 读取原文。轨迹用 `hoox runs trajectory <tenantId> <runId> --query attemptId=<attemptId>`，通过 `cursor` 续页。 |
| 筛查 | `hoox screening preview --input screening.json` 看样本和估算，`hoox screening start --input screening.json` 启动。用 `hoox screening status <tenantId> <batchId> --wait` 和 `hoox screening results <tenantId> <batchId>` 读结果，`hoox screening trends <tenantId>` 按 Revision 看覆盖率和趋势。 |

## 失败时的处理

- `401` 或 `403` 先确认凭据和实际 scope。正文权限须覆盖对应空间。模型与全局密钥由后台单独管理。
- `409` 时读取对象与当前版本，按差异重新决定目标。网络断开且提交结果未知时，先按回执或对象查状态。需要显式幂等键时，用 `hoox agent create --input agent.json --idempotency-key <key>` 新建，或用 `hoox agent save <definitionId> --input revision.json --idempotency-key <key>` 追加草稿。两者接收 JSON，`hoox push` 自动生成键。确认未提交且允许重放时，保留相同请求和原键。
- 接到字段路径时，回到输入文件和目录修正。外部依赖失败时查看 Attempt 及最小必要证据。调用工具失败与业务回复错误可能需要分别修复。
- 数量有限的合成用例适合比较两个 Revision 的反应。用受控普通流量验证发布后的实际筛查，记录来源、样本数量、时间窗和覆盖率。证据不足的筛查项先人工或按权限复核。
