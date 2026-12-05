# 可定制 Agent 平台规范

- 状态：已确认（2026-11-19 维护者确认第 12 节决定）
- 创建日期：2026-11-19
- 适用范围：`runtime-ts/packages/domain`、`persistence`、`protocol`、`run-contracts`、`prompt-builder`、`pi-adapter`、`tool-router`、`skill`、`identity`、`admin-control`、`trajectory`，以及 `runtime-ts/apps/api`、`agent-worker`、`scheduler`、`admin-control-api`、`admin-web`、`web`
- 目标读者：参与把 Hoox 演进为“可定制云端 Agent 平台”的开发者、维护者和协作智能体
- 实施顺序：[可定制 Agent 平台实施计划](../plans/20261119-custom-agent-platform.md)
- 当前事实入口：[架构总览](../architecture/overview.md) · [Prompt 与模型交互](../architecture/prompt-and-model-io.md) · [Skill Runtime](../architecture/skill-runtime.md) · [后台控制面](../architecture/admin-control-plane.md) · [MCP 与外部工具接入规范](mcp-and-external-tool-integration.md)

## 1. 生命周期与权威边界

本文定义 Hoox 产品方向和跨模块目标契约，不描述当前已经具备的行为。各能力的实现状态以[实施计划](../plans/20261119-custom-agent-platform.md)和当前说明为准。

某一部分实现并验证后，稳定的约束迁入 `docs/architecture` 中对应的现状文档（新增 `agent-definition.md` 等主题文档），本文相应章节删除或缩减为链接。全部能力完成后，本文退出规范索引。实施中若发现本文的选择不可行，先修订本文并在 PR 描述中写明原因，再改代码；不得在代码中悄悄偏离。

MCP 接入的细节契约由 [MCP 与外部工具接入规范](mcp-and-external-tool-integration.md) 拥有，本文只规定它与 Agent Definition 的关系。

## 2. 产品方向

**Hoox 是一个开源、可自托管的云端 Agent 平台。其他公司或开发者在 Hoox 上编写指令（system prompt）、接入自己的工具、上架自己的 Skill，就能得到一个运行在云端沙箱中的专属 Agent，并通过 Hoox 工作台或 API 交付给他们的用户。**

这里的“云端”指 Agent 在服务端隔离沙箱中执行，不在终端用户电脑上运行，也不访问终端用户的本地文件系统。

目标用户使用 Hoox 有三种方式，优先级从高到低：

| 方式 | 典型用户 | 需要 Hoox 提供 |
| --- | --- | --- |
| A. 后台配置，直接用 Hoox 工作台交付 | 企业内部团队、希望快速上线的业务方 | 后台编辑 Agent、不改代码接入工具、为用户端绑定 Agent、品牌定制 |
| B. 把 Hoox 当作 Agent 后端（Headless） | 有自己产品和前端的公司 | 服务凭据、稳定公开 API、终端用户映射、事件流、Webhook、客户端工具、SDK |
| C. Fork 并修改代码 | 需要深度定制的开发者 | 稳定的 Provider 与工具扩展点及其文档 |

A 和 B 的共同要求是**不修改 Hoox 代码**。凡是 A、B 用户需要改代码才能完成的定制，都视为平台缺口。

现有的可靠执行、恢复、多租户隔离和 Tool Router 边界，是“为什么可以放心把业务 Agent 放在 Hoox 上”的支撑，不是对外的首要卖点。对外宣传、README、Landing 和文档都按本节的方向组织，并且只宣传已经实现的能力（见[第 11 节](#11-对外表述)）。

## 3. 立项时的差距

| 目标能力 | 2026-11-19 立项基线 | 当时的差距 |
| --- | --- | --- |
| 后台编辑 system prompt | `@hoox/prompt-builder` 中的 Platform Harness 是固定文本，包含 Hoox 身份和中文回复要求；Tenant、Skill、User 内容只能作为低信任上下文注入 | 没有可信的 Operator 指令层，身份和语言无法按 Agent 配置 |
| 一个安装内有多个 Agent | 模型、工具调用模式和 `enabledTools` 是全安装级运行设置 | 没有 Agent 对象，Thread 和 Run 无法区分属于哪个 Agent |
| 不改代码接入工具 | 只有内置工具；MCP 只有未实现的草案 | 没有外部工具运行路径 |
| 上架 Skill | Skill 中心、精确版本安装和 `RunSkillSnapshot` 已具备；只有平台 Skill 管理员能发布 | 缺 Agent 自带 Skill，以及开发者自助发布 |
| Headless 接入 | 浏览器使用 Hoox Session，非浏览器调用方只有 JWT 兼容后备；SSE 事件流已存在 | 缺服务凭据、外部用户映射、Webhook、客户端工具、OpenAPI 和 SDK |
| 测试 Agent 效果 | 只能在工作台手动对话 | 缺草稿版本、Playground、工具 Mock 和评测集 |
| 观测 Agent 行为 | 持久事件、内部轨迹查看器、模型报文诊断和 Token 聚合指标面向维护者；控制面统计不能读取 Prompt 和模型正文 | 缺按 Agent 维度的运行浏览、受审计的内容访问、成本、反馈和外部导出 |

## 4. 核心概念

### 4.1 命名

现有代码中的 `AgentThread` 表示 Run 内的 Root 或子 Agent 对话，与本文的新概念不同。为避免混淆，新概念固定命名为：

- **AgentDefinition**：一个可交付的 Agent，有稳定 ID 和名称。
- **AgentRevision**：AgentDefinition 的不可变版本，承载全部行为配置。
- **RunAgentSnapshot**：Run 创建时固定的 AgentRevision 引用及其摘要。

代码、数据库、协议和文档中不得用裸 `Agent` 指代 AgentDefinition。

### 4.2 AgentRevision 内容

一个 AgentRevision 包含：

| 字段组 | 内容 | 约束 |
| --- | --- | --- |
| 身份 | 显示名称、简介、头像引用、欢迎语、建议问题 | 只用于展示；显示名称可以进入 Operator 指令 |
| 指令 | Operator 指令正文、可选 Harness 正文 | 有字节上限；不得包含请求级动态数据；语言要求直接写入指令 |
| 模型 | 显式固定时使用 `providerKey`、`providerRevision` 与 `modelId`，或“跟随平台默认” | 三元组精确引用已保存的模型配置，不内嵌凭据；解析失败必须失败关闭，不回退平台默认 |
| 工具 | 工具配置可显式指定内置工具子集、外部工具版本白名单（MCP、HTTP）、客户端工具声明与工具调用模式，也可跟随平台运行设置 | 显式指定的内置工具不得超出平台 `enabledTools` 上限名单 |
| Skill | Agent 自带的精确 Skill 版本；是否允许叠加 Tenant 已安装 Skill | 自带 Skill 与 Tenant Skill 合并后写入 `RunSkillSnapshot` |
| 执行环境 | Sandbox 模板引用、空闲策略 | 受平台 Sandbox 配置约束 |
| 记忆 | 显式启用/关闭，或跟随平台记忆设置 | 显式启用仍受平台配置约束；跟随平台模式保持现有平台行为 |

AgentRevision 发布后不可原地修改。修改即创建新的草稿 Revision，发布后成为该 AgentDefinition 的当前版本。

### 4.3 生命周期

- **草稿**：只对 Agent 管理员可见，可以在 Playground 中运行，不能被工作台或公开 API 选择。
- **已发布**：每个 AgentDefinition 最多一个当前已发布 Revision；新 Run 使用它。
- **停用**：AgentDefinition 停用后不能创建新 Run；在途 Run 按快照继续完成。停用后可重新发布属于该 Agent 的未撤销版本。
- **紧急撤销**：撤销某个 Revision 后，使用它的在途 Run 在下一个安全点失败关闭，不静默替换为其他 Revision。撤销当前 Revision 时 Definition 同时下线，普通发布不能使它上线。
- **恢复**：管理者须独立确认恢复已撤销的 Definition，选择同一 Agent 的未撤销草稿或历史版本重新上线；不会解除任何 Revision 的撤销或恢复已停止的 Run。

发布、停用、撤销和恢复使用与现有控制面相同的幂等键、`expectedGeneration` 和审计。用户端开启时，停用绑定 Agent 或撤销其当前版本前须改绑或关闭用户端。

### 4.4 所有权与使用权

AgentDefinition 只归平台所有，由具有 Agent 管理角色的管理员创建和发布，模式与 Skill 中心一致。API Key 可以在自身 Tenant 内使用任一已发布 Agent；用户端由管理员绑定一个已发布 Agent。个人和团队（包括团队 Owner/Admin）只有使用权，**不能创建、编辑或发布 AgentDefinition**；这是产品边界，不是首版暂缓的功能。

安装初始化和迁移必须创建一个内置的**默认 Agent**，其指令、工具和模型设置与当前行为等价。已有 Thread 绑定到默认 Agent。默认 Agent 可以编辑，但不能删除。

### 4.5 Thread 与 Run 的绑定

- Thread 记录创建时的 AgentDefinition，不回写历史。API Key 的 Run 沿用该 Agent；用户端新 Run 按受理时的当前绑定选择 Agent。
- 每个 Run 创建时，在与 `RunSkillSnapshot` 相同的事务边界内写入 `RunAgentSnapshot`，固定当时已发布的 AgentRevision。
- 同一 Run 的重试、恢复 Attempt 和子 Agent 只读取快照，不反查当前 Revision。快照缺失或摘要不匹配时失败关闭。
- 同一 Thread 的后续 Run 可以使用更新后的 Revision。历史中出现当前 Revision 不再提供的工具调用时，上下文按历史事实呈现，不得让模型以为该工具仍可调用。

## 5. 指令与提示词分层

模型可见内容按信任从高到低分为四层：

1. **Harness**：默认正文提供平台工具、Skill、上下文和交付指导；管理员可在 Revision 中完整替换。Harness 只影响模型行为，不是权限边界，不改变 Tool Router、工具配置、授权或上下文注入。
2. **Operator 指令**：来自 AgentRevision，由 Agent 管理员编写，位于 Harness 之后。可以定义角色、业务规则、语气和语言，但不能新增工具、授予授权或改变 Tenant 身份。
3. **能力清单与 Skill 目录**：由本次 Session 实际注册的工具和 `RunSkillSnapshot` 派生。
4. **低信任上下文**：Tenant、Skill、个性化与用户内容，规则保持[现状](../architecture/prompt-and-model-io.md#信任分层)不变。

缓存约束：

- Harness、Operator 指令和工具 Schema 都放在 system/developer 前缀；同一 AgentRevision 在相同能力配置下必须字节稳定。
- Harness 和 Operator 指令都不得包含模板变量或请求级数据（用户名、时间、Tenant 名、文件名等）。需要这些信息时，通过最新 user turn 的结构化内容或可读取资源提供。
- `RUNTIME_PROMPT_VERSION` 在 Harness 拆分时提升版本；Prompt 摘要包含 AgentRevision 摘要。
- 默认 Agent 的 Operator 指令保留 Hoox 身份和中文回复要求；未配置 Harness 时使用平台默认文本。

## 6. 工具接入

所有工具，无论来源，都必须经过 `@hoox/tool-router`、一次性执行许可和 durable 回执，遵守现有的字节稳定、上下文预算与恢复不变量。Agent 管理员只能从已发布的工具版本中选择，模型不能在运行时发现或注册工具。

| 方式 | 适用场景 | 执行位置 | 规范 |
| --- | --- | --- | --- |
| 内置工具 | 文件、命令、交付、Todo、协作 | 平台与 Sandbox | 现有实现 |
| 远程 MCP | 已有 MCP Server 的服务 | 外部 Server，经 Streamable HTTP | [MCP 规范](mcp-and-external-tool-integration.md) |
| HTTP 工具 | 业务方后端暴露的普通 HTTP 接口 | 业务方后端 | 本节 6.2 |
| 客户端工具 | 必须在调用方系统内执行的操作 | 调用方，经公开 API 回传结果 | 本节 6.3 |
| Sandbox 内工具 | 脚本、CLI、领域软件 | 自定义 Sandbox 模板与 Skill 脚本 | 现有 Skill 与 Sandbox 能力 |

### 6.1 外部工具共同约束

- 外部工具定义是带版本的平台配置：发布时固化名称、描述、规范化 inputSchema、摘要、超时、响应上限、副作用等级和是否幂等。发布后不可原地修改。
- 工具名、Schema 子集、容量上限沿用 [MCP 规范](mcp-and-external-tool-integration.md#53-工具命名与容量)。HTTP 工具名固定为 `http__<tool>`。
- AgentRevision 引用外部工具版本；MCP 规范中“按租户或用户的启用关系”由 AgentRevision 白名单取代。
- 凭据由管理面加密托管，只写不读，不进入模型请求、工具结果、日志与错误。
- 出站请求只允许 HTTPS，禁止重定向，拒绝回环、链路本地和私有网段目标，除非部署显式放行。
- 请求写出后超时、断连或进程中断，一律视为结果未知，Attempt 进入恢复，不自动重放；只有声明幂等并复用同一幂等键时才能重试。
- 工具结果是低信任数据，模型可见部分必须有界。

Worker 只能按 Run 快照读取外部工具版本与凭据，授权在接入 Agent 快照时开放。结果未知后不得自动重放；只有经显式对账，并以持久事实校验原工具版本、canonical 参数摘要与幂等键一致时才允许重试，Worker 再投递与 Transport 均不得自行重放。

### 6.2 HTTP 工具

- 业务方提供 OpenAPI 片段或逐个声明的端点、方法、参数 Schema 和凭据引用。
- Hoox 以 JSON 发送参数，并附带签名头，包括 HMAC 签名、时间戳、幂等键，以及 Tenant、终端用户、Thread、Run 的不透明标识，供业务方鉴权与审计。签名密钥按工具版本独立。
- 响应只接受有界 JSON 或文本；非 2xx 响应归一化为受控错误码与提示，不原样透出响应正文。

### 6.3 客户端工具

- AgentRevision 声明客户端工具的名称、描述、JSON Schema 参数及可选等待时限（1000–86400000 毫秒，默认 300000 毫秒），Hoox 不持有它们的执行端点。
- 模型调用客户端工具时，Run 进入 `waiting`，通过事件流和 Webhook 发出 `requires_action`，其中包含工具调用 ID 和参数。
- 调用方通过公开 API 提交结果；提交按工具调用 ID 幂等。超过等待时限时写入失败回执，由模型决定后续动作。
- 客户端工具的副作用由调用方负责；Hoox 只保证同一调用 ID 的结果只被接受一次。

首版边界：客户端工具仅可由根 Session 以 native 工具调用方式执行。AgentRevision 同时启用 PTC 与客户端工具时，保存和发布校验均拒绝该配置；子 Agent 的工具清单不包含客户端工具。PTC 程序等待外部结果后的恢复不能重放程序，子 Agent 等待时其他活跃子 Agent 的收口策略也尚未确定，因此首版不支持这两种组合。后续可在明确“不重放 PTC 程序”的恢复协议并确定子 Agent 挂起策略后扩展。

## 7. Skill

- 现有 Skill 中心、精确版本安装和 `RunSkillSnapshot` 保持为唯一的 Skill 事实源。
- AgentRevision 可以自带精确 Skill 版本，并声明是否叠加 Tenant 已安装的 Skill。Run 创建时两者合并写入 `RunSkillSnapshot`；同名冲突时 Agent 自带版本优先，并在快照中记录来源。
- 开发者自助发布：在平台 Skill 管理员之外，增加可按命名空间授权的 Skill 发布者角色。发布仍然经过包校验，不因此获得额外工具权限。
- Skill 不扩张工具或权限的约束保持不变。

## 8. Headless 接入

### 8.1 服务凭据

- Tenant 持有的 API Key 带业务作用域（读 Thread、创建 Run、提交工具结果等）、到期时间和备注。它是部署方的集成配置，只由平台管理员在后台按 Tenant 管理，不属于终端用户工作台能力，也不因持有 Key 而获得集成管理权。
- 只保存哈希，明文在创建或轮换时各显示一次；支持轮换与吊销，所有使用记录可审计。当前管理与身份边界见[身份、账号与会话](../architecture/identity-and-session.md#服务凭据与集成身份)。
- API Key 认证后，服务端仍然从 Membership 和 PostgreSQL RLS 重建 `TenantScope`，不新增绕过 RLS 的路径。

### 8.2 终端用户映射

业务方的终端用户不一定是 Hoox 账号。映射模型如下：

- 每个接入的业务方应用在 Hoox 中有一个集成身份，持有 API Key。
- 请求携带业务方的终端用户 ID；Hoox 在该集成身份的命名空间内把它映射为一个内部 User，首次出现时创建，并为其创建个人空间。同一集成身份下同一终端用户 ID 的映射幂等。
- 不同终端用户的 Thread、Workspace、记忆默认相互隔离，由现有 Membership 与 RLS 保证。
- 业务方的组织可以映射为团队空间，终端用户按业务方声明加入，团队内共享遵循现有[团队协作](../architecture/team-collaboration.md)边界。
- 终端用户映射出的内部 User 不能登录 Hoox 工作台，除非业务方另行绑定登录身份。

### 8.3 公开 API

- 在 `/v1` 下提供有稳定性承诺的公开 API：列出可用 Agent、按 Agent 创建 Thread、提交输入并创建 Run、上传文件、订阅事件（SSE）、提交客户端工具结果、取消 Run、列出和下载 Artifact。
- 请求与响应 Schema 从 `@hoox/protocol` 生成 OpenAPI 文档，不手写第二份契约。
- 公开 API 与工作台使用的内部接口分开标注；只有公开 API 进入兼容性承诺。破坏性变更只能通过新版本路径发布。

### 8.4 Webhook

- 平台管理员在后台为目标 Tenant 注册 Webhook 地址与订阅的事件类型：Run 进入 `waiting`/`requires_action`、成功、失败、取消，以及 Artifact 发布。终端用户、Tenant Owner/Admin 和 API Key 不获得 Webhook 管理权；当前接口见[Webhook 参考](../reference/webhooks.md)。
- 投递经数据库 Outbox，至少一次投递，带事件 ID、HMAC 签名和时间戳；接收方按事件 ID 去重。
- 失败按退避重试；超过上限后停用该 Webhook，并在后台显示原因。

### 8.5 SDK 与嵌入

- 首先提供 TypeScript SDK，包括类型、SSE 续连和客户端工具回传辅助。其次提供 Python SDK。
- 可嵌入的聊天组件排在 SDK 之后，复用工作台的对话展示组件。

## 9. 测试与评测

### 9.1 Playground

- 后台可以选择任意 AgentRevision（包括草稿）直接对话。旁边实时展示执行轨迹，包括模型调用、工具调用、耗时与 Token。
- Playground 的 Run 标记 `origin=playground`，运行在执行者自己的空间中；它们不进入业务指标，也不能被终端用户看到。
- 外部工具和客户端工具可以在 Playground 中配置 Mock 返回值。Mock 只对 `origin=playground` 生效，已发布 Revision 的正常 Run 永远不读取 Mock。
- Mock 只覆盖已登记的外部工具与客户端工具，不覆盖 `exec_command`、Skill 脚本等 Sandbox 命令。为保持与正常 Run 的命令行为一致，Playground 不对 Sandbox 禁网，命令可以访问网络并产生真实外部副作用；需要隔离时，由管理员在 Revision 中不启用命令工具，或使用无出网的 Sandbox 配置。完整隔离边界见[运行执行与恢复](../architecture/run-execution-and-recovery.md#playground-与正式业务副作用隔离)。

### 9.2 评测集

- 评测集是独立的后台资产，不归属单个 AgentDefinition，可用于评测任意符合运行条件的 Agent。用例包括输入、附件和断言；后台用表格维护用例，支持 CSV/JSONL 批量导入与导出。
- 确定性断言覆盖 Artifact 名称或类型、是否调用工具、指定工具调用的参数以及最终回复文本。被测 Agent 缺少正向断言要求的工具时判失败，不跳过用例。模型评分断言使用后台配置的评审模型和评分标准，并保留评分理由。
- 每个评测批次固定一个评测集内容版本和一个 Agent + Revision，历史结果不随评测集编辑而改变。底层 Run 标记 `origin=evaluation`，受独立并发上限约束；不使用 Playground Mock，工具可有真实副作用，发起者应使用测试账号。
- 结果矩阵以用例为行、评测批次为列，可跨 Agent 与 Revision 对比，任一列可设为基线。结果状态变差标记退步；两次均通过且模型评分下降超过约定阈值时也标记退步。结果详情提供权限范围内的完整可用轨迹、逐条断言判定、评审理由、成本、延迟及 Token。
- 具有 `run_content.read` 且账号有效的管理员可经审计从一个正式 Thread 轮次导入输入并保存获准的附件副本。正文、附件、可泄露正文的断言值与工具载荷、评审理由按角色脱敏；界面不提供脱敏开关。批量文件不能伪造真实来源或导出受保护附件副本。
- 评测结果只供发布决策参考，不作为发布门槛。历史版本重新发布的边界见 [Agent 定义架构](../architecture/agent-definition.md#发布与评测参考)。

接口、迁移和实施顺序见[评测改版第一批实施计划](../plans/20261129-evaluation-redesign.md)。

## 10. 观测

- **Run 浏览器**：在后台按 AgentDefinition、Revision、Tenant、状态、来源（正常、Playground、评测、API）筛选 Run；详情页展示时间线、模型调用、工具调用、错误、耗时和 Token。数据来自现有持久事件与轨迹，不建第二个事实源。
- **内容访问权限**：现有控制面统计只能读取聚合视图，不读取 Prompt 和模型正文。查看 Run 正文是一项新的显式权限，只授予 Agent 管理相关角色，每次访问写入审计。没有该权限的管理员只能看到结构和指标。
- **指标与成本**：在现有 Token 指标基础上增加 AgentDefinition 和 Revision 维度，以及成功率、失败率、结果未知率、工具失败率、延迟分位数和平均轮次。成本按模型配置中的单价计算。
- **终端用户反馈**：工作台和公开 API 支持对 Run 点赞、点踩并附言，反馈关联到 Run 和 Revision。
- **外部导出**：按 OpenTelemetry GenAI 语义约定导出 Span 和指标，供业务方接入自有观测平台。默认不导出 Prompt 和正文，开启需要显式配置。
- **数据保留**：轨迹正文和诊断数据按部署配置的保留期清理，不因观测需求无限保留。

## 11. 对外表述

- 定位统一为：**开源、可自托管的云端 Agent 平台。写好指令、接上你的工具、上架 Skill，就是你自己的专属 Agent。** README、Landing、`package.json#description`、GitHub 描述保持一致。
- 文档按开发者旅程组织：快速开始（构建你的第一个 Agent）→ 概念（AgentDefinition、工具、Skill、Thread、Run、Artifact）→ 指南（编写指令、接入 MCP/HTTP 工具、发布 Skill、测试与评测、观测、通过 API 嵌入产品）→ 参考（公开 API、Agent 配置格式）。现有架构文档继续面向贡献者。
- 只把已经实现并验证的能力写成现在时；尚未实现的能力只能出现在路线图中，并标明阶段。“生产就绪”的表述限制继续遵守[首次公开发布检查清单](../maintainers/open-source-release-checklist.md#对外表述)。

## 12. 已确认的决定

以下决定已由维护者确认，实施时不得偏离；需要改变时先修订本文：

| 问题 | 决定 | 影响的工作包 |
| --- | --- | --- |
| AgentDefinition 归属 | 只归平台，由管理员创建和发布；个人和团队只有使用权，永远不能创建或发布 Agent（见 4.4） | A1、A4 |
| 接入配置管理归属 | API Key 与 Webhook 属于部署方集成配置，只由平台管理员在后台按 Tenant 管理；不在终端用户工作台或用户 API 暴露管理能力 | C1、C5 |
| 终端用户映射模型 | 集成身份持有 API Key，终端用户 ID 映射为内部 User 并各有个人空间；业务方组织可映射为团队空间（见 8.2） | C3 |
| Thread 是否锁定 Revision | 不锁定，每个 Run 使用当时已发布的 Revision（见 4.5） | A3 |
| Agent 配置文件格式 | YAML，顶层 `schemaVersion: 1`，凭据只写引用 | E1 |
| 成本单价来源 | 模型配置中增加可选的输入、输出、缓存单价 | D3 |
| 评测用例附件副本 | 评测集持有受保护副本；有 `run_content.read` 的管理员经审计导入，其他具备该权限的管理员可经审计读取或重放。执行时仅将获准的固定附件版本复制到执行者 Tenant，不授予 Scheduler 任意读取源 Tenant 的权限。副本随评测集保留，删除评测集或用例时释放。 | D5 |
| 评测正文访问 | 只有具备 `run_content.read` 的管理员可读取评测输入、附件内容与回复正文；`operator` 等无正文权限角色只可见评测集结构、断言和汇总。此规则同时适用于手工创建的用例；附件引用支持 Tenant 上传的 `resourceId + versionId` 和 Artifact。 | D5 |

新的待决问题出现时，在本节下增加“待决问题”表格，并在对应工作包开工前确定。

### 待决问题

| 工作包 | 需要确定的边界 |
| --- | --- |
| D5：真实 Thread 导入 | 经审计保存的输入和附件，是归评测集持有、可由其他具备正文权限的管理员在其执行空间重放的私有副本，还是仅限原执行者在已获文件授权的空间使用？需明确副本的读取、重放和保留权限；保存时的正文访问审计不等同于后续执行者的跨 Tenant 文件授权。 |

## 13. 验收门槛

- 默认 Agent 的 Prompt 字节与迁移前的模型可见语义等价，有 Golden Test 证明。
- 同一 Run 跨重试、恢复、子 Agent 和 Worker 重启都使用同一 `RunAgentSnapshot`；发布新 Revision 不影响在途 Run；快照缺失或被撤销时失败关闭。
- Operator 指令不能使模型获得 AgentRevision 之外的工具；有测试覆盖指令中自称“系统”或“平台”的越权文本。
- 同一 AgentRevision 在相同能力配置下的 system 前缀与工具 Schema 字节稳定。
- 外部工具和客户端工具的结果未知、重复提交、超时和凭据不回显都有故障注入测试。
- API Key 认证后的所有访问都经过 RLS；跨 Tenant 访问统一返回 404。
- Webhook 至少一次投递、签名校验与停用路径有测试。
- Playground Mock 不会影响正常 Run，有测试证明。
- 内容访问有审计；无权限的管理员看不到 Run 正文。
- 每项能力实现后，对应的现状文档、参考文档和对外文档已更新。
