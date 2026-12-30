# 项目状态与后续方向

Hoox 当前版本为 **`v0.1.10`**，处于 `0.x` 活跃开发阶段。本页说明仓库当前能够证明的能力、尚未完成的生产验收缺口与后续方向；版本变更记录见 [`CHANGELOG.md`](../CHANGELOG.md)，架构约束见[架构概览](architecture/overview.md)。

## 已实现的核心能力

- **[运行配置迁移](reference/configuration.md#运行配置迁移)**：平台管理员可加密导出当前生效的全局运行配置，预览变更后一次导入。
- **Agent 构建与版本管理**：在 Agent 详情的「配置」编辑指令与 Harness Prompt、绑定模型与 Skill。在「发布与交付」发布版本、绑定用户端或查看 API 接入指引。Revision 快照不可变，发布不影响在途 Run。可撤销版本、显式恢复 Agent。支持 YAML 导入导出及 [`hoox` CLI](reference/cli.md)。
- **工具与云端沙箱**：在「平台管理 → 工具与 Skill」支持注册、验证、发布和撤销远程 MCP（Streamable HTTP）与 HTTP 工具（`GET`/`POST`/`PUT`/`PATCH`，网页只写密钥、写入确认试用、按版本接入 Agent；支持无需鉴权、Bearer、固定请求头与 Hoox HMAC v1 签名）。支持 **E2B、CubeSandbox、腾讯云 AGS、阿里云 Agent Sandbox** 四种沙箱供应商及后台单供应商/按权重分配；支持原生工具调用与实验性 QuickJS WASM 程序化编排（PTC）。
- **验证与观测**：在 Agent 配置页右侧试跑，在「评测」页签按版本查看记录、对比和发起评测，结果不阻断发布。试跑可为外部工具和客户端工具填模拟返回，未填的 HTTP 和 MCP 工具真的调用；评测默认使用真实工具，可按题为 HTTP 和 MCP 工具指定固定返回。「评测集」支持跨 Agent 复用、多轮对话、规则和工具参数断言、真实对话导入（含受保护附件副本与审计）和评审模型打分。「运行记录」页签查看该 Agent 的运行轨迹和筛查结果。后台提供指标、成本和反馈，Worker 可通过 OTLP/HTTP 导出 OpenTelemetry 数据。
- **自带白标工作台**：支持单 Agent 绑定与启停、[白标品牌定制](reference/branding.md)（产品名、位图 Logo、主色、页脚与 `artifacts` 模块隐藏）、后台五项用户端功能开关（个性化、云盘、定时任务、技能中心、团队，默认开启可逐项关闭）；支持个人/团队双空间、对话派生团队分支、邀请链接（7 天有效）与邮件邀请；内嵌 Better Auth 登录与自定义 OIDC/OAuth 2.0 身份源，后台与用户端会话分离。
- **产品集成面**：[公开 API v1](reference/public-api.md)（API Key 作用域、`Hoox-End-User` 终端用户映射、SSE 续连、客户端工具回传、文件上传与 Artifact 交付）、无依赖 [TypeScript SDK](reference/sdk-typescript.md)（含 `@hooxing/sdk/verify` 接收方验签）、React/原生[可嵌入聊天组件 `@hooxing/chat-ui`](reference/chat-embed.md) 与签名 [Webhook](reference/webhooks.md)。
- **可靠性与隔离**：Run / ExecutionAttempt 分层、租约与 fencing、显式幂等键、提交未知语义（`TRANSACTION_OUTCOME_UNKNOWN`，不可重试）、Workspace / Resource / Artifact 三类文件分离、PostgreSQL 17 最小权限角色与 `FORCE RLS` 多租户隔离、统一 `tool-router` 边界。
- **工程门禁**：统一 `corepack pnpm check` 涵盖工具链版本、Workspace 依赖、零引用导出、OpenAPI 一致性、格式/lint、类型检查、单元测试、集成套件清单及开发/生产配置契约；CI 另执行真实 PostgreSQL 集成、对象存储兼容性与生产依赖漏洞审计。

> 注：旧版交付物发布、旧版资源库与 `Resource 提升`、Agent 发布门槛及旧草稿路由已在 `v0.1.2` 移除，详见 [`CHANGELOG.md`](../CHANGELOG.md#v012---2026-12-05)。

## 尚未完成的生产验收

仓库当前不能仅凭静态门禁或 Demo 环境宣称无条件生产就绪，主要缺口包括：

- 目标 Linux 集群中真实 PostgreSQL、S3、Sandbox、模型和网络代理的联合 readiness、关闭、故障与回滚验收。
- 目标环境中 Better Auth / 自定义 OIDC 身份系统与完整账号生命周期（恢复、撤销、组织级权限）的产品级验收。
- 完整跨 Tenant 越权矩阵、配额、限流、审计访问和运营权限模型。
- 对象存储 / CDN 的真实 CORS、`nosniff`、CSP、缓存与专用下载 origin 验收。
- 容量基线、错误率/故障阈值、监控告警、备份恢复与多副本 Scheduler/Worker 滚动发布演练。
- v0.1.8 起公开发布的[运行镜像](operations/self-hosting.md#拉取已发布的镜像)以 development 运行模式运行，不是通用生产镜像；仓库目前也不提供破坏性迁移自动回滚。生产使用前须完成[部署与生产就绪说明](operations/production-readiness.md)中的验收项。

## 兼容性约定

- 当前工作区版本为 `0.1.10`（`0.x` 阶段），公共 API、数据库 Schema 和部署契约仍可能调整。
- development 身份、回环网络限制、固定测试租户和本地账号端点不属于 production 契约。
- [`@hooxing/sdk@0.2.0`](reference/public-api-integration.md) 与 [`@hooxing/chat-ui@0.1.8`](reference/chat-embed.md) 已发布到 npm。聊天组件需要这一版本的 SDK。CLI 安装方式见 [hoox 命令行](reference/cli.md#安装)。
- vendored 源码适用各自许可证，见 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)。

## 后续方向

以下为尚未完成的主要方向（不维护任务复选框；历史阶段以 Git 为准）：

- **生产验证与运行质量**：完成上述真实基础设施联合验收，并用真实流量校准上下文压缩、沙箱保留、恢复延迟与外部副作用未知结果的阈值。
- **身份与治理完善**：补齐账号生命周期、租户配额/限流、成员完整生命周期与资产治理策略。
