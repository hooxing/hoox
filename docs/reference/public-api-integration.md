# 用自己的后端接入 Hoox

[English](public-api-integration.en.md)

本指南面向保留自有登录、后端和界面的开发者。先发一条消息、流式读回回复，再按需带上文件。示例不需要使用 Hoox 自带的聊天界面。

## 1. 安装 SDK

在一个新目录中，使用 Node.js LTS。npm 正式发布后运行：

```sh
npm init -y
npm install @hooxing/sdk
```

正式发布前，可[构建 tarball](sdk-typescript.md#构建与发布-npm-包)，用 `npm install /绝对路径/hooxing-sdk-0.2.0.tgz` 替换安装命令。

## 2. 发布 Agent，发出第一条消息

1. 在已启动 API、Worker 的 Hoox 部署上，打开管理后台。配置并保存可用模型，发布一个 Agent 并记下 Agent ID（也可在后端调用 `GET /v1/agents` 查询）。此示例不需要客户端工具。
2. 在后台「API 接入 → API Key」为业务集成选择空间并创建 Key，授予 `threads:read`、`threads:create`、`runs:create`、`runs:read` 和 `end-users:represent`。保存创建响应中的明文 Key，只通过业务后端的密钥存储注入。API Key 按空间和动作授权，不能限制到一个 Agent；它可以调用本部署已发布的 Agent。
3. 在业务后端将当前登录用户映射为稳定、不含个人信息的 ID（例如 `customer:42`），在每次调用发出相同的 `Hoox-End-User`。Hoox 为同一 Key 所属空间下的每个业务 ID 分配独立个人空间。不要让前端传入要代表谁。不同业务集成若不应共享用户映射，请使用不同空间的 Key。

将 [`run.mjs`](../../examples/npm-consumer/run.mjs) 下载到安装目录。`HOOX_API_ORIGIN` 填 API 根地址，保留代理前缀，不加 `/v1`。直连本地开发 API 用 `http://127.0.0.1:3001`。

```sh
export HOOX_API_ORIGIN='https://hoox.example.invalid/api'
export HOOX_AGENT_ID='REPLACE_WITH_PUBLISHED_AGENT_ID'
# 从密钥管理器注入 HOOX_API_KEY；不要把真实 Key 写入脚本或命令历史。
node run.mjs
```

示例使用固定演示用户，终端会显示回复与 Run 状态，不需要配置文件交付。

## 3. 上传文件并保存交付物

若部署已配置 Sandbox 和对象存储，请使用能在 Sandbox 读写文件并调用 `deliver_file` 的 Agent。将 [`main.mjs`](../../examples/api-backend/main.mjs) 和 [`sales.csv`](../../examples/api-backend/sales.csv) 下载到安装目录，沿用上一步的环境变量，运行 `node main.mjs`。也可用 `node main.mjs ./another.csv` 指定 CSV。

终端先显示回复，再输出下载文件的本地路径。若 Run 已成功但没有交付物，检查 Agent 是否调用 `deliver_file`；仅在回复中给出路径不会发布文件。签名 URL 必须能从发起下载的一方访问；若浏览器无法访问对象存储，可由业务后端下载并在再次确认业务权限后向该用户传送字节。

## 4. 将调用接到自己的界面

| 业务操作 | 用 SDK 发出的调用 | 业务端要保留的事实 |
| --- | --- | --- |
| 开始对话 | `createThread({ title, agentDefinitionId }, options)` | 用户与 `thread.id` 的绑定；后续各轮复用此 Thread |
| 上传文件 | `uploadResource({ name, mediaType, bytes }, options)` | 返回的 `{resourceId, versionId}`，不要从路径反推引用 |
| 发送消息 | `createRun(thread.id, { input, attachments }, options)` | 本轮 `run.id`；`attachments` 是文件引用数组，纯附件消息发送 `input: ""` |
| 接收回复 | `streamRunEvents(thread.id, run.id, options)` | 已处理的 `run-events` 帧 ID；断线后按该游标恢复，不重新创建 Run |
| 下载交付物 | `listArtifacts(thread.id, run.id)` 后调用 `downloadArtifact(thread.id, run.id, artifact.id)` | 保存 Artifact ID 而不是签名 URL；下载 URL 不需要 Hoox 认证头 |

三项写操作各自需要稳定的 `idempotencyKey`。对同一个业务操作重试时复用原键与原载荷，包括附件顺序；不同消息使用新键。示例每次进程启动作为一次新对话；生产系统应持久化自己的操作标识与会话投影。只想快速验收时可用另一个 `Hoox-End-User` 请求第一个用户的 Thread 或附件，预期为 404。

业务前端只调用你自己的已认证接口。后端可以把 SDK 收到的文本增量继续流式发给浏览器，也可以使用[同源嵌入示例](../../examples/chat-embed/README.md)；采用 Cookie 时要保留同源及 CSRF 检查。参考：[公开 API v1（含 HTTP 细节）](public-api.md) · [SDK（含流式恢复）](sdk-typescript.md)。
