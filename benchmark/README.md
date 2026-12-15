# Hoox 本地 Benchmark

基准测试通过公开 API 测量 Hoox 的客户端延迟、吞吐、真实模型用量和自动恢复。每次启动创建独立 Compose 项目、PostgreSQL 17 实例和私有 MinIO 桶，再在宿主机的回环网络运行 API、Agent Worker、Scheduler 和沙箱替身。启动器只为本轮资源生成凭据，复用应用数据库角色初始化、迁移和 RLS。API 使用限域 Key 与 `Hoox-End-User`，每个并发槽使用独立个人空间。运行结束后启动器清理本轮进程、容器与卷，保留结果目录。

## 运行

在 Linux 或 macOS 使用仓库指定版本的 Node.js、Corepack 和本机 Docker Compose v2。启动器通过本机 Unix socket 访问 Docker，使用自动分配的回环端口。结果目录必须是新目录。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter '@hoox/api...' --filter '@hoox/agent-worker...' --filter '@hoox/scheduler...' build
mkdir -p .tmp/benchmark
node benchmark/main.mjs --output .tmp/benchmark/smoke
```

默认 `smoke` 套件提交一条纯对话、三条同 Thread 在途任务、一条 `todo_write` 和同 Thread 的两次 `exec_command`。FIFO 比对回执确定的提交顺序、后继的排队状态及首个持久化 `agent.started` 时刻，并确认另一租户访问该 Thread 返回 404。沙箱替身通过 Cube 控制面创建、暂停和恢复会话，模拟空 Workspace，通过数据面实际启动 `/bin/echo benchmark-sandbox-ok`。固定命令的参数由替身定义，模型提供的命令只用于匹配。套件断言两次固定命令均完成，且第二次复用首次创建的会话。任一断言失败时命令退出码为 1，并保留测量报告。

`ci-smoke` 由 CI 的 M4 Worker 分片运行。PR 修改 `runtime-ts/`、`benchmark/` 或相关配置时，该分片复用 CI PostgreSQL 和 SeaweedFS，并创建独立的 `benchmark` 数据库。模拟上游与两槽 Worker 处理六条 Run，验证首帧、固定正文、成功终态、SSE 游标续连无重复事件、同 Thread FIFO 及跨租户 Thread 和 Run 事件读取拒绝。前缀用例在同一 Thread 先生成、发布并下载核对文件，再提交下一条 Run。四次模型请求逐次验证消息历史及工具定义的序列化字节，覆盖推理、工具调用及文件回执。CI 按 `benchmark-smoke` 上传四份报告，门禁检查行为和报告字段，延迟与吞吐仅记录。CI PostgreSQL 未开启提交时间记录，对应时延保留 `null`。

无法运行 Docker 时，可同时传入 `--pg-bin /path/to/postgres-17/bin --minio /path/to/minio --mc /path/to/mc`。此模式在新的临时目录启动本机 PostgreSQL 17 和 MinIO。报告记录所用拓扑，跨版本对比时应使用相同拓扑与配置。

```sh
node benchmark/main.mjs --suite load --output .tmp/benchmark/closed
node benchmark/main.mjs --suite load --arrival-rate 25 --output .tmp/benchmark/arrival
node benchmark/main.mjs --suite load --steps 1 --count 4 --faults 429,503,drop,ok --output .tmp/benchmark/faults
```

- `--suite load` 默认纯对话。`--scenario chat|fifo|tool|sandbox|sandbox-artifact|long|long-context|mixed` 选择场景。FIFO 使用一批同 Thread 的提交，`--count` 默认 3。`sandbox-artifact` 逐条验证发布文件的名称和字节，另记内容验证延迟。
- `long` 在一个 Run 内执行 12 轮 `todo_write`，每轮模型额外等待 25 秒，断言全部工具回执及 SSE 续连。传入 `--long-turn-wait-ms <ms>`（如 30000 或 120000）时改为 2 轮 `todo_write` 加 1 轮最终回复且每轮首分片前静默等待该时长，用于固定长任务并发矩阵。`long-context` 携带约 24 KiB 固定长上下文并执行 2 轮工具调用。`mixed` 使用至少 11 槽的定时闭环，前六槽为同一终端用户、每对共享一个 Thread，随后一个槽执行长任务，其余槽按纯对话、纯对话、工具、沙箱交付循环分配。混合预热期间长任务槽空闲。
- `--worker-slots` 设置单 Worker 并发槽位（默认 20，受当前产品配置上限约束）。`--observe-mode sse|poll` 默认 `sse`；`poll` 关闭 SSE 订阅改用 Run 快照轮询并在终态后分页读取事件，用于无订阅对照。`--sse-disconnect-limit` 调整非 renew 断连重试次数（默认 3），`--diagnose-exits` 输出子进程退出与异常分类。
- 闭环档默认 `--steps 1,2,5,10,20,40`，每槽预建一个 Thread，同槽完成上一条后才发起下一条。各档默认预热 `--warmup-seconds 60`、测量 `--measure-seconds 180`，随后排空。`--count` 以条数结束测量，默认跳过预热。改变测量时长时，同一 Thread 的历史会随提交数增长。
- `--workers` 默认为 1。每 Worker 20 槽并共用本轮数据库、模型及沙箱。池取连接分布汇总各 Worker，等待者峰值按单池采集。
- 用 `--runs-per-thread 40` 每 40 次提交轮换 Thread，限制容量测量中的上下文增长。共享同一 Thread 的槽共同计数并复用轮换结果。浸泡使用单个定时档，例如 `--arrival-rate 10 --measure-seconds 3600 --drain-seconds 300 --runs-per-thread 40`。`--drain-seconds` 在测量及撤压窗口每 15 秒记录各 Node 进程 RSS、heap 和基准数据库连接状态。撤压观测从待测 Run 排空和观测数据关联完成后开始。
- `--arrival-rate` 的单位为请求/秒。驱动按单调时钟计算计划到达时刻，并行槽数上限由 `--lanes` 设置（默认 80）。迟发样本保留原定时刻和客户端等待时间。`--timeout-ms` 从实际发送 POST 起计，默认 120,000 ms。
- 模拟模型使用 OpenAI Chat Completions SSE。`--first-token-ms` 默认 100，`--chunk-interval-ms` 默认 50，`--chunks` 默认 8。每段正文包含固定的 5 个 Unicode 字符，默认在 500 ms 发送结束帧。工具调用占一段，下一次模型请求按同样节奏输出正文。
- `--faults` 按模拟服务收到的请求顺序消耗 `ok`、`429`、`503` 和 `drop`，序列结束后正常回复。`--drop-after-chunks` 决定发送几段后断开连接，默认 1。客户端通过公共 API 记录实际 Run 结果。该命令可用于观察故障，恢复质量由独立用例断言。

### 真实模型评测

```sh
node benchmark/main.mjs --suite real --concurrency 1 --output .tmp/benchmark/real
```

将独立测试供应商的 `SMOKE_OPENAI_COMPAT_BASE_URL`、`SMOKE_OPENAI_COMPAT_API_KEY` 和 `SMOKE_OPENAI_COMPAT_MODEL` 导出到环境。也可使用 `SMOKE_OPENAI_BASE_URL`、`SMOKE_OPENAI_API_KEY` 和 `SMOKE_OPENAI_MODEL`。两组都设置时使用前一组。端点须支持 HTTPS Chat Completions SSE、工具调用和 `stream_options.include_usage`。可选 `BENCHMARK_MODEL_PRICING` 指定每百万 Token 的单价，字段见 [Benchmark 环境示例](.env.example)。启动器仅读取进程环境，缺少必填变量时在创建资源前退出。回环转发器使用本轮生成的凭据校验 Worker，只处理当前已登记的合成用例，供应商连接禁止重定向。

12 个版本固定的合成用例覆盖回复、`todo_write` 参数、沙箱文件发布、多轮回忆。每个用例先在一个新 Thread 跑冷组，紧接着在另一个新 Thread 跑热组。两组输入逐字相同，每组 14 条 Run。`--concurrency` 接受 1 或 2，表示同时执行的用例数。冷组表示本轮首次发送，供应商此前可能已有缓存。

评测 v2 比对冷、热 Thread 的首次模型请求。之后在每个 Thread 内逐次比对相邻调用，将后一次请求的 `messages` 截取到前一次的长度，按转发器使用的 JSON 序列化比较内容和字段顺序。新 Run 必须追加消息，Run 内的重试可以重发相同历史。system/developer 消息和工具定义须在整个套件内保持一致。冷、热 Thread 独立生成回复、推理与工具调用标识，第 2 轮各自沿用本 Thread 的历史。评分使用固定规则和交付件原始字节校验。真实模型调用使用隔离 Runtime 的默认 Agent，文件通过确定性沙箱替身和实际对象存储发布。

每条 Run 汇总转发器观测到的全部模型调用，包括多轮工具调用和重试。`totalInput` 使用供应商的 `prompt_tokens`。`input` 为总输入扣除缓存读取、缓存写入，`output` 为生成 Token。缓存读取来自 `prompt_tokens_details.cached_tokens` 或 `prompt_cache_hit_tokens`，兼容协议未报告 `prompt_tokens_details.cache_write_tokens` 时按零处理。KV 命中率为 `Σ cacheRead / Σ totalInput`，报告的冷 / 热组比较只取各用例第一条 Run 的首次模型调用。费用按 `Σ(计费类别 Token × 该类每百万 Token 单价) / 1,000,000` 计算。缺失 Token、缺失适用单价或总输入为零时，相应汇总或比率为 `null`。报告注明有效样本数。模型报文、供应商地址和凭据仅在运行期间使用，文件只保存指标、断言和摘要。

### 无人值守恢复

```sh
node benchmark/main.mjs --suite recovery --output .tmp/benchmark/recovery
```

套件使用模拟模型和单槽 Worker，依次测 Worker 强杀、Worker 优雅重启、API 重启、PostgreSQL 停服三秒、已暂停沙箱丢失、模型先后返回 429 / 503、模型 SSE 断流。故障只作用于本轮创建的服务。进程和模型故障在模型收到已持久化文件发布回执后注入。PostgreSQL 停服期间维持模型检查点，恢复后启动器自动拉起因断连退出的进程并放行模型。报告记录退出后重启的服务。沙箱故障先创建并暂停会话，再在下一条 Run 的首次工具调用前丢弃会话，驱动核对新会话创建成功。

驱动先接收同 Thread 队首与后继的回执，等后继已进入模型调用才打开两个 Run 的 SSE。终态后核对队列顺序、事件去重、最终回复、唯一文件及其内容，同时用该 Run 的租户作用域读取持久 Attempt。429 / 503 场景另提交独立租户任务并验证退避时获得唯一 Worker 槽位，跨租户读取队首返回 404。故障、依赖恢复、下次模型进展、后继启动及断言结果随报告保存。`--timeout-ms` 限制每项故障的整个观测窗口，断言失败时退出码为 1。

## 输出契约 v1

分段观测默认随本地 Benchmark 启用。Worker 复用现有阶段和模型埋点，通过本轮子进程 IPC 发送计时、分类和关联键。PostgreSQL 观察连接使用本轮独立实例已有的初始化角色执行只读查询，应用继续使用各自的最小权限角色。原始模型报文与 OTLP 正文采集保持关闭，结果文件使用 Thread 和 Run 标识摘要，正文和关联键只在运行中处理。恢复套件的客户端 SSE 计时包含故障期和驱动等待后继进入模型调用的时间。

- `databaseTimingsMs` 以数据库中的入队、激活、Outbox 首次创建和 Attempt 首次领取计算分段。最近的重投就绪时刻仍早于首次领取时，另报首次就绪至重投就绪、重投就绪至领取。`dispatchAttempts` 统计 Outbox 领取次数，`claimFailures` 记录领取事务的固定错误类别。后续 Attempt 间隔从上一次结束算起，可能包含退避或失联恢复。事件交付通过 SSE 的 Attempt 与序号找回 `pg_xact_commit_timestamp`，以数据库提交至客户端收到帧计时。缺值记为 `null`，保留有符号的跨进程差值及采样窗口内的时钟差上界。
- `modelCalls` 逐次记录 Provider 流开始至结束，以及流解析器收到首个非空正文的偏移。`stages` 记录启动、持久化、Sandbox 准备与工具等阶段。Sandbox 从准备到 Workspace 就绪按冷创建、暂停恢复或运行中交接归类；同一 Run 内相同阶段先求和再算分位数，嵌套阶段可能重叠。
- `systemTimingsMs` 从每条 Run 的客户端首字或终态耗时扣除窗口内模型区间的并集。首字对应的模型调用只扣至上游首正文，前序模型调用仍计入。终态另报扣除工具执行、Sandbox 创建和连接区间的内部耗时。缺少必要的 Attempt 观测或终态时保留空样本。
- `summary.json` 的 `capacity` 按 100 ms 记录 Thread、就绪与延迟 Dispatch、执行中 Run、已过期未释放租约、最小租约余量、活跃 Thread 和 SSE，并汇总测量至排空的队深、最老排队时长及 Worker 槽位峰值。PG 池取连接耗时含新连接建立；池满时无空闲连接的样本另报，并按静态查询类别汇总 `postgresQueries` 次数与分位数。`heartbeats` 分解预定延迟、durable lane 排队、续租提交与总耗时；`sseAuth` 汇总 SSE 授权耗时；`reliability` 汇总重复 Attempt、过期租约峰值、最小租约余量与 SSE 游标连续性；`resourceSummary` 汇总 Worker/API 峰值与降压后 RSS、CPU、事件循环延迟、原生 PostgreSQL 进程树 CPU 及锁等待峰值。`saturation` 分列公共 API 429、Provider 解析后的 429 与配额错误、模拟上游实际发出的 429 以及沙箱错误事件。一次 Run 可发生多次错误。

四份文件共用 `schemaVersion: 1`。时间戳为 UTC ISO 8601，区间用毫秒，CPU 用微秒。缺失值为 `null`，结果只保存合成场景、关联摘要、状态和计量数据。

### `manifest.json`

| 字段 | 含义 |
| --- | --- |
| `benchmarkVersion`, `scenarioVersion`, `seed`, `suite` | 脚本版本、场景版本、确定性种子、套件 |
| `revision.sha`, `revision.dirty` | 源码 Git SHA 与执行时工作树是否有改动 |
| `environment` | `cpu`, `logicalCpus`, `availableCpus`, `memoryBytes`, `os`, `osRelease`, `arch`, `node`, `pg`, `minio`, `images`, `topology`, `containerLimits` |
| `configuration` | `freshDatabase`, `migrationVersion`, `processes`, `worker`, `databasePools`, `historyTitleGeneration`, `memory`, `compaction`, `telemetrySampleRate`, `model`, `sandbox`。模型配置含协议、ID、定时与故障序列，沙箱配置含供应商替身、模板、区域和配额 |
| `measurement` | `startedAt`, `endedAt`, `interrupted`, `driverAndMocksCpuMicros`。驱动和两个模拟服务共用一个 Node 进程，CPU 为该进程在整次测量期间的 `user` 与 `system` 用量 |
| `steps[]` | `id`, `scenario`, `mode`, `lanes`, `arrivalRate`, `warmupMs`, `durationMs`, `count`, `timeoutMs`。时限档或条数档由 `count` 是否为空决定 |

### `runs.ndjson`

一行对应一次向 `/v1/threads/{threadId}/runs` 提交的请求。预热与测量均保留，报告聚合取 `phase: "measure"`。

| 字段 | 含义 |
| --- | --- |
| `step`, `phase`, `scenario`, `index` | 档位、`warmup` 或 `measure`、场景及其从 0 开始的提交序号 |
| `actor`, `thread`, `run` | 合成终端用户别名、Thread 和 Run ID 的 SHA-256。没有回执时 `run` 为空 |
| `startedAt`, `startedOffsetMs`, `scheduledOffsetMs`, `clientQueueMs` | 发送前的 UTC 时刻、距档位阶段开始的单调间隔、开放式计划时刻及从计划到实际发起的间隔 |
| `httpStatus`, `accepted`, `initialRunStatus`, `runStatus`, `errorCode` | POST 状态码、是否收到有效回执、回执状态、观察到的终态、公开事件携带的错误码 |
| `result` | `succeeded`、`failed`、`cancelled`、`client_timeout`、`client_cancelled`、`http_error` 或 `unobserved`。`unobserved` 表示连接或响应异常后仍缺有效回执或终态 |
| `timingsMs` | 以下五项客户端计时，共用发送 POST 前的单调时钟起点 |
| `firstExecutionEventAt`, `terminalAt` | 首个持久化 `agent.started` 和终态快照的服务端时刻，用于 FIFO 断言 |
| `observedAttempts`, `sseReconnects`, `usage`, `toolSucceeded` | SSE 观察到的不同 Attempt 数、续连数、Run 用量、指定工具是否成功。公开 SSE 可能跳过未连接时的 Attempt。真实评测补充 `usage`，其余套件保留 `null` |
| `evaluation`, `recovery` | 对应套件追加的质量、前缀、文件摘要、用量、恢复与队列验证。`evaluation.prefixMatches` 记录冷、热组首轮首请求是否一致，后续 Run 为 `null`。`evaluation.historyPrefixStable` 和 `historyPrefixChecks` 记录同 Thread 的前缀断言和比较次数。`evaluation.deliveryMs` 测量从发送至验证 Artifact 内容的时间。`recovery.attempts` 来自租户作用域内的持久记录 |

| `timingsMs` 字段 | 终点 |
| --- | --- |
| `postReceiptMs` | POST 回执读完，或收到可分类的 HTTP 错误 |
| `firstSseFrameMs` | 首个非注释 SSE 帧，可只包含 Run 状态 |
| `firstPersistedEventMs` | 首个带持久化事件的 `run-events` 帧 |
| `firstTextDeltaMs` | 首个非空 `message.delta` 正文 |
| `terminalMs` | 第一次观察到 `succeeded`、`failed` 或 `cancelled` 的 Run 快照 |

### `summary.json` 与 `report.md`

`summary.json` 的 `steps[]` 包含 `id`, `scenario`, `mode`, `window`, `scheduledCount`, `sampleCount`, `acceptedCount`, `terminalCount`, `results`, `denominators`, `rates`, `timingsMs`, `clientQueueMs`, `assertions`。`window` 包含 `startedAt`, `durationMs`, `elapsedMs`, `warmupSamples`。`durationMs` 是测量窗口，`elapsedMs` 含排空。`denominators` 明列 `submitted` 与 `accepted`。`rates` 包含 `timeout`, `successOfAccepted`, `offeredPerSecond`, `acceptedPerSecond`, `completedPerMinute`, `arrivalDeviationPerSecond`。速率只统计窗口内的发起、受理或完成，样本和延迟包含排空时的观察。`assertions` 包含 `fifo`, `tool`, `observations`, `passed`。

每组分位数固定使用 `p50`, `p95`, `p99`, `sampleCount`, `p99Exploratory`。计算采用最近秩法，缺测值不参与排序，P99 样本少于 1,000 时标为探索性。顶层 `upstream` 和 `sandbox` 记录依赖请求、故障及生命周期计数，模拟模型还记录定时偏差。真实模型套件追加 `evaluation`，包含固定用例通过率、首次调用的加权缓存命中率和每条 Run 的用量及费用分布。恢复套件追加 `recovery`，包含每项故障的检查点、恢复耗时和最终交付断言。`capacityKnee`、`evaluationDelta` 保留为 `null`。

`report.md` 是一页摘要，按档位列出五项计时的 P50 / P95 / P99、样本数、吞吐和断言结果。用相同场景版本、拓扑与配置的 `summary.json` 对比绝对值与变化百分比，百分比的基线为零或缺测时保留空值。
