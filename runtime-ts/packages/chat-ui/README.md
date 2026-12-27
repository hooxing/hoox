# @hooxing/chat-ui

Hoox Agent 聊天组件支持 React 18.3 和 React 19.1.1 至 19.x，也可以通过 `mount(element, options)` 挂载到普通 JavaScript 页面。组件只提供 ESM；请从 `@hooxing/chat-ui/styles.css` 导入带有默认主题的样式。

The Hoox Agent chat widget supports React 18.3 and React 19.1.1 or later within 19.x. For a plain JavaScript host, use `mount(element, options)`. This is an ESM-only package; import `@hooxing/chat-ui/styles.css` for the widget and its default theme.

```sh
npm install @hooxing/chat-ui@0.1.8 @hooxing/sdk@0.2.0 react@18.3.1 react-dom@18.3.1
```

API Key 只留在后端。浏览器使用同源 `/hoox` 业务代理；不要往 `HooxClient` 传 `apiKey` 或 `endUser`。Keep the API key on your server and point the browser client at a same-origin `/hoox` proxy.

- [中文接入说明](https://github.com/hooxing/hoox/blob/main/docs/reference/chat-embed.md)
- [English quickstart](https://github.com/hooxing/hoox/blob/main/docs/reference/chat-embed.en.md)
- [Vite + React example](https://github.com/hooxing/hoox/tree/main/examples/npm-consumer)

Apache-2.0; the bundled incremental Markdown parser is MIT. See `LICENSE` and `LICENSE.deepseek-markdown`.
