# 架构概览

Hoox 将 Agent 视为需要可靠调度、持久事实、受控外部能力与明确交付语义的系统：模型负责推理，Runtime 负责身份、顺序、状态、恢复、工具授权与多租户隔离。

## 系统上下文

```mermaid
flowchart TB
    Client["Web / 嵌入组件 / API Client"] --> API["Hoox API"]
    API --> PG[("PostgreSQL 17")]
    API --> Object[("S3 / MinIO / OSS")]

    Scheduler["Scheduler"] --> PG
    Scheduler --> SandboxControl["Sandbox Provider"]
    Scheduler --> TitleModel["Title Model"]

    PG --> Worker["Agent Worker"]
    Worker --> Model["Model Provider"]
    Worker --> Router["Tool Router"]
    Router --> SandboxControl
    Router --> Object
    Worker --> PG

    Admin["Unified Admin API"] --> PG
    Admin --> Object
```

PostgreSQL 是业务状态事实源；S3 兼容存储保存 Blob（含大型运行轨迹事件）；Sandbox Provider（E2B、CubeSandbox、腾讯云 AGS、阿里云 Agent Sandbox）提供隔离执行环境；模型 Provider 原生支持 `openai-completions`、`openai-responses`、`anthropic-messages` 与 `google-generative-ai` 四种推理协议（混合协议厂商支持模型级覆盖）。外部系统的成功响应不会自动成为业务事实，必须经事务、幂等键、租约与恢复协议收敛。

逻辑运行轨迹在独立的有界队列中异步记录。脱敏事件序列化为 UTF-8 JSON 后，单条原文不超过 64 KiB 时，应用加密正文，与索引在同一 PostgreSQL 事务提交。原文达到 2 KiB 时，应用先尝试 Zstandard 级别 1 压缩，仅在变小时使用压缩结果。格式标记参与 AES-256-GCM 认证，读取端认证通过后才解压，输出上限为索引登记的原文大小，最大 64 KiB。长度与 SHA-256 均按原文核对。业务状态与评测使用 PostgreSQL 的持久事件。

大于 64 KiB、至多 32 MiB 的事件和已有对象记录沿用 trace Blob 的受审计读取和回收协议。超过上限的事件在登记前按轨迹缺口处理。并发提交引用时先锁定同一租户、同一操作键的提交行，再核对并复用已有引用。死锁或序列化失败明确回滚时保留待提交状态，允许按原键退避重试；提交结果未知时先查证引用。

正文表强制执行 RLS。Runtime 只能插入当前租户的正文，Admin Control 只能通过受限视图读取，读取事务须先登记同一管理员、租户、Run 和 Attempt 的审计。**加密正文会进入数据库备份、WAL 和副本**，须限制这些副本及恢复环境的访问，并保留对应的加密根密钥。在线数据过期不会清除已有备份。

估算在线轨迹空间时，索引表及其索引在合成样本中约占每条 1.1 KiB。另计实际保存的正文载荷、每条 29 字节的加密封装，以及正文表的行、主键和 TOAST 开销。下表按 PostgreSQL 表和索引的实际分配空间折算，未计 WAL、备份、副本和长期膨胀。

| 合成场景 | 索引表 | 正文表（含主键） | 每次运行合计 |
| --- | ---: | ---: | ---: |
| 短对话，14 条 | 约 16 KiB | 约 11 KiB | 约 27 KiB |
| 多工具，234 条，原文约 1 MB，压缩后载荷约 268 KiB | 约 260 KiB | 约 420 KiB | 约 680 KiB |

实际用量随事件数量、内容可压缩性和保留天数变化。[轨迹配置](../reference/configuration.md#对象存储)

## 核心领域关系

```mermaid
flowchart LR
    Tenant --> Membership
    Tenant --> Thread
    Thread --> Run
    Run --> Attempt["ExecutionAttempt"]
    Thread --> Workspace
    Workspace --> Revision["WorkspaceRevision"]
    Thread --> SandboxSession["SandboxSession"]
    Resource --> ResourceVersion
    Run --> Artifact
    Artifact --> ResourceVersion
```

- **Tenant 与 Membership**：隔离与授权边界。认证只证明 User 身份，Runtime 必须从 PostgreSQL Membership 重建 `TenantScope`；客户端声明不能替代成员关系，跨 Tenant 越权与不存在统一返回 `NOT_FOUND`。
- **Thread、Run 与 ExecutionAttempt**：Thread 是连续对话与 Workspace 的所有权根；Run 表示一次用户意图（新建时固定 Agent 不可变 Revision 快照，后续发布不影响在途任务）；ExecutionAttempt 表示一次实际领取与执行。终态不可逆，修正通过新 Attempt、新版本或新 Artifact 表达。
- **Workspace、Resource 与 Artifact**：Workspace 是 Thread 私有、以 Revision 推进的不可变工作目录；Resource 是可跨 Thread 发现与导入的不可变版本；Artifact 是 Agent 显式发布给用户的最终交付物，绑定已验证的资源与 Blob 身份（`SandboxSession` 状态由 `@hoox/persistence` 维护，`Artifact` 发布由 `@hoox/artifact` 维护）。

## Run 执行与恢复

```mermaid
sequenceDiagram
    participant U as 用户 / 客户端
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant M as 模型
    participant T as Tool Router
    participant S as Sandbox / S3

    U->>A: 提交输入或创建 Run
    A->>P: 事务写入输入、Run 与 Dispatch Outbox
    W->>P: 领取 Run、创建 Attempt 与双租约
    W->>P: 重建 Thread Context 与 Workspace 基线
    W->>M: 发起流式模型请求
    M-->>W: 文本或工具调用
    W->>T: 校验能力并路由工具
    T->>S: 执行受控外部操作
    T-->>W: 返回规范化观察 / 受控回执
    W->>P: 通过双栅栏持久化事件、Outbox 与副作用事实
    W->>P: 提交 Workspace / Artifact / Run 终态
    A-->>U: 读取事件（分页 / SSE）与交付物
```

- **租约与 fencing**：领取同时建立 ExecutionAttempt、Run 租约与 Workspace 租约（统一使用数据库时钟）；失去所有权的 Worker 不能继续提交，Worker 启动后每 15 秒按租户巡检失联队首；生产 Run 和租户调度租约的有效时长均不超过 60 秒。接手者重新校验发起者、固定版本和模型能力，从最后一个完整的 Thread Context 轮次继续。对未配对的工具调用追加结果未知的说明。工具轮次之间重建 Thread Context 失败按内部错误中断并接手，不记为模型协议错误；Worker 日志只记录异常类型、稳定错误码和调用位置。模型暂态故障在 45 分钟内后台退避，等待期间释放并发槽。内部错误按失败次数退避 2 至 30 秒后重排，含收尾重试。同断点确定性同错三次、未推进的失联八次或累计接手预算耗尽时，保留成果并终结 Run、激活后继。失联第三次起退避 10 秒至 3 分钟，主动交接不占失联次数。发布改变能力指纹时重新核验版本和授权，允许新模型请求的缓存前缀变化。
- **模型调用失败原因**：每个 Attempt 至多保存一条让它停下的模型调用失败，分为额度不足、密钥无效、限流、供应商故障、超时和请求被拒。重试按供应商错误码和 HTTP 状态判断，正文关键词只作补充：额度、密钥和请求类错误直接失败，限流、故障、超时及无法判断的错误继续退避。记录随 Attempt 删除，写入失败不影响运行收尾。供应商说明视为不可信内容，仅额度、密钥和限流三类保存脱敏后的至多 160 字，且只对平台管理员可见。用户端、公开 API 和事件流只有固定文案与错误码。运营概览的 24 小时成功率卡片另写明失败运行中次数最多的一类及其次数：按每个运行最后一次 Attempt 计一次，没有记录的失败不归入任何类别；有效后台角色只看到类别和次数。
- **失败收尾**：非模型故障终止业务执行后，由后台持久化收尾意图，限时请求模型说明已确认的成果和遗留问题。执行端保留工具定义并拒绝调用；模型回复与 failed 终态同事务提交。模型不可用时会话保留固定提示。
- **中断与交付**：失去租约或主动交接时，将旧 Attempt 标记为 `abandoned` 并释放写入权限；活跃 Run 仍由后台续跑或收尾。巡检同样处理旧版 `recovery_required` Attempt，只接手已释放租约且仍在运行的队首，跳过功能策略暂停。公开 Run 保持原有六态，用户端用当前 Attempt 的事件展示恢复进度。同一 Run 的新 Attempt 重新交付名称、内容摘要都相同的文件时复用原发布记录；内容变化仍可产生新交付。
- **显式幂等与未知结果**：相同 `Idempotency-Key` 仅接受相同请求摘要，不同载荷返回 `409 CONFLICT`。数据库或外部工具提交结果未知时，API 返回不可重试的 `TRANSACTION_OUTCOME_UNKNOWN`（`retryable: false`），调用方须先查询结果而非盲目重放；Session 重建时仅恢复受控工具回执，外部副作用按 `callId` 与一次性 permit 防止重复执行。
- **Prompt 字节稳定**：相同能力配置下，system prompt、developer/harness prompt 与工具 Schema 必须字节稳定，不得注入用户、Thread、Run、附件等请求级动态数据；请求级事实放入最新 user turn 的结构化内容或可按需读取的持久资源。新草稿保存时裁剪 Agent 指令与自定义 Harness 的首尾空白；执行和导出使用 Revision 保存的提示词字节。无论是否启用沙箱，每条用户轮次首次持久化进 `thread_context_entries` 时冻结发送时的日期、英文星期全称（如 `Saturday`）与 IANA 时区，模型请求仅在对应 user turn 渲染该结构化块；重放、恢复、重试、压缩与任务分支保持原值不刷新，升级前历史不补写。时区按定时任务触发修订、发起人在当前 Tenant 最近未删除的定时任务、部署默认时区（`HISTORY_DIRECTORY_TIME_ZONE`，缺省 `Asia/Shanghai`）顺序选取，评测统一使用部署默认时区。公开 API、用户端展示、导出、评测导入与标题生成均只使用用户原话，不暴露该时间块。
- **模型缓存路由**：同一 Tenant 和 Thread 的 Run 复用不可逆路由摘要。适配器仅向支持的官方端点发送 `prompt_cache_key`，摘要只用于传输层路由。模型消息、提示词和工具定义不包含该值。

## 调度并发与持久化边界

- **有界并发**：同一 Thread 最多执行 1 个 Run；单 Worker 默认最多 20 个在途 Run（显式支持至 200 槽），单用户在同一 Tenant 内默认最多 2 个在途 Run（可在后台「运行设置」调整）；槽位在 PostgreSQL Tenant RLS 短事务中统一占用，不依赖进程内计数。Run 启动、沙箱准备与工具执行拥有独立并发预算并在等待模型期间释放；Worker 按 RSS、heap、事件循环延迟与 PG 池排队滞回控制新领取，超限时只暂停新领取而不打断在途任务。
- **Thread 受理锁序**：创建 Run 和提交输入先锁 Thread，再锁 execution head。Thread 行锁串行化受理与归档，并允许持有 execution head 的 Worker 执行外键校验。
- **执行事务**：Worker 先锁定功能策略，再在 Tenant RLS 事务内锁定 execution head 和队列条目。领取时复核队首、Run 与 Workspace，使用 READ COMMITTED 读取等待行锁期间提交的状态。续租使用受限专用连接预算、按数据库时钟提前打散调度，并可在同租户单次 RLS 事务内按稳定锁序小批判定每条 Run 的 token、epoch 与有效期（单项过期或取消仅该项失败，可配置回退为逐条续租）。取消经 `pg_notify` 唤醒 Worker 立即复核数据库事实并保留有界兜底。首个非空正文立即提交，后续连续文本增量按有界批次持久化，保留逐条序号。工具开始、轮次安全点与终态先排空缓冲。涉及外部效果、客户端等待或 Workspace 变更的写入保留各自的事务约束。
- **对话干预**：Run 领取后，自动路由可以持久化发给当前轮次的待处理输入。Worker 仅在模型启动后沿现有安全点消费回执，先提交完整的模型与工具结果，再追加用户输入。Run 进入终态时，把未消费的自动输入按提交顺序转入后续任务队列。
- **Tenant assignment**：新 dispatch 在提交事务内发无载荷通知唤醒 Worker，定时轮询作为兜底。Worker 将在途硬上限、PG 领取批量与租户维护并行度解耦，按恢复优先与租户轮转顺序、以每租户首轮公平预算加空闲额度借用（work-conserving）的方式并行领取不同 Tenant，后台维护并行度默认上限为 4。过期租约与待恢复的中断任务优先于普通新请求被重领；同一用户在该 Tenant 内有等待中的后台试跑时，其排队不足 10 分钟的评测排到试跑之后，空出的名额先给试跑；超过 10 分钟的评测按就绪时间排序，不会被连续试跑饿死；同 Tenant 的占槽事务仍串行复核 Thread 队首和用户额度，短时调度锁不包住模型、Sandbox 或工具执行。
- **Run 事件流**：SSE 每页重新验证当前凭据和代表关系。Run 状态、最新 Attempt 与事件页在同一租户快照读取，并复核 Thread 归属和成员资格。空闲流由通知驱动，仅按有界抖动间隔兜底补读，事件以持久序号续传。
- **PostgreSQL 行级安全与最小权限角色**：带 `tenant_id` 的业务表启用 RLS，默认对表所有者也强制执行（`FORCE ROW LEVEL SECURITY`）。评测证据表 `evaluation_tool_argument_evidence` 和 `evaluation_local_grader_evidence` 启用 RLS，表所有者不受行策略约束。Runtime 对这两张表的读取限于当前租户的租户标识、执行尝试标识和证据字节数，写入须满足评测运行与调用的关联策略。后台通过受限视图读取评测投影、清理过期证据。Migrator、Runtime、Skill Publisher、Admin Control、Worker Coordinator、Team Coordinator、Webhook Dispatcher 与轨迹目录使用独立登录角色。后台跨 Tenant 统计经 Migrator 拥有的受限视图聚合，不放宽 Runtime 隔离。
- **非事务 Blob 补偿**：PostgreSQL 与 S3 不做分布式事务；Blob 经条件写入 staging、PG 生命周期事务分配不可复用的 `incarnationId` 物理键、原子晋升与墓碑 GC 收敛。Webhook 与记忆同步通过同事务 Outbox 异步投递。
- **身份与会话隔离**：production 使用 API 内嵌 Better Auth（支持自定义 OIDC），用户工作台与 Admin Web 使用各自独立的浏览器会话键，互不影响；公开 API Key 只能访问 `/v1` 白名单公开路由，不能访问后台控制面。
- **CLI 会话**：控制 API 使用部署配置生成后台授权链接，审批要求管理员浏览器会话。CLI 将审批签发的受限凭据按控制 API origin 保存，可独立于后台 Web 的域名或端口使用。新签发的 CLI 凭据由通过身份和作用域校验的审计记录计算 30 天空闲到期时间。续期沿用原凭据和授权范围，请求仍复核签发者的当前权限，过期或撤销后立即拒绝。[代理路由](../operations/production-readiness.md#cli-登录与代理)
- **CLI 平台发布委托**：管理员在浏览器中逐项授权 MCP 工具与 Skill 发布。授权绑定原签发者的个人空间，执行时复核实际管理员资格，并使用各领域的写入审计。旧凭据保留原有权限。MCP 凭据通过后台表单写入，已配置凭据的草稿不得向变更后的服务地址转送旧凭据。
- **多轮评测**每次采样在同一 Thread 使用固定 Revision。评审模型根据目标和对话扮演用户，评测驱动先提交下一句与预留的 Run 标识，再按该标识入队。重领租约沿用已提交的决定。Agent 的执行请求不含目标或轮数上限。工具检查覆盖各轮，文字检查只看末轮，脚本评分按轮次读取已审计的证据。
- **评测回复证据**：评分与详情均按 Attempt 的持久事件序号校验完整性，并使用同一规则提取正常结束的最终回复。取证继续受正文审计约束，缺失或截断的证据不能判定文字断言失败。
- **脚本评分材料**：含 `local_grader` 的用例在消费外部工具许可后，采集同一次 HTTP 或 MCP 调用的业务请求、响应和对账编号。授权请求头不写入材料。材料随评测参数证据到期清理。读取限于有正文权限的个人空间凭据，按结算固定的 Attempt 核对完整性并记录正文访问审计。
- **评测采样与版本决定**：评测发起在套件版本锁内固定目标 Revision 和所选用例。同一目标的重复采样在一次幂等事务中创建独立批次，逐题通过率以可判定样本为分母。发布与回滚原因随版本切换写入审计，草稿不发布的决定追加至同一审计记录。
- **评测指定工具返回**：发起时校验每个目标版本的 HTTP/MCP 工具，再把指定正文冻结在用例快照。只有该租户、该评测 Run 的 Worker 能领取配置。Worker 等待同一次调用的 `tool.started` 和调用登记一起提交，再核验配置、留存可取证参数并向模型交付结果。命中的调用不发送请求，不消费真实发包许可。结果和脚本评分材料从结算 Attempt 标记这类调用，正文沿用评测读取审计。
- **Demo 域名边界**：Nginx 按明确的域名名单转发 Host，各域名的浏览器 Cookie 独立。API 使用可信 HTTPS origin 生成当前域名的身份回调和同源对象下载签名。团队邀请邮件使用部署配置的默认公开地址。参见 [Demo 公网入口](../operations/production-readiness.md#demo-公网入口)。
- **运行配置迁移**：仅平台管理员可[导出、预览与导入](../reference/configuration.md#运行配置迁移)。预览绑定操作人、文件和目标配置。确认后先探测变更路由，再在同一事务中复核预览、映射本地修订、调用原保存与激活流程并记录审计。失败整体回滚。
- **历史运行筛查**：后台按空间为已终结的真实 Run 排队，全部空间共用一份加密的筛查设置和密钥。跨空间发起在同一事务内逐空间写入批次，以组标识聚合。分类列表通过同事务正文审计读取受限摘要，支持全部工作区。筛查写入和取证仍按单租户授权。新批次以只追加快照绑定范围和结构化判别，逐运行列表继续读取最新结果。数据库按凭据协调后台副本的请求冷却。判别题组属于独立控制面请求，Agent 的模型前缀和运行状态沿用原契约。[运行筛查配置](../reference/configuration.md#运行筛查)
- **模型列表获取**：后台控制面以现有平台角色权限预览供应商目录。服务端只连接通过出站校验的公网 HTTPS 地址，固定已校验 IP 并拒绝重定向。已保存凭据绑定原配置地址，变更地址须填写密钥。选中模型加入表单，保存后按现有配置发布规则生效。详见[模型供应商配置](../reference/configuration.md#后台管理)。

## 连续上下文与沙箱生命周期

- **Thread 连续上下文**：同一 Thread 的多轮输入、持久事件与上下文压缩参数在首次运行快照中固定（默认软上限 80%、目标 55%，可在后台「运行设置」覆盖），恢复不改写原快照。重建历史在同一租户快照内读取 Agent 切换边界、可见输入与事件序号。Session 复核已开流的 Rollout 时重新检查双租约、成员资格和能力兼容性。
- **沙箱按需准备与空闲策略**：纯文本或可直送视觉模型的图片请求不主动创建 Sandbox；存在未直送附件或首次调用沙箱工具时才执行 single-flight 准备。任务结束后按版本绑定策略执行 `pause`（暂停保留）或 `kill`（销毁）；重建沙箱时从已提交的 `WorkspaceRevision` 恢复工作区文件。
- **创建中断**：E2B、腾讯云 AGS 和阿里云 Agent Sandbox 的 Thread 创建先记录请求 UUID、供应商和配置版本，得到实例 ID 后与初始化并行补记，交付前完成登记。创建结果未知或 Worker 失去租约时，Scheduler 按原租户和配置[有限复查](../reference/configuration.md#sandbox-provider)，不重发创建。查完运行和暂停实例的所有分页后，须唯一匹配 UUID、与已知 ID 及按 ID 查询的详情一致，且无会话或 Run 登记，才可销毁。登记和销毁权争用同一创建记录：登记先提交则停止清理，核验回执先提交则拒绝迟到交付。重启后可凭回执继续确认，只有按 ID 明确查无实例才结案。异常原因保留在创建状态、运行告警和脱敏日志中。
- **非对话创建**：上述供应商的一次性 Run、后台验证和开发预检不进入延迟复查。取消时网关可直接销毁创建返回的实例；响应丢失时须按相同的分页和详情规则核验归属。核验失败保留 `UNKNOWN`。取消不等待远端清理，清理不连接或恢复暂停实例。

## 工具调用模式与 Sandbox

- **原生与 PTC 双模式**：后台或 Agent 配置可选 `native`（默认）或 `ptc`（实验性程序化工具编排）。原生模式允许模型在同一轮请求多个工具；每个 Pi Session 逐个执行并持久化匹配的调用和结果，再开始下一个工具。`ptc` 仅向模型暴露 `run_code({ code })`，在每次独立的 QuickJS WASM 上下文中执行异步 JavaScript，通过 `tools[工具名](参数)` **串行**调用已启用工具，减少中间结果往返模型上下文；固定限额为 **30 秒、32 MiB guest heap、64 次工具调用、64 KiB 日志与返回值合计输出**，无宿主文件/网络/进程能力。
- **外部工具**：远程 MCP（Streamable HTTP）和 HTTP 工具（`GET`、`POST`、`PUT`、`PATCH`，支持路径变量、模型填写与固定值参数，可选无需鉴权、Bearer、固定请求头或 Hoox HMAC v1 签名）均可在后台注册、验证、发布与撤销，按固定版本接入 Session。需要对接两个不同系统时，直接分别创建两个工具。凭据只在管理后台网页单独写入并加密存储，不回显。HTTP 草稿的创建、更新和发布接受平台管理员的后台网页会话或具有 `external-tools:write` 委托的 CLI 凭据。HTTP 凭据写入、试用和批次撤销需要平台管理员的后台网页会话。发布 HTTP 工具时，地址解析或出站策略校验失败通过地址字段错误返回。写入类试用须先确认，当前标签页只保存待核实操作的不透明标识，断线刷新后可复用原幂等键。排队和地址检查完成后，服务在短事务内复核管理员、草稿修订、写入确认及凭据，并领取一次发送权。免鉴权 HTTP 版本不存凭据，不发认证头或身份头。新发布的 HTTP 和 MCP 版本按版本固定的内容策略向 Agent 返回成功响应与完整 4xx、5xx 响应的正文，共用截断和凭据回显检查。HTTP 返回字段仅筛选成功响应，错误正文保留原文。旧策略继续扣留错误正文。开发者须确保接口不返回秘密。即使[允许访问私网](../reference/configuration.md#外部工具出站地址)，仍禁止访问回环、链路本地和已知云元数据地址。
- **外部工具失败**以 [工具完成事件](../reference/public-api.md#run-事件类型参考)记录，助手可以继续回答。读写工具收到 4xx 或在时限和大小上限内读完 5xx 时，状态码和允许展示的正文作为失败结果交给 Agent。写入可能已送达且无法确认响应时进入恢复，例如收到 5xx 响应头后正文中断。试用只在首次响应提供受限正文，幂等重放仅返回状态、耗时和可用的失败分类。
- **中断后的外部写入**：若调用已消费许可，同一次尝试却没有对应的工具结果，接手后主、子 Agent 在该 Run 内都受限制。带 `http_spec` 的 HTTP 工具暂停该版本的所有写入，换参数也不能再发。旧 HTTP 和 MCP 版本继续按版本和参数的规范化摘要拦截重复写入或删除，对象字段顺序和调用 ID 不影响判断，参数变化后仍可发送。只读核对和其他版本不受影响。该保护不跨 Run 去重。
- **内置网页工具**：`web_search`、`web_fetch` 在 Worker 通过 `tool-router` 受控执行，不启动沙箱。平台设置实时生效；供应商 Key 使用与模型相同的加密机制和独立绑定；正文不可信，仅持久化受控回执。内置抓取逐跳校验并固定套接字目标 IP，详见[网页工具](../reference/web-tools.md)。
- **可插拔 Sandbox Provider**：`@hoox/sandbox` 统一适配 `e2b`、`cube`（CubeSandbox）、`tencent-ags`（腾讯云 AGS）与 `aliyun`（阿里云 Agent Sandbox），支持后台版本化配置、单供应商切换或按权重分配新实例。已有会话始终绑定创建时的供应商版本，不做跨供应商自动故障转移。阿里云适配器固定由受支持的极速版地域推导控制面地址、显式关闭公网匿名入站、保留内存暂停与自动恢复，并要求托管与自动暂停存活时间不少于 300 秒。
- **公开 Run 附件**：通过公开接口上传的字节不自动入轮；创建 Run 时按顺序引用 `{resourceId, versionId}`，按同租户、同用户及 Thread 文件可见范围校验。云盘关闭时，首次使用未绑定的上传文件须与 Run 写入原子地提交 Thread 绑定；引用进入最新 user turn，不改变 system/developer prompt。
- **ResourceFS 路径约定**：沙箱内统一保持 `/history`、`/thread-files` 与 `/resources` 路径。CubeSandbox 通过只读卷按需读取。E2B、腾讯云 AGS 和阿里云 Agent Sandbox 由 Worker 按当前授权构造只读快照，小文件批量传入，大文件分块传入。复用前用 Worker 清单核对沙箱内实际摘要和目录，内容一致时留在原处，视图变化时只传新增或变化的内容，在完整校验后原子替换目录。准备期间的新增文件留到下一轮。文件失权、删除或版本变化时，Worker 有界重做并复用仍有效的暂存内容。目录持续变化时，仅发布已经准备且复核时仍获授权的子集。功能策略变化仍须重新准备。沙箱内校验只决定本地副本能否复用，ResourceFS 字节不会回流为持久来源。Sandbox 不持有数据库、对象存储、模型或宿主机通用凭据。

E2B 与阿里云 Agent Sandbox 使用快照时，当前对话附件和固定 Skill 优先纳入。可选文件先按云盘版本创建时间与历史文件最近附加时间合并从新到旧选取，同一时间按路径排序，再选 Skill 市场文件，最多 512 个、合计 128 MiB，单个超过 32 MiB 或放不进剩余额度的可选文件跳过。存在遗漏时，沙箱的 `/resources/RESOURCEFS-NOTICE.txt` 记录快照限制。

## 协作与 Skill 边界

- **个人与团队空间**：个人空间与团队空间相互隔离。对话可派生为团队任务分支（生成文本快照后各自推进，**不双向同步**），团队文件、记忆与 Skill 留在团队空间。快照只含用户与助手的可见正文，不带来源模型身份；读取时由固定投影补齐协议字段，新分支的首个 Run 起即可看到快照。新分支默认继承源对话标题，显式提供的标题优先。支持邀请链接与邮件邀请，后台可开关团队及限制团队数/人数。
- **历史对话搜索**：团队目录提供候选空间。Runtime 在各空间的 RLS 事务中复核当前成员资格、团队生命周期和功能开关，并按持久发送者限制正文范围。[用户端搜索协议](../reference/user-app.md#历史对话搜索)
- **多 Agent 协作**：子 Agent 拥有独立上下文、共享工作区并通过持久消息协作；子 Agent 工具集合为平台启用名单与委派名单的交集，不能通过委派扩大权限；父节点进入终态前须等待活跃后代显式结束。
- **Skill Runtime**：Agent 可绑定精确 `skillId + version` 列表，并可选叠加 Tenant 已安装 Skill；支持命名空间授权的 Skill 发布审核。**Skill 仅提供工作方法与受控资源，不扩张工具白名单或运行权限。** 用户指定的技能正文随本次输入保存，完整轮次、接手及后续有权读取的历史使用相同文字。
- **评测集**：多个 Agent 可共用评测集与用例，用例按添加顺序展示，每批固定目标 Revision 和裁判配置。CLI 访问后台创建的评测集沿用后台的角色和权限，CLI 创建的评测集按凭据工作区隔离。通过取决于必须项，得分按开发者指定的权重汇总。真实对话导入使用受保护的不可变附件副本并留审计，正文与评分标准仅对具备 `run_content.read` 的活跃管理员可见。裁判默认不接收工具参数和返回；开启后只发送本题已审计的材料，复用本地评分的留存边界。见 [CLI 评测参考](../reference/cli.md#评测证据与评审)。
- **验证历史**：后台按 Agent 分页读取其跨评测集批次，按评测集查每个 Agent 的最近完成批次和累计次数。试跑续聊在 Thread 锁下检查上一轮状态，空闲时锁定执行队首并追加一轮，沿用原 Thread 和 Workspace。每轮固定所选的同一 Agent Revision，在入队前检查撤销状态。[版本摘要和验证接口](../reference/agent-configuration.md#版本摘要和验证接口)
- **真实运行转用例**：批量加入按来源运行去重并逐条提交。导入草稿保留筛查判断，检查项由开发者定义。前文原文随用例保存，执行时写成评测对话的历史，位于固定提示和工具定义之后，只评最后一轮。每一轮正文的读取、导入与重放各写一条审计。命令行读取用例和评测结果正文，以及预检和发起所选用例时，均校验凭据对来源运行的读取权限。[从真实运行生成评测用例](../reference/cli.md#从真实运行生成评测用例)
- **评测结算**：从已完成 Attempt 的连续持久事件按数值序号取证。模型评审共享用例级时限，开始评审时为该用例延长结算租约。输出被截断或格式无效时最多重试一次，每次出站均须提交受授权的预留检查。最后一个用例的结果与批次终态在同一事务提交。任一断言明确失败时用例判为失败；没有明确失败且存在无法判定的断言时计为 `unknown`。批次按可判定用例计算通过率。后台与 CLI 共用批次状态，比较同题集版本、同评审配置的批次时，只使用双方均可判定的相同用例。[评测证据与评审](../reference/cli.md#评测证据与评审)
- **脚本评分**：含脚本评分断言的成功 Run 先结算为待评分断言，已完成批次可继续接收判定。CLI 经 `tool-router` 执行开发者显式指定的进程，把通过正文门禁审计的单题材料交给标准输入。原发起者可覆盖同一冻结断言的有效判定，每次写入审计、重算用例与批次使用同一事务。矩阵显示结果摘要，脚本理由经正文门禁读取。[用本地脚本评分](../reference/cli.md#用本地脚本评分)
- **验证交付**：试跑和评测可通过 `deliver_file` 发布该 Run 的交付物。管理员可在后台查看和下载。获得独立委托的 CLI 凭据也可读取本人个人空间的验证交付，列表与下载均记录正文访问审计。试跑交付物仅限于所属 Run，普通用户端、共享文件目录、云盘历史与业务 Webhook 不暴露它们。
- **运行筛查**：批次固定取证设置和逐条判别快照。外部判别拒绝仅持久化 HTTP 状态和白名单诊断字段。含文件的请求经供应商接受后才记录已发送。[运行筛查配置](../reference/configuration.md#运行筛查)

## 进程职责

| 进程 | 职责 | 禁止承担 |
| --- | --- | --- |
| `api` | 身份解析、协议校验、`TenantScope`、命令接收、读取投影与公开 API v1 | 直接执行 Agent 或绕过事务写多步领域状态 |
| `agent-worker` | 领取 Run、驱动模型与工具、维护执行事实、收敛完成语义 | 公开 HTTP 身份入口或无授权访问宿主机 |
| `scheduler` | Sandbox 清理与生命周期、轨迹/Blob 回收、Webhook Outbox 投递、定时任务、标题生成 | 读取主模型密钥、API JWT 私钥或扫描未授权 Tenant |
| `web` | 静态公开首页（`/`、`/en/`）与用户工作台 SPA（`/app`） | 依赖数据库、内部 Repository 或 development 秘密 |
| `admin-control-api` | 统一后台 API（模型、记忆、沙箱、Agent、评测、品牌、统计及内嵌 Skill 路由） | 复用普通 Runtime 权限或合并 Admin Control 与 Skill Publisher 数据库角色 |
| `admin-web` | 平台管理后台前端 | 与用户端共享浏览器会话键 |
| `trajectory-web` | 仅本地 development 读取诊断轨迹镜像 | 作为 Demo 或生产服务暴露 |

公开首页、用户端工作台与管理后台通过 `@hoox/ui-theme` 在浏览器解析界面语言，同源页面共享手动选择。翻译、日期与数量格式化仅发生在展示层。界面语言不进入 HTTP 业务请求、Run 上下文或模型提示词。

平台管理员默认进入 Agent 列表。侧栏列出「Agent」「评测集」「用户端」「API 接入」四项，「平台管理」默认收起。运行记录和筛查在各 Agent 的页签里，只列该 Agent 及其各版本的运行；没有所属 Agent 的运行只能用 `/runs/{空间}/{运行}` 直达。只有 Skill 发布权限的账号从「Skill 管理」进入，其命名空间授权由服务端校验。旧后台页面链接按原权限重定向，保留查询参数和页内锚点。

Agent 列表缺省不含已停用项。运行记录缺省只列正式运行（`normal` 与 `api` 来源），并隐藏已归档对话的运行；来源下拉写明当前看的来源，这两项选择写入网址。以上只是后台页面的缺省条件，数据与审计不受影响；`/v1/admin/control/runs` 不传条件时仍返回全部来源和归档记录。

用于操作或配置的 Agent 下拉只列未停用、未撤销的项，当前已选项除外；历史记录的筛选项保留这些 Agent 并标注状态。后台显示人名沿用既有读取权限：审计操作人和 Skill 命名空间发布者的显示名受账号资料的行级策略约束，非管理员读不到他人姓名；API 终端用户没有账号资料，运行记录显示接入方的外部用户标识，并随 `userDisplayName` 适用命令行的邮箱隐藏。`/v1/admin/control/access` 按认证主体决定是否返回本人资料和发布 ID，命令行令牌不返回；请求头前缀不作为依据，部署代理可能在核实登录后替换凭据。

首页的展示入口在各前端应用内装配，经 Web 构建独立输出为静态 iframe。展示只使用预设数据和内存存储，并由 iframe 的内容安全策略禁用网络连接。

免登录示例后台 `/admin-demo/` 是独立构建产物：装配真实后台组件，以页面内存应答代替全部管理、登录与用户端接口，浏览器存储同样换成内存实现，内容安全策略禁用网络连接。写操作与导出不生效；没有示例数据的页面不进导航。它不受用户端开关影响，以 `noindex` 提供，示例数据不进入真实后台构建。

官网、用户端和后台之间的链接默认使用同源路径。Demo 的回环静态服务可从反向代理读取公开入口和挂载方式。同一构建可在同站前缀和各自子域名的根路径提供页面，应用请求和登录会话仍在各自的 origin 内处理。配置方式见 [Web 构建与部署说明](../../runtime-ts/apps/web/README.md)。

## 仓库结构与依赖规则

```text
runtime-ts/
  apps/              可部署进程与前端（api / agent-worker / scheduler / web / admin-control-api / admin-web / skill-admin-api 路由模块 / trajectory-web）
  packages/          共享包（按领域、编排、文件沙箱、基础设施、管理与客户端分层）
  managed-skills/    仓库自维护 Skill
  vendor/            固定版本并保留 LICENSE / SOURCE.md 的第三方源码
deploy/              Demo 单机部署模板、production.env.example 与 Sandbox 镜像
examples/            示例 Agent YAML、Node SDK 示例与可嵌入聊天组件代理示例
scripts/             开发启动、Quickstart、OpenAPI/目录生成与工程校验脚本
tests/               跨包契约、集成与黑盒测试（清单见 tests/integration/suites.json）
```

| 分层 | 主要共享包 |
| --- | --- |
| 领域与契约 | `domain`（实体与状态机）、`protocol`（HTTP DTO / Schema）、`protocol-mapper`（显式映射）、`run-contracts`（执行端口与契约） |
| Runtime 编排 | `pi-adapter`（模型与工具循环 / PTC）、`prompt-builder`、`context-policy`、`tool-router`（唯一宿主/工具边界）、`automation`、`memory`、`thread-title`、`trajectory` |
| 文件与沙箱 | `workspace`、`resource`、`artifact`、`sandbox`、`skill` |
| 基础设施 | `persistence`（PostgreSQL / 迁移 / Outbox / S3 Blob）、`process-runtime`（配置解析 / TLS / 优雅停机）、`identity` |
| 管理与客户端 | `admin-control`、`sdk`（`@hoox/sdk`）、`chat-ui`（`@hoox/chat-ui`）、`ui-theme`、`cli`（`@hoox/cli`） |

`@hoox` 是工作区内部命名。独立 npm 产物使用 `@hooxing/sdk`、`@hooxing/chat-ui` 和 `@hooxing/hoox-cli`，不依赖私有工作区包。SDK 的浏览器根入口不加载 Node 专用的 `/verify`；浏览器仍经业务同源代理接入公开 API。

### 强制依赖规则（由 `pnpm deps:check` 与 `pnpm unused-exports:check` 校验）

- 应用只负责装配并依赖共享包；共享包不得依赖应用；应用间禁止互依（唯一例外：`admin-control-api` 装配 `skill-admin-api` 路由模块）。
- 运行时依赖图必须无环；生产源码导入的所有包须显式声明在自身 `dependencies` 中，禁止越目录相对导入。
- `domain` 与 `protocol` 解耦，转换统一经 `protocol-mapper`；`run-contracts` 不得依赖实现包（`pi-adapter`、`sandbox`、`persistence`、`tool-router`）。
- **工具与宿主机唯一入口**：应用与共享包不得绕过 `tool-router` 执行宿主机命令或读写宿主机工作目录；非测试源码禁止直接导入 `child_process`（白名单见 `scripts/validate-workspace-dependencies.mjs`）。
- 生产源码导出须有真实引用且可由生产根到达（白名单见 `scripts/validate-unused-exports.mjs`）。

## 安全与可靠性原则

- CLI 停用使用 `agent:publish` 授权，仅适用于令牌所属个人空间管理的 Agent。停用在 Agent 行锁下复核 CLI 归属，并将状态变更与审计在同一事务提交。
- 生产配置按进程分片秘密与数据库角色，拒绝 development 变量、明文依赖端点、环境代理及危险 `NODE_*` 覆盖。
- PostgreSQL RLS 与应用层授权双层生效；缺失身份、配置或绑定一律失败关闭。
- 对象预览限制主动内容，下载使用净化文件名、短期签名与独立 `S3_PUBLIC_ENDPOINT` origin。
- 日志、配置校验与测试失败信息严禁输出密钥、连接串或用户敏感正文；诊断报文默认关闭。
