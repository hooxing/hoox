# Agent 定义、版本与 Run 快照

本文面向修改 Agent 配置、Thread 绑定、Run 创建或 Worker 恢复的开发者，说明版本选择的生效时机与失败边界。[后台控制面与运行配置](admin-control-plane.md#run-快照)拥有平台运行配置快照；本文拥有 Run 的 Agent 版本绑定。

## 所有权与生效时机

- AgentDefinition 归平台所有。Tenant 只能使用管理员发布且向它开放的 Agent。Thread 创建后不能换绑 AgentDefinition；Thread 不绑定具体 Revision。既有 Thread 默认绑定内置 Agent。
- 工作台通过 `GET /v1/agents` 获取当前 Tenant 可用的已发布展示信息；仅返回名称、简介、头像、欢迎语和建议问题，不返回 Harness、Operator 指令或草稿。新建 Thread 可选择其中一个 Agent，未指定时绑定 `agent_default`；只有多个可用 Agent 时才显示选择控件。Thread 列表与对话头部以 Thread 的 `agentDefinitionId` 对应当前可用 Agent 名称。
- 新建 Thread 选择的 Agent 若 RLS 不可见（不存在、跨 Tenant、不在可用范围或已停用），统一返回 `404 NOT_FOUND`，不区分原因。若定义仍可见但没有可用的已发布 Revision，则返回 `409 AGENT_REVISION_UNAVAILABLE`。已有 Thread 发起 Run 时由 A3 按相同 409 错误码失败关闭。
- Revision 发布后正文不可改写。发布新 Revision 改变后续 Run 的选择，不修改既有 Run 的内容；停用 Definition 只阻止后续 Run。
- Revision 可带最多 2000 字符的后台版本说明，在创建草稿或编辑为新草稿时填写。发布后的 Revision 正文和说明均不可更改；控制面数据库角色没有说明字段的更新权限。说明是管理元数据，不属于 Revision 执行内容、摘要或 `RunAgentSnapshot`，不会进入模型 Prompt。后台历史显示说明摘要与相邻前一版本的配置分区变化；详情显示完整说明。旧 Revision 的说明为空。
- 受理 Run 时在同一事务内写入 `RunAgentSnapshot`、`RunSkillSnapshot` 和其他受理事实。快照保存 Thread 绑定、Revision ID、内容摘要及完整内容（包括外部工具精确版本 ID，不含外部工具凭据）。Worker 的读取授权与错误分类见[外部工具快照读取](#外部工具快照读取)。可转成 follow-up 的 steer 候选在输入受理时一起固定两个快照，实际转入队列时不重新解析。
- 当前 Revision 不可见、不是已发布状态或内容无法验证时，持久化返回 `agent_revision_unavailable`。自带的精确 Skill 版本缺失、撤销或校验不通过时，持久化抛出 `AGENT_REVISION_UNAVAILABLE`。两种情况均不创建 Run，也不留下部分写入；已经受理的相同幂等键仍可读回原结果。

## Harness 与 Operator 指令

Revision 的可选 `harnessPrompt` 完整替换平台默认 Harness 正文；不会在自定义正文前后拼接默认条款。字段省略时随平台默认，后台 Agent 列表响应提供 `data.defaultHarnessPrompt` 供编辑器预览与恢复默认。Harness 变化归入版本历史的 `instructions` 分区，逐字段比较显示 `harnessPrompt`；从自定义恢复默认也是一次变化。正文校验与固定前缀见 [Prompt 信任分层](prompt-and-model-io.md#信任分层)。

Harness 只影响模型行为，不是权限边界。工具可用范围仍由 Revision 工具配置、平台限制和 Tool Router 决定；Tenant 授权和副作用许可独立执行。低信任上下文与请求级事实保持独立通道，不插入 Harness 或其他固定前缀。

语言要求写在指令中，不再使用独立字段。读取历史 Revision 或 Run 快照时先验证原始持久化内容及摘要，再忽略已废弃的 `replyLanguage`；不会重写旧行或摘要，旧摘要也不等于投影后正文的摘要。新建 Revision、导入和导出使用不含该字段的现行配置契约。

## 配置文件导入与导出

`@hoox/cli` 通过既有后台控制面执行 `validate --remote`、`push`、`pull`，不新增发布入口或绕过领域授权。非浏览器认证复用独立 audience 的后台 JWT 后备，不将公开 API Key 升格为管理凭据。离线 `validate` 与后台导入使用 protocol 的同一结构校验器；远程 dry-run 和实际导入继续拥有引用与当前权限的最终判定权。CLI 的显式本地配置、令牌和输出文件读写集中在 Tool Router 的 `cli-files` 子入口，不注册为模型工具，不读写 Agent Workspace。可执行发布物内联这些边界与解析器，不依赖私有 workspace 包；命令输出、退出码和重试范围见 [CLI 参考](../reference/cli.md)。

后台以 `schemaVersion: 1` 的 YAML 交换 Definition 元数据和单个 Revision 的可发布配置。格式字段与接口见 [Agent 配置文件参考](../reference/agent-configuration.md)。导出只读取配置正文和引用，不读取凭据密文或明文；导入和 dry-run 都使用管理权限，并重新校验已保存的模型凭据引用、外部工具版本与 Tenant 范围。新增 Definition 或追加 Revision 均只创建草稿，不会发布；导入和导出分别写入独立审计动作。追加到现有 Definition 时，配置文件 ID 与可用范围必须匹配目标，并提供预期 generation。

## 评测集与发布门槛

发布门槛属于 AgentDefinition，不属于 Revision 或 YAML 配置文件。规则绑定独立评测集，以基点设最低通过率，可阻断或仅告警。有效账号、具备 `run_content.read` 的平台管理员才能整体替换规则；替换按 Agent `generation` 校验，递增版本并追加前后配置审计。`operator` 可读取规则、预检和发布，不能改规则。既往发布请求的临时门槛不自动转为规则；原有 Agent 初始无规则。界面和调用格式见[评测管理 API](../reference/admin-evaluations.md#agent-发布门槛)。

发布按顺序锁 Agent 行和规则引用的套件行（按 ID 排序），以锁后同一查询快照评价所有规则。只选同 Agent、目标 Revision 和当前套件版本下最新完整、非空、未取消的已完成批次；按结算时间和批次 ID 倒序确定最新。作业快照和结果须逐条对应：同批次、套件、用例、执行 Tenant、实际 Run 与来源，作业终态须与结果相符，并且总数等于批次固定的快照规模。缺项、错绑或没有真实 Run 的批次不作为门槛证据。批次入队后控制面不能改目标、版本或快照规模；通过数与阈值按整数基点比较，不读评审理由或用例正文。查询之后才提交的终态只影响下次评估，不延长发布锁等待。套件归档与规则绑定在同一套件锁上互斥。

任一阻断规则未满足时，发布、可用范围、generation 和成功幂等记录均不变。只告警时照常发布；判定随发布写入结构化审计，成功幂等重放返回原告警而非重新评估。预检不签发发布许可，规则或内容更新不追溯撤销已发布 Revision。评测数据和来源边界见[Agent 评测](agent-evaluation.md)。

启用规则前排空旧控制面、切换到支持作业绑定的版本并与新版后台页面同版发布。数据库不接受受规则保护的 Agent 缺少新版证据标记的发布审计；旧发布事务即使临时写了 Revision 和可用范围，也会整体回滚。有规则或新版发布审计时不能撤掉该数据库围栏；恢复须保留相同校验或向前修复。

## 执行与失败边界

- 每个 Attempt 领取时校验同一份快照。Worker 重启、恢复和子 Agent 都不反查当前 Revision。快照缺失或摘要不匹配时以 `AGENT_SNAPSHOT_INVALID` 停止，不用默认 Agent 修补历史 Run。升级前已受理但未结束的 Run 没有这一快照，部署前应先排空。
- 紧急撤销是独立的持久事实。Worker 在领取、续租和停止检查读取撤销；许可签发、消费也拒绝该 Revision。已经发出的调用不能撤回。持有执行栅栏的 Worker 在后续安全点持久化 `AGENT_REVISION_REVOKED`，不等待清理结果，也不换绑其他 Revision；无法证明执行权时仍使用既有恢复协议。撤销不能覆盖既有外部调用待对账事实，见[UNKNOWN 与恢复](tool-calling-modes.md#unknown-与恢复)。
- `platform_default` 模型和工具仍由平台配置控制。显式固定模型使用 `providerKey + providerRevision + modelId` 精确引用；解析必须命中对应已保存 Revision 和模型条目，否则失败关闭，绝不退回 active 或平台默认模型。显式内置工具清单只保留平台允许且实际存在的工具；子 Agent 还受父 Agent 的委派边界约束；外部工具默认不下放，显式授权持久化精确 `toolVersionId`，恢复与 Worker 重启不变。跨 Run 复用时仅保留新 Run 快照仍包含的同一版本，不按工具名换绑。Operator 指令来自快照，Revision 摘要只进入 Prompt 审计和恢复身份，不进入模型可见前缀。
- Agent 自带 Skill 的精确版本引用随 Agent 快照固定，并按 Revision 的 `includeTenantSkills` 合并为该 Run 的可调用目录；冲突裁决与失败语义见 [Skill Runtime](skill-runtime.md#run-快照)。长期记忆支持显式开关或跟随平台设置；默认 Agent 的新 Revision 跟随平台，兼容改造前的平台记忆行为。Sandbox 的 `kill` 不允许暂停或交接，但 `pause` 不扩大平台的保留权限。
- `sandboxTemplateId` 当前没有执行装配；快照出现非默认模板引用时以 `AGENT_CONFIGURATION_UNSUPPORTED` 失败关闭，不静默使用默认模板。
- 外部工具白名单由后台选择视图提供，Agent Revision 写入和发布时重新校验引用仍指向已发布且未撤销的匹配类型版本，并拒绝模型工具名重复。Worker 按 Run 快照授权读取精确版本与凭据，在 Worker 内解密后装配 Session；执行经过 Tool Router，不在运行时重新发现工具或换绑版本。
- Worker 只在当前 Tenant/Run 的 Agent 快照作用域内读取额外的模型配置版本；端口不写运行快照，不读取其他未发布配置。模型条目必须已启用，且凭据必须能用 Worker 的平台密钥解密。引用缺失、不匹配或凭据不可用时，Worker 在创建模型 Session 前以 `PROVIDER` 失败，不使用 active 或部署模型。

## 客户端工具配置

客户端工具按 Run 的不可变 Revision 声明注册，仅根 Session 的 native 模式可见。后台保存和发布都拒绝 PTC 与客户端工具共存、重复或与平台保留名冲突的名称，以及不受支持的 JSON Schema（对象必须声明 `additionalProperties: false`）。描述和规范化参数 Schema 进入稳定的能力清单；调用 ID、实参、截止时间和回执不进入 system prompt 或工具 Schema。当前 Revision 声明客户端工具，或 Thread 的持久敏感历史标记为真时，该 Attempt 不捕获原始模型报文、内部轨迹镜像或 OTel 正文；Thread 分支复制历史时传播此标记。等待时限可设为 1000–86400000 毫秒，默认 300000 毫秒。[等待与恢复](run-execution-and-recovery.md#等待与恢复)说明正式 Run 与 Playground 的执行差异。

## 外部工具快照读取

外部工具版本与凭据只能按 `RunAgentSnapshot` 中的精确版本 ID 读取。共享 Runtime 角色既没有外部工具底表权限，也不能直接读取凭据密文视图；Worker 必须通过专用 WorkerCoordinator 连接访问受限视图。凭据只在 Worker 内解密并供 Transport 使用，不进入 Agent 快照、模型上下文或日志。

视图把调用方提供的执行栅栏与数据库中的当前事实交叉核验：同一 Tenant/Run/Attempt 的 claim token、claim epoch 和 workspace lease epoch 必须匹配，claim 未释放且未过期，workspace lease 尚有效，执行栅栏必须存在且匹配同一 epoch。参与队列的 Run 还必须匹配有效队列 claim 与 Thread head writer。调用方可写的 Tenant、Run 或会话设置本身不构成授权；换绑这些值不能绕过执行权校验。读取边界使用视图，不引入数据库 routine。

每次调用前及 turn 安全点均失败关闭，但错误不能混为撤销：

- `REVOKED`：已证实精确版本被撤销，使用 `EXTERNAL_TOOL_REVOKED` 失败终态；不能覆盖已有的 UNKNOWN 待对账状态。
- `INVALID`：快照引用缺失、不匹配或无法验证，使用 `EXTERNAL_TOOL_SNAPSHOT_INVALID` 失败终态，不重新发现或按名称换绑版本。
- `UNAVAILABLE`：数据库读取不可用，使用 `EXTERNAL_TOOL_SNAPSHOT_UNAVAILABLE` 进入持久化恢复路径，不写入永久撤销终态。

最终发包前的撤销复核与 UNKNOWN 传播由[外部工具装配边界](tool-calling-modes.md#外部工具装配边界)约束。
