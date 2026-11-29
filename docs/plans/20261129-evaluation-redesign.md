# 评测改版第一批实施计划

状态：**草案，待确认后实施**。本文供后端、前端和安全审查者冻结接口、安排迁移与分工，不描述当前契约。产品目标见[平台规范 §9.2](../specs/custom-agent-platform.md#92-评测集)；当前行为见[评测架构](../architecture/agent-evaluation.md)和[评测管理 API](../reference/admin-evaluations.md)。设计稿的页面布局为界面基准；角色切换、全阻断和第二批预览等演示状态不是交付契约。

## 1. 交付范围与现状

第一批交付独立评测集、Agent 发布门槛、多目标发起、跨 Agent/Revision 结果矩阵、结果抽屉、工具参数断言及表格编辑和 CSV/JSONL。沿用 #128 的模型评审和 #130 的单轮真实对话导入。不做评测 Mock、重复运行统计（`pass@k` / `pass^k`）、状态校验钩子、按评测集授权或紧急绕过门槛。本轮只改目标规范和计划；实现 PR 再同步架构和 API 参考。

当前 `agent_evaluation_suites.definition_id` 既是归属，也是 `agent_evaluation_runs` 的 `(definition_id, suite_id)` 外键一部分。批次已经固定目标 Agent、Revision、执行者个人 Tenant、套件 `content_version` 和用例快照，D5 的评审尝试、用量、结果、副本持有者和租约已经引用这些事实。发布的 `evaluationGate` 仅来自请求；历史请求不能当作长期策略自动回填。

## 2. 数据、迁移和安全边界

### 2.1 独立评测集与历史

- 继续使用全局唯一的 `suite_id` 和 `case_id`。套件不再保存 Agent 归属；批次以独立 `suite_id` 外键引用套件，仍以 `(definition_id, revision_id)` 外键引用真实目标。保留批次与作业、追加式结果、评审事实和运行的复合外键及 `origin=evaluation` 限制。不从真实对话的来源 Agent、创建者或当前套件内容推导历史目标。
- 保留原套件、用例、批次、版本、快照、结果和审计标识，不克隆套件、重打分或重算历史通过率。表格编辑按稳定 `case_id` 修改，写入携带 `expectedContentVersion`；校验后锁套件，整组变更原子提交，实际变更只递增一次。过期版本报冲突，不应用部分修改。
- 用例移除改为退役（`removed_at`），套件删除改为归档（`archived_at`）；保留字面 ID 和外键目标，不允许换套件、复用已移除 ID 或重写历史快照。归档集只读可查历史，不再编辑、重放或新绑门槛；任何门槛仍引用时拒绝归档，需先显式解绑。移除或归档时按 D5 路径释放现用副本引用；在途批次持有者继续固定副本，不等归档后重新挂载。逻辑归档不承诺附件字节永久可下载，也不替代数据保留或清除策略。

### 2.2 追加迁移与切换

1. 迁移前验证已执行迁移 checksum、外键目录、各类行数及源审计匹配，覆盖手工用例、导入副本、在途批次、评审尝试和待回收台账。禁止修改已执行的 `0028`—`0040` 等迁移；新编号在实现合并前按主线分配。预演迁移锁时长、备份与恢复方式；锁等待超预算时中止，不在生产长时间等锁。
2. 可先部署只加结构的迁移（归档/退役列、新直接套件 FK 和索引等），保留旧 writer 所需形状；切换时排空旧控制面/API/Worker 版本及短期租约命令，暂停领取和评测/发布写操作，不必等待所有历史和在途批次终结。校验新 FK 后删除旧 `(definition_id, suite_id)` FK、套件级归属 FK、唯一约束及套件 `definition_id`；同时改写依赖查询、投影和角色引导，不做新旧 writer 混跑。切换后依据原 Run ID 和 claim generation 恢复领取、物化和取消，不为同一用例补发 Run。
3. 验证行数、版本、附件持有者及审计绑定不变，并复测跨 Agent 执行、旧批次取证和回收。切换前可回退兼容应用；切换后采用向前修复。生成跨 Agent 批次、归档/退役或新策略后，旧归属无法无损恢复，下行迁移必须拒绝；备份恢复仅用于受控灾备，另行核对已产生的外部工具副作用，不宣称数据库回滚能撤销它们。

### 2.3 权限与 D5 不变量

评测集是**平台后台资产**，不是 Agent 可用范围或 Tenant 的派生资产。已认证且平台角色有效的 `admin`、`operator` 可看结构、分数和汇总，并可取消匹配套件的批次；取消不读正文，不额外要求账号或原执行者个人 Membership 仍有效。只有对应账号显式 `active` 且具备 `run_content.read` 的平台 `admin` 可写套件和用例、读正文、导入/导出、管理门槛；发起重放还须校验执行者的个人 Tenant 和 active Membership。`viewer`、普通 Tenant 用户、Runtime 不因知道 ID 取得访问权。发布仍沿用 Agent 管理权限（包括 `operator`），但只有上述管理员能改门槛；不授予 operator 添删门槛或读取评测正文的权限。平台角色门控应在持久化操作内验证，不能只依赖 HTTP 路由。

- **导入来源与审计**：正式来源仍仅 `normal` / `api`，选择一个正式轮次，沿用来源搜索、任选助手回复和 `textOnly`。来源事实由服务端绑定 `(tenant_id, thread_id, run_id, importAuditId)`，不接受批量文件或普通编辑伪造/覆盖。源附件仍只认结构化 `thread_input_receipts.input_attachments`、固定版本、来源可见性和当前上限，不信任正文 URL。D5 的搜索/轮次/预览、导入、正文读取、下载、重放继续先审计再取证；批次详情以快照内来源审计为准，不以用例仍存在为条件。`admin_evaluation_review_job` 的旧重放审计 `definitionId` 已是批次目标，保留该审计键及旧语义，连同 `suiteId`、批次、发起人、来源和不可复用 `importAuditId` 精确校验；套件级正文/附件路径改按套件与来源绑定，不能删除批次目标校验来兼容旧审计。
- **受保护副本**：附件下载核验 `(suiteId, caseId, copyId)` 与当前持有者，只走带审计的内部代理，不返回物理键、源 URL 或未审计的正文。继续使用固定对象键、单次租约、批次持有者、物化暂存和未知写入围栏；清理不依赖原账号。物化只发生在发起人的个人 Tenant，由原执行命令在核验身份、Tenant、Run ID、租约和 generation 后读取获准副本；不得借独立套件扩大任意源 Tenant 的读取。已授予到执行者 Tenant 的资源不会因目录副本被回收而被撤回。
- **列 ACL / RLS**：新表启用并强制 RLS，按原角色拆分读写；Admin Control 只能通过必要的列和安全屏障视图取结构或有权正文，不扩大直接读取输入、来源、快照、附件、断言值或评审理由的 ACL。维持导入名称占位、断言/评分标准脱敏，新增 `tool_called_args` 的期望值、观测值和解释均属正文，不写入已有结构结果列；未授权投影只给判定和非敏感原因码。矩阵使用独立的结构投影，不访问理由或事件正文；正文抽屉及导出处复核显式 active，并在正文语句中按审计返回范围解封来源数据。评审尝试、理由事实、用量继续各自按现有键追加，不得给结果或评审事实新增 UPDATE/DELETE 权限。逐一验证 Migrator、Admin Control、Runtime、`_evaluation` 和 Worker 的直接读写、连接池 role 恢复及普通 Run 的计划快路径；不新增业务 routine 或放开普通 Run 目录、Webhook 等来源白名单。
- **真实执行**：不读取 Playground Mock；工具可能有真实外部副作用。发起页提示使用测试账号和测试服务，不能把“个人 Tenant”当作副作用隔离保证。撤权时前端清正文缓存、关闭下载/导出和进行中的正文请求，不复用旧角色下的正文；后端拒绝或降级返回，界面没有脱敏切换开关。

## 3. API 契约（拟定）

以下路径相对 `/v1/admin/control`，沿用后台认证与成功/错误封套，文件流除外。`batchId` 是 `agent_evaluation_runs.id`，不等于单用例的底层 `runId`。结构/正文分级由服务端决定，`contentAccess` 仅描述响应可见性，不能作为请求中的授权参数。

| 方法与路径 | 最小请求与返回 |
| --- | --- |
| `GET /evaluation-suites` | `cursor, limit, search, definitionId?, gatedOnly?`；只列表头（ID、版本、用例数、最近批次摘要、门槛引用）。按 Agent 筛选表示批次或门槛引用，不表示归属。归档集默认隐藏，可显式查历史。 |
| `POST /evaluation-suites`；`GET/PATCH/DELETE /evaluation-suites/:suiteId` | 创建、读元数据、按 `expectedContentVersion` 更新；归档用 `If-Match` 携带当前版本。正文权限不足省略评审模型/评分标准；不同时返回所有用例。已绑定门槛的套件归档返回 `409`。 |
| `GET/PATCH /evaluation-suites/:suiteId/cases` | 按游标分页；写入 `expectedContentVersion, operations[]`（增、改、退役），返回新版本与变更 ID；重复 ID、越权、无效行或版本冲突整体不写。编辑已有导入用例不改来源；现有附件引用语义不变，不授权跨用例挪用副本。 |
| `POST /evaluation-suites/:suiteId/cases/import`；`GET /evaluation-suites/:suiteId/cases/export` | 按 `format=csv|jsonl` 和 `mode=validate|commit` 预检或提交文件；提交携带 `expectedContentVersion` 和幂等键。导出读取指定内容版本，见下文。 |
| `GET /evaluations/reviewer-models`；`/evaluations/import-sources/*` | 平台级评审模型选择与 D5 权限探测、搜索、轮次、预览；方法、来源筛选与审计保持现有含义，不接受目标 Agent 作为授权输入。 |
| `POST /evaluation-suites/:suiteId/import-case`；`GET /evaluation-suites/:suiteId/cases/:caseId/attachments/:copyId/content` | D5 单轮导入及安全下载迁至套件路径；先创建套件，不再隐式建套件。导入按预期版本提交，冲突时未绑定副本走现有清理。下载继续 `private, no-store`、附件下载、`nosniff`。 |
| `POST /evaluation-suites/:suiteId/batch-preview` | 与发起共用目标、版本和并发校验；只返回 `totalCases`、`totalRuns`、可证明的工具缺失和有历史可比样本时的开销预估（注明覆盖量）。沿用发起权限；缺工具预警如需读取导入断言，先审计后仅投影匹配所需字段，不返回参数和来源正文。预检不创建批次；服务端仅在发起事务中最终验证。 |
| `POST /evaluation-suites/:suiteId/batches` | `{ expectedContentVersion, targets: [{ definitionId, revisionId }], maxConcurrency }`，`Idempotency-Key`；一个目标一个批次。同一事务锁套件校验所有目标后以集合式 SQL 固定同版快照、各自的审计及副本；任一无效整体不入队。按目标数 × 有效用例数及快照总字节施加受理预算，超限拒绝而不拆分提交。只允许既有可测的草稿/已发布目标；目标配对与撤销状态由服务端核验。预警仅报告可根据固定配置证明的缺失，不猜测动态工具是否可用。限制一次 1–6 个去重目标，单批次并发沿用 1–32 和全局分配器。返回批次摘要 ID；工具缺失提示不阻止入队。 |
| `GET /evaluation-suites/:suiteId/batches`；`GET/DELETE /evaluation-suites/:suiteId/batches/:batchId` | 分页摘要、读取列头、请求取消。按 `(suiteId, batchId)` 校验，错配按不存在；取消沿用排队立即取消、活动异步取消。 |
| `GET /evaluation-suites/:suiteId/matrix` | `batchIds, baselineBatchId?, change=all|changed|regressed, cursor, limit`；批次均须属于该集，基线必须在所选列内。返回 `columns, rows, nextCursor`；后端提供单元格的 `outcome, score?, change, changeReason?` 及版本差异，不传正文。 |
| `GET /evaluation-suites/:suiteId/batches/:batchId/cases/:caseId`；`GET …/cases/:caseId/trajectory`（同一批次路径） | 单用例快照和判定详情、运行及评审指标、分页轨迹。用路径反查绑定的底层 Tenant/Run/Attempt；不接收任意底层 ID 来授权。 |
| `GET/PUT /agent-definitions/:definitionId/evaluation-gates`；`GET /agent-definitions/:definitionId/revisions/:revisionId/evaluation-gates` | 读配置、带 `expectedGeneration` 和幂等键整体替换，以及只读达标预检。洞察与发布使用同一套后端判定，预检不签发发布许可。 |

**旧接口**：建议直接替换 `/agent-definitions/:definitionId/evaluations/**`（含旧双列 `compare`）并协调 Admin Web 与后端同版上线，不做会根据旧 URL 误授归属的别名。发布 URL 不变，详见下节。实施前清点仓内调用与部署方脚本并通知停用窗口；若确有独立更新的客户端，再单独批准限时的兼容读适配，不保留旧写入口。

**批量文件**：首批是可移植的用例内容交换，不是套件备份或 D5 导入。UTF-8 JSONL 每行仅 `{name, inputText, assertions}`；CSV v1 固定表头 `name_json,input_text_json,assertions_json`，三列分别为 JSON 字符串、JSON 字符串和 JSON 数组，再按 CSV 引号规则编码。导出数据单元格均以 JSON 引号或 `[` 开头，公式文本留在字符串内；测试通过 CSV 解码仍不可触发电子表格公式。服务端按行和累计字节做预算（建议每次 1,000 行、8 MiB，仍受用例/断言字段上限约束）；预检返回行号、字段和代码，不回显敏感值。提交重新验证同一文件与预期版本，以追加方式生成新 ID，全包原子写入并递增一次版本。导出某固定版本前先审计和校验权限，`private, no-store`、以附件下载；存在附件时要求显式确认仅导出文本、名称和断言，并提示数据不完整。绝不导出源审计、附件引用、附件字节、评审凭据或可恢复副本的标识。大套件可选行/分批导出，每次读取校验同一版本。正文导出是新的外流面，须经安全审查。

## 4. Agent 发布门槛

新增 `agent_evaluation_gates(definition_id, suite_id, minimum_pass_rate_bps, mode, updated_by, updated_at)`：联合主键 `(definition_id, suite_id)`，两个 ID 分别有 FK，套件 FK `ON DELETE RESTRICT`；`mode` 只允许 `block` / `warn`；阈值为 `0..10000` 整数基点（例如 95% 为 9500）。加反向 `suite_id` 索引用于归档检查。新增规则只接受未归档评测集；归档与绑定使用同一套件锁。写入沿用 Agent generation 乐观锁，以结构化审计记录前后配置、操作者和新 generation；空配置是管理员显式决定，不是调用方在发布时的可选字段。策略与 Agent Revision 内容分开，不随 Agent YAML 意外导出、导入或覆盖。

**发布事务**：仍用既有权限、幂等保护、`expectedGeneration` 和草稿/依赖验证；锁 Agent 行，再按套件 ID 排序锁所绑套件，所有批量套件操作按同序加锁，不允许持有套件锁的路径再争用 Agent 行。套件版本变更、归档及策略更新与此串行；在持锁后的同一条结构查询中为所有规则选择最新**完整、非空、未取消、同 Agent + Revision + 当前套件版本**的已完成批次，以 `(finished_at, id)` 稳定倒序，并核对结果数等于 `total_cases`。新排队/执行中或未完整结算的运行不能替代已有证据。发布以该查询快照为决策时点；之后才提交的批次终态只影响下一次发布，不延长锁来等待评分。普通诊断批次如允许覆盖评审配置，不参与门槛选择。成功数为 `passed`，未知等不计通过但纳入分母，使用 `passed * 10000 >= total * threshold`（实际精度不受 UI 四舍五入影响）。门槛只读汇总，不读取用例正文、附件或模型理由。

- 每条规则返回 `suiteId, mode, minimumPassRateBps, suiteVersion, state, batchId?, passRate?`；`state` 区分 `met`、`below_threshold`、`missing`、`stale` 和 `incomplete`。没有可用批次而只有旧版本历史，报 `stale`；同版仅有未完成、不完整、空或取消的历史，报 `incomplete`。读预检和提交之间如有变化，以事务实际决策为准。
- 有任何 `block` 未满足：返回 `409 EVALUATION_GATES_BLOCKED` 与结构化规则结果，发布、可用范围、generation 和成功幂等事实均不写入。只有 `warn` 未满足：正常发布，成功响应附 `evaluationGateWarnings`（无警告为 `[]`），同事务在发布审计/幂等事实保存规则模式、版本、来源批次、阈值及判定，不回显正文；只告警不要求确认字段，也不是临时绕过。成功响应丢失后的同键重试回放原决策，不能用重试重新发布。
- 新发布请求只包含 `expectedGeneration`，旧 `evaluationGate` 必须报显式 `400`，不能被 Schema 清洗或静默忽略，否则调用方以为临时门槛仍生效。原先已省略该字段的请求无需改结构，但必经持久策略。历史临时门槛不推断为默认策略；已有 Agent 初始无规则，由管理员在上线前清点并配置，或接受与此前无持久门槛相同的初始状态。不追溯阻断已发布 Revision；版本变更只影响下一次发布验证。

## 5. 结果矩阵、详情和资源开销

- **行与列**：行集合为所选批次作业快照的 `case_id` 并集，而非当前用例表。行名取基线快照、否则取最新选中批次快照。矩阵不读正文，导入行名一律为静态占位，授权后可在单格详情查原名；修改用例但 ID 不变仍同一行，列头标出内容版本，已删历史行仍可见，未覆盖的格用 `not_in_batch`，不等同于失败。列头标明 Agent、Revision、批次状态、通过率与基线差值、成本、Token、平均延迟和统计覆盖量。运行列表可选择任一列为基线；建议默认最近四列、最多六列、优先把已选列中最近的已发布 Revision 批次作为初始基线，否则用最早一列。
- **变化算法**：基线 `passed` → `failed` / `unknown` 标退步，反向标进步；`failed` 与 `unknown` 互换显示变化但不定进退，未运行、取消或不在批次不判进退。双方 `passed` 且都有模型分数时，基线分减当前分严格大于 `0.15` 标 `score_drop`，反向可标进步；不舍入后再比较。分数沿用持久化单用例模型评分（多条为已有聚合分）；跨版本或评审配置差异须显式提示，不能把矩阵颜色当作发布门槛。`changed`/`regressed` 过滤应用于完整选择集后再分页。
- **指标不另存第二份事实**：从批次 job/result 绑定的 `(tenant_id, run_id, origin=evaluation)` 读取现有 Run/Attempt 时间、Run 级 Token 观测和固定 `run_model_pricing_snapshots`；复用 Agent 指标的计价逻辑（含缓存输入），不用当前模型标价倒算历史。延迟定义为终结 Attempt 的 `finished_at - started_at`，以有效样本数求平均，不把排队、未启动和模型生成耗时混在一起；另显示现有模型生成耗时如有。模型评审用量及费用从 `agent_evaluation_model_usage` 分列统计（包括已记录但未产出结论的实际调用，不重复按结果 join），不计入被测 Run 的 Token；金额带币种与覆盖数，跨币种按币种展示，缺失或部分缺失不填零、不称总费用。以已落库用量为准，预估只作参考。
- **详情**：按 `(suiteId, batchId, caseId)` 读取不可变断言快照、逐条判定和评分理由（按断言序号和 generation 关联 D5 事实），以及底层 Run 的持久事件、工具调用与模型调用轨迹。详情判定统一为 `passed / failed / unknown` 并提供可定位的断言索引；历史记录无法精确判断某断言时不猜测，原批次结论仍保持不变。结构事件可用但正文脱敏；授权后按 Attempt/序号分页获取权限范围内的完整可用轨迹，不只读最后一段回复。多 Attempt、日志留存到期、历史没有原始参数或 Run 未启动时返回明确可用性状态，不伪造轨迹；原始证据未采集时不要求开启诊断或重跑。正文、工具载荷及导入来源需要相应审计，不从通用浏览器的旧门控反向授权。
- **查询预算**：列表、矩阵、单格详情和轨迹分开加载。先用所选批次和 `case_id` 做集合/差分，再 keyset 分页（默认 50、最多 100 行，至多 600 格）；游标绑定列、基线、过滤与排序，活动批次刷新允许更新状态，不提供跨页实时快照。基线/筛选改变或活动列更新时可从首页刷新。以 `(suite_id, created_at, id)` 支撑批次列表、`(suite_id, definition_id, revision_id, suite_version, finished_at, id)` 的完成批次索引支撑门槛，复用作业和结果的 `(evaluation_run_id, case_id)` 键；用受限数值投影一次聚合选中批次的 Run 指标，轮询只刷新活动列，不扫描事件正文或全 Tenant 指标。前端虚拟化、可取消轮询和详情按需读取。先以 10,000 用例 × 6 历史批次验证无 N+1、稳定分页和查询计划，记录冷/热查询耗时和扫描行数；若聚合超预算，再加可重建的结构汇总，不在第一批引入第二事实源。

## 6. 工具参数断言

新增严格区分联合成员 `{"kind":"tool_called_args","toolName":"refund","expectedArgs":{"order_id":123,"amount":50}}`。复用工具名长度和用例断言数上限；`expectedArgs` 为非空 JSON 对象，顶层按指定键包含匹配，各指定值类型敏感、递归精确相等（对象无序、数组顺序和长度一致，`null` 不等于缺失，`"50"` 不等于 `50`）。工具名必须精确匹配，任意**一次**同名调用覆盖所有指定键才通过，不跨调用拼参数；第一批无正则、路径表达式、自动类型转换或取反，也不承诺工具执行成功、外部副作用发生或状态改变。

**取证**：现有 `tool.started` 只有调用 ID、名称及有限展示字段，不能用于恢复完整参数。沿真实调用的 worker/工具执行边界，对 `origin=evaluation` 的实际调用在参数校验后、凭据注入和实际执行前记录专用受限事实（不采集平台注入的凭据、请求头、密钥及工具适配器标为敏感的参数；遇到被排除的待比对字段只能判未知）；关联 Tenant、Run/Attempt、调用 ID、工具名及可配对的事件序号，受当前 Attempt 写入 fence 与复合键限制，幂等追加；不能把尚未通过调用受理 fence 的参数当作证据。已有外部工具的参数 digest、自由文本、模型工具请求片段、调试遥测和工具回复都不是参数匹配证据；必须验证事实对应已受理调用，且覆盖首批支持的 root、子调用与客户端分派路径。Worker 无需读取评测集或跨 Tenant 正文；不把参数加入普通 Run 事件、SSE、日志、模型评审请求、Webhook 或 Artifact 索引。只有审计后的单格详情或现有评测结算（有效租约和发起人授权）可读匹配所需事实。

**失败与预算**：被测 Revision 明确不具备 `tool_called` 或 `tool_called_args` 正向断言要求的工具，或证据完整且无匹配时，该断言失败；发起预警不代替结算，确定缺工具时用例判失败，不被评审未知覆盖。若存在可能命中的调用但其参数证据缺失、过大、被裁剪或无法核验，且没有已核验的匹配，断言未知，不能把截断当不匹配或通过。建议限制期望值与单次证据各 4 KiB（UTF-8 JSON），最多 32 个对象键/数组元素、深度 8；每个 Attempt 最多 128 次、参数证据累计 32 KiB，超限只保留结构化溢出标记。拒绝重复键、原型保留键和不能无损比较的数值；使用安全 JSON 解码、own-key 比较、参数化 SQL 和 UI 文本渲染。保持现有 D5 事件读取、模型证据和截止时间预算；不把未受信任的参数拼进提示词、SQL、正则或可执行脚本。

**后续扩展**：在共享评测包按断言类型声明证据需求，并由确定性求值器返回类型化 `passed / failed / unknown` 及证据引用。后续状态校验可注册独立的受限证据提供方；第一批不接受 URL、脚本、任意状态读取或用户自定义执行钩子。

## 7. PR 顺序、分工与验收

方案获准后先冻结 §3 DTO、错误/权限状态和样例（正文可见、脱敏、版本冲突、门槛告警/拦截）。Codex 负责协议、共享领域包、持久化、Worker 证据、Admin Control API 和后端测试；应用入口只装配。Antigravity 消费冻结协议并负责 Admin Web 的独立导航、用例编辑/文件流、真实轮次导入、批次发起、矩阵/抽屉及 Agent 门槛页。前端预检、着色和禁用仅呈现后端事实，不自行计算权限、发布资格或用客户端过滤替代数据脱敏。发起保留设计稿的独立页；结果矩阵作为套件默认页，不展示角色演示开关或第二批交互。

| 顺序 | 实现 PR / 负责人 | 验收与安全审查 |
| --- | --- | --- |
| 1 | 独立套件、D5 安全迁移、表格/批量文件 API（Codex） | 追加迁移；从含历史评审和导入副本的 DB 升级，旧批次可恢复/取消、脱敏、回收，跨 Agent 新运行正确；行级/列级 ACL、审计、ID 错配、角色失权、附件并发/迟到写、CSV 公式和批量文件伪造审查；文件写入原子、版本冲突可重试。 |
| 2 | Agent 发布门槛（Codex） | 两种规则混合、同版同目标最新证据、旧字段拒绝及幂等回放；并发测试覆盖套件版本、门槛写入和终态提交；安全审查包含 operator 发布但不改策略、失败原子性和结构限定。 |
| 3 | 参数取证、矩阵与详情（Codex，依赖 PR 1） | 矩阵批次/版本差异、评分边界、用量口径和大数据 EXPLAIN；真实调用取证、证据缺失和预算、详情审计/失权、敏感参数和普通业务路径未扩权。 |
| 4 | 改版 Admin Web（Antigravity，可在契约冻结后并行开发） | 用确定性的接口夹具验证各页、亮暗/窄屏、键盘与文本状态；首次进入矩阵、基线与筛选、历史无证据、冲突重试、无权限缓存清理、警告发布成功及阻断；与真实后端联测和安全复核后同版启用路由，不发布混用旧 API 的版本。 |

实现 PR 各自补自动化测试；安全/迁移 PR 必跑隔离 PostgreSQL 权限和升级测试，附件代理失败演练使用隔离存储。合并前运行适用的格式、lint、类型及测试检查；更新[评测架构](../architecture/agent-evaluation.md)、[Agent 定义架构](../architecture/agent-definition.md)和[管理 API](../reference/admin-evaluations.md)对应事实。可先验证并合并兼容增量，但破坏兼容的后端与迁移不独立部署到生产；切换前用带在途工作的迁移夹具走一遍发布与回滚/向前恢复。

## 8. 风险、建议与待确认

| 待确认 | 建议与原因 |
| --- | --- |
| 上线兼容窗口及既有 Agent 的初始门槛 | 建议后台前后端同版、直接换路由；先清点独立调用方。不要从旧发布日志推断策略；部署前列出需要立即受保护的 Agent，由管理员预先确认配置。跨 Agent 数据写入后只能向前修复。 |
| 门槛证据与临时评审模型 | 建议允许迁移前的同目标、同内容版本、完整批次作为证据；第一批先只支持套件固定评审模型，不交付设计稿的临时覆盖。若确认需要覆盖，应明确标为仅诊断，不能满足发布门槛，也不得引入未获准接收导入内容的 Provider。 |
| 矩阵默认与分数阈值 | 建议默认 4 列、最多 6 列，不保存视图；默认选已发布批次为基线，任意手选。不把刚好 `0.15` 标退步（按“超过”，设计演示用的是 `≥`）；跨评审配置的分数仍标数值变化但提示不可直接归因。 |
| 批量交换的正文风险 | 建议第一批维持平台共享和现有正文角色门控；允许有审计的文本/断言导出，但不导出附件、副本或来源标识。若生产数据不允许下载，可先仅准导出手工用例，前端不做绕行。保留 D5 指定单轮，不打包多轮历史。 |
| 工具参数采集与真实副作用 | 私有、限量、按留存策略清理的参数事实是实现前的安全审查重点；若某工具路径不能证明已受理或无法安全取证，展示未知并声明覆盖限制。真实调用前明确提示使用测试账号；不新增 Mock 或绕过审计的开关。 |
