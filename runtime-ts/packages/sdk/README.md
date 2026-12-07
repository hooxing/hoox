# @hoox/sdk

Hoox 公开 API v1 的 TypeScript SDK。依赖标准 `fetch`、Web Streams 和 `AbortController`，不带运行时依赖，支持 Node 20+ 和现代浏览器。

SDK 只提供 ESM 入口。在 Node.js 的 CommonJS 项目中，将使用 `import` 的脚本保存为 `.mjs`，或在 `package.json` 中设置 `"type": "module"`。

发布后可用 `npm install @hoox/sdk@0.2.0` 安装；未发布时可在本仓库 `runtime-ts/packages/sdk` 目录运行 `npm pack`，在独立项目安装生成的 `.tgz`。

```ts
import { HooxClient } from "@hoox/sdk";

const client = new HooxClient({
  baseUrl: "https://hoox.example.invalid/api",
  apiKey: process.env.HOOX_API_KEY,
  endUser: "customer:42",
});

const agents = await client.listAgents();
```

API Key 只放在业务后端。业务后端必须从已验证登录态派生 `endUser`；浏览器使用同源代理，不传 `apiKey` 或 `endUser`。

- [零起点接入教程](https://github.com/hooxing/hoox/blob/main/docs/reference/public-api-integration.md)：创建 Thread、上传文件、发消息、接收流与下载交付物。
- [SDK 参考](https://github.com/hooxing/hoox/blob/main/docs/reference/sdk-typescript.md)：方法、SSE 续连、客户端工具与错误语义。
- [公开 API v1](https://github.com/hooxing/hoox/blob/main/docs/reference/public-api.md)：作用域、幂等与资源契约。

许可证为 Apache-2.0，完整条款随包附于 `dist/LICENSE`。
