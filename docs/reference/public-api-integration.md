# 用自己的后端接入 Hoox

[English](public-api-integration.en.md)

本指南面向保留自有登录、后端和界面的开发者。用合成 CSV 运行一个完整请求：选择 Agent、创建 Thread、带文件发送消息、流式接收回复并保存交付文件。示例不需要使用 Hoox 自带的聊天界面。

## 1. 发布 Agent，创建服务端 Key

1. 在已启动 API、Worker、Sandbox 和对象存储的 Hoox 部署上，打开管理后台。配置并保存可用模型，发布一个能在 Sandbox 读取文件、写文件并调用 `deliver_file` 的 Agent。此示例不需要客户端工具。记下 Agent ID（也可在后端调用 `GET /v1/agents` 查询）。
2. 在后台「API 接入 → API Key」为业务集成选择空间并创建 Key，授予 `threads:read`、`threads:create`、`runs:create`、`runs:read` 和 `end-users:represent`。保存创建响应中的明文 Key，只通过业务后端的密钥存储注入。API Key 按空间和动作授权，不能限制到一个 Agent；它可以调用本部署已发布的 Agent。
3. 在业务后端将当前登录用户映射为稳定、不含个人信息的 ID（例如 `customer:42`），在每次调用发出相同的 `Hoox-End-User`。Hoox 为同一 Key 所属空间下的每个业务 ID 分配独立个人空间。不要让前端传入要代表谁。不同业务集成若不应共享用户映射，请使用不同空间的 Key。

## 2. 在独立目录运行示例

示例 [`examples/api-backend/main.mjs`](../../examples/api-backend/main.mjs) 只依赖 Node 20+ 与 `@hoox/sdk`。把该文件及 [`sales.csv`](../../examples/api-backend/sales.csv) 复制到同一个独立目录，然后安装 SDK。

> **当前 `@hoox/sdk` 暂未发布至 npm，请先使用 `npm pack` 本地打包安装**：先在 Hoox 仓库执行 `corepack pnpm install --frozen-lockfile`，再到 `runtime-ts/packages/sdk` 执行 `npm pack`，最后在示例所在目录安装生成的 `.tgz`（不需要引用 Hoox 仓库内部模块）：

```sh
# 1. 在 Hoox 仓库打包
(cd runtime-ts/packages/sdk && npm pack)
# 2. 在独立示例目录安装
npm install /绝对路径/hoox-sdk-0.2.0.tgz

# 公开发布至 npm 后可直接安装：
# npm install @hoox/sdk@0.2.0
```

用自己的安全配置替换占位符。`HOOX_API_ORIGIN` 填 API 根地址，保留代理前缀，不加 `/v1`。Demo 可用 `https://hooxing.cv/api`，后台「API Key」页显示同源地址 `https://admin.hooxing.cv/api`。直连本地开发 API 用 `http://127.0.0.1:3001`。

```sh
export HOOX_API_ORIGIN='https://hoox.example.invalid/api'
export HOOX_AGENT_ID='REPLACE_WITH_PUBLISHED_AGENT_ID'
# 从密钥管理器注入 HOOX_API_KEY；不要把真实 Key 写入脚本或命令历史。
node main.mjs
```

示例使用固定演示用户，默认读取同目录 `sales.csv`，也可用 `node main.mjs ./another.csv` 指定 CSV。一切就绪时，终端先显示回复，再输出下载文件的本地路径。若 Run 已成功但没有交付物，检查 Agent 是否调用 `deliver_file`；仅在回复中给出路径不会发布文件。签名 URL 必须能从发起下载的一方访问；若浏览器无法访问对象存储，可由业务后端下载并在再次确认业务权限后向该用户传送字节。

## 3. 将调用接到自己的界面

| 业务操作 | 用 SDK 发出的调用 | 业务端要保留的事实 |
| --- | --- | --- |
| 开始对话 | `createThread({ title, agentDefinitionId }, options)` | 用户与 `thread.id` 的绑定；后续各轮复用此 Thread |
| 上传文件 | `uploadResource({ name, mediaType, bytes }, options)` | 返回的 `{resourceId, versionId}`，不要从路径反推引用 |
| 发送消息 | `createRun(thread.id, { input, attachments }, options)` | 本轮 `run.id`；`attachments` 是文件引用数组，纯附件消息发送 `input: ""` |
| 接收回复 | `streamRunEvents(thread.id, run.id, options)` | 已处理的 `run-events` 帧 ID；断线后按该游标恢复，不重新创建 Run |
| 下载交付物 | `listArtifacts(thread.id, run.id)` 后调用 `downloadArtifact(thread.id, run.id, artifact.id)` | 保存 Artifact ID 而不是签名 URL；下载 URL 不需要 Hoox 认证头 |

三项写操作各自需要稳定的 `idempotencyKey`。对同一个业务操作重试时复用原键与原载荷，包括附件顺序；不同消息使用新键。示例每次进程启动作为一次新对话；生产系统应持久化自己的操作标识与会话投影。只想快速验收时可用另一个 `Hoox-End-User` 请求第一个用户的 Thread 或附件，预期为 404。

业务前端只调用你自己的已认证接口。后端可以把 SDK 收到的文本增量继续流式发给浏览器，也可以使用[同源嵌入示例](../../examples/chat-embed/README.md)；采用 Cookie 时要保留同源及 CSRF 检查。参考：[公开 API v1（含 HTTP 细节）](public-api.md) · [SDK（含流式恢复）](sdk-typescript.md)。
