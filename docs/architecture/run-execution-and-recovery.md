# Run 执行与恢复

本文面向修改 Agent Worker、Scheduler、执行持久化端口或恢复路径的开发者，说明一次 Run 从创建、领取、执行到终态的当前不变量。Thread 级上下文与输入顺序见 [Thread 连续上下文](thread-continuity.md)，数据库边界见[持久化与数据库边界](persistence-and-database.md)。

## 状态分层

Run 是用户可见的业务意图，只有六态：

```text
queued → running → waiting → running
                 ├→ succeeded
                 ├→ failed
                 └→ cancelled
```

每次实际领取创建独立的 ExecutionAttempt：

```text
claimed → running → waiting
                  └→ finalizing → succeeded | failed | cancelled
claimed/running/finalizing → recovery_required → abandoned | failed
```

- 基础设施不可用、栅栏丢失、Sandbox 结果未知和事件协议拒绝只影响 Attempt，不能把业务 Run 伪造为 `failed`。
- `recovery_required` 不是第七个 Run 状态。公开 `RunDto.status` 仍逐字投影六态，另以可选 `executionStatus: "recovery_required"` 覆盖信号表达“当前没有 Agent 在继续执行”；Web 据此停止计时、动画和短轮询，用户可以通过取消显式结束该 Run。
- 终态不可逆。修正通过新 Run、新 Attempt、新 Revision 或新 Artifact 表达，不改写已提交事实。

用户端改绑后的新输入不能 steer 旧 Agent。已挂起的旧用户端 Run 不再接受客户端结果或授予恢复副作用许可；新输入受理时结束旧 waiting Run，或结束已进入 `recovery_required` 的旧 Run 以释放串行队列。作废时在同一事务清除续行输入并撤销待领取的 Run 投递；旧 Attempt、工具审计和幂等记录保持原样，不能作为新 Run 的执行授权。已经开始的旧快照仍可在原有栅栏内正常收口，但遇到已被取代的新等待时直接结束 Run，不进入可恢复状态。API Key 的独立 Run 不受改绑影响。

## 创建与投递

- API 在一个 Tenant 事务内按 Membership → Thread → Workspace 锁序重验状态，原子写入 queued Run、不可变执行输入、Dispatch Outbox、[RunAgentSnapshot](agent-definition.md)、`RunSkillSnapshot` 与 API 幂等记录。Thread 创建同样原子写入 Thread、初始 Workspace 与幂等记录，不允许由 API 顺序组合多个 Repository。
- 请求哈希绑定 Thread 与输入；同一幂等键只接受相同请求，不同请求稳定冲突。COMMIT 响应未知时只按原 scope、幂等键与请求哈希读回，禁止再次写入。
- 输入上限为 1,048,576 UTF-8 字节，API 与 PostgreSQL 各自执行。
- Worker 领取时验证固定 Agent 快照，在停止检查、续租及外部副作用许可边界验证 Revision 撤销事实。撤销不是用户取消；Run 在安全停止后失败，不继续发起模型或工具调用。Agent 的长期记忆策略随同 Revision 固定；`platform_default` 在执行时服从该 Run 的平台记忆配置，显式关闭不检索也不摄取。
- Thread 一旦包含客户端工具调用，其持久化敏感历史标记单调保持为真；这类 Thread 不进入长期记忆采集。入队时必须明确读取到 `false` 才可登记任务，缺行、权限不足或读取失败均跳过；消费者认领时再次将已排队任务结算为失败，避免标记后仍将历史发送给记忆 Provider。该规则只限制采集，不改变记忆检索协议。
- Worker 通过 Tenant assignment 发现有待处理工作的 Tenant，用短事务 `FOR UPDATE SKIP LOCKED` 领取 Outbox，并以 generation、claim token 与数据库租约作为确认栅栏。迟到确认是 no-op；Worker 仍负责 Attempt 级幂等。
- 全局 Tenant 发现由独立 Worker Coordinator 数据库身份授权，只能读取 assignment 并更新 claim 栅栏列，不能读取业务表。团队解散会主动终止调度事实，避免撤权后的重试热循环。

并发上限、维护租约和停机顺序见[架构总览](overview.md#run-调度并发边界)。

## 双栅栏与持久化通道

所有持久副作用都经过 `ExecutionPersistencePort.mutate`。每个命令携带：

- tenant、thread、run、rootRun、workspace、baseRevision 的完整复合 scope；
- Run claim token、单调 epoch 和到期时间；
- Workspace writer 的 rootRunId、单调 epoch 和到期时间；
- Attempt 预期版本、操作幂等键和事件 sequence 高水位。

命令以 canonical JSON 计算摘要（排除续租会变化的到期时间）。同一幂等键只接受同一摘要；首次提交、重复提交和响应未知后的读回都返回同一份不可变 receipt，不同摘要稳定返回 `IDEMPOTENCY_CONFLICT`。Receipt 逐项证明 Attempt 版本恰好加一、事件推进量、Outbox、Projection 与 Workspace head 的前后状态；Worker 只有在 receipt 与本地命令完全一致时才推进内存状态。

每个 Attempt 只有一条进程内 `DurableOperationLane`。事件写入、普通 mutation 与读回、外部副作用许可签发与消费、停止检查和续租都按进入顺序串行执行；命令与预期版本必须在进入通道后从最新上下文构造。停止时先停止生产者，再排空通道。

Rollout 的 append、checkpoint 与 PTC journal 写入持有双栅栏的共享行锁，阻止接管与写事务交错。共享行锁不会延长租期：取得流锁后，写事务仍以 PostgreSQL 时钟重验 Run claim 与 Workspace writer 租约；任一已到期即返回 `not_authorized`，不提交任何 Rollout 事实。这是写事务的授权判定点，不要求租约一直有效到 COMMIT。

## 外部工具快照与撤销

Worker 通过独立的 Worker Coordinator 连接读取 RunAgentSnapshot 中精确 `toolVersionId` 对应的外部工具版本与密文；共享 Runtime 角色无密文视图或底表读取权限。视图将调用方提交的 claim token、claim epoch 和 Workspace lease epoch 与数据库中当前 Attempt、未过期且未释放的 claim、Workspace writer 和队列执行权事实匹配，不将 Tenant/Run 会话设置当作执行授权。凭据只在 Worker 内解密并交给 Tool Router 的 Transport，不进入 Prompt、Schema、事件或模型可见回执。

MCP 与 HTTP 的一次性许可绑定精确版本；DNS 与目标预检在最终消费之前完成，消费事务再次验证 Run 快照引用与撤销事实，并通过版本行锁与撤销提交建立顺序。先提交的撤销阻止发包；已经消费的调用不能撤回。turn 安全点仍检查撤销。已证实撤销以 `EXTERNAL_TOOL_REVOKED` 停止 Run；快照缺失或不匹配以 `EXTERNAL_TOOL_SNAPSHOT_INVALID` 失败关闭；连接等读取故障进入持久化恢复，不构成撤销证据。

子 Agent 的外部工具授权默认为空，显式授权记录精确版本 ID 并随子 Agent 持久化；恢复或 Worker 重启保持同一集合。跨 Run 复用时取授权版本与新 Run 快照的交集，不得按工具名替换成新版本。

## 重试与未知结果

| 情况 | 行为 |
| --- | --- |
| SQLSTATE `40001` / `40P01` | 以完全相同的签名命令重放整个事务，最多再试三次（5、15、45 毫秒退避） |
| 端口返回 `unavailable` | 同一命令按 25、100、500 毫秒退避，最多共四次；耗尽后进入 `recovery_required` |
| `response_unknown` | 不自动重试写入；在完整 ExecutionScope 下最多四次幂等读回，`not_found` 与 `unavailable` 都不证明未提交 |
| 约束冲突、协议错误、领域拒绝 | 确定性结果，不参与重试 |

Tool Observation 写入结果未知时，用同一个冻结命令和幂等键带退避重放，禁止在重试中改写正文或身份。

Tool 结果只持久化由 Runtime 按工具名与成败固定编码的受控回执。未截断时，回执以 schemaVersion 3 完整内联在 Rollout 或 PTC journal 中，不引用 Blob，恢复时直接从 body 重建并校验。只有观察被截断时，才先提交 stable/trace Blob 保存完整回执，再写 schemaVersion 2 的结果。这样常见路径只需一次 Rollout 事务，不必为几十字节的确定性回执走完整的 Blob 提交协议。

## 外部副作用许可

模型请求、Sandbox 操作和 Artifact 发布等外部副作用必须先持久化意图，再签发并消费一次性许可，随后立即触达外部系统：

- 工具调用先持久化 `tool_call` 意图，确认后才领取并消费许可；许可返回后不插入额外异步持久化窗口。
- `model_start` 要求已提交 `model_execution_started` checkpoint，数据库保证每个 Attempt 最多签发一次。
- 许可绑定身份、期限、调用与参数摘要、双栅栏和 Run 状态；Attempt 版本只允许前进，不允许倒退。
- 许可消费最多执行两次事务（第二次前不额外等待）；正式非外部工具许可使用 SERIALIZABLE，序列化冲突与死锁也受同一两次事务上限约束，不再叠加通用事务重试。两次 10 秒事务截止使数据库等待上限约 20 秒（不含调度误差）。COMMIT 未知后的确认也占用第二次事务机会，只有重读所有不可变字段并读到 `consumed_at` 才视为已消费；读回为空时保守返回不可用，不再尝试第三次。
- 一旦到达 `model_execution_started`，恢复路径不得自动重跑可能含工具副作用的模型轮次。

## Playground 与正式业务副作用隔离

`runs.origin` 是数据库持久化且由领取快照投影的可信来源事实；执行层只用它路由能力，持久化事务仍须在写入边界复核。公开 API 认证上下文只在服务端将新 Run 来源设为 `api`，并与 Run 和 Dispatch Outbox 在同一 PostgreSQL 事务写入；请求体不能声明或覆盖来源。`playground` Run 可以写入自身轨迹、Rollout、临时 Workspace 与独立 Mock 结果，但不得通过下述受控入口改变跨 Run 正式业务状态或触达真实外部服务。禁止边界失败关闭，不得因 UI、工具 Schema 或调用者参数宣称来源。

Worker 的 Rollout 执行事务使用 Tenant 作用域，不把 Thread 创建者设为 `app.user_id`，否则用户侧 RLS 会隐藏 Playground Thread。Rollout 仍在数据库内核对 Thread 创建者与有效 Membership，写入和恢复仍校验执行栅栏；普通用户读取接口的可见性不变。

隔离覆盖定时任务创建/更新/暂停/恢复/删除，长期记忆摄取入队及待消费任务认领，Artifact 发布与普通 Resource 搜索/下载/资源目录，业务 Webhook Outbox 的入队/领取/发送许可，以及 Skill、Thread/Workspace 和其他用户级资源写入。Run/Thread 私有 Todo、消息、轨迹与临时 Sandbox 操作仍归属 Playground 自身；已登记的外部工具与客户端工具必须按 Mock 边界处理，不能以“只读”标签跳过来源检查。正式 Run 的 Webhook 订阅保持启用；遗留或错误写入的 Playground Outbox 仅结算该条投递。

Mock 仅用于 Playground 外部工具与客户端工具，配置随 Run 快照持久化；命中时不消费许可、不解析真实目标或触达 Transport。Mock 模式只出现在受控回执与轨迹中，不进入 system prompt、developer prompt 或工具 Schema。普通、评测和 API Run 永不读取 Mock。

Playground 不对 Sandbox 禁网：`exec_command`、Skill 脚本等 Sandbox 命令与正常 Run 一样可以访问网络，可能产生真实外部副作用，不在 Mock 覆盖范围内。这一边界保持与正常 Run 的命令行为一致；需要隔离时，由管理员在 Revision 中不启用命令工具，或使用无出网的 Sandbox 配置。

## 等待与恢复

客户端工具不在宿主机或 Sandbox 中执行。根 Pi Session 在完整工具 turn 的安全点退出，不发起下一次模型请求；同轮最多暂存 8 个调用，每个参数对象的紧凑 JSON 最多 16 KiB。只有通过双栅栏的 waiting 收口事务才能发布调用：请求、截止时间、Rollout checkpoint、SSE 事件、Webhook Outbox 与 Run/Attempt 状态一起提交。提交前崩溃没有可执行的外部请求；提交后重启只读持久事实，不能再次发布。Playground 使用已固定的 Mock，未配置即返回受控失败，不创建待处理调用。

回传、超时和取消以同一 Run 行锁串行化。Run 一旦取消，所有尚未完成的调用立即失效，以父 Run 状态作为唯一取消事实。数据库时钟决定是否越过截止时间；dispatch 调度在最近截止时唤醒并写 `timeout` 回执，不重放工具。最后一个回执到达后，事务把本轮有界结果写入恢复输入，重排原 dispatch 并使旧 claim token 失效；新 Attempt 以低信任回执继续模型循环，超时本身不使 Run 失败。外部副作用由订阅方按调用 ID 去重。

- waiting 安全点持久化 scope、Rollout checkpoint、Workspace head、base revision 和可选 Sandbox 身份。Sandbox 只有在 Tenant、Thread、Workspace、base revision、session generation 全部匹配且生命周期明确为 `paused` 时才复用。
- pause、connect、create、materialize 采用 intent/outbox Saga：持有有效租约时先提交意图，外部调用成功后才在同一事务线性化事件、Rollout 与决定事实。任何外部调用结果未知，或进程在意图后崩溃且没有成功证明，都持久化为 UNKNOWN 并停止自动重试。
- waiting 恢复写入由恢复 checkpoint claim 独立授权，不属于 Rollout 流锁的双租约写入边界。claim 到期禁止继续发起外部副作用；但同一 claim 身份仍匹配、Attempt generation 仍有效且所需外部效果已有完整证明时，`resolve` 可在 claim 到期后收口。租约到期不会抹去已完成效果证明；缺少证明或 claim/Attempt 身份失效仍拒绝收口。
- 恢复输入只来自 PostgreSQL 与 stable Blob；Pi Session 内存与 Sandbox 内状态不是事实源。
- 普通 Worker 永远不能重领 running Run。普通 claim 明确返回 `recovery_required` 后，Worker 只调用窄恢复入口把过期 Attempt 固化为 `recovery_required`；若该 Attempt 持有 Thread Sandbox 租约，同一事务写入唯一的 terminate effect、把 Session 隔离为 `unknown` 并释放租约，远端关闭交给 Scheduler。
- 队列停留时间不是 Attempt 租约。已入队且可投递、但尚无 Attempt 的 Run 仍由 Dispatch Outbox 重试；不会仅因排队太久被自动判为失败。Attempt 已经进入 `recovery_required` 时，普通 Worker 不再执行它，即使 Run 仍显示原有的 `running` 状态。

## 取消与失败

- 生产 Worker 为每个活跃 Run 建立有界数据库取消轮询，观察到 `runs.status=cancelled` 后中止当前 Session。数据库探测失败不伪造取消。
- API 先提交 cancelled；持久化层仅凭仍未释放的原 claim 与 Workspace 租约，为原 Worker 开放 `final/cancelled` 窄门，用于标记 Attempt、释放栅栏和推进已武装的 Sandbox cleanup，禁止继续写模型事件、Rollout 或 Workspace。
- Worker 因持久化不可用或停机进入恢复时，在同一终止事务中把普通 Sandbox cleanup 推进为 `started/close` 并释放栅栏，供 Scheduler 领取。
- Cleanup 的 `pending` 只表示已武装的业务事实。消费者在 Tenant RLS 作用域内领取；活动 Run claim、Workspace 租约与活动 Attempt 同时存在时绝不派发。远端调用前先写入调用开始时间，此后崩溃或响应不确定只能收敛为 `unknown`，不自动重复。
- Scheduler 的 Cleanup、Thread Sandbox 生命周期和会话标题生成各有独立轮询实例。每轮用只读目录角色从 `scheduler_retention_tenants` 枚举 Tenant ID，按目录顺序逐租户用 Runtime RLS 最多领取一项；个人和团队租户共用同一规则。租户级错误不阻止本轮处理其他租户；目录读取失败留到下一轮重试。同一实例不重叠运行多轮，关停先停止新领取，再等在途操作完成持久化写回后关闭连接池。
- 标题轮询每轮在领取前读取一次全局模型配置；读取失败跳过本轮、不消耗尝试次数。`teams` 关闭或团队已解散时不领取团队标题任务，沙箱清理与生命周期仍照常运行。
- 首要业务失败码进入 Sandbox 清理后，清理 UNKNOWN/FAILED 只写入补偿事实，不覆盖首要失败码。
- Worker OpenTelemetry 是失败隔离的旁路：不等待导出才推进事件、签发许可或提交 Run。队列满、超时及其他导出拒绝均可丢弃；不因遥测发送结果创建恢复记录或重放副作用。Worker 排空在途执行后才有界刷新。

## 工具失败与用户回复

- 工具错误是模型可观察的执行结果，不由 Runtime 替模型终止；同一 Session 的能力清单保持稳定。Sandbox 数据面持续故障由熔断器限制，不让模型无界触碰不可用后端。
- durable Observation、许可、栅栏和幂等边界失败时不得为了“回复”继续不安全的模型轮次。
- Worker、Provider 或持久层真正终止运行时，通过 `runtime.notice` 保证用户收到回复；兜底内容不包含原始异常、命令参数、路径、Provider 正文或凭据。失败 Run 不伪装成成功，Workspace 与交付物仍以持久事实为准。

## 修改检查清单

- 新的持久副作用必须进入 `mutate` 或已有 intent/outbox 协议，携带完整 scope 与双栅栏。
- 新的外部调用必须定义 UNKNOWN 语义和对账入口，不能用普通重试猜测远端结果。
- 新的重试必须证明重放的是同一冻结命令，并给出耗尽后的 `recovery_required` 行为。
- 修改 Attempt 状态机或恢复入口时，同步验证 `tests/integration/postgres-run-worker.integration.test.ts` 等真实 PostgreSQL 黑盒。


## 外部工具结果未知

外部工具请求写出后发生超时、断连或进程中断时，结果属于 UNKNOWN，根 Attempt 以 `EXTERNAL_TOOL_RESULT_UNKNOWN` 持久化为 `recovery_required`，普通 Worker 再投递不得重放。根、子 Session 共用这一边界：先关闭后续副作用入口，再持久化待对账事实；子 Agent 不将它降级为普通 `SUBAGENT_FAILED`，父 Agent 也不能继续成功收口。撤销阻止新调用，但不能覆盖既有待对账事实。只有独立显式对账入口核对持久化的工具版本、canonical 参数摘要与原幂等键完全一致后，才可授权声明幂等工具复用同一幂等键重试；Transport 自身不得重放。外部工具版本与凭据读取受 Run 快照及当前执行栅栏限定。

外部工具 Transport 将失败明确分为两类可安全结束的结果：`not_sent` 表示可证明请求未写出（例如目标预检、DNS、缺少方法绑定或 TLS 握手完成前的失败）；`responded_failure` 表示收到可归一化的失败响应。两类都写入失败回执，不进入 UNKNOWN 恢复。HTTP 3xx（拒绝跟随）与 4xx（包括 408、429）属于 `responded_failure`；HTTP 5xx、写出后超时或取消、断连、2xx 正文中途中断、超限以及无法解释的 2xx 正文仍属于 UNKNOWN 并转入恢复。合法空成功响应（204、205 或声明长度为 0 的 2xx）按成功结算。MCP 协议错误响应和工具错误映射为 `responded_failure`。Transport 不重试；未明确分类的异常一律按 UNKNOWN 处理，且每次调用只结算一次。

整次外部调用共享一个从 DNS 预检开始计算的绝对截止时间；预检耗尽预算时按 `not_sent` 结束，Transport 不得在截止时间后继续等待或排空不使用的响应正文。HTTP Transport 每次调用新建连接并直接拨号到本次预检校验通过的 IP，不使用共享连接池，证书与 SNI 按原主机名校验。
