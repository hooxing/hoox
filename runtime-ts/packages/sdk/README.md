# @hooxing/sdk

Hoox 公开 API v1 的无依赖 TypeScript SDK。使用 ESM 和标准 Web API，适合 Node.js 和现代浏览器。验签请在 Node.js 中从 `@hooxing/sdk/verify` 导入。

Hoox Public API v1 SDK for Node.js and modern browsers. It ships native ESM and TypeScript declarations with no runtime dependencies. Import `@hooxing/sdk/verify` from Node.js for signature verification.

```sh
npm install @hooxing/sdk@0.2.0
```

API Key 只放在业务后端。后端必须从已验证的登录态派生 `endUser`；浏览器使用同源代理，不传 `apiKey` 或 `endUser`。

Keep your API key on the backend and derive the end-user identity from an authenticated session. A browser must use a same-origin proxy, without passing `apiKey` or `endUser`.

`@hooxing/sdk/admin` 主要供 CLI 和管理自动化使用，需要后台管理凭据。该入口在 0.x 期间可能变化，不属于公开 API v1 的兼容承诺。

`@hooxing/sdk/admin` is primarily for the CLI and administrative automation. It requires Admin Console credentials, can change during 0.x and is outside the Public API v1 compatibility commitment.

- [中文接入教程](https://github.com/hooxing/hoox/blob/main/docs/reference/public-api-integration.md)
- [English quickstart](https://github.com/hooxing/hoox/blob/main/docs/reference/public-api-integration.en.md)
- [Minimal Node.js example](https://github.com/hooxing/hoox/blob/main/examples/npm-consumer/run.mjs)
- [SDK 参考](https://github.com/hooxing/hoox/blob/main/docs/reference/sdk-typescript.md)：SSE 续连、客户端工具、错误与验签。

Apache-2.0; see `LICENSE`.
