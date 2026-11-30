# 评测改版第一批接口契约

状态：**进行中（接口冻结，待接通实现）**。本页供 Admin Web 和后端实现、联测使用，不描述现网行为。边界与迁移见[实施计划](20261129-evaluation-redesign.md)。精确字段、边界值和响应形状以 [`evaluationRedesignRoutes`](../../runtime-ts/packages/protocol/src/admin-evaluation-redesign.ts) 为准；它与旧评测 Schema 并存到同版切换，不为旧路由增加别名。

## 通用约定

- 除文件流外，成功响应为 `{ version: "v1", requestId, data }`，错误为 `{ version, requestId, error: { code, message, retryable }, details? }`，通用校验可附 `validationErrors`。消费 `@hoox/protocol` 的 `EvaluationRedesignRequest<路由键>` / `EvaluationRedesignResponse<路由键>`、`EvaluationRedesignErrorEnvelope`；文件流响应类型为解码后的 `string` 或 `Uint8Array`。
- 路由全在 `/v1/admin/control` 下。下表 `S` = `/evaluation-suites`，`s` = `S/:suiteId`，`b` = `s/batches/:batchId`，`c` = `b/cases/:caseId`，`I` = `/evaluations/import-sources`，`A` = `/agent-definitions/:definitionId`，`R` = `A/revisions/:revisionId`。`batchId` 是评测批次，和底层 `runId` 不互换。分页使用不透明 `cursor` / `nextCursor`，`limit` 默认 50、上限 100；切换查询条件后从首屏加载。响应缺少 `nextCursor` 即到末页（文件导出通过响应头）。
- 共用错误：`400 INVALID_REQUEST`（非法参数、旧发布字段等），`401 UNAUTHORIZED`（未通过后台认证），`403 FORBIDDEN`（已有会话但权限不足），`404 NOT_FOUND`（含路径层级错配），`409 CONFLICT`（状态、版本或幂等冲突），`413 PAYLOAD_TOO_LARGE`，`415 UNSUPPORTED_MEDIA_TYPE`，`500 INTERNAL`，`503 DEPENDENCY_UNAVAILABLE`。表中另列关键业务错误。幂等键使用 `Idempotency-Key`，同键同请求重放原结果；改写请求用新键。服务端须拒绝未知写入字段，不先删除再校验。

## 路由

| 键 | 方法与路径 | 请求 | 成功数据 / 业务错误 |
| --- | --- | --- | --- |
| `listSuites` | `GET S` | 分页，`search?`、`definitionId?`、`gatedOnly?`、`includeArchived?` | `200 {canCreate,items,nextCursor?}`；Agent 是批次/门槛引用而非归属。 |
| `createSuite` | `POST S` | `{name,description,reviewer?:{model,rubric}}` | `201` 套件详情，ID 由服务端创建。 |
| `getSuite` | `GET s` | — | `200` 详情含 `permissions`、`contentAccess`；`reviewer` 仅正文可见时存在（未配置为 `null`）。 |
| `updateSuite` | `PATCH s` | `{expectedContentVersion,changes:{name?,description?,reviewer?}}`；`reviewer: null` 清除 | `200` 新详情；`409` 版本冲突或已归档。 |
| `archiveSuite` | `DELETE s` | `If-Match: "7"`（带引号的内容版本） | `200 {suiteId,contentVersion,status:"archived"}`；`409` 版本冲突或 `details.kind=suite_in_use`（返回绑定 `definitionIds`）。 |
| `listCases` | `GET s/cases` | 分页、`contentVersion?`；之后的页可固定首次返回版本 | `200 {contentAccess,contentVersion,items,nextCursor?}`；`409` 版本冲突。 |
| `updateCases` | `PATCH s/cases` | `{expectedContentVersion,operations}`；`add.value`、`update.caseId+changes`、`retire.caseId` | `200 {suiteId,contentVersion,changedCaseIds}`；`409` 版本冲突或已归档。只允许修改同套件同用例已有副本引用，操作组全成全败。 |
| `importCaseFile` | `POST s/cases/import` | 查询 `format`（`csv` 或 `jsonl`）、`mode`（`validate` 或 `commit`），UTF-8 原文件正文；提交另要求 `expectedContentVersion` 和幂等键 | `200 {mode:"validate",report}` 或 `{mode:"commit",suiteId,contentVersion,addedCaseIds}`；`400 details.kind=invalid_case_file` 附行错误，`409` 版本冲突或已归档，`413` 超限。 |
| `exportCaseFile` | `GET s/cases/export` | `format`、`contentVersion`、分页、`caseIds?`（逗号分隔，至多 50 个）、`attachments=omit`（显式确认） | `200` UTF-8 文件；`409` 版本冲突，或 `details.kind=attachments_require_confirmation` 附 `affectedCaseCount`。 |
| `listReviewerModels` | `GET /evaluations/reviewer-models` | — | `200 {contentAccess,models}`；无权限时 `models: []`。 |
| `getImportSourceAccess` | `GET I/access` | — | `200 {contentAccess}`，只探测权限，不取正文。 |
| `searchImportSources` | `POST I/runs` | 原 D5 筛选：Tenant、Thread、Run、Agent、Revision、来源、状态、时间范围、搜索、分页 | `200 {items,nextCursor?}`；无正文权限 `403`。 |
| `listImportTurns` | `GET I/threads/:tenantId/:threadId/turns` | — | `200 {items}`；非正式来源拒绝，无正文权限 `403`。 |
| `previewImportSource` | `POST I/preview` | `{tenantId,runId,includeAssistantReply?,textOnly?}` | `200` 输入、获准附件与断言预览；无权限 `403`，源不匹配 `404`。 |
| `importSourceCase` | `POST s/import-case` | 同来源预览，另加 `expectedContentVersion`、`caseName?`、`assertions?`，不接受套件名称或客户端来源对象 | `201 {suiteId,contentVersion,auditId,testCase,assistantReplyReference?}`；`409` 版本冲突或已归档，无权限 `403`。 |
| `downloadAttachment` | `GET s/cases/:caseId/attachments/:copyId/content` | — | `200 application/octet-stream`；无权限 `403`，错配或已释放 `404`。 |
| `previewBatch` | `POST s/batch-preview` | `{expectedContentVersion,targets:[{definitionId,revisionId}],maxConcurrency}` | `200 {suiteId,suiteVersion,totalCases,totalRuns,missingTools,estimate}`；无可比样本时 `estimate:null`，不入队；`409` 版本冲突。 |
| `launchBatches` | `POST s/batches` | 同预检 + 幂等键；1–6 个不同目标、单批次并发 1–32 | `201 {batches,missingTools}`；全成全败；`409` 版本冲突或已归档，`413` 超受理预算。 |
| `listBatches` | `GET s/batches` | 分页、`definitionId?`、`revisionId?`、`status?` | `200 {items,nextCursor?}`。 |
| `getBatch` | `GET b` | — | `200` 单批次摘要和指标。 |
| `cancelBatch` | `DELETE b` | — | `200 {batchId,cancellation}`：`requested` / `already_requested` / `already_settled`，不读正文。 |
| `getMatrix` | `GET s/matrix` | `batchIds?`（逗号分隔的唯一 ID，最多六列）、`baselineBatchId?`、`change?=all/changed/regressed`、分页 | `200 {baselineBatchId,columns,rows,nextCursor?}`；非法选择 `400`、错配 `404`。 |
| `getBatchCase` | `GET c` | — | `200` 用例快照概要、`assertions`、`evidenceStatus`、`metrics`；只有 `contentAccess:true` 才有输入、附件、原断言、回复和解释 `content`。 |
| `getCaseTrajectory` | `GET c/trajectory` | `attemptId?`（必须属于该用例，省略默认已选 Attempt）、分页 | `200 {contentAccess,evidenceStatus,attemptId?,events,nextCursor?}`；正文只在授权时返回 `events[].content`，既有证据缺失返回状态而非假造事件。 |
| `getGates` | `GET A/evaluation-gates` | — | `200 {definitionId,generation,canManageGates,rules}`。 |
| `replaceGates` | `PUT A/evaluation-gates` | 幂等键，`{expectedGeneration,rules:[{suiteId,minimumPassRateBps,mode}]}`；规则整体替换，可显式传空数组 | `200` 新配置；`409` generation 不符或已归档。 |
| `precheckGates` | `GET R/evaluation-gates` | — | `200 {definitionId,revisionId,generation,decision,rules}`；仅预检，不授权发布。 |
| `publishRevision` | `POST R/publish` | 幂等键，`{expectedGeneration}`；传旧 `evaluationGate` 一律 `400` | `200` Agent 定义字段和 `evaluationGateWarnings`（无告警为 `[]`）；`409 EVALUATION_GATES_BLOCKED` 附 `details:{definitionId,revisionId,rules}`，发布未生效。 |

版本冲突用 `details:{kind:"content_version",suiteId,currentContentVersion}`，`error.retryable` 为 `false`；前端重新读取并保留未提交编辑，不能用原幂等键重试或自动覆盖新版本。阻断错误与无关的 `409 CONFLICT` 不混用。`412` 不用于归档版本冲突。

文件上传 `Content-Type` 为 `text/csv` 或 `application/x-ndjson`，与 `format` 一致；最多 1000 条、8 MiB。JSONL 每行 `{name,inputText,assertions}`；CSV 表头 `name_json,input_text_json,assertions_json`，各单元格先 JSON 编码、再 CSV 引号转义。`report` 给行号、字段和错误代码，不回显原始值。文件不包含来源、附件引用或字节；导出需审计；所选范围内存在附件时，调用方必须显式确认仅导出文本和断言。下载均为 `private, no-store`、`nosniff`、附件下载；导出额外返回 `X-Evaluation-Content-Version`、可选 `X-Evaluation-Next-Cursor` 和对应媒体类型（含 `charset=utf-8`）。

## 后端给结论，前端只呈现

- **权限**：用 `canCreate`、`permissions.canWrite/canExport/canLaunch`、`canCancel`、`canManageGates` 控制入口；`contentAccess` 描述当前响应，不是角色开关或通行令。无权时省略正文而非返回空正文；导入用例名为 `[已脱敏导入用例]`，矩阵总用此占位。发现失权时取消正文请求并清理旧缓存。应用不能通过通用 Run 浏览器绕开评测正文审计。
- **矩阵与取证**：使用返回的 `baselineBatchId`、`change`、`changeReason`、`passRateDelta`、`suiteVersionDiffers`、`reviewerConfigDiffers`；不在客户端算颜色或跨页筛选。服务端默认最近四列，优先已发布 Revision 为基线；同为通过时分数下降严格大于 `0.15` 才标退步。`not_in_batch` 不是失败，`evidenceStatus:not_recorded/expired/not_started` 不是新结论；不要用当前用例覆盖历史断言快照。`tool_called_args` 顶层按键包含、值递归精确，单次调用满足全部键；解析还须拒绝重复键、危险嵌套键、超字节/深度限制及不可无损比较数字，不能只依赖结构 Schema。
- **成本与预检**：使用 `missingTools`、`estimate`、`runUsage`、`reviewUsage`、`averageLatencyMs` 与各项覆盖状态；金额为按币种分组的十进制字符串，空/缺失/部分覆盖不可补零或跨币种求和。发起前的预警不代替断言。首批不接受临时评审模型、Mock 或重复次数。
- **门槛**：只展示预检 `decision` 和规则 `state`、发布成功的 `evaluationGateWarnings` 或发布失败的结构化阻断。不得依据工作台显示的通过率重算门槛，也不得用预检替代提交；`minimumPassRateBps` 只是配置值（9500 = 95%）。

确定性夹具见 [`evaluationRedesignFixtures`](../../runtime-ts/packages/protocol/src/testing/evaluation-redesign-fixtures.ts)，Admin Web 的测试可直接 `import { evaluationRedesignFixtures } from "@hoox/protocol"`。含正文、脱敏、版本冲突、告警、拦截、历史无证据及矩阵样例；夹具是已封装的 HTTP JSON，不是后端状态或生产数据。
