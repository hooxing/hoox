# 评测管理 API

本文面向 Agent 管理员，列出控制面评测集管理路由。路由需要有效后台会话与 active 的平台 `admin` 或 `operator` 角色；除文件下载外使用后台 API 的标准成功/错误封套。

批次及用例可独立于 Agent 管理，运行仍固定目标 Revision。批次由 Admin Control API 自动执行和结算；模型评分断言逐条使用批次快照固定的后台模型及评分标准评审成功 Run。调用在 Admin Control 内执行，先通过「评测结算」审计读取证据，再复用 Admin Control Provider Revision 凭据解析路径；不新增服务间评审入口。未配置模型、Provider 不可用、超时、响应或 Schema 无效、证据读取失败均会使对应评分未知，尝试已记录时不盲目重发。明确缺少正向断言所需工具时，用例失败，不被评分未知覆盖。评分理由、评分标准、含正文断言和用例输入同属正文，仅具备 `run_content.read` 且账号显式 active 的管理员可读取或修改；operator 可见分数与通过状态，但评测集与用例完全只读，不能新增、修改、删除用例或删除套件。支持从真实 Thread 导入用例。operator 不会收到输入、断言正文或评分配置；账号失效后不能读取正文或修改评测集。

`EVALUATION_POLL_MS` 配置控制面轮询间隔（50–60000 毫秒，默认 1000），`EVALUATION_GLOBAL_CONCURRENCY` 配置跨批次总并发（1–1024，默认 8，各控制面实例应保持一致）。`maxConcurrency` 另行限制单一批次。API 服务地址复用 `ADMIN_CONTROL_IDENTITY_API_URL`，只接受 HTTPS 或本机回环 HTTP。

## 独立评测集接口

以下路径相对 `/v1/admin/control`；`S` 表示 `/evaluation-suites`，`s` 表示 `S/:suiteId`。

| 方法与路径 | 行为 |
| --- | --- |
| `GET/POST S`；`GET/PATCH/DELETE s` | 分页、创建、读详情、按内容版本更新或归档套件；`definitionId` 按已有批次的目标 Agent 筛选，不表示归属；列表与详情用 `usedDefinitionIds` 返回批次涉及的所有去重 Agent ID，无批次时为空数组。归档要求 `If-Match: "版本"`，保留历史。 |
| `GET/PATCH s/cases` | 分页读取，或在一个事务中增加、编辑、退役用例；版本或路径不匹配时不保存任何操作。 |
| `POST s/cases/import`；`GET s/cases/export` | UTF-8 CSV/JSONL 文件。导入在缓冲前检查会话与正文权限，持久层再次校验；文件可预检，提交要求版本和 `Idempotency-Key`。导出要求内容版本，按页审计，有附件需显式 `attachments=omit`。只交换名称、输入与断言，不交换导入来源、附件引用或字节。CSV 单元格先编码成 JSON 字面量，不能作为表格公式执行。 |
| `GET /evaluations/reviewer-models`；`/evaluations/import-sources/*` | 按平台权限查模型、探测权限、搜索正式 Run、列出 Thread 轮次和预览；不接收目标 Agent 作为授权参数。 |
| `POST s/import-case`；`GET s/cases/:caseId/attachments/:copyId/content` | 导入指定真实轮次到已存在的套件（要求内容版本）；按套件、用例、副本绑定审计下载。 |
| `GET s/matrix` | 按作业快照比较所选批次。指定 `batchIds`（逗号分隔，最多六个）、`baselineBatchId`、`change=all/changed/regressed` 与游标；默认最近四列，优先已发布 Revision。返回用例及单格变化、套件版本及评审配置差异、批次用量与覆盖度。 |
| `GET s/batches/:batchId/cases/:caseId`；`GET s/batches/:batchId/cases/:caseId/trajectory` | 单格详情与分页轨迹。轨迹可指定 `attemptId`，默认取评分所用 Attempt（进行中或旧结果回退至最新 Attempt；明确未取证时不回退）；游标绑定单格与 Attempt。正文、模型解释及已留存的工具参数仅在 `contentAccess: true` 时返回，响应禁止缓存。 |
| `POST s/batch-preview`；`POST/GET s/batches`；`GET/DELETE s/batches/:batchId` | 预检多个目标、幂等发起、分页、读摘要、请求取消。每个批次固定一个 Agent + Revision，无法证明的工具可用性不作为预警。真正调用工具可能有外部副作用，请使用测试账号。 |

用例断言支持回复包含文本或匹配正则、工具调用、Artifact 名称或类型以及评审模型最低分。正则限 256 字符，不支持分组、转义且最多一个量词；用例附件可引用资源版本或 Artifact。摘要 `passRate` 是通过数除以用例总数，空批次为 0。单格状态 `queued` 和 `running` 表示未结算，`unknown` 表示结果无法确认。

`tool_called_args` 只比较实际受理的一次同名调用，按指定顶层键包含、值递归精确相等。证据缺失或被裁剪时，若不能证明匹配或不匹配，断言为未知。PTC 根 `run_code` 不保留脚本参数；通过工具执行许可的子调用可独立匹配。`not_in_batch` 不是失败；双方通过且有分数时，下降严格超过 `0.15` 才算退步。历史证据状态不改变原结论。普通结构只读者收到脱敏用例摘要；有会话但该操作权限不足返回 `403`，层级错配返回 `404`，版本冲突返回 `409` 和当前版本。不使用客户端脱敏开关。结构数据不代表正文权限；丢失权限时客户端应丢弃旧正文并刷新。

单格详情的 `content.actualToolCalls` 和 `content.actualArtifacts` 仅在具备正文权限且相关证据可用时提供。缺字段表示无法确认，`[]` 表示确实没有调用或已发布产物；调用的 `arguments` 缺字段也不等同于 `{}`。

`averageLatencyMs` 是最新 Attempt 从持久化的模型执行开始检查点到终结的毫秒数（批次按有效样本平均），不计排队或启动准备。未终结、未实际启动即失败或取消、开始证据缺失或过期等情形不计样本；用 `latencyCoverage` 区分缺失和部分覆盖。

## Agent 发布

`POST /v1/admin/control/agent-definitions/:definitionId/revisions/:revisionId/publish` 需要有效平台 `admin` 或 `operator` 权限、`Idempotency-Key`，正文只含 `expectedGeneration`。成功返回 Agent 定义；同键重试同一请求返回原发布结果，不再次发布。同一键用于不同请求或并发版本冲突返回 `409 CONFLICT`。停用后仍可发布同一 Agent 未撤销的版本。对 `revoked` Definition 发起新的普通发布请求返回 `409 AGENT_REVOKED`，此前已保存的草稿和已发布的历史版本也不例外。

`POST /v1/admin/control/agent-definitions/:definitionId/restore` 使用同样的会话权限和 `Idempotency-Key`，正文为 `{ revisionId, expectedGeneration }`。未认证返回 `401 UNAUTHORIZED`，已认证但权限不足返回 `403 FORBIDDEN`。Definition 不存在返回 `404 NOT_FOUND`；目标 Revision 不存在、不属于该 Agent 或已撤销时返回 `400 INVALID_REQUEST`，可恢复的目标包括未撤销的草稿和已发布的历史版本。成功返回 `200`，`data` 为 `status: "published"` 且 `currentRevisionId` 指向目标版本的 Agent 定义。并发 generation 或跨命令复用幂等键返回 `409 CONFLICT`；generation 匹配但 Definition 未撤销时返回 `409 AGENT_NOT_REVOKED`。恢复仅重新上线 Definition，审计动作为 `restored`，不会解除旧版本的撤销。

评测只作参考，不阻断发布或恢复；不再提供门槛配置与预检接口。归档无需解绑。发布判定与锁边界见 [Agent 定义架构](../architecture/agent-definition.md#发布与评测参考)。

## 真实 Thread 导入与受保护附件副本

来源接口挂载在 `/v1/admin/control/evaluations/import-sources` 下；不接受目标 Agent 作为授权输入。导入使用独立接口 `POST s/import-case`：套件须已存在，未传 `caseName` 时使用静态默认名 `真实对话导入用例`。导入递增评测集版本，经 API 内部代理把结构化 `input_attachments` 中的稳定附件复制为 `protected_copy` 不可变副本，并写 `reason = "评测导入"` 审计。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/evaluations/import-sources/access` | `GET` | 探测当前操作者是否具备 `run_content.read` 导入与正文权限（仅返回 `{ contentAccess }`，不写入正文审计）。 |
| `/evaluations/import-sources/runs` | `POST` | 检索可导入的正式来源 Run（仅返回 `origin IN ('normal', 'api')`，支持 `tenantId`、`threadId`、`runId`、`agentDefinitionId`、`agentRevisionId`、`origin`、`status`、`from`、`to`、`search`、`cursor`、`limit` 筛选）并写 `reason = "评测导入"` 审计。 |
| `/evaluations/import-sources/threads/:tenantId/:threadId/turns` | `GET` | 按时间顺序返回指定正式 Thread 内的可导入轮次；若来源不存在或是 `evaluation`、`playground` 则返回 `404`；读取获准轮次时写 `reason = "评测导入"` 审计。 |
| `/evaluations/import-sources/preview` | `POST` | 按 `{ tenantId, runId, includeAssistantReply?, textOnly? }` 预览洁净用户输入与稳定附件清单，非正式或不存在的来源返回 `404`；`includeAssistantReply` 默认为 `false`，仅在显式开启时读取助手最终回复并生成可选断言模板，写 `reason = "评测导入"` 审计。 |
| `s/cases/:caseId/attachments/:copyId/content` | `GET` | 校验路径 `(suiteId, caseId, copyId)` 归属并先写 `reason = "评测附件读取"` 审计，经 API 内部代理读取受保护附件副本正文，以 `cache-control: private, no-store`、`x-content-type-options: nosniff`、`content-disposition: attachment` 与 `application/octet-stream` 返回（不回传源 `X-Original-Media-Type` 响应头）。 |

- 预览和导入均支持 `textOnly: true`，例如旧轮次缺少可信附件记录时选择「仅导入文本」。该模式移除正文中的附件标记，不读取附件清单、不签发复制命令；默认仍核验可信附件记录。可独立选择是否读取助手回复。
- 检索和轮次列表在读取正文前先写范围审计，并在同一事务记录实际返回的 Tenant、Thread、Run 和数量；未返回的分页探测行不计入返回审计。
- 读取包含导入用例的评测集、批次详情或对比时，只有具备 `run_content.read` 的 `active` admin 可在审计后取得该请求涵盖的正文。无正文权限时，评测集提供结构及脱敏字段、批次接口提供结构化结果和脱敏用例名称，不返回模型理由；工作台隐藏并清除旧权限下缓存的正文；运行列表仍显示汇总，排队中或运行中的批次仍可取消。
- 启动包含导入用例的批次时写入 `reason = "评测重放"` 审计、保存完整断言快照并固定受保护副本。用例移除附件或评测集归档后，待活动批次全部终结再回收无持有者的副本。生命周期与故障边界见[评测架构](../architecture/agent-evaluation.md)。

## 已知限制

- `operator` 不可写评测集或用例，但可以取消批次。取消要求请求能通过上游身份认证、操作者仍有有效平台角色、批次属于路径中的套件。取消不读取批次正文，也不额外要求账号或个人 Membership 处于 active；返回 `requested`、`already_requested` 或 `already_settled`。
- 单项模型评分不能作为抗提示注入的安全保证。
