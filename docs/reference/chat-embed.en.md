# Embed the chat widget

English · [中文](chat-embed.md)

## Install and build

With Node.js LTS installed, run the following in an empty directory:

```sh
npm init -y
npm install @hooxing/chat-ui@0.1.8 @hooxing/sdk@0.2.0 react@18.3.1 react-dom@18.3.1
npm install -D vite@7.3.8 typescript@5.9.3 @types/react@18.3.12 @types/react-dom@18.3.1
```

The widget at `0.1.8` requires SDK `0.2.0`. Existing projects can keep React 18.3 or React 19 from 19.1.1 onward. Use the same version of `react` and `react-dom`, with type declarations for that major.

Download [`index.html`](../../examples/npm-consumer/index.html), [`main.tsx`](../../examples/npm-consumer/main.tsx) and [`tsconfig.json`](../../examples/npm-consumer/tsconfig.json) into that directory. Set your published agent ID in `main.tsx`. It imports `@hooxing/chat-ui/styles.css`, which includes the default theme. The package is ESM-only and uses your app's React and React DOM.

Run `npm pkg set type=module` and `npx vite build`, then serve `dist/` from the same origin as your `/hoox` backend proxy. You can preview the layout with `npx vite`; to send a message in development, the page still needs the authenticated `/hoox` route (you can use Vite's `server.proxy` to reach your own backend).

For a plain JavaScript host, use `mount(element, options)` and call its `unmount()` on teardown. The returned `clearError()` dismisses a request error while preserving the current thread, messages, draft and in-flight requests. React hosts can call the same method through a `ChatWidgetHandle` ref. To start a fresh conversation, unmount and mount again, or change the React component's `key`. Omit `threadId` and `initialMessages` on the new mount to create a thread on the first send.

## Authenticate requests on your backend

Never give your browser the Hoox API key or let it choose an end-user identity. Authenticate the user at your same-origin `/hoox` route, derive `Hoox-End-User` there, and inject the server-side API key. Forward only allowed headers and API routes, stream the SSE response without buffering and forward `Last-Event-ID`. Keep same-origin and CSRF checks with cookie sessions.

See the [proxy reference](chat-embed.md#认证与代理) and the [local proxy example](../../examples/chat-embed/README.md). The example uses a fixed demo identity and is not a production login flow.
