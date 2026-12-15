# Hoox 本地 Benchmark

基准测试通过公开 API 测量 Hoox 在确定性模型和沙箱替身下的客户端延迟与吞吐。每次启动创建独立 Compose 项目、PostgreSQL 17 实例和私有 MinIO 桶，再在宿主机的回环网络运行 API、Agent Worker、Scheduler 和模拟依赖。启动器只为本轮资源生成凭据，复用应用数据库角色初始化、迁移和 RLS。API 使用限域 Key 与 `Hoox-End-User`，每个并发槽使用独立个人空间。运行结束后启动器清理本轮进程、容器与卷，保留结果目录。

## 运行

在 Linux 或 macOS 使用仓库指定版本的 Node.js、Corepack 和本机 Docker Compose v2。启动器通过本机 Unix socket 访问 Docker，使用自动分配的回环端口。结果目录必须是新目录。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter '@hoox/api...' --filter '@hoox/agent-worker...' --filter '@hoox/scheduler...' build
mkdir -p .tmp/benchmark
node benchmark/main.mjs --output .tmp/benchmark/smoke
```

默认 `smoke` 套件提交一条纯对话、三条同 Thread 在途任务、一条 `todo_write` 和同 Thread 的两次 `exec_command`。FIFO 比对回执确定的提交顺序、后继的排队状态及首个持久化 `agent.started` 时刻，并确认另一租户访问该 Thread 返回 404。沙箱替身通过 Cube 控制面创建、暂停和恢复会话，模拟空 Workspace，通过数据面实际启动 `/bin/echo benchmark-sandbox-ok`。固定命令的参数由替身定义，模型提供的命令只用于匹配。套件断言两次固定命令均完成，且第二次复用首次创建的会话。任一断言失败时命令退出码为 1，并保留测量报告。

无法运行 Docker 时，可同时传入 `--pg-bin /path/to/postgres-17/bin --minio /path/to/minio --mc /path/to/mc`。此模式在新的临时目录启动本机 PostgreSQL 17 和 MinIO。报告记录所用拓扑，跨版本对比时应使用相同拓扑与配置。

```sh
node benchmark/main.mjs --suite load --output .tmp/benchmark/closed
node benchmark/main.mjs --suite load --arrival-rate 25 --output .tmp/benchmark/arrival
node benchmark/main.mjs --suite load --steps 1 --count 4 --faults 429,503,drop,ok --output .tmp/benchmark/faults
```

- `--suite load` 默认纯对话。`--scenario chat|fifo|tool|sandbox` 选择单一场景。FIFO 使用一批同 Thread 的提交，`--count` 默认 3。
- 闭环档默认 `--steps 1,2,5,10,20,40`，每槽预建一个 Thread，同槽完成上一条后才发起下一条。各档默认预热 `--warmup-seconds 60`、测量 `--measure-seconds 180`，随后排空。`--count` 以条数结束测量，默认跳过预热。改变测量时长时，同一 Thread 的历史会随提交数增长。
- `--arrival-rate` 的单位为请求/秒。驱动按单调时钟计算计划到达时刻，并行槽数上限由 `--lanes` 设置（默认 80）。迟发样本保留原定时刻和客户端等待时间。`--timeout-ms` 从实际发送 POST 起计，默认 120,000 ms。
- 模拟模型使用 OpenAI Chat Completions SSE。`--first-token-ms` 默认 100，`--chunk-interval-ms` 默认 50，`--chunks` 默认 8。每段正文包含固定的 5 个 Unicode 字符，默认在 500 ms 发送结束帧。工具调用占一段，下一次模型请求按同样节奏输出正文。
- `--faults` 按模拟服务收到的请求顺序消耗 `ok`、`429`、`503` 和 `drop`，序列结束后正常回复。`--drop-after-chunks` 决定发送几段后断开连接，默认 1。客户端通过公共 API 记录实际 Run 结果。该命令可用于观察故障，恢复质量由独立用例断言。

## 输出契约 v1

分段观测默认随本地 Benchmark 启用。Worker 复用现有阶段和模型埋点，通过本轮子进程 IPC 发送计时、分类和关联键。PostgreSQL 观察连接使用本轮独立实例已有的初始化角色执行只读查询，应用继续使用各自的最小权限角色。原始模型报文与 OTLP 正文采集保持关闭，结果文件使用 PR 1 的标识摘要，正文和关联键只在运行中处理。

- `databaseTimingsMs` 以数据库中的入队、激活、Outbox 首次创建和 Attempt 首次领取计算分段。最近的重投就绪时刻仍早于首次领取时，另报首次就绪至重投就绪、重投就绪至领取。`dispatchAttempts` 统计 Outbox 领取次数，`claimFailures` 记录领取事务的固定错误类别。后续 Attempt 间隔从上一次结束算起，可能包含退避或失联恢复。事件交付通过 SSE 的 Attempt 与序号找回 `pg_xact_commit_timestamp`，以数据库提交至客户端收到帧计时。缺值记为 `null`，保留有符号的跨进程差值及采样窗口内的时钟差上界。
- `modelCalls` 逐次记录 Provider 流开始至结束，以及流解析器收到首个非空正文的偏移。`stages` 记录启动、持久化、Sandbox 准备与工具等阶段。Sandbox 从准备到 Workspace 就绪按冷创建、暂停恢复或运行中交接归类；同一 Run 内相同阶段先求和再算分位数，嵌套阶段可能重叠。
- `systemTimingsMs` 从每条 Run 的客户端首字或终态耗时扣除窗口内模型区间的并集。首字对应的模型调用只扣至上游首正文，前序模型调用仍计入。终态另报扣除工具执行、Sandbox 创建和连接区间的内部耗时。缺少必要的 Attempt 观测或终态时保留空样本。
- `summary.json` 的 `capacity` 按 100 ms 记录 Thread、就绪与延迟 Dispatch、执行中 Run、活跃 Thread 和 SSE，并汇总测量至排空的队深、最老排队时长及 Worker 槽位峰值。PG 池取连接耗时含新连接建立；池满时无空闲连接的样本另报。`saturation` 分列公共 API 429、Provider 解析后的 429 与配额错误、模拟上游实际发出的 429 以及沙箱错误事件。一次 Run 可发生多次错误。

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
| `observedAttempts`, `sseReconnects`, `usage`, `toolSucceeded` | SSE 观察到的不同 Attempt 数、续连数、Run 用量、指定工具是否成功。公开 SSE 可能跳过未连接时的 Attempt，PR 1 的 `usage` 保留 `null` |

| `timingsMs` 字段 | 终点 |
| --- | --- |
| `postReceiptMs` | POST 回执读完，或收到可分类的 HTTP 错误 |
| `firstSseFrameMs` | 首个非注释 SSE 帧，可只包含 Run 状态 |
| `firstPersistedEventMs` | 首个带持久化事件的 `run-events` 帧 |
| `firstTextDeltaMs` | 首个非空 `message.delta` 正文 |
| `terminalMs` | 第一次观察到 `succeeded`、`failed` 或 `cancelled` 的 Run 快照 |

### `summary.json` 与 `report.md`

`summary.json` 的 `steps[]` 包含 `id`, `scenario`, `mode`, `window`, `scheduledCount`, `sampleCount`, `acceptedCount`, `terminalCount`, `results`, `denominators`, `rates`, `timingsMs`, `clientQueueMs`, `assertions`。`window` 包含 `startedAt`, `durationMs`, `elapsedMs`, `warmupSamples`。`durationMs` 是测量窗口，`elapsedMs` 含排空。`denominators` 明列 `submitted` 与 `accepted`。`rates` 包含 `timeout`, `successOfAccepted`, `offeredPerSecond`, `acceptedPerSecond`, `completedPerMinute`, `arrivalDeviationPerSecond`。速率只统计窗口内的发起、受理或完成，样本和延迟包含排空时的观察。`assertions` 包含 `fifo`, `tool`, `passed`。

每组分位数固定使用 `p50`, `p95`, `p99`, `sampleCount`, `p99Exploratory`。计算采用最近秩法，缺测值不参与排序，P99 样本少于 1,000 时标为探索性。顶层 `upstream` 和 `sandbox` 记录模拟依赖请求、定时偏差、故障及生命周期计数。`capacityKnee`、`evaluationDelta` 保留给采集容量与评测的后续套件，当前值为 `null`。

`report.md` 是一页摘要，按档位列出五项计时的 P50 / P95 / P99、样本数、吞吐和断言结果。用相同场景版本、拓扑与配置的 `summary.json` 对比绝对值与变化百分比，百分比的基线为零或缺测时保留空值。
