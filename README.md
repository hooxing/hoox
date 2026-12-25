# Hoox

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="runtime-ts/public/brand/hoox-reversed-horizontal.png" />
    <source media="(prefers-color-scheme: light)" srcset="runtime-ts/public/brand/hoox-primary-horizontal.png" />
    <img src="runtime-ts/public/brand/hoox-primary-horizontal.png" alt="Hoox" width="280" />
  </picture>
</p>

<h3 align="center">开源、可自托管的云端 Agent 平台 — 在后台建好 Agent，直接交给你的客户</h3>

<p align="center">
  标准 <strong>Apache-2.0</strong>（可商用、可白标） · TypeScript 全栈 · 隔离云端沙箱 · 白标工作台 &amp; API / SDK / 嵌入组件
</p>

<p align="center">
  <a href="https://github.com/hooxing/hoox/actions/workflows/ci.yml"><img src="https://github.com/hooxing/hoox/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/hooxing/hoox/releases"><img src="https://img.shields.io/github/v/release/hooxing/hoox?label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-24.18.0-339933?logo=node.js&logoColor=white" alt="Node.js" /></a>
  <a href="package.json"><img src="https://img.shields.io/badge/pnpm-10.15.1-F69220?logo=pnpm&logoColor=white" alt="pnpm" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> ·
  <a href="https://hooxing.cv/">官网</a> ·
  <a href="https://app.hooxing.cv/">Demo 工作台</a>（邮箱注册）·
  <a href="https://admin.hooxing.cv/">Demo 后台</a>（需后台权限）· API 根地址 <code>https://hooxing.cv/api</code> ·
  <a href="docs/README.md">文档中心</a> ·
  <a href="https://github.com/hooxing/hoox/discussions">讨论区</a>
</p>

Hoox 面向**要把 AI Agent 交付给团队或外部客户的公司开发者**。你在管理后台编写指令、接入远程 MCP 工具、上架 Skill、用评测集对比版本并发布；终端用户通过**自带白标工作台**、**可嵌入聊天组件**或**你的业务后端（公开 API v1 / TypeScript SDK）**使用——所有文件读写与代码执行都在服务端隔离沙箱完成，不触碰用户本地电脑。

> [!NOTE]
> **成熟度说明**：当前版本 `v0.1.8`（`0.x` 开发期）。核心状态机、PostgreSQL RLS 多租户与 CI 门禁已覆盖大量边界，但尚未完成真实生产环境的外部身份、容量压测与灾备验收，公共 API 与数据库 Schema 仍可能调整；在线 Demo 不代表生产就绪承诺。详见[项目状态与后续方向](docs/project-status.md)、[部署与生产就绪说明](docs/operations/production-readiness.md)与[变更记录](CHANGELOG.md)。

## 一条命令自托管

需要 Docker Compose v2。在一台 amd64 或 arm64 机器上构建并启动全部服务，密钥和数据库迁移自动完成：

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
docker compose -f deploy/selfhost/docker-compose.yml up -d --build --wait
deploy/selfhost/hoox.sh setup-token
```

打开 `http://localhost:8080/admin/`，用安装令牌创建管理员，配置模型与沙箱，然后在 `http://localhost:8080/app` 对话。升级、备份与对外访问见[单机自托管](docs/operations/self-hosting.md)。

## 你能直接拿到什么

| 阶段 | 已实现能力 | 参考文档 |
| --- | --- | --- |
| **构建与版本** | 后台编辑指令 / Harness Prompt、绑定模型与 Skill、不可变 Revision 快照（发布更新不影响在途任务）、撤销与恢复、YAML 导入导出与 `hoox` CLI 管理 | [Agent 配置](docs/reference/agent-configuration.md) · [`hoox` CLI](docs/reference/cli.md) |
| **工具与沙箱** | 远程 MCP（Streamable HTTP）发布与版本固定；HTTP 工具运行时 HMAC 签名；任意 OpenAI 兼容模型；E2B / CubeSandbox / 腾讯云 AGS 可插拔沙箱；原生调用 + 实验性 QuickJS WASM 程序化编排（PTC） | [架构概览](docs/architecture/overview.md#工具调用模式与-sandbox) · [配置参考](docs/reference/configuration.md#后台沙箱配置) |
| **验证与观测** | 在 Agent 详情的「验证」试跑草稿（可模拟工具）或运行评测。共享评测集支持规则和工具参数断言、真实对话导入（含受保护附件副本）、模型评分和多版本对比。可查看指标、成本、反馈与轨迹，按需导出 OpenTelemetry 数据（OTLP/HTTP） | [OTel 配置](docs/reference/configuration.md#worker-opentelemetry-配置) · [项目状态](docs/project-status.md) |
| **交付：工作台** | 单 Agent 绑定与启停、**白标品牌定制**（产品名/Logo/主色/页脚）、后台五项功能开关（个性化/云盘/定时任务/技能中心/团队）、个人↔团队分支协作与邀请链接/邮件、Better Auth + 自定义 OIDC | [品牌设置](docs/reference/branding.md) · [架构概览](docs/architecture/overview.md#协作与-skill-边界) |
| **交付：嵌入产品** | 公开 API v1（`Hoox-End-User` 终端用户映射、SSE 续连、客户端工具）、无依赖 TypeScript SDK、React/原生聊天组件 `@hoox/chat-ui`、签名 Webhook（`@hoox/sdk/verify`） | [公开 API](docs/reference/public-api.md) · [TS SDK](docs/reference/sdk-typescript.md) · [嵌入组件](docs/reference/chat-embed.md) · [Webhook](docs/reference/webhooks.md) |
| **可靠性与隔离** | Run / ExecutionAttempt 分层与租约恢复、幂等键与提交未知语义（`TRANSACTION_OUTCOME_UNKNOWN`）、Workspace / Resource / Artifact 三类文件分离、PostgreSQL `FORCE RLS` 多租户、统一 `tool-router` 边界 | [架构概览](docs/architecture/overview.md#run-执行与恢复) |

## 与常见方案的定位差异

| 维度 | **Hoox** | Dify / FastGPT | Coze Studio | Mastra |
| --- | --- | --- | --- | --- |
| **许可证** | **标准 Apache-2.0**（无多租户/去品牌附加限制） | 修改版 Apache-2.0（多租户/去品牌受限） | 标准 Apache-2.0 | Apache-2.0 + 企业版双许可 |
| **核心形态** | 云端沙箱 Agent + 控制面 + 双端交付 | 可视化 Workflow + RAG 平台 | 可视化 Bot / Workflow 平台 | TypeScript Agent 开发框架 |
| **技术栈** | TypeScript（Node.js 24）+ PostgreSQL 17 + S3 | Python/Next.js 或 TS/Mongo/PG | Go + React 微服务 | TypeScript |
| **云端文件沙箱** | 原生（E2B / CubeSandbox / 腾讯云 AGS） | 轻量代码节点 | 插件 / 沙箱 | 需自行集成 |
| **当前阶段** | `0.1.8`（无拖拽画布、无内置 RAG、未生产验收） | 成熟，社区生态大 | 生态完善 | 活跃 |

> 只需要**拖拽编排 Workflow 或开箱 RAG 知识库**时，Dify / FastGPT 目前更成熟；如果你需要**标准 Apache-2.0 可白标交付、隔离云端沙箱产出文件、强多租户 RLS 与可恢复执行链路**，Hoox 面向的正是这个场景。

## 本地开发：3 步快速启动

**前置条件**：Git、Node.js `24.18.0`、Corepack / pnpm `10.15.1` 和 Docker Compose v2。首次构建与镜像拉取通常需 **10–30 分钟**，已有缓存约 5–15 分钟。体验对话还需模型 API Key 和一个 Sandbox 配置（[E2B](https://e2b.dev/)、CubeSandbox 或腾讯云 AGS）。

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
corepack pnpm install --frozen-lockfile
corepack pnpm quickstart
```

1. 打开 `http://127.0.0.1:4174/admin/`，创建本地管理员（回环访问无需安装令牌），按引导配置模型供应商、模型、API Key 和[沙箱](docs/reference/configuration.md#后台沙箱配置)。
2. 打开 `http://127.0.0.1:4173/app` 对话。新实例已内置一个发布好的默认助手。
3. 想换成自己的 Agent：在「Agent → 新建 Agent → 导入 YAML」导入 `examples/agents/general-work-assistant.yaml`（或从零新建），在「发布与交付」发布版本，点击「设为用户端 Agent」并确认。

如需清理本次启动的容器与数据卷，执行 `corepack pnpm quickstart:clean`（核对后输入 `yes` 才删除，会永久删除本次 PostgreSQL / MinIO 数据）。

<details>
<summary>常见问题与隔离说明（点击展开）</summary>

- **端口与资源隔离**：`quickstart` 首次运行会生成随机本地凭据写入权限受限的 `.env`，Compose project 名按仓库绝对路径固定，容器与卷带本次随机所有权标记，数据库与对象存储仅绑定回环地址；端口冲突或已有同名资源会直接停止，不杀进程、不接管既有服务。
- **迁移失败**：查看终端错误并确认数据库配置，按[开发数据库步骤](docs/development.md#postgresql-bootstrap-与迁移)显式选择开发模式（`RUNTIME_ENV=development`）后重试。不要修改已执行迁移或手工改 checksum。
- **任务仍在排队**：后台可在缺少模型或 Sandbox 时使用，Worker 等两项配置都可用后开始领取任务。
- 手动本地开发、环境变量初始化与完整命令见[快速上手与开发指南](docs/development.md)。

</details>

## 最小集成示例

> 注：`@hoox/sdk` 与 `@hoox/chat-ui` 当前随仓库源码构建（暂未发布至 npm）。运行示例前先执行 `corepack pnpm --filter @hoox/chat-ui... build`（会按拓扑一并构建 `@hoox/sdk`）。管理 Agent 配置参见 [hoox 命令行](docs/reference/cli.md)。

**后端调用（Node.js 20+ / `@hoox/sdk`，完整文件示例见[用自己的后端接入 Hoox](docs/reference/public-api-integration.md)）**：

```ts
import { randomUUID } from "node:crypto";
import { HooxClient } from "@hoox/sdk";

const client = new HooxClient({
  baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
  apiKey: process.env.HOOX_API_KEY, // 仅保存在服务端，严禁暴露到浏览器
  endUser: "Customer:42",
});

const thread = await client.createThread(
  { title: "供应商调研", agentDefinitionId: process.env.HOOX_AGENT_ID },
  { idempotencyKey: `thread-${randomUUID()}` },
);
const run = await client.createRun(
  thread.id,
  { input: "对比这三个方案并生成 Markdown 备忘录" },
  { idempotencyKey: `run-${randomUUID()}` },
);
```

**嵌入业务前端（`@hoox/chat-ui` 通过同源后端代理认证，完整示例见 [`examples/chat-embed/`](examples/chat-embed/README.md)）**：

```tsx
import { HooxClient } from "@hoox/sdk";
import { ChatWidget } from "@hoox/chat-ui";
import "@hoox/ui-theme/theme.css";
import "@hoox/chat-ui/styles.css";

const client = new HooxClient({ baseUrl: `${location.origin}/hoox` });

<ChatWidget
  client={client}
  agentDefinitionId="agent_REPLACE_WITH_PUBLISHED_ID"
  locale="zh-CN"
  theme={{ accentColor: "#177654", borderRadius: "12px" }}
/>;
```

## 架构速览

```mermaid
flowchart LR
    User["用户 / 嵌入组件 / API"] --> Web["Web"]
    Web --> API["API"]
    API --> PG[("PostgreSQL 17")]
    API --> S3[("S3 / MinIO / OSS")]
    PG --> Worker["Agent Worker"]
    Scheduler["Scheduler"] --> PG
    Scheduler --> Sandbox["Sandbox Provider"]
    Worker --> Model["Model Provider"]
    Worker --> Router["Tool Router"]
    Router --> Sandbox
    Router --> S3
    Worker --> PG
```

核心概念：`Tenant`（隔离与授权边界）、`Thread`（对话与工作区所有权根）、`Run / ExecutionAttempt`（用户意图与可恢复执行尝试）、`Workspace`（私有版本化工作目录）、`Resource`（可跨 Thread 复用的不可变版本）、`Artifact`（最终交付物）。完整说明与仓库目录见一页[架构概览](docs/architecture/overview.md)。

## 文档导航（按角色）

| 你的角色 | 推荐入口 |
| --- | --- |
| **首次体验 / 本地开发** | [快速上手与开发指南](docs/development.md) · [常用命令](docs/development.md#常用命令) · [文档中心](docs/README.md) |
| **集成到自己的产品** | [公开 API v1](docs/reference/public-api.md) · [TypeScript SDK](docs/reference/sdk-typescript.md) · [可嵌入聊天组件](docs/reference/chat-embed.md) · [Webhook](docs/reference/webhooks.md) · [OpenAPI JSON](docs/reference/openapi/public-v1.json) |
| **配置、CLI 与白标** | [配置参考](docs/reference/configuration.md) · [Agent YAML](docs/reference/agent-configuration.md) · [`hoox` CLI](docs/reference/cli.md) · [品牌设置](docs/reference/branding.md) |
| **自托管与评估** | [项目状态与后续方向](docs/project-status.md) · [部署与生产就绪说明](docs/operations/production-readiness.md) · [变更记录](CHANGELOG.md) |
| **源码贡献与架构** | [架构概览](docs/architecture/overview.md) · [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [支持说明](SUPPORT.md) |

## 贡献与安全

欢迎提交可复现的问题、文档改进、测试与边界清晰的功能（支持中文或英文；文档与代码注释以中文为主）。开始前请阅读[贡献指南](CONTRIBUTING.md)；安全漏洞请按[安全策略](SECURITY.md)私下报告，切勿创建公开 Issue。

production 部署须按服务分片秘密、使用最小权限 PostgreSQL 角色、隔离 `S3_PUBLIC_ENDPOINT` 专用下载 origin，并禁止对外暴露 `/internal/`；详见[部署与生产就绪说明](docs/operations/production-readiness.md)。

## 许可证

Hoox 以 [Apache License 2.0](LICENSE) 发布。第三方组件与 vendored 源码适用各自条款，详见 [NOTICE](NOTICE)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 及对应目录的 `LICENSE`、`SOURCE.md` 和 `PATCHES`。
