# 可嵌入聊天组件

[English](chat-embed.en.md)

本文面向将 Hoox Agent 嵌入业务网站的前端与后端开发者。SDK 请求、SSE 与客户端工具契约见 [TypeScript SDK](sdk-typescript.md)。

## 安装与挂载

使用 Node.js LTS，在新目录中安装。npm 正式发布后运行：

```sh
npm init -y
npm install @hooxing/chat-ui @hooxing/sdk react@^19.1.1 react-dom@^19.1.1
npm install -D vite@7.3.8 typescript@5.9.3 @types/react@19.1.13 @types/react-dom@19.1.9
```

已有项目可以继续使用 React 18.3，也可以使用 React 19.1.1 及以上的 19.x。让 `react` 和 `react-dom` 使用同一版本，并安装对应主版本的类型声明。用 React 18.3 从头运行示例时，前两包可固定为 `18.3.1`，类型用 `@types/react@18.3.12` 和 `@types/react-dom@18.3.1`。

正式发布前，可[构建 tarball](sdk-typescript.md#构建与发布-npm-包)。将安装命令里的两个 `@hooxing` 包替换成相应的 `.tgz`，在同一次 `npm install` 中安装。

将示例 [`index.html`](../../examples/npm-consumer/index.html)、[`main.tsx`](../../examples/npm-consumer/main.tsx) 和 [`tsconfig.json`](../../examples/npm-consumer/tsconfig.json) 下载到安装目录。在 `main.tsx` 中把 Agent ID 换成已发布的 ID；设置 `locale="zh-CN"` 可切换到中文。示例从 `@hooxing/chat-ui/styles.css` 加载组件与默认主题样式，无需另装主题包。包仅提供 ESM，React 与 React DOM 由宿主提供。

运行 `npm pkg set type=module` 和 `npx vite build`。将 `dist/` 放到提供下文 `/hoox` 代理的业务站点。可用 `npx vite` 本地预览界面；要真正发送消息，页面同源必须有已认证的 `/hoox` 代理（本地也可以用 Vite 的 `server.proxy` 转给自己的业务后端）。不要让代理直连上游而绕过业务鉴权。

普通 JavaScript 宿主可用 `mount(element, options)`。调用返回对象的 `clearError()` 可清除请求错误提示，例如登录恢复后清除认证错误。当前 Thread、消息、草稿和正在进行的请求都会保留。React 宿主可通过 `ref` 上的 `ChatWidgetHandle.clearError()` 完成同一操作。需要从头开始对话时，调用 `unmount()` 后重新挂载，或给 React 组件换一个 `key`；重新挂载时省略 `threadId` 和 `initialMessages`，组件会在发送首条消息时创建新 Thread。

可选 `threadId` 恢复既有 Thread，`initialMessages` 指定初始显示内容。`locale` 支持 `zh-CN` 与 `en`，默认使用 `zh-CN`。React 宿主可以在组件保持挂载时更新该属性，草稿和正在进行的请求会保留。该属性只控制展示文案，不进入发往模型的请求。主题覆盖项为 `accentColor`、`backgroundColor`、`textColor`、`fontFamily` 和 `borderRadius`，其他尺寸与语义色回退到共享 Token。

回复经 SDK SSE 增量更新，SDK 在连接中断后按事件游标自动续连。消息使用工作台相同的增量 Markdown 解析与净化规则：跳过原始 HTML、阻断危险 URL、将图片语法显示为文字并隔离新窗口外链。Run 完成后加载 Artifact；文本预览与短时下载交付由 SDK 公开 API 方法读取。

宿主可通过 `tools` 按工具名注册处理函数。Agent Revision 必须先由管理员在管理后台声明并发布同名客户端工具；仅凭公开 API Key 无法查看或新增工具声明，接入前请先向管理员确认工具名与参数 Schema（详见[公开 API v1](public-api.md#执行客户端工具并回传)）。SDK 仅在有效 `requires_action` 时运行处理器并按 `callId` 回传结果。处理器必须自行执行业务授权，不得把 Agent 参数视为身份事实，也应尊重提供的 `AbortSignal`。

## 认证与代理

**浏览器不得持有 API Key。** `HooxClient` 不传 `apiKey`，`baseUrl` 指向业务方提供的同源代理。业务后端从自身已验证登录态映射 `Hoox-End-User`、注入 API Key，只转发白名单请求头与 SSE 流，不转发浏览器提供的认证或身份声明。代理应拒绝重定向并保留 `Last-Event-ID`。

代理使用的 API Key 需至少授予以下作用域：`threads:read`、`threads:create`、`runs:read`、`runs:create`、`end-users:represent`；若宿主通过 `tools` 注册客户端工具（如示例中的 `show_account_name`），还需授予 `tool-results:submit`。

Cookie 会话的代理必须验证精确 `Origin`，使用 HTTPS、`HttpOnly`、`Secure`、`SameSite` Cookie，并为状态变更按业务认证模型执行 CSRF Token 或等效防护；CORS 不是 CSRF 防护。若浏览器同源 GET 未发送 `Origin`，代理只能在 `Sec-Fetch-Site: same-origin` 且请求 Host 与配置页面源一致时允许读取；状态变更请求仍必须有精确匹配的 `Origin`。示例代码见 [`examples/chat-embed`](../../examples/chat-embed/README.md)，示例登录固定为本地演示身份，不能直接部署到生产。

示例的环境变量由示例 Node 服务读取，凭据变量绝不进入浏览器构建（仅非敏感的 `HOOX_AGENT_ID` 注入示例页面）：

| 变量 | 示例值 | 用途 |
| --- | --- | --- |
| `HOOX_API_ORIGIN` | `http://127.0.0.1:3001` | Hoox API 源（如经反代含 `/api` 前缀须保留） |
| `HOOX_API_KEY` | `REPLACE_WITH_BACKEND_API_KEY` | 仅代理使用的服务凭据 |
| `HOOX_AGENT_ID` | `agent_REPLACE_WITH_PUBLISHED_ID` | 示例页面绑定的已发布 Agent ID |
| `APP_ORIGIN` | `http://127.0.0.1:4173` | 代理监听地址与允许的精确页面 Origin |
| `DEMO_SESSION_TOKEN` | `REPLACE_WITH_RANDOM_LOCAL_SESSION_TOKEN` | 本地演示 HttpOnly Cookie 值 |
| `DEMO_END_USER_ID` | `Demo:local-user` | 该固定演示会话映射的 Hoox 终端用户 |

示例变量的名称和占位值由聊天包代理测试与 `examples/chat-embed/.env.example` 一并校验。生产业务应使用自身密钥管理与登录态，不复用演示 Token 或固定终端用户。

组件支持选择并上传附件，通过 SDK 将相应文件版本随消息发送；也可发送不含文字的附件消息。选择文件不会立即上传。代理须转发 `Content-Type`、`Idempotency-Key`、`X-File-Name` 和 `X-File-Media-Type`；若上游 API 有 `/api` 等路径前缀，应完整保留。
