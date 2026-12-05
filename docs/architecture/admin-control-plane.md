# 后台控制面与运行配置

本文面向修改后台管理 API、模型/记忆/沙箱/运行设置或 Worker 配置读取的开发者，说明控制面与 Runtime 之间的配置所有权和快照不变量。接口、页面和角色操作细节见[维护者开发边界](../maintainers/runtime-development-boundaries.md#平台控制面)，变量与默认值见[配置参考](../reference/configuration.md)，沙箱配置见 [Sandbox Provider](sandbox-providers.md#后台配置与分配)。

## 边界

- 用户 Web、Skill 发布和平台控制面保持不同的身份与授权边界。统一 Admin API 进程同时承载控制面与 Skill 路由，但内部仍使用 Admin Control 与 Skill Publisher 两套数据库连接，Skill Publisher 另持发布用对象存储凭据；合并的是进程与 HTTP 边界，不是数据库权限。
- 管理请求使用同源 Hoox Session，Admin API 向固定主 API 校验会话与有效管理身份，再按领域角色（`viewer`、`operator`、`admin` 及 Skill 管理身份）授权。浏览器路由、菜单可见性和查询缓存都不构成授权事实。
- 统计面只能读取预定义的跨 Tenant 聚合视图，不获得 Prompt、模型正文、Tenant 业务行或对象存储内容。[Run 浏览器与正文访问](#run-浏览器与正文访问)和[接入管理](#接入管理边界)使用各自独立的受限读取与授权，不能借此访问任意业务表。
- 控制面路由不按路径区分持久层瞬态不可用：`UNAVAILABLE` 返回 HTTP 503 `DEPENDENCY_UNAVAILABLE`。提交结果未知遵循[数据库错误契约](persistence-and-database.md#事务与幂等)，不得当作 503 自动重试。
- PostgreSQL、对象存储、监听地址、数据库角色和平台根秘密（包括 `MODEL_CREDENTIAL_ENCRYPTION_KEY`）由部署配置提供，不依赖自身管理的动态配置，也没有通用环境变量编辑器。
- 版本、提交和构建时间属于后台静态产物。Demo 发布 ID 由部署注入，不能进入静态产物或公开健康检查；`GET /v1/admin/control/access` 仅在有效 Hoox Session 拥有控制面角色时附带只读 `demoReleaseId`，且禁止缓存。不返回其他部署环境值。

## 配置是类型化、不可变的事实

- 模型 Provider、记忆、运行设置和沙箱配置都保存为不可变 Revision，带类型校验、审计和全局 generation。保存接口要求幂等键与 `expectedGeneration`，服务端事务完成授权、并发比较、写入、active 切换与审计，失败不留下待启用状态。
- 模型配置以 Provider 为聚合根，一个 Revision 包含多个模型条目和一个默认模型。已保存的输入模态、上下文窗口和最大输出就是 Worker 的模型能力事实；模型家族 Profile 只补充请求协议，不用硬编码能力值覆盖已保存配置。Pi 目录只用于填充初始值。
- 运行设置包含工具调用模式、工具启用名单、并发上限、标题模型引用和上下文压缩参数；未保存时使用部署回退值，页面明确区分推荐值和已保存值。

## 平台品牌

品牌是部署方共用的界面配置，不归 Tenant、Agent 或 Run，也不进入 Prompt、工具 Schema 或 Run 配置快照。`platform_branding` 保存单例、generation 和更新元数据；它不是模型等运行配置的不可变 Revision。

只有有效的平台 `admin` 可以读取管理设置或保存品牌。保存事务内复核角色、比较 `expectedGeneration`、更新单例并追加 `platform_branding_audits`；同一 `requestId` 与相同操作者、内容重试不会重复保存，复用不同内容或并发覆盖返回冲突。审计仅记录操作者、请求摘要、generation 和时间，不复制 Logo 或字段正文；审计失败回滚品牌变更。管理数据库角色不能更新或删除审计。

主 API 的匿名读取只访问 `public_branding` 安全屏障视图，经固定字段投影与契约校验返回产品名、位图 Logo、主色、页脚链接和隐藏模块。Runtime 没有品牌底表或审计表 ACL，不获得写入口。公开字段不能放置凭据或内部资料。

Logo 仅接受有大小上限和匹配文件签名的 PNG、JPEG、WebP data URL，拒绝 SVG、远程图片 URL 和 HTML；组件只以 `img`/图标链接引用图片，不内联可执行内容。名称与链接文字由 React 按纯文本渲染，链接只允许 HTTPS 与受限 mailto。共享主题层根据主色计算可读前景、悬停和按下色；未配置主色时不覆盖既有 CSS 变量或 Ant Design 默认配置。

品牌只控制集中交付面板的显隐；功能入口由公开功能开关决定。品牌不会停用后端能力、撤销空间成员关系或改变 API 授权。平台品牌应用于工作台（含登录页）与管理后台；静态 Landing、构建时站点元数据、PWA manifest 和公开嵌入组件不受动态品牌配置影响。读取失败时界面保留默认外观；保存成功后当前后台生效，其他页面刷新读取。

字段限制、路由和恢复默认语义见[品牌设置参考](../reference/branding.md)；默认素材真源仍由[品牌资产](../reference/brand-assets.md)拥有。

## 接入管理边界

用户管理目录同时包含登录账号与 API 映射的终端用户。后者返回 `source=api_mapping`、外部 ID 作为显示名、空登录邮箱及零登录会话；平台管理员可沿用停用/恢复接口，并在同一幂等事务写入审计。Admin Control 对映射表仅有读取与 `status` 列更新权限，不因管理终端用户获得其 Thread/Run 正文访问权。身份与拒绝语义见[Headless 终端用户](identity-and-session.md#headless-终端用户)。

- API Key 与 Webhook 属于部署方集成配置，只由有效的平台 `admin` 在后台「接入」管理；`viewer`、`operator`、仅有 Skill 管理授权的身份、Tenant Owner/Admin 与 API Key 均无此权限。工作台只面向终端用户，不提供这两类管理入口。
- 页面使用管理员可搜索的空间目录选择目标，展示团队名或个人用户邮箱/名称。默认目标固定为初始化管理员的个人空间，不随当前登录管理员变化；无法解析时不预选。管理员不必成为目标空间成员；服务端在事务中复核平台管理角色与目标空间。跨空间的资源 ID、缺失空间或已删除资源统一返回 404。
- `GET /v1/admin/control/integrations/tenants` 只向有效平台管理员返回空间 ID、可读名称、类型及是否为初始化管理员个人空间；读取通过受限安全视图，不授予 Admin Control 对 Tenant 或用户目录底表的通用读取权限。
- 路由前缀为 `/v1/admin/control/integrations/:tenantId`。`GET/POST /api-keys` 列表和创建，`POST /api-keys/:keyId/rotate` 轮换，`DELETE /api-keys/:keyId` 吊销；`GET/POST /webhooks` 列表和注册，`POST /webhooks/:webhookId/rotate-secret` 轮换密钥，`POST /webhooks/:webhookId/disable` 停用，`DELETE /webhooks/:webhookId` 逻辑删除。用户 API 的 `/v1/api-keys`、`/v1/webhooks` 不提供兼容管理路由。
- 管理操作复用 API Key、Webhook 持久化仓储与现有领域校验；读取和变更均在事务内写入 `integration_admin_audits`，只记录操作者、Tenant、动作、目标 ID 和时间，不写入 Key、Webhook 密钥或密文。审计失败会回滚变更。Admin Control 只获得接入表的必要 ACL 与身份关联的列级权限，不能读取 Webhook 密文、Thread、Run 或 Webhook Outbox。
- API Key 创建与轮换、Webhook 注册与密钥轮换各只在成功响应中返回一次明文，不进入持久回执、查询缓存、日志或错误；页面关闭、离开页面或切换 Tenant 后无法取回，迟到响应不能显示到另一 Tenant。请求失败时先刷新列表核对结果，不自动重试写入。
- Webhook 地址经 Tool Router 校验公网 HTTPS 目标；投递、签名和停用语义见 [Webhook 参考](../reference/webhooks.md)。`WEBHOOK_SECRET_ENCRYPTION_KEY` 只注入 Admin Control 与 Scheduler，主用户 API 和 Worker 不需要该根密钥；未配置时仍可管理 API Key 和读取、停用、删除 Webhook，但注册与轮换密钥返回 503。

## 外部工具注册边界

- 只有有效的 `admin` 能在「Agent → 外部工具」注册 MCP Server、写入或清除凭据、探测、发布、查看批次及其不可变版本、撤销批次。HTTP 单端点声明与 OpenAPI 片段共用导入器，只返回预览；没有 HTTP 发布接口。
- 草稿设置和凭据共享一个 generation；变更必须匹配 `expectedGeneration`。MCP 端点只接受不含用户信息、查询串和片段的 HTTPS 地址；改地址前必须清除已绑定的凭据。凭据独立加密：草稿密文绑定草稿 ID，只在探测或发布时解密；每个发布版本重新加密并绑定自己的版本 ID。管理响应、命令回执与审计不含明文或密文。
- 探测经 Tool Router 检查 HTTPS 目标并逐工具报告。探测（包括发布前探测）共用进程级全局与目标并发上限，并将 initialize、通知及所有分页的响应字节计入单次探测总预算；超预算失败关闭。带凭据时，远端工具元数据若包含凭据原文、反转、URL 编码、Base64/Base64URL 或十六进制编码，探测拒绝该工具且不回显其名称或 Schema。该检测是凭据只写边界的纵深防御，不替代凭据不进入日志、错误及凭据响应的约束。
- 发布不信任浏览器的报告：重新探测，在事务内锁定草稿并复核 generation，再一次写入批次、所有版本（含远端原名和 Schema 摘要）、凭据、成功审计与幂等回执。草稿变化、清单为空或任一工具不合规都不产生部分版本。写命令的幂等键按操作者隔离，同键同请求返回既有结果，同键异请求冲突。发布在探测前写入绑定请求摘要的数据库租约，跨 API 进程协调同键请求；竞争者等候或读取已提交回执。崩溃遗留的租约到期后可被接管，发布事务必须锁定并复核租约所有者，旧执行者不能提交或释放新租约。明确失败释放执行权但保留请求摘要；结果未知保留租约等待对账。探测失败、拒绝或写入异常后按原键及摘要精确读回；若 COMMIT 结果或读回仍不能确认，管理 API 返回 HTTP 500 `TRANSACTION_OUTCOME_UNKNOWN` 且 `retryable: false`。调用方应先用原幂等键查询结果，不得自动重试、换键重写或重复发布。
- `@hoox/persistence` 内的批量发布与既有单版本适配器共用不可变版本和凭据的写入入口。调用方持有事务，版本与其绑定的密文不能分开提交；HTTP 版本写入已校验的方法，MCP 版本不绑定 HTTP 方法。
- 单次探测保留的解析工具对象最多 64 个，整体响应累计字节受同一预算约束。注册、凭据、批次、发布声明、命令或审计数据存在时，迁移拒绝破坏性回退；空库仍允许完整回退与重新升级。
- 撤销对整批生效，不改写版本。Agent 编辑者（`operator`、`admin`）只通过 `external_tool_selectable_versions` 选择版本；视图只含版本 ID、来源、模型可见名称、描述和批次名，不含端点、Schema 或凭据。Agent 草稿保存与发布都在事务内复核来源和可选状态，与撤销互斥；已撤销版本不能再次选入。Runtime 不获这些管理表或视图的访问权。

## 凭据

- 模型与记忆 API Key 是只写字段。Admin API 用平台主密钥经 HKDF 派生 AES-256-GCM 密钥加密，AAD 绑定用途和 Provider；密文可以在同一 Provider 的后续 Revision 复用，不能跨 Provider 搬用。
- 读取投影、审计、幂等响应和错误只返回 `credentialConfigured`，不返回明文或密文。`providerKey` 是内部标识，入口拒绝常见密钥形态。
- 平台主密钥只授予 Admin API 与 Worker，必须稳定并备份；更换会使已保存凭据无法解密。记忆作用域秘密同样不得删除或更换，否则既有用户记忆标识会改变。

## Run 快照

Agent 版本在受理 Run 时固定，见 [Agent 定义、版本与 Run 快照](agent-definition.md)。平台运行配置仍在 Worker 首次解析时固定；Agent 的显式内置工具清单受平台快照的 `enabledTools` 约束。Agent 记忆策略可显式开关或跟随平台设置，任何 Agent 配置都不能启用平台未配置的记忆。固定模型的解析需要按 `providerKey + providerRevision + modelId` 精确定位已保存配置，不能复用“当前 active”解析结果。

新配置不改变已经开始执行的 Run，进程重启后也恢复同一配置：

- Worker 首次为 Run 解析配置时写入平台运行配置快照，固定平台模型 Revision（与其绑定的凭据）、记忆选择（包括“未配置”）、工具调用模式与启用名单；压缩参数另存独立快照。固定模型 Agent 另按自己的 Run Agent 快照解析模型与凭据，不解密快照里的平台模型凭据，也不改变平台记忆的回退条件。
- 同一 Run 的重试、恢复 Attempt 和子 Agent 按已有快照读取配置，不反查当前 active 配置。排队但尚未建立平台运行配置快照的 Run 采用首次解析时的 active 配置，不影响已固定的 Agent 版本。
- 并发上限在调度时热读取，读取失败保留最后有效值；降低上限不取消在途 Run。
- 部署回退模型的具体参数不持久化，修改对应环境变量前应排空在途 Run。

## 首次安装与未配置状态

- 空安装通过首次运行页面在锁定唯一 `installation_state` 的同一事务中创建初始管理员、个人 Tenant、会话与控制面授权。已有管理员（包括禁用状态）即关闭该入口，重启不能重新提权。production 与代理后的初始化需要部署安装令牌。
- Worker 与 Scheduler 在模型或沙箱未配置时继续常驻：数据库、对象存储与角色检查仍是启动门槛，但 readiness 报告未就绪且不领取业务任务。后台保存配置后同一进程自动读取；“配置已保存”不等同远端可用。
- 后台读取或凭据解密失败时失败关闭，不退回旧部署凭据掩盖故障。

## Run 浏览器与正文访问

后台“运行记录”按 Tenant、状态、时间和用户问题关键词浏览 Run，列表显示问题、Thread 标题、Agent、发起用户及调试指标。问题和标题来自 `run_execution_inputs`、`threads` 的只读投影视图；时间线复用 `@hoox/trajectory` 的投影。接口与页面入口见[维护者开发边界](../maintainers/runtime-development-boundaries.md#平台控制面)。

- **管理员直接调试**：有效 `admin` 在列表和详情直接看到用户问题、思考、回复、工具参数/结果与错误；查看问题和标题不会替代正文审计。`viewer`、`operator` 可以查看结构指标，但不会收到问题、Thread 标题或事件正文，正文接口始终拒绝非管理员。
- **正文读取必审计**：每次管理员详情加载、Attempt 切换或刷新正文时，服务端在同一读写事务内以本人身份写入 `admin_run_content_access_audits`（操作者、Tenant、Run、Attempt、时间与事务号），再读取 `admin_run_event_content`。该视图只放行“有效 `admin` + 本事务写入 + 审计号与 Tenant/Run/Attempt 全部匹配”的行；审计写入被 RLS 拒绝时整个读取失败，旧审计号在后续事务中读不到任何行。界面不要求额外点击，也不展示审计操作提示。
- **审计独立保留**：正文访问审计不引用业务行，不阻塞 Run 数据的保留清理，也不随其删除。只有有效 `admin` 能写入或查看该表，Runtime 与 Team Coordinator 对其零 ACL。
- **完整轨迹读取**：逻辑轨迹也受 `run_content.read` 保护。每个 Run/Attempt 分页请求都先写独立访问审计，再通过审计事务限定的目录视图读取 Blob 索引；对象正文只在审计提交后按引用读取。分页在下载前按索引字节数执行 2 MiB 预算，并将 Blob 读取并发限制为 4；超大单事件返回受限占位记录。任何授权、审计、索引或对象读取失败均失败关闭，不输出轨迹正文、秘密或对象键。管理 Web 自动汇总分页；时间轴和账本共享一个显示窗口，详情 JSON 只在展开时生成。达到 50,000 条或 20 MiB 上限时明确标记汇总仅覆盖已加载部分。
- **授权位置**：菜单和页面路由不参与授权；服务端在每个请求中重新解析角色，数据库视图与 RLS 再独立校验一次。操作者被停用后，列表、结构详情与正文读取均立即失败。
- **来源与 Playground**：Run 目录的 `agent_definition_id`、`agent_revision_id` 与 `origin` 来自持久化快照和 Run 来源列。Playground 运行可在实时 Run 浏览器中查看，但不计入业务运行数、会话数及 Token 指标；个人目录与终端用户路径排除 Playground Thread/Run。
- **耗时与用量口径**：耗时为 Run 创建到最新 Attempt 结束的端到端时间（含排队），未结束时缺省；模型调用次数与 Token 为该 Run 所有 Attempt 的用量账本汇总；工具调用、失败与错误计数只统计最新 Attempt 的持久事件。时间线默认展示最新 Attempt，可切换历史 Attempt。

## Agent 指标与成本

后台「数据运营」通过 `GET /v1/admin/control/agent-metrics` 读取按小时聚合的指标。查询必须提供时间范围且最多 90 天；可按 Agent、Revision、Tenant 与来源筛选，默认排除 `playground` 和 `evaluation`，明确选择来源后可查看这些 Run。聚合视图只返回小时、维度标识、计数、比率、分位数、Token、轮次、成本及点赞/点踩计数与比率，不返回附言、Prompt、用户输入、模型回复、工具参数或事件正文；Admin Control 对应底表保持零 ACL。

- 成功、失败和结果未知率以已结束 Run（成功、失败、取消或结果未知）为分母；取消不计入成功或失败分子。结果未知表示最新 Attempt 进入 `recovery_required` 或 `abandoned`，不能推断业务成功或失败。
- 工具失败率为最新 Attempt 中失败工具调用数除以工具调用数；没有工具调用时比率为未知。P50/P90/P99 只统计 Run 已成功、失败、取消或结果未知的样本，使用 Run 创建至最新 Attempt 结束耗时；waiting Attempt 的数据库完成时间不表示 Run 结束。
- 平均轮次按每个 Run 持久化的模型生成次数计算，包括用量为零的生成；Token 为该 Run 所有 Attempt 的累加值。缓存写入 Token 当前没有持久化维度。
- 模型配置可为输入、输出和缓存读取分别配置每百万 Token 单价与三位大写币种代码。每个 Run 首次记录模型调用时，将其固定模型配置的单价写入不可变计价快照；后续改价不追溯影响历史成本。任一实际用量维度缺少单价，成本为未知并显示“未配置单价”；不同币种分组展示，不做汇率换算。
- 每小时指标查询在数据库视图的 Run 基表扫描处应用半开区间 `[from,to)` 和所有筛选条件，`runs_metrics_created_idx` 支撑原始 `created_at` 范围定位；查询只返回前 10,001 个桶以检测超限，超过 10,000 桶即拒绝。数据库使用事务级 try-advisory 锁限制同一时刻最多一个指标查询，竞争查询立即返回暂不可用，不排队消耗连接。时间上限为 90 天；执行计划回归测试验证基表时间谓词可使用该索引。
- 点赞率与点踩率以该 Agent/Revision/小时内已提交反馈总数为分母；没有反馈时比率为未知。聚合不含附言或提交者标识。
- 新版本部署时从历史模型输出用量观测幂等回填每次模型生成计数；回退再应用会再次回填，缺少可识别输出观测的旧 Run 不会被伪造为有轮次。

## 修改检查清单

1. 新增配置项必须有类型、默认值、取值范围和明确生效时机（调度时热读，还是首次快照固定）。
2. 影响已在途 Run 的配置必须进入快照，并验证重试与恢复读取的是快照。
3. 涉及秘密的字段只写不读，投影、审计和日志均不包含明文或密文。
4. 新增读取跨 Tenant 数据的统计必须经过受限视图，不扩大底表权限。
5. 新增会返回 Prompt、模型输出、工具参数或用户输入的控制面读取，必须要求 `run_content.read` 并在同一事务写入访问审计；结构视图新增字段前确认其不是正文。

## Agent 定义与版本管理

后台「Agent → Agent 管理」维护平台所有的 `AgentDefinition`；个人和团队成员只有使用权。读写接口位于 `/v1/admin/control/agent-definitions`，使用控制面会话。`GET /v1/admin/control/agent-access` 只返回当前凭据可读取、可写入和可发布的能力，不返回 Agent 数据；服务端按有效控制面角色和访问令牌 scope 计算，并以 `private, no-store` 响应，客户端不能提交身份或权限参数。后台页面使用该轻量探针做周期、回焦和可见性复核；Agent 列表只在页面加载或权限变化后读取。`operator` 与 `admin` 可管理 Agent；`viewer` 只能读取已发布过的版本，包括停用或撤销后的历史，草稿 Definition、草稿 Revision 和正文对其不可见。服务端在数据库事务中确认有效角色；管理策略只绑定控制面数据库角色，Runtime 不因调用者也是平台管理员而获得草稿视野。菜单不参与授权。默认 Agent 同样可编辑，无删除接口，控制面连接也没有删除 Definition 的权限。

- 保存编辑会追加一个草稿 Revision，不修改已有版本，也不切换当前发布版本。发布时显式选择未撤销的草稿或历史版本；版本差异由两个获授权的不可变 Revision 正文在浏览器比较，列表和历史不返回正文。Operator 指令使用 UTF-8 字节上限且不接受动态模板变量。显式内置工具名单在保存、发布和恢复时均受平台当前运行设置约束。
- 长期记忆可跟随平台、启用或关闭；显式启用不绕过平台设置。初始种子 Revision 的历史布尔设置在后台读取时映射为当前显式开关，不改写原始正文与摘要。
- 模型编辑器可选择跟随平台默认，或从已保存的 Provider 版本中固定一个已启用、绑定托管凭据且符合 Agent 引用约束的模型。保存、发布和恢复均按精确三元组校验；界面及管理接口不返回凭据。
- 写操作使用 `Idempotency-Key` 请求头和 `expectedGeneration`。重复的同一命令返回原结果；相同键用于其他请求、或用过期的 generation 提交不同命令，会返回冲突。普通发布对已撤销的 Definition 优先返回 `409 AGENT_REVOKED`。Definition 状态、审计与幂等结果同事务提交，失败不留下部分更新。
- 停用阻止新 Run；Revision 撤销是不可逆的独立事实。用户端开启时，停用绑定 Agent 或撤销其当前版本返回 `409 AGENT_BOUND_TO_USER_APP`，需先改绑或关闭用户端。撤销当前 Revision 时 Definition 也进入撤销状态，不自动回退到历史版本。重新上线必须使用独立的[恢复端点](../reference/admin-evaluations.md#agent-发布)并选择另一未撤销版本。页面要求确认并填写撤销原因；撤销与停用对 Run 的不同影响见 [Agent 生命周期](../specs/custom-agent-platform.md#43-生命周期)。
