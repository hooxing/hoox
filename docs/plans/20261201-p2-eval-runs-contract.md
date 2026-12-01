# P2 评测与运行记录接口契约

> 状态：进行中。本文供前端实现 P2 页面时查阅；它记录本次后端契约，不替代 [Agent 评测架构](../architecture/agent-evaluation.md) 与 [管理 API 参考](../reference/admin-evaluations.md)。

## 发布

发布仍使用 `POST /admin/agents/:definitionId/revisions/:revisionId/publish`，请求携带 `Idempotency-Key` 与 `expectedGeneration`。评测结果不是发布前置条件；无论评测未运行、未通过或没有可用结果，服务端均不因评测门槛返回 409。发布请求不接受 `evaluationGate` 字段。为兼容旧前端，响应暂保留已弃用的 `evaluationGateWarnings`，值恒为 `[]`；旧门槛绑定已清理且不能重新配置，历史批次及结果保留。归档不再返回 `suite_in_use`，仍检查管理权限和 `If-Match`；前端无需提供解绑流程。

任一属于该 Agent 且未撤销的 Revision（草稿或已发布）均可成为当前 Revision。服务端在 Definition 行锁内以不可逆的撤销事实拒绝已撤销 Revision。停用后可重新发布仍保留在指针上的未撤销版本；撤销当前版本后不自动回退，但可以人工确认发布同 Agent 的另一未撤销版本。前端仅在 Definition 为 `published` 且指针指向该 Revision 时，将它标为当前线上版本。将已发布 Revision 再次设为当前版本时，发布审计 `reason` 记录“重新发布历史版本：第 N 版”。

最近评测结果只供发布确认参考，不参与发布判定。用批次接口的 `definitionId`、`revisionId` 服务端过滤获取目标版本的最新批次；若无法确认相关评测集均已覆盖，显示“未查到”，不推断“从未评测”。确认不等待查询结束，也不因查询失败而禁用。错误展示仅使用现有错误码和 message，不新增诊断字段。

## 运行列表

`GET /admin/runs` 的 `status` 接受 `queued`、`running`、`waiting`、`succeeded`、`failed`、`cancelled` 与 `recovery_required`。`recovery_required` 独立筛选最新 Attempt 需要恢复的 Run；常规 Run 状态筛选不会重复包含这类记录。

## 评测用例结果详情

`GET /admin/evaluations/:suiteId/batches/:batchId/cases/:caseId` 返回用例断言、现有 `finalReply`、`replyBasis` 与 `explanations`。有正文读取权限时，`content` 可包含 `actualToolCalls: { toolName, arguments? }[]` 和 `actualArtifacts: { name, mediaType }[]`。这两组证据按评分所用 Attempt 读取（历史结果按 `replyBasis` 标注），与详情正文使用相同的同事务审计和末次权限校验。获授权管理员无需是执行 Tenant 的成员即可读取已发布产物元数据；这不改变结算权限。

- 缺少 `actualToolCalls` 或 `actualArtifacts` 表示无法确认相应证据（例如未结算、未取证、过期或超限），不是 `[]`。只有完整证据确认没有记录才返回 `[]`。
- 工具调用列表中省略 `arguments` 表示没有完整参数证据（包括过期、过滤或裁剪）；若完整证据确实是空对象才返回 `{}`。前端不得把缺字段补成空数组或空对象，也不得据此显示“未调用”“未产出”或参数不匹配。
- 无正文权限时不返回 `content`；前端收到 `contentAccess: false` 或失权错误，应立即隐藏并清除上一权限世代的正文缓存，不接收迟到响应。
