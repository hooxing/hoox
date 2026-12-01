# P2 评测与运行记录接口契约

> 状态：进行中。本文供前端实现 P2 页面时查阅；它记录本次后端契约，不替代 [Agent 评测架构](../architecture/agent-evaluation.md) 与 [管理 API 参考](../reference/admin-evaluations.md)。

## 发布

发布仍使用 `POST /admin/agents/:definitionId/revisions/:revisionId/publish`，请求携带 `Idempotency-Key` 与 `expectedGeneration`。评测结果不是发布前置条件；无论评测未运行、未通过或没有可用结果，服务端均不因评测门槛返回 409。发布请求不接受 `evaluationGate` 字段。为兼容旧前端，响应暂保留已弃用的 `evaluationGateWarnings`，值恒为 `[]`；门槛配置 API 与持久化在前端移除引用后另行清理。

任一属于该 Agent 且未撤销的 Revision（草稿或已发布）均可成为当前 Revision。已撤销 Revision 仍拒绝发布。将已发布 Revision 再次设为当前版本时，发布审计 `reason` 记录“重新发布历史版本：第 N 版”。

最近评测结果由评测批次查询接口读取，并按 Agent 与 Revision 选择最新批次；它是发布确认界面的参考信息，不参与发布判定。错误展示仅使用现有错误码和 message，不新增诊断字段。

## 运行列表

`GET /admin/runs` 的 `status` 接受 `queued`、`running`、`waiting`、`succeeded`、`failed`、`cancelled` 与 `recovery_required`。`recovery_required` 独立筛选最新 Attempt 需要恢复的 Run；常规 Run 状态筛选不会重复包含这类记录。

## 评测用例结果详情

`GET /admin/evaluations/:suiteId/batches/:batchId/cases/:caseId` 返回用例断言、现有 `finalReply`、`replyBasis` 与 `explanations`。有正文读取权限时，`content` 返回 `actualToolCalls: { toolName, arguments? }[]` 和 `actualArtifacts: { name, mediaType }[]`，供 `tool_called`、`tool_called_args` 与 `artifact_exists` 断言显示实际值；无正文权限时不得返回这些字段。工具参数沿用当前证据预算和正文审计；产物由绑定到同一事务、同一 Tenant、同一 Attempt 的审计投影读取。
