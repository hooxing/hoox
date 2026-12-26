# 嵌入聊天示例

这是仓库内的同源代理示例，把静态页面、React 聊天组件与最小 Node 代理放在一个本地服务中。在新项目用 npm 安装组件见[聊天组件接入指南](../../docs/reference/chat-embed.md)。本示例使用仓库固定的 Node 与依赖，并先构建工作区包：

```sh
cp examples/chat-embed/.env.example examples/chat-embed/.env
# 编辑 examples/chat-embed/.env，填入 HOOX_API_ORIGIN、HOOX_API_KEY、HOOX_AGENT_ID 与随机 DEMO_SESSION_TOKEN
corepack pnpm --filter @hoox/chat-ui... build
node --env-file=examples/chat-embed/.env examples/chat-embed/server.mjs
```

在 `examples/chat-embed/.env` 设置 `HOOX_AGENT_ID` 为已发布 Agent ID（未设置时回退到 `examples/chat-embed/main.tsx` 中的 `agent_REPLACE_WITH_PUBLISHED_ID` 占位值）；服务监听地址与端口取自 `APP_ORIGIN`（默认 `http://127.0.0.1:4173`）。API Key 需包含 `threads:read`、`threads:create`、`runs:read`、`runs:create`、`end-users:represent`，如启用客户端工具 `show_account_name` 还需 `tool-results:submit`（详见[嵌入组件参考](../../docs/reference/chat-embed.md#认证与代理)）。

启动后访问 `APP_ORIGIN` 对应地址，点击「建立本地示例会话」。该按钮只用于本地演示：服务器通过 HttpOnly、SameSite Cookie 固定到 `.env` 中的示例终端用户，不提供生产登录。真实业务应把会话校验替换为自己的认证中间件。

## 安全模型

- API Key 只由 Node 进程读取并添加到上游 `Authorization`；浏览器 SDK 不设置 `apiKey`。代理忽略浏览器传入的 `Authorization`、`Hoox-End-User` 和其他身份声明，由已验证业务会话决定 `Hoox-End-User`。
- 代理只接受配置的精确 `Origin`，仅提供同源路由，不开放 CORS；拒绝没有正确来源的代理请求。生产环境必须通过 HTTPS 设置 Secure Cookie，并将 Origin、Cookie、限流和会话撤销接入业务现有安全体系。
- 代理不转发 Cookie 或浏览器凭据，只转发 API 所需请求头；保留 SSE 响应流和 `Last-Event-ID`，拒绝上游重定向，并在客户端断开时取消上游请求。
- 业务后端必须对所有状态修改请求实施 CSRF 防护（精确 Origin 校验、SameSite Cookie，并按业务认证方案添加 CSRF Token）；不要把 CORS 当作 CSRF 防护，也不要信任浏览器提交的终端用户 ID。
- `.env.example` 全是占位值。不要把真实 API Key 放入静态资源、前端环境变量、源码控制或浏览器存储。

可在输入区选择附件并发送，文件通过业务代理上传；无需在前端处理 API Key。若 `HOOX_API_ORIGIN` 带 `/api` 前缀，代理保留该前缀。

本地代理测试由 `corepack pnpm --filter @hoox/chat-ui test` 执行；组件消费同源 `/hoox` 路径，代理把它映射到 `HOOX_API_ORIGIN` 下的公开 `/v1` API。
