# 评测管理 API

本文面向 Agent 管理员，列出控制面评测集管理路由。路由需要有效后台会话及 Agent 管理权限；所有请求和响应使用后台 API 的标准成功/错误封套。

当前提供评测集与用例读写、删除，评测运行发起/读取/取消和 Revision 对比接口。批次由 Admin Control API 自动执行和结算；模型评分断言逐条使用批次快照固定的后台模型及评分标准评审成功 Run。调用在 Admin Control 内执行，先通过「评测结算」审计读取证据，再复用 Admin Control Provider Revision 凭据解析路径；不新增服务间评审入口。未配置模型、Provider 不可用、超时、响应或 Schema 无效、证据读取失败均结算为未知，尝试已记录时不盲目重发。评分理由、评分标准、含正文断言和用例输入同属正文，仅具备 `run_content.read` 且账号显式 active 的管理员可读取或修改；operator 可见分数与通过状态，但评测集与用例完全只读，不能新增、修改、删除用例或删除套件。支持从真实 Thread 导入用例。operator 不会收到输入、断言正文或评分配置；账号失效后不能读取正文或修改评测集。

| 方法与路径 | 行为 |
| --- | --- |
| `GET /v1/admin/control/agent-definitions/{definitionId}/evaluations` | 列出该 Agent 的评测集及用例 |
| `GET /v1/admin/control/agent-definitions/{definitionId}/evaluations/reviewer-models` | 返回当前会话的正文权限与可选的已发布模型；无正文权限时模型列表为空 |
| `PUT /v1/admin/control/agent-definitions/{definitionId}/evaluations` | 整体创建或替换评测集及用例；路径中的 Agent 必须与正文 `definitionId` 相同 |
| `DELETE /v1/admin/control/agent-definitions/{definitionId}/evaluations/{suiteId}` | 删除没有评测运行引用的评测集 |
| `POST /v1/admin/control/agent-definitions/{definitionId}/evaluations/{suiteId}/runs` | 以有 `run_content.read` 的发起人身份，在其个人 Tenant 排队执行指定 Revision |
| `GET /v1/admin/control/agent-definitions/{definitionId}/evaluations/runs` | 列出评测运行摘要 |
| `GET /v1/admin/control/agent-definitions/{definitionId}/evaluations/runs/{runId}` | 查看运行和用例结果 |
| `DELETE /v1/admin/control/agent-definitions/{definitionId}/evaluations/runs/{runId}` | 请求取消运行；排队用例立即取消，活动 Run 异步取消 |
| `GET /v1/admin/control/agent-definitions/{definitionId}/evaluations/compare?leftRunId=…&rightRunId=…` | 对比同一评测集的两个运行 |

附件引用支持 `resourceId + versionId` 和 Artifact。用例断言由结构化 Schema 校验，可配置回复包含文本、回复正则、是否调用指定工具、Artifact 名称或类型以及评审模型最低分。正则限 256 字符，不支持分组、转义且最多一个量词，避免执行不受界定的回溯表达式。

评测集属于单个 AgentDefinition。发布请求可选择评测集与最低通过率；数据库在发布 Revision 的同一事务中校验该草稿 Revision 的最新完整评测结果，不满足门槛时发布事务回滚。摘要中的 `passRate` 是通过数除以总用例数，空批次为 0。详情用 `queued`、`running` 区分未结算用例，`unknown` 表示结果无法确认。

`EVALUATION_POLL_MS` 配置控制面轮询间隔（50–60000 毫秒，默认 1000），`EVALUATION_GLOBAL_CONCURRENCY` 配置跨批次总并发（1–1024，默认 8，各控制面实例应保持一致）。`maxConcurrency` 另行限制单一批次。API 服务地址复用 `ADMIN_CONTROL_IDENTITY_API_URL`，只接受 HTTPS 或本机回环 HTTP。

### 真实 Thread 导入与受保护附件副本

所有真实对话导入接口均挂载在 `/v1/admin/control/agent-definitions/:definitionId/evaluations` 下，要求后台身份对应 `platform_control_operators.role = 'admin'`、`status = 'active'` 且 `user_accounts` 为 `active`（具备 `run_content.read`）；`operator`、`viewer`、非 `active` 账号或非正式来源均以与现有评测管理接口一致的 `400` 权限/校验错误拒绝。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `.../import-sources/access` | `GET` | 探测当前操作者是否具备 `run_content.read` 导入与正文权限（仅返回 `{ contentAccess }`，不写入正文审计）。 |
| `.../import-sources/runs` | `POST` | 检索可导入的正式来源 Run（仅返回 `origin IN ('normal', 'api')`，支持 `tenantId`、`threadId`、`runId`、`agentDefinitionId`、`agentRevisionId`、`origin`、`status`、`from`、`to`、`search`、`cursor`、`limit` 筛选）并写 `reason = "评测导入"` 审计。 |
| `.../import-sources/threads/:tenantId/:threadId/turns` | `GET` | 按时间顺序返回指定正式 Thread 内的可导入轮次；若 Thread 含 `evaluation` 或 `playground` 来源 Run 则拒绝，写 `reason = "评测导入"` 审计。 |
| `.../import-sources/preview` | `POST` | 按 `{ tenantId, runId, includeAssistantReply?, textOnly? }` 预览洁净用户输入与稳定附件清单；`includeAssistantReply` 默认为 `false`，仅在显式开启时读取助手最终回复并生成可选断言模板，写 `reason = "评测导入"` 审计。 |
| `.../suites/:suiteId/import-case` | `POST` | 从正式轮次导入用例到目标评测集（可传 `suiteName` 在目标评测集不存在时自动创建，未传 `caseName` 时使用静态默认名 `真实对话导入用例`），递增评测集 `content_version`，经 API 内部代理将结构化 `input_attachments` 中的稳定附件复制为 `protected_copy` 不可变副本并写 `reason = "评测导入"` 审计。 |
| `.../suites/:suiteId/cases/:caseId/attachments/:copyId/content` | `GET` | 校验路径 `(definitionId, suiteId, caseId, copyId)` 归属并先写 `reason = "评测附件读取"` 审计，经 API 内部代理读取受保护附件副本正文，以 `cache-control: private, no-store`、`x-content-type-options: nosniff`、`content-disposition: attachment` 与 `application/octet-stream` 返回（不回传源 `X-Original-Media-Type` 响应头）。 |

- 预览和导入均支持 `textOnly: true`，例如旧轮次缺少可信附件记录时选择「仅导入文本」。该模式移除正文中的附件标记，不读取附件清单、不签发复制命令；默认仍核验可信附件记录。可独立选择是否读取助手回复。
- 检索和轮次列表在读取正文前先写范围审计，并在同一事务记录实际返回的 Tenant、Thread、Run 和数量；未返回的分页探测行不计入返回审计。
- 读取包含导入用例的评测集、批次详情或对比时，只有具备 `run_content.read` 的 `active` admin 可在审计后取得该请求涵盖的正文。无正文权限时，评测集提供结构及脱敏字段、批次接口提供结构化结果和脱敏用例名称，不返回模型理由；工作台隐藏并清除旧权限下缓存的正文；运行列表仍显示汇总，排队中或运行中的批次仍可取消。
- 启动包含导入用例的批次时写入 `reason = "评测重放"` 审计、保存完整断言快照并固定受保护副本。用例移除附件或评测集删除后，待活动批次全部终结再回收无持有者的副本。生命周期与故障边界见[评测架构](../architecture/agent-evaluation.md)。

## 已知限制

- `operator` 不可写评测集或用例，但可以取消批次。取消要求请求能通过上游身份认证、操作者仍有有效平台角色、批次属于路径中的 Agent；它不再读取批次正文，也不额外要求账号或个人 Membership 处于 active。
- 发布门槛由发布请求自选：有发布权限的调用方可以指定套件和最低通过率，也可以省略门槛。评测不是不可绕过的发布策略，单项模型评分也不能作为抗提示注入的安全保证。
