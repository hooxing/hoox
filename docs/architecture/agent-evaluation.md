# Agent 评测

本文面向维护评测集、批量运行和结果详情的开发者，说明执行身份、故障恢复和结果的事实来源。管理接口见[评测管理 API](../reference/admin-evaluations.md)。

## 执行与恢复

评测集是平台级资产，不归属 AgentDefinition。套件 ID、内容版本、用例 ID 及历史来源跨迁移保留。批次分别绑定套件版本、目标 Agent 与 Revision；一个事务校验所有目标并固定同版的输入、附件引用、断言与评审配置，任何目标无效都不会留下部分批次。同一发起幂等键重放同一结果，不重复入队。修改、退役或归档均须核对内容版本，不改写已受理批次的快照；归档释放目录持有者而不影响活动批次钉选。旧 Agent 路径仍读取过渡兼容标签，该标签既不是独立套件的授权条件，也不限制[旧门槛规则](agent-definition.md#发布与评测参考)引用。被旧门槛规则引用的套件仍需解绑后才能归档；跨 Agent 数据落库后只支持向前修复。

`admin`、`operator` 可读结构、分数与通过状态，也可按匹配的套件和批次 ID 请求取消。写套件/用例、读正文、下载和批量导入导出仅允许账号显式 active 且具有 `run_content.read` 的管理员；发起还核验执行者个人 Tenant 的 active Membership。账号或 Membership 失效不撤销已受理批次的取消与对账能力。受保护的输入、来源、断言、附件和评审理由只通过授权投影或租约命令读取；批次汇总只读数值用量和覆盖度，不扩大对底表的列访问。导入用例正文按本页实际披露的来源绑定审计；导出还逐页记录套件、版本和实际导出的用例 ID，文件内不包含来源和附件。评测结果和评审事实不开放 UPDATE/DELETE。

Admin Control API 在进程内轮询数据库，不使用 Scheduler 或单独的调度角色。数据库串行化并发名额分配，以 `SKIP LOCKED` 锁定候选用例；`starting` 和 `running` 均占用全局及本批次名额。领取事务只分配租约，不读取正文；Run 成功后才在取证的同一截止时间内加载授权快照。接手过期租约只更换 token 并递增 generation，不重新分配 Run ID。锁定批次后方可取消或更新汇总；过期执行者不能写回结果。

控制面不持有 Runtime 数据库凭据。它通过已配置的 API 服务地址发送短期租约命令。API 在执行者的个人 Tenant 中复核租约、身份、Membership 和预留 Run ID，从库中取得命令，不接受调用方指定输入、Revision 或取消目标。撤销 Membership 或禁用账号后，受理命令不再创建 Run；受限清理命令仍绑定原批次、Tenant、预留 Run ID、claim token 和 generation，可取消既有 Run，或将因身份失效而无法启动的用例结算为未知并释放并发名额。受理事务创建隐藏 Thread、Workspace、`origin=evaluation` Run、指定 Revision 和 Skill 快照，并写入常规队列；不写 Playground Mock。传输失败（包括提交后丢失响应）不意味着 Run 失败：重领后按原 ID 对账。取消先终结排队用例，再以原发起人身份取消已经受理的 Run。

评测 Run 的 Artifact 不进入普通 Thread 历史文件索引。普通资源和历史文件入口都使用 `normal`、`api` 来源白名单；由于普通 Run RLS 会隐藏评测来源，不能用“查不到评测 Run”作为允许访问的反向判断。普通 Webhook 在事件入队、领取和发送许可处也使用同一来源白名单，评测来源不投递；升级时既有评测 Outbox 项被禁用。

### 命令授权与普通路径成本

评测授权策略只绑定[专用评测数据库角色](persistence-and-database.md#数据库角色)，不绑定 Runtime。Runtime 只能显式切换，不能继承该角色的权限或 RLS 策略；普通会话即使设置评测批次变量，Thread、Run、Revision、Definition 和快照的 custom/generic 执行计划也不包含评测授权子计划。普通 Thread/Run INSERT 另有不带授权子查询的来源约束，不能伪造评测来源。

API 的评测命令受理、对账和取消均在 Tenant 事务内使用 `SET LOCAL ROLE`，快照与队列写入共用该事务；提交或回滚后自动恢复原 Runtime 角色，不能以会话级 `SET ROLE` 污染连接池。控制面的调度、正文审计与结果持久化仍使用 Admin Control，不切换 Runtime 身份。

`evaluation_run_command` 仅向派生评测角色开放，用于既有 Run 受理、对账和取消命令。结算与出站预留共用受限快照投影，只向具有有效租约且仍获授权的任务提供输入文本、断言和评审配置，不开放完整快照。导入用例还必须匹配发起人、批次及不可复用导入标识所绑定的「评测重放」审计。模型评分在 Admin Control 内执行：先按批次固定的已发布 Provider Revision 和配置 digest 解析专属凭据、解密并序列化请求，再预留该断言的一次性尝试。预留在同一事务中以共享行锁复核发起账号、平台角色、个人 Membership、批次取消状态、job 租约和当前生效的 Provider Revision，同时核对配置摘要、模型和凭据；任何不匹配均不发出请求，也不回退到部署级密钥。

**预留提交是出站授权的线性化点。** 提交后立即发送准备好的请求。在提交之前生效的撤权、取消、租约变更或凭据轮换会阻止发送；排在提交之后的变更不撤回已在途调用。数据库写策略将尝试绑定到真实租约及已批准的 Provider、Revision、配置摘要与模型。每收到一条可确认的用量，即独立提交到原尝试的账本，不等待后续断言，也不要求发起人此时仍有正文权限；每笔写账有独立的 1 秒总时限，覆盖获取连接、SQL 和提交回执，不等待整段租约。预留身份不匹配、写入失败及提交结果未知分别报告；即使用例结算也失败，日志仍保留原尝试的批次、用例、代、断言序号与失败分类。提交结果未知时按原尝试核账，不为补账而重发。评分与用量分别判断：评分无效不影响记录已确认的用量，无法确认用量时不记零。

评测角色为派生的 `NOLOGIN NOINHERIT` 角色，只能由受控 PostgreSQL 超级用户预置；Runtime 通过 `INHERIT FALSE, SET TRUE, ADMIN FALSE` 成员关系显式切换。生产升级先运行 `pnpm db:evaluation-role:bootstrap`，再由受限 Migrator 执行数据库迁移，步骤与失败重试见[生产评测角色升级](../operations/production-readiness.md#评测角色升级)。

## 评分取证与结果详情

Run 失败记为失败。成功 Run 的最终回复、工具调用来自最终 Attempt 的持久事件，Artifact 名称和类型只取成功发布的元数据。读取复用 Run 浏览器的正文权限和事务审计，操作者为发起人，原因是「评测结算」；读取证据前再次确认发起账号处于 active。权限不足、证据缺失、读取失败、评审模型不可用或输出无效均记为未知，不当作断言通过。证据按 JSON UTF-8 字节数限制；事件、工具、Artifact 或字段超限直接记为未知，不以截断证据作否定判断。连接池等待、数据库语句与模型调用共享截止时间。已有回复、事件与 Artifact 只读取原事实，不为评分复制正文；评分标准保存在受限的套件配置中，模型理由只追加到受限评审事实。兼容结果字段只记分数、结论及非正文占位理由；新版详情按用例、租约代和断言序号合并真实理由，仅具备 `run_content.read` 且账号显式 active 的管理员可读取。导入用例的理由与名称还须匹配本事务的来源审计；无正文权限仍可见结构化分数与通过状态。对比复用同一批次投影，只读名称和结构化结果，不读取自由文本理由。每个模型评分断言独立评审；调用尝试、权威用量与评分结算分开追加记录，未知调用不会盲目重发。评审用量使用对应模型的计价快照，不修改被测 Run 成本。正则断言限制表达式与证据长度，并在可超时终止的 Worker Thread 中执行；Worker 超时、失败或被终止均记为未知，不阻塞 Admin Control API 主事件循环。通过率以全部用例为分母；评测结果只供发布参考，不参与发布判定。

`tool_called_args` 使用受限参数事实，不从模型请求片段、摘要、工具回复或诊断数据还原参数。Sandbox/HTTP/MCP 的取证与 Worker 消费副作用许可共用事务；客户端工具与受理等待回调共用事务。参数已通过各工具的执行校验，关联同 Tenant、Run、Attempt、`tool.started` 序号和调用 ID；许可签发、未通过受理的调用或实际执行未成功不等同于成功副作用。PTC 根 `run_code` 只记录开始，不采集脚本参数，因此对其参数断言为未知；经工具执行许可受理的 PTC 子调用用各自的持久调用 ID 独立取证。未接入取证的工具路径、历史缺证或失效证据均不得当成参数不匹配。参数仅用于本地确定性断言或已审计的详情，不加入模型评审、普通事件、Webhook、日志或 Artifact。平台注入的认证材料不进入参数事实；受限键及含受限嵌套成员的顶层值不采集。单次 4 KiB、深度 8、各容器最多 32 项；每个 Attempt 最多 128 次采集、累计 32 KiB，额外最多一条无参数的溢出标记。参数事实按 `RUN_TRAJECTORY_RETENTION_DAYS` 到期停止披露，由控制面在每轮领取前独立限时清理（池等待、SQL、提交共用一秒期限），每轮至多删除 1000 条；清理失败、提交未知或仍有积压发出不含正文与数据库错误细节的告警。已写入的断言结论不重算。

矩阵按选中批次的作业快照取并集，在数据库比较并筛选后再分页；导入用例名始终脱敏。单格详情绑定套件、批次和用例，正文先记录同事务「评测结果详情」审计；导入快照还核验原来源审计并记本次「评测正文读取」，回复、工具调用和已发布产物元数据同时绑定评测 Run、执行 Tenant 与评分所用 Attempt；允许具有单格正文权限的跨 Tenant 管理员审计读取这些元数据，不放宽评分结算权限。所有正文与证据读取完成后再核验正文访问；失权时不返回正文，只保留结构事件和评分摘要。缺少完整证据时省略相应实际值，不用空数组或空对象代替。执行时延使用最新 Attempt 已持久化的 `model_execution_started` 检查点到该 Attempt 终结的时长，不含排队、领取后的启动准备或旧 Attempt。未启动即失败或取消、尚未终结、检查点缺失或已过期，以及终结早于开始的 Attempt 均不计入时延样本；平均值只使用有效样本。被测 Run 的 Token 与费用来自数值观测和固定计价快照（缓存输入独立计价）；模型评审从单独账本统计，不叠加进被测 Run。费用按币种聚合，缺失或部分覆盖不视为零费用。

手工用例可以引用执行者个人空间内可访问的 Artifact 或固定 `resourceId + versionId`；不以评测身份读取其他 Tenant 的源文件。

## 真实 Thread 导入与受保护附件副本

安全边界沿用 Admin Control 为受信任控制面的既有模型。Control 自行写入的 `admin_run_content_access_audits` 不是独立身份凭证，也不防御 Admin Control SQL 凭据失陷。D5 的防护目标是：正常 HTTP 路径下 operator、viewer、停用或缺少 active 账号记录的操作者不能越权；内部附件端点不可经公网到达；API 代理只按数据库再次核验的操作者当前权限、审计记录和来源结构化附件精确引用操作对象。旧 Run 浏览器的 `admin_run_directory.user_input` 等正文投影仍属于既有独立路径，不是 D5 的授权来源；D5 导入正文必须通过自己的先审计、显式 active 门控读取路径。

- **导入权限、账号与脱敏约束**：仅 `platform_control_operators.role = 'admin'`、`status = 'active'` 且对应 `user_accounts` 明确存在且处于 `active` 状态（具备 `run_content.read`）的管理员可搜索、预览、导入真实对话或读取已导入用例与附件。数据库撤销 Admin Control 对导入用例结构表敏感列（`agent_evaluation_cases` 的 `name`、`assertions` 与 `agent_evaluation_case_jobs` 的 `case_name`、`assertions_snapshot`）的直接 `SELECT` 权限；无正文权限角色在 `admin_evaluation_case_projection` / `admin_evaluation_job_projection` 中不仅被置空 `inputText`、`attachments` 与 `source`，导入用例的 `name` 与 `assertions` 也统一脱敏为静态占位值 `[已脱敏导入用例]` 与空数组，其整体保存请求不获准写入评测集；导入接口在未传自定义名称时使用静态默认名 `真实对话导入用例`，并向评测集递增 `content_version` 以区分后续批次使用的用例快照。
- **结构化附件事实与审计顺序**：检索来源 Run、读取 Thread 轮次、预览、导入与后续读取已导入正文/下载副本/重放运行均先写入 `admin_run_content_access_audits`（分别记录 `'评测正文读取'`、`'评测导入'`、`'评测附件读取'`、`'评测重放'`），再从 `admin_run_import_input_content`、`admin_run_import_event_content` 与 `admin_run_import_attachments` 安全屏障视图读取正文；D5 不读取旧 `admin_run_directory.user_input` 投影。其中 `admin_run_import_attachments` 与 Migrator RLS 仅采信绑定到 `(tenant_id, thread_id, run_id)` 的结构化回执 `thread_input_receipts.input_attachments`（每轮上限 20 个且源资源须 `visibility = 'searchable'`），不从对话 Markdown URL 推断附件权限；显式仅导入文本时跳过附件读取和复制。导入来源仅允许 `normal`、`api` 正式 Run（拒绝 `evaluation` 与 `playground`）。
- **评测正文读取**：列表在同一条正文语句中复核权限、写入审计并返回用例，只解封审计返回的评测集、来源及不可复用的导入审计 ID；语句开始前已生效的撤权不得读取正文或记为已披露。详情与对比依据批次快照中的来源审计（不依赖现存用例）；可选助手回复另经显式 active 账号与同事务来源审计门控。重放先审计结构化来源，再从 `admin_evaluation_execution_case` 取得完整输入、附件和断言。执行投影无权时不返回行；批次只接受与评测集实际用例数一致的快照，不能用展示脱敏值代替断言。
- **副本生命周期**：Admin Control API 不持有读取源 Resource 或直接操作受保护副本的对象凭据。它在 `agent_evaluation_attachment_commands` 先登记固定物理键，由 API 内部端点 `POST /internal/evaluation-attachment-command` 执行单次租约。成功复制仍未绑定；绑定与过期对账争用同一行。回收不依赖原账号，按副本 ID 与物理键检查用例和活动批次持有者。确认写者已停止时删除对象；可能仍有迟到条件写入时，以同键零字节围栏覆盖数据并保留围栏，不物理删除该键。导入用例、批次历史或未收敛台账仍在时拒绝下行迁移。
- **执行期物化**：`_evaluation` 通过受当前批次和执行租约约束的 `evaluation_approved_attachment_copies` 读取获准副本；Admin Control 的结算与出站预留共用受限投影 `admin_evaluation_review_job`。API 的物化对象句柄只暴露读取，API 进程还装配另一个可读写的附件命令代理。物化先在 `agent_evaluation_materialization_staging` 关联租户 Blob 操作。暂存键的单次条件 PUT 许可与释放互斥；未知写入必须用同键零字节围栏终止，不得删除围栏或凭一次缺失的 HEAD 确认释放。资源发布、暂存确认、结构化回执及 Run 入队同事务全成或全败。失败后先进入待释放；解绑、对象 GC、确认失败均可重试，不依赖发起账号。成功的物化资源是执行者 Tenant 中的普通 `searchable` 资源，目录副本回收或平台角色降级不撤回已授予的资源。

诊断轨迹是既有的独立授权例外：视觉输入路径在诊断开启时可能把源图片字节以 base64 写入轨迹；具备轨迹正文权限的管理员仍可按 Run 浏览器的既有审计路径读取，不由 D5 附件租约约束。此例外不向 operator 开放，也不改变 D5 导入只按受保护副本代理读取的契约。旧 Run 浏览器的正文投影及其门控仍保持原状；它不是 D5 导入的授权来源。


启用 `model_score` 的导入用例可将输入文本与评测 Run 的证据发送到套件指定的评审 Provider；应仅选用获准处理这些内容的 Provider。评审请求不包含受保护附件的原始字节。
