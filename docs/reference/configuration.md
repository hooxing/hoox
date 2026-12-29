# 配置参考

CLI 的 `HOOX_URL` 和 `HOOX_TOKEN` 分别覆盖已保存的后台 API origin 与登录凭据。`HOOX_CREDENTIAL_DIR` 指定凭据和当前后台地址的存储目录，默认是 `~/.hoox-cli`。`HOOX_LANG` 指定命令行的界面语言，见 [CLI 参考](cli.md#界面语言)。`--token-file` 优先于 `HOOX_TOKEN`。本地离线校验无需部署地址或凭据。[CLI 参考](cli.md)

`ADMIN_WEB_URL` 由 Admin Control API 读取，用来生成 CLI 浏览器授权链接。填入后台网页的 HTTPS 根地址或 `/admin/` 地址，本机回环地址可用 HTTP。留空时使用控制 API 同源的 `/admin/access-tokens`。[自托管登录路由](../operations/production-readiness.md#cli-登录与代理)

Hoox 对配置采用“声明键、严格解析、失败关闭”的原则。development 和 production 使用不同契约；示例文件只允许明显占位值。

## 配置文件

| 文件 | 用途 | 是否可直接上线 |
| --- | --- | --- |
| `.env.example` | development 基础部署配置 | 否，只能复制为本机 `.env` 后填写 |
| `.env` | 开发者本机真实配置 | 不得提交 |
| `deploy/production.env.example` | API、Scheduler、Worker 和统一 Admin API 的 production 基础字段合集 | 否，必须由部署平台按服务拆分注入 |
| `docker-compose.dev.yml` | 管理 development PostgreSQL 与 MinIO | 否，不包含完整 Runtime |

配置校验脚本分别读取 `scripts/env-contract.mjs` 和 `scripts/production-env-contract.mjs`。新增、删除或重命名变量时，示例和契约必须同步更新。

## Development 配置分组

`.env.example` 包含基础部署字段；每个进程只读取其声明的变量。模型、沙箱、记忆和运行策略优先在后台配置，可选环境回退由契约脚本单独登记。

### PostgreSQL

- Compose 的 PostgreSQL 17 位于 `local-postgres` profile，命名卷持久化数据，宿主端口仅绑定 `127.0.0.1`。只有明确启用该 profile 时才需设置非空 `POSTGRES_BOOTSTRAP_PASSWORD`，并使它与 `DATABASE_BOOTSTRAP_URL` 密码一致；该变量在环境契约中为可选，以兼容已有外部数据库 `.env`。
- 可以改用外部专用 PostgreSQL；此时应将所有数据库 URL 指向该实例，并使用不带 `--profile local-postgres` 的 Compose 命令，仅启动 MinIO。

- Runtime、迁移器、Worker Coordinator、Team Coordinator、Admin Control、Skill Publisher、Webhook Dispatcher 和轨迹目录 使用不同连接或角色。
- `DATABASE_URL` 面向本机 Runtime 进程；Docker 内访问使用单独 endpoint。
- bootstrap 和 migration 连接只用于初始化，不能注入普通 API、Worker 或 Scheduler。
- 只对专用开发数据库执行角色 bootstrap、迁移和黑盒测试。

### API 与身份

- `RUNTIME_ENV=development` 才允许启用开发身份。
- API development 监听必须保持在字面回环地址。
- 固定 `dev-user-a` / `dev-user-b` 只用于隔离夹具。
- Web 默认使用 API 进程内嵌的 Better Auth；development 可以显式保留旧本地账号端点和固定身份夹具。
- `BETTER_AUTH_SECRET` 至少 32 字节，API 与 Admin Control 必须使用同值；它不能进入后台配置、Git 或日志。
- `WEBHOOK_SECRET_ENCRYPTION_KEY` 至少 32 字节，只由 Admin Control 与 Scheduler 共用，用于后台注册、轮换和投递签名密钥的加解密；用户 API 与 Worker 不需要该变量。未配置时后台不能注册 Webhook 或轮换密钥，既有订阅的投递仍要求 Scheduler 配置同一根密钥。
- `BETTER_AUTH_TRUSTED_ORIGINS` 是允许发起身份请求的逗号分隔 origin 列表；production 至少包含 Web 对外 origin。
- `API_PUBLIC_ORIGIN` 在 production 必填。development 经反向代理提供 HTTPS 时也应设置：它决定登录 Cookie 的 `Secure` 属性和回调地址，缺省为回环监听地址；公开 Demo 使用 `DEMO_PUBLIC_ORIGIN`。
- Demo 使用精确 HTTPS origin 列表校验身份请求并生成当前域名的 OAuth 回调。部署值见 [Demo API 配置样例](../../deploy/demo/api.env.example)。
- 游标签名、ResourceFS 签名等密钥必须使用本机随机值，不能复用示例占位符。

### 对象存储

- 本地 MinIO 由 Compose 管理，默认宿主端口为 `19000`，控制台为 `19001`。
- API、Worker、Scheduler 和 Admin Control 均须配置非空的 `S3_ENDPOINT`、`S3_BUCKET`、`S3_REGION`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 与 `S3_FORCE_PATH_STYLE`（仅接受 `true` 或 `false`）。Scheduler 用于轨迹 Blob 恢复和保留期清理，Admin Control 用于读取；即使尚无轨迹或关闭模型原始报文诊断，这些字段仍是启动必填项。
- 四个进程必须访问同一对象桶，但可使用按服务授权的独立凭据；这些 `S3_*` 凭据与 `SKILL_PUBLISHER_S3_*` 发布凭据必须分离。Admin Control 读取轨迹需要 trace 对象读权限，下载验证交付物需要已发布交付物的 Blob 读权限。Scheduler 还需恢复 pending Blob 的复制写入、清理 trace Blob 和精确删除退役物理键的权限。Demo 当前复用 `infra.env` 初始化的运行时 S3 用户。
- 面向浏览器的 `S3_PUBLIC_ENDPOINT` 必须和 API/Web origin 隔离。
- `S3_CONDITIONAL_WRITE` 为可选覆盖，仅接受 `if-none-match` 或 `oss-forbid-overwrite`；不配置时，各客户端按自身 `S3_ENDPOINT` 或 `SKILL_PUBLISHER_S3_ENDPOINT` 主机判断：`*.aliyuncs.com` 使用 OSS 禁止覆盖请求头，其他使用 `If-None-Match: *`。显式值同时作用于 Runtime Blob 与 Skill 发布存储；混合供应商部署通常应省略，反向代理隐藏 OSS 域名时才需显式选择。OSS 类型回退也适用于显式 `oss-forbid-overwrite` 模式，兼容性验证见[部署与生产就绪说明](../operations/production-readiness.md#对象存储与真实对话附件导入前提)。
- 不要执行 `docker compose down -v`，除非明确要删除本地 MinIO 数据。

[逻辑运行轨迹](../architecture/overview.md)按单条事件的 UTF-8 JSON 大小存储。≤64 KiB 的正文使用从 `MODEL_CREDENTIAL_ENCRYPTION_KEY` 独立派生的 AES-256-GCM 密钥加密后存入 PostgreSQL。Worker 与 Admin Control 必须使用同一稳定的根密钥，丢失或替换它会导致旧密文无法读取。大于 64 KiB 且不超过 32 MiB 的事件存入共享 trace Blob 存储。超过 32 MiB 的事件不登记索引、不上传、不重试，按轨迹缺口处理，不影响 Run 执行。

两类记录均默认保留 30 天。`RUN_TRAJECTORY_RETENTION_DAYS` 可设为 1–365 天；Scheduler 以 `DATABASE_TRAJECTORY_DIRECTORY_URL` 连接 `DATABASE_TRAJECTORY_DIRECTORY_ROLE` 读取 Tenant ID 目录，再使用 Runtime 身份逐租户清理到期索引与无引用 Blob。删除索引会级联删除数据库正文，清理器无需解密。迁移命令只需目录角色名；不得向生产 Scheduler 注入 Worker Coordinator 凭据。对象删除失败时保留索引供下次周期重试。轨迹仅含去除请求头和凭据字段后的逻辑事件，不含原始 HTTP response/SSE。模型原始 request body 诊断仍由 `MODEL_WIRE_TRACE_ENABLED` 独立控制。

Worker 在后台按 Session 顺序写入逻辑轨迹，进程内最多并行写入四条。Pi 流式事件记录增量、内容块索引和边界类型，完整助手消息保存在 `message_end`。同一内容块的连续增量合并为一条记录（空闲时最长 5 秒落盘，写入积压时继续合并到 8192 字符），进程异常退出时，尚未提交的记录可能丢失。暂时性写入故障按同一事件键最多再试 3 次，分别等待 25、100、400 毫秒，受原有诊断截止时间约束。权限拒绝和内容冲突不重试。诊断队列为消息与工具边界保留容量；丢失的事件保留序号缺口，Session 结束时追加 `trajectory_gap` 记录丢失条数，后台运行详情与 trace 导出据此标为不完整。写入失败日志按 Attempt 每 30 秒汇总一条。Run 可以先于逻辑轨迹写入完成，Worker 停机时在诊断截止时间内等待未完成的写入。

Scheduler 的 Sandbox 清理、Thread Sandbox 生命周期和标题生成也复用同一只读 Tenant ID 目录，不需要指定租户。`CLEANUP_POLL_INTERVAL_MS` 是两个 Sandbox 轮询的间隔；标题模型部署回退的轮询间隔由 `HISTORY_TITLE_POLL_INTERVAL_MS` 配置。逐租户隔离与并发边界见[架构概览](../architecture/overview.md#调度并发与持久化边界)。

Scheduler 还使用同一目录角色查询保留任务的 Tenant ID，并用 Runtime 身份逐租户清扫退役 Blob 墓碑。进程启动时运行首轮，之后每分钟检查待清扫项，到期的墓碑只删除对应的退役物理键。墓碑永久保留；清扫成功后该键最早 24 小时后复查，失败则在领取租约到期后重试。无独立开关或间隔变量。

### Sandbox Provider

- `SANDBOX_DEFAULT_PROVIDER` 指定默认 Provider。
- `SANDBOX_ENABLED_PROVIDERS` 声明可用 Provider 集合。
- CubeSandbox 和 E2B 各自需要独立 endpoint、凭据和模板。
- Scheduler 只获得生命周期管理所需字段；Worker 才获得执行所需字段。
- Sandbox 内不得注入宿主机数据库、S3、模型或管理面通用凭据。
- E2B、腾讯云 AGS 和阿里云 Agent Sandbox 的 [Thread 创建中断清理](../architecture/overview.md#连续上下文与沙箱生命周期)复用 Scheduler 租户轮询和租约。结果不明时依次等待至少 15、45、120、300 秒，最多复查四次，单次最多 20 秒，创建后 15 分钟停止远端操作。此时仍有有效 Run 租约的记录等租约失效后再定案。托管实例沿用绑定的配置版本，部署配置须匹配原控制端点。临时读取错误、超时和鉴权失败可重试；绑定缺失、版本不符、多重匹配或身份不符时停止清理，不切换到其他供应商或版本。
- 一次性 Run、后台验证和开发预检的网关清理仍有独立的 5 秒总时限，包含分页查询、退避、详情核对和销毁，不受创建请求的取消信号影响。若供应商未在实例详情中返回创建请求 UUID，响应丢失后不自动销毁该实例。

### 模型与上下文

- `MODEL_BASE_URL`、`MODEL_API_KEY` 和 `MODEL_ID` 定义没有 active 后台配置时的兼容回退模型（固定走 `openai-completions`），三项可全部留空或同时填写；填写部署模型时上下文、最大输出和图片能力仍必填。Worker 启动只依赖 PG、S3 与角色校验；模型或沙箱未配置、配置读取失败时不领取任务，对应 readiness 为未就绪，进程保持运行，配置可用后自动恢复。开发预检有模型时按当前默认模型协议执行受限文本探活，不依赖 `/models`。读取或解密已发布凭据失败时失败关闭，不使用旧部署凭据掩盖故障。
- 在「平台管理 → 模型」保存供应商密钥，在「平台默认模型」切换已启用的模型。已有托管模型快照继续固定旧 Run 的配置与密钥，新配置只影响之后首次建立模型配置快照的 Run。`MODEL_CREDENTIAL_ENCRYPTION_KEY` 是 Admin API 与 Worker 共享的稳定加密根，production 至少 32 字节且不能用于调用模型。
- 后台「平台管理 → 运行环境 → 执行策略」中的运行设置可选择 `native`（正常、默认）或 `ptc`（实验）。模式在 Worker 首次建立 Run 配置快照时固定，已有快照及该 Run 的子 Agent/恢复不受切换影响；缺字段的旧配置使用正常模式。PTC 的执行与限额见[架构概览](../architecture/overview.md#工具调用模式与-sandbox)。
- 后台工具选择使用 `enabledTools`：省略代表旧配置全启用，显式 `[]` 关闭全部业务工具；保存页面勾选会固定名单，新增工具需主动选择。工具选择与模式共享 Run 快照和保存审计，正常/PTC 及子 Agent 都遵守；不立即影响已有快照，不取消已创建的定时任务。保留 `exec_command` 时命令仍可读写文件，开关不能替代沙箱隔离。框架编排和展示机制不属于业务开关。
- Context window、最大输出和图片能力是显式可信配置，不能只依赖模型名称猜测。
- Thread 队列、Context 读写与统一输入路由均为唯一执行路径，不提供旧路径或急停降级环境变量。对应 `THREAD_*_V2_ENABLED` 键已从 development 与 production 配置契约删除；若运行环境残留这些键，API 与 Worker 启动失败，必须从部署配置中删除。Compaction、Sandbox 复用和 Subagent 功能可独立配置。
- 新 Run 的压缩参数优先采用后台“运行设置”，未保存时使用 Worker 部署回退。部署字段分别为 `THREAD_CONTEXT_COMPACTION_SOFT_LIMIT_PERCENT`（默认 `80`）、`THREAD_CONTEXT_COMPACTION_TARGET_PERCENT`（默认 `55`）、`THREAD_CONTEXT_COMPACTION_RECENT_USER_TOKENS`（默认 `4096`）、`THREAD_CONTEXT_COMPACTION_MAX_OUTPUT_TOKENS`（省略时使用部署 `MODEL_MAX_OUTPUT_TOKENS`）、`THREAD_CONTEXT_COMPACTION_TIMEOUT_MS`（默认 `60000`）。这些高级回退字段无需预填，省略时使用解析默认值。后台 `compactionEnabled` 控制新 Run 的压缩，缺字段默认允许；部署 `THREAD_CONTEXT_COMPACTION_ENABLED=false` 仍会禁止此底层能力。
- 压缩五项参数形成独立持久快照，执行输出预算按实际模型最大输出裁剪；恢复不改写原快照。部署回退输出预算在首次存储前也按当时模型上限裁剪。恢复边界见[架构概览](../architecture/overview.md#连续上下文与沙箱生命周期)。
- 首次运行快照固定是否使用托管模型与记忆，包括尚未配置的状态；后台新增配置不会改变已有空配置快照。部署回退模型的具体参数仍来自 `MODEL_*`，修改这些环境变量仍需重启，并应排空使用部署回退的在途 Run。升级前尚未建立快照的旧 Run 无法还原原部署状态。
- 后台“运行设置”中的会话标题模型从已保存供应商选择，复用其密钥并固定供应商修订与模型 ID；主模型切换和后续供应商编辑不会自动更换标题模型。所选模型必须启用且支持至少 32 输出 token，实际标题预算取模型上限与 128 的较小值。标题调用只发送受限首条输入和附件元数据，不读取附件正文。
- `titleGeneration` 缺省表示沿用可选 `HISTORY_TITLE_*` 部署回退；`{enabled:false}` 明确关闭，使用确定性标题；启用时保存 `providerKey`、`providerRevision`、`modelId`。无后台配置且无回退模型时消费者等待，读取失败不消耗尝试次数；显式关闭会收敛已有待处理标题。Worker 按动态租户 assignment 消费；Scheduler 通过目录逐租户消费，不依赖 Worker assignment。标题领取由数据库租约协调。

### Scheduler 与 Worker

- Agent Worker 通过动态 Tenant assignment 发现可执行 Run，并始终在对应 Tenant 的 RLS 上下文中读取业务事实。
- `AGENT_WORKER_MAX_CONCURRENT_RUNS` 控制单 Worker 在途 Run 硬上限，默认 `20`，显式支持 `1..200`；`AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT` 控制同一 Tenant 内单用户上限，默认 `2`（范围 `1..100`）。两者作为启动回退值；后台“运行设置”保存后在后续调度读取，无需重启。读取失败保留上次有效值，初始失败采用启动回退。
- 领取批量、租户公平预算、维护并行度与执行阶段预算彼此解耦：`AGENT_WORKER_DISPATCH_CLAIM_BATCH_SIZE`（`1..100`，默认 `25`）、`AGENT_WORKER_PER_TENANT_CLAIM_LIMIT`（`1..100`，默认 `4`，多租户并发到达时的每租户首轮上限，未用完的空闲槽位可在同轮借用给高流量租户）、`AGENT_WORKER_TENANT_MAINTENANCE_CONCURRENCY`（`1..32`，默认 `4`）、`AGENT_WORKER_STARTUP_CONCURRENCY`（`1..200`，默认 `16`）、`AGENT_WORKER_TOOL_EXECUTION_CONCURRENCY`（`1..200`，默认 `16`）和 `AGENT_WORKER_SANDBOX_PREPARE_CONCURRENCY`（`1..200`，默认 `8`）。等待模型流式响应期间立即释放启动、沙箱准备与工具执行预算，仅保留 Session、逻辑槽和双栅栏。
- 负载准入带滞回控制新 Run 领取，不打断在途 Run 与租约续期：`AGENT_WORKER_ADMISSION_MAX_RSS_MB`（可选，容器环境下省略时默认取 cgroup 内存限额的 70%）、`AGENT_WORKER_ADMISSION_MAX_HEAP_MB`（可选，省略时默认取 V8 `heap_size_limit` 的 80%）、`AGENT_WORKER_ADMISSION_MAX_EVENT_LOOP_P99_MS`（默认 `250`）与 `AGENT_WORKER_ADMISSION_MAX_POOL_WAITERS`（默认 `32`）。任一指标越过上限后停止新领取，待全部指标回落至低水位后恢复。
- 心跳续租与取消检查解耦于主运行池：`AGENT_WORKER_HEARTBEAT_POOL_MAX_CONNECTIONS`（`1..8`，默认 `2`）为续租与取消复核保留专用连接预算；心跳按数据库时钟与租约截止时间提前打散调度，并可通过 `AGENT_WORKER_HEARTBEAT_BATCH_ENABLED`（默认 `true`，设为 `false` 可切回逐条续租）与 `AGENT_WORKER_HEARTBEAT_BATCH_MAX_SIZE`（`1..64`，默认 `16`）在同租户单次 RLS 事务内小批续租。取消通知仅用于唤醒 Worker 立即复核 PostgreSQL 事实，并保留 `AGENT_WORKER_CANCEL_FALLBACK_INTERVAL_MS`（`1000..30000`，默认 `10000`）带抖动兜底。
- 单用户上限按 `(tenant_id,user_id)` 统计；同一 Thread 始终最多一个活跃 Run，不设置固定 Tenant 最大运行数。
- 每轮领取共享 Worker 的空闲槽位预算。单个 Tenant 可在分配到的预算内批量领取，数据库逐条复核用户和 Thread 槽位。
- 调低上限不会取消在途 Run；新 dispatch 会等到 Worker 与用户活跃数低于新值后再领取。
- 新 dispatch 在提交 Worker Tenant assignment 的同一 PostgreSQL 事务中发送无载荷通知，Worker 使用独占连接立即唤醒 claim；通知重复、迟到、丢失或监听断线都不改变 durable 事实，定时轮询继续作为兜底。
- 维护饱和或维护失败时，Worker 使用当前 assignment 栅栏安排短延迟重试。调度记录写入失败时，其他 Worker 可在原租约到期后接管。
- Worker ID、轮询、Dispatch lease、Run lease 和超时必须符合测试覆盖的范围；轮询间隔同时决定无通知时的最长兜底等待和监听断线后的重连节奏，不是正常 dispatch 的固定排队延迟。
- Scheduler 的清理 lease 和轮询不能被配置为绕过 Tenant/RLS 扫描。

### 后台管理

#### 运行筛查

有运行正文权限的开发管理员在各 Agent 的「运行记录」页签查看和过滤该 Agent 在全部工作区的筛查摘要。打开详情和保存分类时使用对应记录的工作区。筛查设置在「平台管理 → 运行筛查」，全平台一份。

有运行正文权限的后台开发管理员配置一份 Gemini Decisions API 设置，所有空间共用一把密钥。配置密钥后，真实对话会发送给 Google，包括所有用户空间的对话。密钥用现有模型凭据机制加密，设置接口仅返回是否已配置。未配置时可使用规则筛查和人工分类。删除密钥后不再向 Google 发送新内容，文件上传和判别请求发出前都会复核密钥、取证设置和批次状态。已发出的请求无法收回。

筛查设置页选择摘要或完整上下文，也可按 Agent 覆盖。摘要使用本轮提问、回复和事件摘要。完整上下文还使用可读取的历史、指令、Skill、工具参数与返回、运行反馈及文件交付回执。开发管理员可分别选择检测并遮盖个人信息、发送附件和产出文件内容。平台凭据、内部地址和签名链接始终剔除。文件内容启用后，后台把可提取的 UTF-8 文本和 PDF 文本重新生成 PDF，通过 Files API 临时上传，筛查后尝试删除。图像、扫描件、音视频等无法提取的内容标为证据缺口。超长记录优先保留本轮问题、回复和关键步骤，其余按来源缩减并标注。Google 免费额度可能使用输入改进其服务。[Google 数据条款](https://ai.google.dev/gemini-api/terms)

后台在 Agent 的「运行记录 → 筛查」里发起，按 Agent 和时间选择范围并预选当前 Agent。批次列表只列含该 Agent 运行的批次，条数和问题数按整批统计。空间默认全部，也可只选一个。先预览匹配条数、涉及空间和预计费用，确认后开始；预览后记录或配置发生变化时需重新预览。条数默认 100，可填任意正整数，超过匹配数时按匹配数计，每批最多 1000 条，因为一次发起要在同一事务内固定全部记录和取证设置。后台不设费用上限。跨空间筛查在每个空间各建一个批次，按批次组查看和取消。

全量筛查默认关闭，配置密钥后可按 Agent 开启，覆盖全部空间内开启后终结的用户端与 API Run。已有分类默认复用，取证设置变化、题组升级或调用失败时可重新排队。配置了密钥时可以同时传入 `runIds` 和 `refresh: true` 发起指定运行的新判别。新批次固定每条运行的模式、逐题判别、可核对锚点、文件状态、用量、时间和重试。复用结果单独标记，旧批次仍显示最新结果并注明无历史快照。

运行详情显示最新判别与人工覆核。完整上下文支持完成度、回复质量、约束、事实依据、工具效率和改进位置。问候等仅需礼貌回应的轮次不计入交付完成率。改进路径需要可定位的步骤和可信的类别，部分工具轨迹仍可用已保留的局部回执支持减少步骤的建议。逐题详情标明已采纳、不适用、证据不足或低于置信门槛。

文件详情区分已发布、可读取和已发送。文件上传成功且包含该文件的 Decisions 请求收到 HTTP 2xx 后才标记已发送。通用二进制 MIME 的小型文件可按受支持的文本扩展名及实际 UTF-8 内容验证。对失败的 Decisions 响应，只在判别结果中保存 HTTP 状态及白名单中的 `error.code`、`error.status` 和 `error.type`，供应商正文不持久化。质量筛选为空时显示当前范围已判定和未判定的运行数。

后台预览按选定范围的摘要与完整上下文比例估算输入 token 和费用，实际用量按供应商回执记录。Gemini 按 Google Cloud 项目计配额。共享数据库的后台进程和全部空间共用这把密钥的冷却时间。

「运行记录 → 筛查 → 质量趋势」按工作区、当时的 Agent 版本、UTC 运行日期汇总近期已终结的用户端与 API 运行。每条运行使用最新筛查结果，归因优先使用人工覆核。质量指标只纳入所选题组版本的完整判别，旧题组可切换查看。完成率仅统计已判定的交付任务。不能判断完成情况的交付任务和收束方式未知的样本计为弃权。回复质量分布按每条回复概率最高的档位统计。约束违反率与事实冲突率各自使用该题可判定的样本。按“失败迹象优先”抽样的结果反映所选样本，估计线上总体趋势时应看随机取样的独立批次。

收到 HTTP 429 时，筛查释放当前领取，以服务器的 `Retry-After` 为准延后所有空间的请求。缺少有效提示时，从 15 秒起按该 Key 的连续拒绝次数指数退避，成功后恢复。每条运行最多额外请求三次，耗尽后记录为供应商限流。关闭自动筛查后，后台停止领取仅由该策略触发的运行。历史筛查使用独立后台凭据和审计，配置迁移备份与公开 API v1 均不包含该设置。

从按空间配置升级时，迁移 `0111` 把唯一一份已保存的密钥和对应的取证设置搬为共用设置，无需重填。存在多份密钥时升级中止，数据保持原样，须先在后台只保留一份。原先开启的自动筛查仍只覆盖原空间，在后台扩展后才覆盖全部空间；升级前排队、所在空间没有密钥的记录只做规则筛查。升级期间尚未替换的旧后台实例在筛查接口和轮询上报错，不会外发。升级后重新保存过密钥时无法回退到按空间配置，须先删除共用密钥。

#### 运行配置迁移

平台管理员可在「平台管理 → 运行环境 → 导入与导出」下载 JSON 备份（格式 v1，最多 4 MiB）。备份包含当前生效的模型服务及其模型、标题模型所引用的修订、执行策略、长期记忆、沙箱路由及其引用的服务、网页搜索与抓取设置和已保存的网页服务凭据。未引用的历史修订、部署环境变量、Agent、账号、租户、会话、Run 和文件不在备份中。

- 请保管原文件并单独备份 `MODEL_CREDENTIAL_ENCRYPTION_KEY`。配置正文和托管凭据用 AES-256-GCM 加密，文件头只列出凭据类别、版本和校验信息。部署引用的秘密仍需在目标环境配置。
- 选择文件后核对新增、修改和不变的项目。确认后，对应配置及凭据整体替换，未包含的项目保留。路由变更会重新探测目标沙箱。重复导入相同内容不会新增修订。
- 版本不符、文件损坏、预览后配置变化或探测失败时均不写入。无法解密时整份拒绝，按提示核对原密钥，或在目标环境手工配置并重填所列凭据。[Demo 自动恢复](../operations/demo-cd.md)另有适用范围。

#### 后台部署与服务

后台构建元数据均为可选的公开信息，不得传入凭据或内部路径。构建前向 Vite 进程传入以下环境变量（不会自动读取仓库根 `.env` 中的构建变量）：

| 变量 | 用途与回退 |
| --- | --- |
| `HOOX_BUILD_VERSION` | 不带 `v` 的版本号，如 `0.1.8`。未提供或无效时读取仓库根 `package.json` 的版本；仍不可用则显示 `dev`。 |
| `HOOX_BUILD_SHA` | 40 或 64 位十六进制完整 Git 提交 SHA。未提供或无效时尝试读取本地 Git 的 `HEAD`；无 Git 或读取失败时显示 `unknown`。 |
| `HOOX_BUILD_TIME` | 带时区的 ISO 8601 时间戳，后台统一显示 UTC。未传入时记录构建或开发服务器启动的时间；显式传空或无效时显示「未知」。 |

`HOOX_DEMO_RELEASE_ID` 是后台 API 的可选**部署期**值，不是前端构建变量。它最多 128 字符，以 ASCII 字母或数字开头，其余可含字母、数字、`.`、`_`、`-`。未提供或格式无效时不显示发布 ID。

- 首次访问同源 `/admin/` 创建管理员账号，成功后依次配置线上模型和沙箱服务；已有管理员（包括禁用）会关闭安装入口。账号、租户、会话、控制面和 Skill 管理权限在同一事务创建，竞争请求只允许一个成功。
- `INSTALLATION_SETUP_TOKEN` 是可选部署秘密，至少 32 字节；生产或经代理、非直接回环的首次安装必须提供。开发无令牌只接受字面回环 Host/Origin、回环 socket 且无转发标记的请求。初始化后令牌不能再次提权。
- `ADMIN_CONTROL_IDENTITY_API_URL` 默认 `http://127.0.0.1:3001`，指向主 API；HTTP 仅允许字面回环，其他地址须 HTTPS。管理 API 验证真实 Hoox 会话，再由各领域校验角色。`DEV_ADMIN_CONTROL_USER_ID` 和 `DEV_ADMIN_CONTROL_TOKEN` 可同时留空；旧固定开发身份仍可显式成对配置。
- 团队邀请投影使用与 API 相同的 `API_PUBLIC_ORIGIN`（生产）或 `DEMO_PUBLIC_ORIGIN`（演示），指向提供 `/join` 的用户端 origin。Demo 值为 `https://app.hooxing.cv`，邮件链接使用 `https://app.hooxing.cv/join#invite=…`。未配置可信 HTTPS origin 时，后台仍可管理功能，但会报告邮件未就绪。[Demo 域名配置](../operations/production-readiness.md#demo-公网入口)
- 管理员密码使用本地账号的 scrypt 凭据，可直接从后台登录，不依赖外部登录供应商。后台退出会撤销服务端会话。同邮箱的新 Better Auth 身份不能静默绑定该本地密码账号。
- 统一 Admin API 默认监听 `127.0.0.1:3003`，模型、记忆、身份、统计与 Skill 路由共用管理身份。「平台管理 → 运行环境 → 执行策略」可配置工具调用模式、工具启用名单、并发、标题模型和上下文压缩开关/参数，一次保存生效；尚未保存时页面展示推荐默认值，并明确标识未保存。数据库、端口、部署角色与平台根秘密保留在部署配置。
- 「用户端 → 账号方式」配置保存后动态生效；页面不要求填写原因或理解版本，服务端仍执行并发检查并自动记录审计。Provider、SMTP 与短信秘密只返回已配置状态，不回显明文。
- 模型 Provider 支持 `openai-completions`、`openai-responses`、`anthropic-messages` 与 `google-generative-ai` 四种原生协议；内置目录供应商自动带出默认协议（混合协议厂商保留模型级 `protocol` 覆盖，Anthropic 协议自动剥离 `baseUrl` 末尾单个 `/v1`），自定义供应商需显式指定。同一供应商下的模型默认全部启用（可按行停用非默认模型），供 Agent 固定模型与会话标题模型选用；Agent 发布可绑定任意已保存且启用的供应商模型，不限于当前平台默认供应商。超过 10 个模型的大目录在后台默认折叠编辑卡片。多个已保存供应商可分别使用或测试；「测试连接」按默认模型解析协议执行最小文本请求，不测试未保存输入，失败时记录状态并透传脱敏后的原因（HTTP 状态码、网络/格式分类与简短上游信息，绝不回显密钥）。模型能力高级设置保留显式覆盖，页面不展示内部版本或原因输入。
- 新增或编辑模型供应商时，可用「获取可用模型」按名称或 ID 搜索并多选上游模型，已配置项保留。后台 `POST /v1/admin/control/model-providers/discover` 仅允许平台 operator 与 admin 调用，按当前协议发起只读请求。OpenAI 兼容与 Anthropic 列表支持 `has_more` 和 `after_id` 游标，Gemini 使用 `pageToken`。全部页面合计限时 10 秒、4 MiB、20 页。缺失的容量和能力沿用匹配目录或手工模型默认值。接口不可用时可手动添加，选中的模型在保存后生效。
- 模型 API Key 为写入型字段。获取列表时用表单新填的密钥，或用 `providerKey` 和 `reuseCredentialFromRevision` 复用原配置地址的密钥。变更接口地址时，获取和保存均须重填密钥。列表出站仅接受公网 HTTPS，连接固定到校验通过的地址，重定向、上游错误正文与凭据不进入客户端响应。
- Agent 模型请求向官方 OpenAI（`api.openai.com`，Chat Completions 和 Responses）和 Z.AI / 智谱（`api.z.ai`、`open.bigmodel.cn`，Chat Completions）HTTPS 端点发送 `prompt_cache_key`。同租户同 Thread 跨 Run 复用该摘要，实际缓存由供应商管理。
- 每个模型可选填输入、输出、缓存读取单价（每百万 Token）与币种；从内置 Pi 目录加载模型时会自动预填有效 USD 参考单价（跳过全 0 占位与负值哨兵）并在后台行首展示，可按实际账单修改。单价范围为 `0..1000000`，最多 6 位小数；币种填写三位大写代码。留空不代表免费，涉及未配置单价的 Run 成本显示“未配置单价”。Run 首次生成时固定当时的单价，之后改价只影响后续 Run；历史成本不会重算，不同币种不合并换算。
- 「平台管理 → 运行环境 → 记忆服务」可独立配置 Mem0 API Key、开关、地址与超时（也可在 development `.env` 中通过 `MEM0_MEMORY_ENABLED`、`MEM0_API_BASE_URL`、`MEM0_API_KEY`、`MEM0_SCOPE_HMAC_KEY`、`MEM0_REQUEST_TIMEOUT_MS` 调试），不要求先配置模型。密钥加密保存、不回显，留空保留现有密钥；保存后对尚未建立运行快照的新任务生效，无需重启。新部署的作用域秘密由平台稳定主密钥独立派生；已有 `MEM0_SCOPE_HMAC_KEY`（至少 32 字节随机值，用于在数据离开 Runtime 前不可逆映射内部 ID）优先沿用，接管 API Key 后仍必须保留，以免改变已有记忆标识。`MODEL_CREDENTIAL_ENCRYPTION_KEY` 同时保护模型和记忆密钥，必须稳定并备份。当前未提供面向用户的记忆查看/纠错/删除/导出接口，**仅允许合成或脱敏开发数据，production 固定拒绝启用**。
- 模型、记忆和运行设置的日常保存使用 `PUT /v1/admin/control/model-providers/current`、`PUT /v1/admin/control/memory-providers/current`、`PUT /v1/admin/control/runtime-settings/current`，均要求控制面 admin、幂等键和内部 `expectedGeneration`。冲突返回 409 并保留当前配置，页面保留输入等待显式刷新。旧模型/记忆草稿与发布接口仅供兼容。
- 进程内仍使用 Admin Control 与 Skill Publisher 两套数据库连接和角色，Skill Publisher 对象存储凭据不能复用普通 API/Worker 身份。
- 开发发布 fixture 不等于生产 Skill 目录。

### 诊断

- 模型报文诊断默认关闭，因为请求和轨迹可能包含用户内容；只新增保存原始请求正文，不保存原始响应正文。
- 旧版本地报文/轨迹镜像只允许写入被 Git 忽略的本地路径；后台逻辑轨迹按[对象存储](#对象存储)一节的规则写入。
- `RUN_TRAJECTORY_RETENTION_DAYS` 限制后台逻辑轨迹的保留期；原始 request body 诊断使用 `MODEL_WIRE_TRACE_RETENTION_DAYS`（写入时固定 `expires_at`）和 `MODEL_WIRE_TRACE_MAX_BYTES`。Scheduler 启动时运行首轮到期清理，之后每分钟检查到期记录并重试待回收对象，即使诊断开关已关闭也继续清理。
- 生产默认关闭 `MODEL_WIRE_TRACE_ENABLED`。启用前先执行数据库迁移，并启动连接同一数据库 Schema 和对象存储（S3 Endpoint、Bucket、Region）的 Scheduler。退役墓碑清扫和原始请求到期清理分别在成功推进或确认无待处理项时，由目录角色更新同一存储范围的数据库心跳，每项任务每个 Scheduler 实例最多每分钟尝试写入一次。相关 S3 请求和数据库事务各有 10 秒截止时间。租户级失败记入带 Tenant ID 的日志并留待重试，不阻止其他租户的成功进度续约；心跳不证明每个租户的积压都已清完。
- 启用开关的 Worker 在开始消费前以及每 30 秒检查心跳。两项心跳均在 5 分钟内才采集；缺失、过期或无法读取时暂停原始请求采集，不影响模型调用和 Run 消费，恢复后自动重新采集。检查 Worker 的「模型原始请求诊断已启用」日志；Scheduler 的启动日志只代表任务已调度，不代表已有有效心跳。

### 外部工具出站地址

`EXTERNAL_TOOL_IDENTITY_ROOT_KEY` 是 Worker 使用的部署级身份根密钥，仅在 HTTP 工具使用 Hoox HMAC v1 鉴权时用于派生请求中的不透明身份标识（无需鉴权、Bearer 和固定请求头均不依赖该密钥）。生产必填，development 可省略但不会回退到其他密钥；必须独立生成至少 32 个 UTF-8 字节的随机秘密，稳定保存并通过部署秘密管理注入，不得复用模型供应商密钥、模型凭据加密根或外部工具凭据。Worker 启动拒绝以 `replace-` 开头或形如 `<...>` 的公开占位值，以及与 `MODEL_API_KEY` 或 `MODEL_CREDENTIAL_ENCRYPTION_KEY` 相同的值。根 `.env.example` 与生产样例中的该字段只能填写明显占位值；校验错误只报告变量名与错误类别，不回显密钥。

`EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES` 默认关闭，同时作用于管理端（MCP 探测、HTTP 试用与发布检查）与 Worker（正式调用），两端应保持一致。仅在部署确实需要访问受控 RFC1918 私网或 IPv6 ULA 服务时，才可设为 `true`；该开关不会放行 IPv4/IPv6 回环地址、链路本地地址、云元数据端点（包括 `169.254.169.254`、`fd00:ec2::254`、`100.100.100.200`、`168.63.129.16`）或被识别为本地用途的 NAT64/Teredo 地址。IPv6 中嵌入的 IPv4 目标同样受限。本机联调可将 HTTPS 服务绑定到受控的私网接口。外部工具仍只允许 HTTPS，DNS 解析结果会在连接前校验并固定到已校验地址，且不跟随重定向。

管理 API 和 Worker 从部署环境提取同一组平台主机，排除这些主机及其解析地址。两端应能看到相同的数据库主机（`DATABASE_URL`、`DATABASE_WORKER_COORDINATOR_URL`、`ADMIN_CONTROL_DATABASE_URL`、`SKILL_PUBLISHER_DATABASE_URL`）、对象存储（`S3_ENDPOINT`、`SKILL_PUBLISHER_S3_ENDPOINT`）、模型（`MODEL_BASE_URL`）、身份服务（`ADMIN_CONTROL_IDENTITY_API_URL`）、后台网页（`ADMIN_WEB_URL`）和 CubeSandbox（`CUBESANDBOX_API_URL`、独立代理的 `CUBESANDBOX_PROXY_NODE_IP`）。分开注入配置时，其他进程专用的 URL 只需提供协议和主机，例如 `postgresql://db.example.invalid`，请勿跨进程分发数据库凭据。开启内网访问前仍须通过出口策略隔离平台内部服务。

## Worker OpenTelemetry 配置

以下字段在 development 和 production 都可省略，只注入 Agent Worker。修改后重启 Worker。

| 变量 | 默认值 | 约束 |
| --- | --- | --- |
| `OTEL_EXPORT_ENABLED` | `false` | 为 `true` 启用 Span 和指标导出。 |
| `OTEL_EXPORT_ENDPOINT` | 无 | 启用时必填。填写 OTLP/HTTP 基地址，可带路径前缀，Worker 追加 `/v1/traces` 和 `/v1/metrics`。不允许 URL 凭据、查询参数或 fragment；跨不可信网络使用 HTTPS。 |
| `OTEL_EXPORT_HEADERS` | 空 | 可选 JSON 对象，键和值为 HTTP header 名和值，如 `{"Authorization":"Bearer replace-me"}`。两种信号共享请求头；实际凭据仅存于部署秘密，不写入 URL、日志或错误。 |
| `OTEL_EXPORT_SAMPLE_RATE` | `1` | `0` 到 `1` 的小数。按 Attempt 对整条追踪采样；`0` 只发指标。指标不采样。 |
| `OTEL_EXPORT_CONTENT_ENABLED` | `false` | 仅对采样到的 Span 生效。开启前按租户敏感数据要求确认后端访问控制和保留期。 |

仅支持 OTLP/HTTP protobuf，不读取 SDK 的 `OTEL_EXPORTER_OTLP_*` 环境变量。后端需要不同的信号路由或凭据时，由部署方的 Collector 分流。

Worker 导出启动与执行阶段耗时 `hoox.run.stage.duration`、上游首正文耗时 `hoox.model.first_text.duration` 及饱和事件计数 `hoox.run.saturation`。阶段标签包含固定阶段名、结果和适用的沙箱来源。首正文取 Provider 解析后的首个非空文本增量。饱和事件使用固定原因值，覆盖模型限流、配额、沙箱终态错误和沙箱工具错误。以上指标与 `MODEL_WIRE_TRACE_ENABLED`、`OTEL_EXPORT_CONTENT_ENABLED` 分别控制，指标无需启用正文采集。

## Production 秘密矩阵

production 示例是字段合集，不是共享 env 文件。部署平台应至少按下表分片：

| 服务 | 必需类别 | 不应获得 |
| --- | --- | --- |
| API | PostgreSQL、Better Auth 根秘密、JWT 兼容身份、S3 下载签名、TLS/公开 origin | 模型密钥、Sandbox 执行密钥、MinIO root、迁移器凭据 |
| Scheduler | PostgreSQL、平台共享加密根、Blob 恢复与清理所需的六项 `S3_*`；Sandbox 与标题模型可由后台接入 | Skill 发布凭据、主模型调用密钥、API JWT 私钥 |
| Agent Worker | PostgreSQL、S3、平台加密根；可选 OTLP 请求头；Sandbox 与主模型可由后台接入 | API 身份签名私钥、Admin 管理凭据 |
| Admin API | 独立管理身份、Admin Control PG、与 API 同值的 Better Auth 根秘密、Skill Publisher PG 与发布对象存储凭据、轨迹读取所需的六项 `S3_*` | Worker 执行密钥、普通 Runtime 的其他全量秘密 |

生产进程拒绝 development 变量、环境代理、危险 `NODE_*` 和 OpenSSL 配置覆盖；私有 CA 只能通过明确允许的通道注入。

## 初始化顺序

1. 从 `.env.example` 创建不提交的 `.env`。
2. 准备专用 PostgreSQL 数据库和最小权限角色。
3. 启动 MinIO；模型和沙箱服务可留到后台接入。
4. 加载本机环境变量。
5. 执行数据库迁移。
6. 保持默认 `DEV_AUTH_ENABLED=false`；只有隔离测试才显式初始化固定 development 身份。
7. 执行 Worker 外部依赖预检。
8. 启动 Runtime 与管理面，从同源 `/admin/` 创建管理员，再配置线上模型和沙箱服务。

具体命令见[开发指南](../development.md)。

## 安全检查

```powershell
corepack pnpm config:check
corepack pnpm config:check:production
```

配置错误只能输出变量名和稳定分类，不得输出值。提交前确认 `git status` 中没有 `.env`、证书、私钥、报文轨迹、数据库导出或对象存储数据。

## 后台沙箱配置

空安装无需填写 `SANDBOX_*`、`CUBESANDBOX_*`、`E2B_*`、`TENCENT_AGS_*` 或 `ALIYUN_SANDBOX_*`。Worker/Scheduler 常驻等待，模型与沙箱配置可用后自动处理新任务；配置进度显示的是后台保存状态，不替代实际依赖探针。仅启用 E2B、AGS 或阿里云时不要求 Cube URL 和模板。

后台「平台管理 → 运行环境 → 沙箱服务」支持管理 `cube`、`e2b`、`tencent-ags`、`aliyun`，保存连接地址（阿里云由受支持的极速版地域自动推导）、密钥、默认模板、可选浏览器版模板（`browserTemplateId`，如 `hoox-office-browser`）和独立运行策略。E2B 与 AGS 的地址为不含协议和路径的域名；Cube 使用完整服务 URL。凭据留空可复用同供应商已有配置版本的密文，不回显密钥；阿里云仅在同一地域下允许沿用上一版密文，更换地域或账号时必须重新填写 API Key（后端在同一事务内核对地域一致才允许复用）。

保存配置后点击「验证连接」，通过后选择单供应商或按权重分配，点击「应用分配」。新配置只影响新实例。验证会创建并释放真实沙箱。若配置了 `browserTemplateId`，还会检查 2 GiB 内存规格（虚拟机 `MemTotal` 允许低至 1900 MiB）及 `agent-browser` 与无界面 Chromium 启动情况。策略包含 TTL、操作超时、创建/恢复超时、暂停保留时间和空闲暂停/销毁，边界见[架构概览](../architecture/overview.md#工具调用模式与-sandbox)。未配置托管沙箱时，Worker 也支持通过可选部署环境变量 `CUBESANDBOX_BROWSER_TEMPLATE_ID`、`E2B_BROWSER_TEMPLATE_ID`、`TENCENT_AGS_BROWSER_TEMPLATE_ID`、`ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID` 指定浏览器版模板。

E2B、腾讯云 AGS 和阿里云 Agent Sandbox 的 ResourceFS 快照依赖模板提供 Python 3，以及 Linux 对同一文件系统目录的原子交换。使用仓库提供的沙箱镜像可满足模板依赖。刷新失败时 Worker 退役该实例并按工作区恢复规则重新准备。沙箱准备耗时包含现有正文核对、新增内容传输和只读视图切换。

在 Worker 日志中筛选 `sandbox_preparation`，按 `source` 和 `provider` 对照 `totalMs` 与创建、接回、初始化、ResourceFS 和工作区物化耗时；`resourceFsMs` 内的 `directoryMs`、`readMs`、`uploadMs`、`commandMs` 可能重叠，`directoryQueries` 含复核时的目录与元数据查询，`files` 为快照文件数，`uploadedBytes` 只计已确认的上传字节。

Admin Control API、Worker 和 Scheduler 必须使用同一个稳定的 `MODEL_CREDENTIAL_ENCRYPTION_KEY`。该根密钥同时保护轨迹正文及模型、记忆和沙箱凭据，需要备份；Scheduler 不应接收主模型调用密钥作为替代。未配置加密根的 Scheduler 在需要读取加密沙箱配置时失败关闭。历史环境配置继续用于尚未托管的实例；从新建池移除供应商不应删除其历史连接配置。

## 腾讯云 AGS

推荐通过后台沙箱服务接入；需要保留部署回退时，将 `SANDBOX_ENABLED_PROVIDERS` 设为包含 `tencent-ags` 的逗号分隔列表；新建沙箱使用 `SANDBOX_DEFAULT_PROVIDER`。配置会在进程启动时读取，不支持请求级切换。

| 变量 | 使用进程 | 规则 |
| --- | --- | --- |
| `TENCENT_AGS_API_KEY` | Worker、Scheduler | 启用 AGS 时必填，不回退 E2B 凭据 |
| `TENCENT_AGS_DOMAIN` | Worker、Scheduler | 启用 AGS 时必填，仅域名，不含协议或路径 |
| `TENCENT_AGS_TEMPLATE_ID` | Worker | 启用 AGS 时必填，对应腾讯云沙箱工具名或受支持标识 |
| `TENCENT_AGS_BROWSER_TEMPLATE_ID` | Worker | 可选；启用浏览器能力的 Agent 所用浏览器版模板（内存 ≥ 2 GiB，如 `hoox-office-browser`） |
| `TENCENT_AGS_SESSION_TTL_SECONDS` | Worker | 1–86400，默认 3600；有效上限还受腾讯云账号与工具限制 |

AGS 采用到期销毁与主动暂停策略；部署前须执行 `corepack pnpm test:tencent-ags:real` 并在目标环境完成真实任务验证。仅启用 AGS 时不会要求、装配或探测 Cube 网关。

## 阿里云 Agent Sandbox

推荐通过后台沙箱服务接入；需要保留部署回退时，将 `SANDBOX_ENABLED_PROVIDERS` 设为包含 `aliyun` 的逗号分隔列表；新建沙箱使用 `SANDBOX_DEFAULT_PROVIDER`。配置会在进程启动时读取，不支持请求级切换。

| 变量 | 使用进程 | 规则 |
| --- | --- | --- |
| `ALIYUN_SANDBOX_API_KEY` | Worker、Scheduler | 启用阿里云时必填，不回退 E2B 凭据 |
| `ALIYUN_SANDBOX_REGION` | Worker、Scheduler | 启用阿里云时必填，仅允许极速版官方开服地域 ID，自动推导 `<region>.sandbox.aliyuncs.com` |
| `ALIYUN_SANDBOX_TEMPLATE_ID` | Worker | 启用阿里云时必填，对应所选地域的模板 ID |
| `ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID` | Worker | 可选；启用浏览器能力的 Agent 所用浏览器版模板（内存 ≥ 2 GiB） |
| `ALIYUN_SANDBOX_SESSION_TTL_SECONDS` | Worker | 300–86400，默认 3600；到期自动暂停与自动恢复要求至少 300 秒 |

阿里云适配层显式关闭公网匿名入站（`network.allowPublicTraffic=false`），保留出网默认行为、内存暂停与自动恢复，并拒绝继承全局 `E2B_SANDBOX_URL` 与 `E2B_ACCESS_TOKEN`。使用官方镜像 `ghcr.io/hooxing/hoox-office-browser-aliyun:<tag>` 在阿里云控制台创建 MicroVM 二代模板并在后台填写的步骤，见[阿里云 Agent Sandbox 极速版镜像与模板说明](../../deploy/sandbox/README.md#4-阿里云-agent-sandbox-极速版providersaliyun)。部署前可执行 `corepack pnpm test:aliyun:real` 和 `corepack pnpm test:browser:real -- --aliyun` 验证目标地域模板。
