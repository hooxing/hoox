# TypeScript SDK

本文面向通过业务后端或浏览器代理接入 Hoox 的开发者，说明 `@hooxing/sdk` 的调用方式、SSE 恢复及客户端工具边界。安装与完整示例见[接入教程](public-api-integration.md) · [English quickstart](public-api-integration.en.md)。可嵌入聊天组件见[聊天组件参考](chat-embed.md)。服务端协议、权限与结果大小限制以[公开 API v1](public-api.md)为准。

## 环境与凭据

SDK 使用标准 `fetch`、Web Streams、`AbortController`，无运行时依赖。根入口适用于 Node 20+（建议使用受维护的 Node LTS）与现代浏览器；`/verify` 仅适用于 Node。SDK 与聊天组件均只提供 ESM 和 TypeScript 声明，和现代前端构建工具使用同一套产物，不另维护 CommonJS 构建。Node.js 项目用 `.mjs` 或 `"type": "module"`，CommonJS 调用方可改用动态 `import()`。

API Key 只能保存在业务后端。**不得把 API Key 放入浏览器代码、公开构建变量或前端存储。** 浏览器实例不传 `apiKey`，将 `baseUrl` 指向同源业务代理的绝对地址，例如 `https://app.example.invalid/hoox`。代理在服务端认证用户、决定 `Hoox-End-User`、注入 API Key、转发 SDK 追加的 `/v1/...` 路径，并保持 SSE 流式响应与 `Last-Event-ID`。不得把浏览器传来的身份声明直接当作授权事实。

```ts
import { HooxClient } from "@hooxing/sdk";

const client = new HooxClient({
  baseUrl: "http://127.0.0.1:3001",
  apiKey: "REPLACE_WITH_BACKEND_API_KEY",
  endUser: "Customer:42",
  timeoutMs: 60_000,
});
```

`baseUrl` 可包含业务代理路径前缀，不允许用户名、密码、查询或片段。`endUser` 原样成为 `Hoox-End-User`；未配置时不发送该头。一个实例绑定一个业务身份，不要跨用户共享实例。浏览器代理模式下身份由代理绑定。SDK 禁止自动跟随重定向，避免认证头跨目标传播；可通过 `fetch` 选项注入兼容的传输实现。

## Thread 与 Run

```ts
const thread = await client.createThread(
  { title: "天气查询", agentDefinitionId: "agent_REPLACE_WITH_PUBLISHED_ID" },
  { idempotencyKey: "thread-business-operation-0001" },
);
const run = await client.createRun(
  thread.id,
  { input: "查询上海天气" },
  { idempotencyKey: "run-business-operation-0001" },
);
const snapshot = await client.getRun(thread.id, run.id);
```

方法返回成功信封中的 `data`。查询方法还包括 `listAgents()`、`listThreads({cursor, limit})`、`getThread(threadId)`、`listThreadRuns(threadId, {limit})` 和 `listRunEvents(threadId, runId, {after, limit})`；`cancelRun(threadId, runId)` 请求服务端取消。创建 Thread/Run 必须显式提供幂等键，同一业务重试应保留原键与请求正文。SDK 不自动重试普通 HTTP 请求；网络失败不代表服务端没有接受写入。

`uploadResource({ name, mediaType, bytes }, { idempotencyKey })` 接受 Blob（包括浏览器 File）、ArrayBuffer 或 Uint8Array，发送原始字节并返回文件版本。用 `{resourceId, versionId}` 构成 `createRun` 的 `attachments`；有附件时 `input` 可为空。已受理附件可通过 `downloadThreadAttachment(threadId, resourceId, versionId)` 取短期下载 URL，无需查询云盘。API 授权、配额及云盘关闭语义见[公开 API v1](public-api.md#文件与-artifact)。

Artifact 可通过 `listArtifacts(threadId, runId)` 查询；`previewArtifact(...)` 与 `downloadArtifact(...)` 返回公开 API 的交付数据（文本预览或短时效 URL）。需要读取原始内容时使用 `readArtifactContent(...)`，其返回 `Uint8Array`，不假设内容为 JSON。该方法按流累计并限制最多读取 24 MiB，超限会取消响应流并以 `RESPONSE_TOO_LARGE` 失败；超时或调用方 `signal` 也覆盖响应正文读取。所有方法接受可选 `RequestOptions`；失败沿用 `HooxError`，错误响应不回显 API Key 或终端用户 ID。

各请求可传 `signal`、`timeoutMs`；`timeoutMs` 是一次 HTTP 请求（含响应正文）或一次 SSE 连接的时限，默认 60000 毫秒，不是整个 Run 的截止时间。退出迭代器只关闭连接，不取消 Run；取消远端执行必须调用 `cancelRun`。

## 流式订阅与恢复

```ts
for await (const event of client.streamRunEvents(thread.id, run.id, {
  signal: AbortSignal.timeout(600_000),
  retry: { initialDelayMs: 250, maxDelayMs: 5_000, maxRetries: 8 },
})) {
  if (event.event === "run-events") {
    for (const item of event.data.page.items) {
      if (item.type === "message.delta") console.log(item.payload.delta);
    }
  }
}
```

- 输出 `run-events` 批次（`data.run`、`data.page`）和最终 `end`。事件 payload 依照 OpenAPI 保留为开放对象，消费前需按事件类型检查字段。拼装多段 `message.delta` 正文与避免 `message.completed` 后重复空行的做法见[公开 API v1](public-api.md#run-事件类型参考)。
- 为限制内存，单帧累计文本与未完成行缓冲上限为 8388608 个 UTF-16 码元，超限抛出 `INVALID_STREAM`。
- EOF、网络错误、连接超时及可重试 HTTP 错误会按指数退避续连，默认延时从 250 毫秒增长，最多 5000 毫秒，连续失败最多重试 8 次；收到新的持久事件后重置失败计数。认证、授权、参数及非法 SSE 不自动重试。
- `end.reason` 只有 `settled` 和 `renew`（没有 `waiting`）：服务端发 `renew` 时 SDK 自动续连，不作为最终结束输出；Run 进入 `waiting`（含等待客户端工具）时服务端发 `end`（`reason: "settled"`），普通 `streamRunEvents` 订阅到此结束；Run 到达终态后，订阅补读剩余事件并输出 `end`（`reason: "settled"`）后结束。活跃 Run 的 Attempt 中断时，订阅继续追踪下一次执行。
- SDK 按 Attempt 和递增 sequence 去重；续连使用最近接受的游标作为 `Last-Event-ID`。状态快照可携带 `{attemptId}-start` 或 `pending-start`，不会跳过序号 0。Attempt 变化时接受新 Attempt 的起始序列，注释心跳不产生 SDK 事件。
- 可持久化批次的 `id`，并在新订阅时传 `lastEventId`。业务应在处理完批次后保存游标；SDK 不替调用方持久化已消费位置。

在分页或流式事件中，遇到 `item.type === "tool.completed"` 时读取 `item.payload.isError`。失败时可用 `item.payload.failure?.code` 和 `item.payload.failure?.httpStatus` 显示[工具失败原因](public-api.md#run-事件类型参考)。用户停止时显示“用户已停止”。单次工具失败后助手仍可能正常回答，请单独读取 Run 的 `status`。

## 客户端工具

```ts
import { ClientTools } from "@hooxing/sdk";

const tools = new ClientTools().register("lookup_weather", async (args, context) => {
  if (context.signal.aborted) throw new Error("操作已取消");
  return JSON.stringify({ city: args.city, weather: "晴" });
});
for await (const event of tools.stream(client, thread.id, run.id)) {
  if (event.event === "run-events") console.log(event.data.run.status);
}
```

Agent 必须先由管理员在管理后台为目标 Revision 声明并发布同名客户端工具；仅凭公开 API Key 无法通过 `GET /v1/agents` 查看，也不能新增工具声明。接入前先向管理员确认工具名、参数 Schema、等待时限与 Key 的 `tool-results:submit` 作用域；尚未配置线上工具时，可先用自定义 `fetch` 或本地模拟 SSE + `/tool-results` 服务验证 `ClientTools.stream` 回调与续连（见[公开 API v1](public-api.md#执行客户端工具并回传)）。辅助器只执行活跃 Run 的 `requires_action`，不把普通 `run_waiting` 当作调用指令；终态快照中的历史指令不会触发处理函数。执行前核对 Thread/Run 归属，同一批次中的调用并发处理。处理函数自行校验参数和业务授权，返回 UTF-8 文本；JSON 结果须自行序列化。未知工具、抛错或不合规结果按 `failed` 回传固定错误文字，不上传异常堆栈、内部错误或参数正文。

服务端 UTC `deadline` 是唯一工具等待截止时间。辅助器到期时中止传给处理函数的 `signal`，不提交迟到结果，让服务端生成超时回执；不能强制终止忽略 signal 的业务代码。外部取消同样不伪造工具失败。网络请求仍受 `timeoutMs` 限制，提交遇到可重试网络错误时有界重试相同 `callId`、`outcome` 和完整结果；409 不被当成成功，也不会以新结果覆盖服务端状态。

同一辅助器、同一客户端实例内按 Thread/Run/callId 缓存执行与回传事实，重复、并发处理或丢失回执不会重新执行处理函数。该缓存仅在内存中，不提供进程重启、跨实例或外部副作用的 exactly-once 保证；业务必须使用 callId 在自己的持久层去重。缓存随辅助器或客户端生命周期释放，不应无限复用一个辅助器处理所有历史 Run。

`tools.stream` 在 waiting 回传后续连原 Run，不创建新 Run。若长时间没有新事件且 Run 未恢复，达到重试上限后抛错。也可自行消费事件，再调用 `tools.handle(client, action, options)`；直接提交已计算的文本使用 `client.submitToolResult(threadId, runId, {callId, outcome, result})`。完整可运行例子见[Node 示例](../../examples/sdk-node/README.md)。

## 接收方验签

`@hooxing/sdk/verify` 提供与 Hoox 发送端签名逐字节一致的验签函数，用于接收 Webhook 与 HTTP 外部工具请求。它依赖 `node:crypto`，只能在 Node 环境使用，因此不从根入口导出；浏览器客户端不会因此引入 Node 依赖。

```ts
import { verifyHttpToolSignature, verifyWebhookSignature } from "@hooxing/sdk/verify";

// Webhook：body 为未经解析的原始字节；signature 为 X-Hoox-Signature 的完整值。
const webhookOk = verifyWebhookSignature({ secret, timestamp, eventId, body, signature });

// HTTP 外部工具：path 含查询串；headers 可直接传 Node IncomingMessage.headers。
const toolOk = verifyHttpToolSignature({ key, method, path, body, headers });
```

- `verifyWebhookSignature` 不检查时间戳窗口。接收端须自行限制时间戳新鲜度，并以 `X-Hoox-Event-Id` 做原子幂等去重；算法见 [Webhook 参考](webhooks.md#签名验证)。
- `verifyHttpToolSignature` 默认允许 ±5 分钟偏差（`maxSkewMs` 可收紧，`nowMs` 便于测试）。签名覆盖时间戳、方法、路径与查询串、正文 SHA-256、`X-Hoox-Idempotency-Key` 与四个身份头；同名头重复出现按缺失处理。通过后仍须按幂等键原子去重。
- `key` 是工具版本的验签密钥：以工具凭据为 IKM，经 HKDF-SHA256 派生 32 字节，salt 为 `hoox-http-signature:<toolVersionId>`，info 为 `hmac-sha256-v1`。管理后台会在 HMAC 草稿和已发布版本页展示非秘密的 `toolVersionId`，方便接收端在试用和发布前派生验签密钥；后台试用请求使用隔离的临时上下文生成四个不透明身份头。该密钥只分发给接收端，不得与 Hoox 的身份根密钥混用。
- 所有比较均为常数时间。输入格式不合法时返回 `false`，不抛出异常，可直接处理不可信请求头。

签名算法由 `tests/sdk-signature-contract.test.ts` 固定：测试用服务端真实签名函数生成签名，再交给本模块验证，篡改、截断、时间窗口与重复头等用例都覆盖在内。

## 错误与契约检查

所有 SDK 请求错误使用 `HooxError`，包含 `status`（网络错误时为空）、`code`、`requestId` 和 `retryable`。HTTP 错误保留服务端错误码；本地错误包括 `ABORTED`、`TIMEOUT`、`NETWORK_ERROR`、`INVALID_CONFIG`、`INVALID_RESPONSE`、`INVALID_STREAM`、`RECONNECT_LIMIT`。错误不包含请求对象、认证头或底层异常，服务端错误中的当前 API Key 会被遮蔽。日志只记录错误码、状态和请求 ID，不记录工具参数、结果或凭据。

请求、响应、事件 DTO 与路由从 `docs/reference/openapi/public-v1.json` 生成，不在 SDK 复制服务端运行时依赖。SSE 批次结构与 `requires_action` payload 按公开 API 说明建模，并由真实 API 集成测试覆盖。协议更新后运行：

```sh
corepack pnpm api:openapi:check
corepack pnpm --filter @hoox/sdk types:generate
corepack pnpm --filter @hoox/sdk types:check
corepack pnpm --filter @hoox/sdk typecheck
corepack pnpm --filter @hoox/sdk test
```

SDK 单元测试包含以 OpenAPI 为输入的生成一致性检查。`tests/integration/sdk-public-api.integration.test.ts` 使用隔离 PostgreSQL Schema 和本地监听的真实 API，验证终端用户隔离、工具回传、断线游标；测试以受控持久事件代替真实模型执行。运行前按仓库集成测试要求准备数据库；连接本地 `agent_runtime_ci` 时必须持有 `/tmp/hoox-m4.lock`。

## 管理入口

`@hooxing/sdk/admin` 主要供 hoox CLI 和管理自动化使用，调用[管理 API](openapi/admin-v1.json)时需要后台管理凭据。该入口及其管理契约在 0.x 期间可能变化，不属于公开 API v1 的兼容承诺。公开 API Key 不能用于管理端。

## 构建与发布 npm 包

仅维护者验证源码改动时需要本地打包：在已安装依赖和 Playwright Chromium 的仓库根目录运行 `corepack pnpm npm:pack`，再分别运行 `corepack pnpm npm:smoke .tmp/npm-tarballs 18` 和 `corepack pnpm npm:smoke .tmp/npm-tarballs 19`，在独立项目中验证两个 React 主版本。

GitHub Actions 的「npm 消费者验证」使用当期 Node.js LTS 验证，手动运行还会提供 tarball 下载。它不登录、暂存或发布到 npm。

与 CLI 一样，工作区继续使用 `@hoox`，只有打包清单使用 `@hooxing`。两份 tarball 分别读取各自工作区清单的版本：SDK 已独立使用 `0.2.0`，聊天组件目前随产品使用 `0.1.11`。聊天组件依赖所声明的精确 SDK 版本；更新 SDK 版本时，若要让聊天组件使用新版 SDK，也要更新并校验聊天组件的发布版本。

只有维护者发布：从合入 `main` 的版本重新打包、验证、核对包名与版本，然后对两个 `.tgz` 分别运行 `npm publish <包路径> --access public --dry-run`。最终发布时去掉 `--dry-run`，先发 SDK，再发聊天组件。PR、合并和标签不触发 npm 发布。
