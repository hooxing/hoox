# 架构地图

从跨模块改动的角度查找依赖、写入者与派生读模型。各应用和共享包的职责、维护边界及新增代码落点以[仓库导览](repository-map.md)为准；这里不维护第二份包目录。

## 运行入口与契约

| 边界 | 装配与调用方向 | 可依赖的契约 |
| --- | --- | --- |
| 用户端与集成 | `web`、SDK 调 `api`，不直接访问数据库；`cli` 另提供命令入口 | [公开 HTTP API](../reference/public-api.md)、[SDK](../reference/sdk-typescript.md)与[嵌入组件](../reference/chat-embed.md)、`@hoox/protocol`；业务类型通过 `@hoox/protocol-mapper` 转换，不从 DTO 派生领域状态 |
| 后台与 Skill 管理 | `admin-web` 调 `admin-control-api`；统一进程装配 `skill-admin-api` 路由但不合并数据库角色 | `@hoox/protocol` 的后台 DTO、[控制面](admin-control-plane.md)、[Skill 管理发布](skill-runtime.md#管理发布)。后台内部接口不等同于公开 SDK |
| 执行与协调 | `agent-worker` 领取与执行，`scheduler` 调度/补偿/回收，二者均使用持久端口 | `@hoox/run-contracts` 的执行端口；[持久化职责子入口](persistence-and-database.md#包入口)；`process-runtime` 统一健康、停机生命周期及重复头/幂等键/JSON 类型守卫；各服务注入本服务错误映射，授权头特判与 API 严格 JSON 守卫由显式选项控制 |
| 模型、工具与文件 | `pi-adapter` 通过 `tool-router` 注册工具，工具再使用 Sandbox、Workspace 或交付物端口 | `@hoox/tool-router`、`@hoox/workspace`、`@hoox/sandbox`；工具不得绕过已授权能力直接触达宿主工作目录 |
| UI 嵌入与诊断 | `web` 使用 `chat-ui` 的展示能力；嵌入方可用 `sdk` 与 `chat-ui`；`trajectory-web` 仅供开发诊断 | `chat-ui` 的 `./markdown`、`./assistant-message`、`./styles.css`；`ui-theme` 的品牌与主题入口；[轨迹诊断边界](run-events-and-presentation.md#诊断数据) |

精确导出由各包 `package.json` 的 `exports` 定义；可部署进程与只用于合并装配的路由模块见[仓库导览](repository-map.md#可部署应用)。

## 依赖图与循环

箭头表示源码或 Workspace 运行依赖，而非 HTTP 请求或 PostgreSQL 写入方向；图折叠叶子包，只显示跨层交接。

```mermaid
graph TD
  AdminAPI[admin-control-api] --> SkillAPI[skill-admin-api]
  Web[web / admin-web] --> UI[chat-ui / ui-theme]
  UI --> SDK[sdk / Markdown vendor]
  UI --> Protocol[protocol]
  AdminAPI --> Protocol
  API[api] --> Mapper[protocol-mapper]
  Mapper --> Protocol
  Mapper --> Domain[domain]
  API --> Persistence[persistence]
  API --> Artifact[artifact]
  AdminAPI --> Persistence
  Scheduler[scheduler] --> Persistence
  Worker[agent-worker] --> Persistence
  Worker --> Pi[pi-adapter]
  Pi --> Tool[tool-router]
  Tool --> Sandbox[sandbox]
  Tool --> Artifact
  Artifact --> Persistence
  Persistence --> Contracts[run-contracts]
  Tool --> Contracts
  Sandbox --> Contracts
  Contracts --> Core[context-policy / skill / workspace]
  Core --> Domain
  Sandbox --> CubeSDK[CubeSandbox SDK vendor]
```

全量包边应读取 `runtime-ts/{apps,packages,vendor}/*/package.json`，不靠镜像表维护。应用/共享包依赖限制见[依赖规则](repository-map.md#依赖规则)。`pi-adapter` 另外声明 `sandbox` 为真实 smoke 的开发依赖，不是生产运行边。

以 `main@4fd405a7` 做初始扫描：清单运行依赖无环；对 548 个受版本管理的应用/共享包 TS/JS 模块扫描静态 import/export 和字符串字面量 `import()`，排除测试入口、smoke 及生成声明，保留模块可达的夹具；解析相对路径和 Workspace 导出、排除仅类型边时，未发现运行时强连通分量。加入类型边后有以下 10 组。这里列强连通组而不是枚举每一条环路；未覆盖按运行时值拼接的动态模块路径、根目录脚本、vendored 源码或外部依赖内部。

| 所在目录 | 类型参与的强连通组（组内为 `src/` 相对路径，省略扩展名） |
| --- | --- |
| `apps/admin-control-api` | `process-entry`、`production-assembly` |
| `apps/agent-worker` | `run-worker`、`telemetry/configuration`、`telemetry/otlp`、`telemetry/runtime` |
| `apps/api` | `dependencies`、`embedded-identity-auth`、`local-account-auth`、`service`；另有 `development-assembly`、`process-entry`、`production-assembly` |
| `apps/web` | `api`、`user-app-client`（前端分片） |
| `packages/admin-control` | `agent-definition`、`external-tools`、`index` |
| `packages/domain` | `errors`、`ids` |
| `packages/run-contracts` | `external-tool`、`ports` |
| `packages/sandbox` | `e2b-gateway`、`e2b-handle-sdk` |
| `packages/trajectory` | `index`、`outline` |

这些组没有构成扫描范围内的运行时环。只在类型所有权不清或 barrel 扩大耦合时处理，不为清零而搬接口。

## 状态所有权

| 状态／数据 | 权威写入与落点 | 非权威读模型、执行态或缓存 |
| --- | --- | --- |
| 身份、账号、会话、团队成员与空间 | 身份桥接和业务 Repository 经对应数据库角色写 PostgreSQL；登录供应商只证明身份，租户授权由 Hoox 执行 | 浏览器 Cookie、会话快照、UI 当前选择；见[身份与会话](identity-and-session.md)及[团队空间](team-collaboration.md) |
| Agent 定义与 Revision、控制配置及 Secret | 后台修改领域版本和加密凭据，经 `persistence` 写 PostgreSQL；Run 绑定当次快照 | 配置表单草稿及 Worker 按 Run 读取的不可变快照；见[控制面](admin-control-plane.md)和 [Agent 定义](agent-definition.md) |
| Thread 输入、Run、Attempt、恢复点、工具结果 | API 受理命令，Worker/Scheduler 依各自栅栏推进；PostgreSQL 保存 Run/Attempt、事件、Outbox、上下文记录及恢复索引 | Worker 内模型上下文和待写事件；用户端 SSE、轮询与对话投影；见 [Run 恢复](run-execution-and-recovery.md)、[Thread 连续性](thread-continuity.md)、[运行事件](run-events-and-presentation.md) |
| Workspace、Resource、Artifact | 领域 Repository 各自拥有清单、逻辑引用、发布关系和下载授权；PostgreSQL 落元数据，S3 兼容对象存储落正文 | Sandbox `/workspace` 是工作副本；对象 URL、预览及 UI 列表是派生读面；见[文件所有权](workspace-and-files.md#三类文件事实) |
| Sandbox Session 与清理 | Provider 拥有远端实例事实；Hoox 通过持久租约和代次记录会话身份、绑定及恢复状态，Scheduler 对账 | Worker 当前 handle 或 Provider 返回的状态不能单独覆盖持久绑定；见 [Sandbox Provider](sandbox-providers.md)、[Thread 连续性](thread-continuity.md#sandbox-与-workspace) |
| Skill、评测、诊断与指标 | Skill 和评测各自经 Repository 管逻辑身份、版本和引用；对象落对象存储。轨迹正文落 Blob，索引和聚合指标落 PostgreSQL | 页面投影、开发镜像与 OTel 不能替代运行事实；见 [Skill](skill-runtime.md)、[评测](agent-evaluation.md)和[诊断](run-events-and-presentation.md#诊断数据) |
| 配置与页面临时状态 | 进程环境由进程 schema 解析；可管理运行配置由控制面版本化。前端拥有选择、展开、草稿等非业务持久状态 | Compose、环境样例是部署契约的实例；后台 QueryClient 缓存和工作台本地 React 状态均不决定服务端事实 |

## 技术方案分布

| 问题 | 已存在的方案 | 统一边界 |
| --- | --- | --- |
| UI 外观与组件 | React；管理端有 Ant Design，工作台有项目内组件和样式；共享 `ui-theme`、`chat-ui` | 品牌与公共主题保留一个所有者；不因组件不同而把工作台和后台强行改成同一套 UI |
| 数据契约 | TypeBox 协议、领域类型、PostgreSQL schema、由公开 OpenAPI 生成的 SDK 类型 | 四者分别代表 wire、业务不变量、耐久格式与生成产物；不能把 DTO、表和领域对象直接互换 |
| 客户端同步 | 工作台 React 状态与 SSE/轮询；后台 TanStack Query 和部分局部状态；SDK 有独立流传输及重试 | 传输语法可复用，认证、取消和续读语义不随方案统一而变；SSE 与对账轮询不是平行事实源 |
| 持久任务与数据访问 | PostgreSQL 事务/Outbox、对象存储 Blob、缓存/本地诊断镜像；Scheduler 各领域消费者 | 原子性由 Repository 和栅栏维持；禁止把 Blob 或缓存当关系事实源 |
| 外部执行 | Pi 接模型，工具支持直接/程序化调用；Sandbox 有 Cube、E2B、腾讯云 AGS | 工具授权及持久观察统一；Provider 各自的能力与故障语义保留 |
| 构建与验证 | pnpm Workspace；TS、Vite；Vitest 单元/契约与服务集成、Playwright 浏览器测试、Compose Quickstart | 单元与真实外部服务验证职责不同；入口和覆盖范围见[命令参考](../reference/commands.md) |

治理证据见[熵审计](ENTROPY.md)；候选优先级及标注「前端分片」的条目见[任务池](TASKS.md)。
