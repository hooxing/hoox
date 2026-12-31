# 参考文档

参考文档用于按需查找当前版本（`v0.1.11`）的参数、协议、接口与可观察行为。

## 集成到你的产品

| 文档 | 什么时候阅读 | 回答的问题 |
| --- | --- | --- |
| [用自己的后端接入 Hoox](public-api-integration.md) | 首次集成并跑通文件对话时 | 创建 Key 与 Thread、上传并引用文件、消费 SSE、下载交付物 |
| [公开 API v1](public-api.md) | 以服务凭据调用 Hoox API 时 | 稳定 `/v1` 路由、API Key 作用域、`Hoox-End-User` 终端用户映射、SSE 续连、客户端工具回传与幂等错误语义 |
| [用户端接口](user-app.md) | 使用工作台会话时 | 历史对话的搜索范围、结果高亮与消息定位 |
| [OpenAPI 3.1 JSON](openapi/public-v1.json) | 生成客户端代码或核对精确 Schema 时 | 公开 API v1 的机器可读契约（由 `corepack pnpm api:openapi:generate` 自动生成） |
| [TypeScript SDK](sdk-typescript.md) | 在 Node 后端或浏览器代理中集成 `@hooxing/sdk` 时 | `HooxClient`、可恢复 SSE、`ClientTools` 与 `@hooxing/sdk/verify` 接收方验签（Webhook / HTTP 工具） |
| [管理 API OpenAPI](openapi/admin-v1.json) | 为开发管理员编写 Agent 配置、验证和诊断工具时 | `@hooxing/sdk/admin` 的类型化操作及管理凭据要求 |
| [可嵌入聊天组件](chat-embed.md) · [EN](chat-embed.en.md) | 将 Agent 对话嵌入业务站点时 | `@hooxing/chat-ui` 的 React / 原生挂载入口、主题覆盖与同源后端代理安全边界 |
| [Webhook](webhooks.md) | 注册 Tenant 事件回调或实现接收端时 | 事件列表、白名单载荷、HMAC-SHA256 验签示例与固定向量、至少一次投递与去重语义 |

## 配置、CLI 与白标

| 文档 | 什么时候阅读 | 回答的问题 |
| --- | --- | --- |
| [配置参考](configuration.md) | 配置 API、Worker、Scheduler、Admin API、存储、模型、OTel 或 Sandbox 时 | 环境变量分组、默认值、秘密分片矩阵、后台沙箱配置与腾讯云 AGS 参数 |
| [网页工具](web-tools.md) | 配置平台网页搜索和抓取时 | 供应商、后台 API、Agent 选择、抓取限制与手动验证 |
| [Agent 配置文件](agent-configuration.md) | 在后台或自动化流程导入/导出 Agent YAML 时 | YAML v1 字段约束、引用校验、dry-run 与后台导入导出接口 |
| [`hoox` 命令行](cli.md) | 在终端或 CI 校验、推送草稿或拉取 Agent 配置时 | 后台访问令牌（`hoox_at_`）、`validate`/`push`/`pull` 参数、JSON 输出与退出码 |
| [品牌设置](branding.md) | 定制白标工作台外观或调用品牌接口时 | `BrandConfiguration` 字段限制、公开/管理 HTTP 接口、开源署名与用户端功能开关关系 |

所有路径、命令、端口、环境变量与协议字段均以当前代码、配置及测试为准。
