import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

function writeV1Error(response, status, code, message, retryable = false) {
  const requestId = `proxy_${randomUUID()}`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-request-id": requestId,
  });
  response.end(
    JSON.stringify({
      version: "v1",
      requestId,
      error: { code, message, retryable },
    }),
  );
}

export function parseListenTarget(appOrigin) {
  const url = new URL(appOrigin);
  if (!/^https?:$/u.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("APP_ORIGIN 必须是有效的 HTTP(S) 源");
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("APP_ORIGIN 端口无效");
  }
  return { host: url.hostname, port, origin: url.origin };
}

export function createHooxProxy({
  apiOrigin,
  apiKey,
  appOrigin,
  sessionToken,
  endUserId,
  fetcher = fetch,
}) {
  const upstreamOrigin = new URL(apiOrigin);
  const configuredListen = parseListenTarget(appOrigin);
  const configuredOrigin = new URL(configuredListen.origin);
  if (
    !/^https?:$/u.test(upstreamOrigin.protocol) ||
    upstreamOrigin.username ||
    upstreamOrigin.password ||
    upstreamOrigin.search ||
    upstreamOrigin.hash ||
    !apiKey ||
    !appOrigin ||
    !sessionToken ||
    !endUserId
  ) {
    throw new Error("缺少有效的代理配置");
  }
  const upstreamPrefix = upstreamOrigin.pathname.replace(/\/+$/u, "");
  const sessionCookie = `hoox_demo_session=${encodeURIComponent(sessionToken)}`;
  return async (request, response) => {
    try {
      const origin = request.headers.origin;
      const safeReadWithoutOrigin =
        request.method === "GET" &&
        origin === undefined &&
        request.headers["sec-fetch-site"] === "same-origin" &&
        request.headers.host === configuredOrigin.host;
      if (origin !== configuredOrigin.origin && !safeReadWithoutOrigin)
        return writeV1Error(response, 403, "FORBIDDEN", "同源请求校验失败");
      if (request.method === "POST" && request.url === "/demo-session") {
        response.writeHead(204, {
          "set-cookie": `${sessionCookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
          "cache-control": "no-store",
        });
        return response.end();
      }
      if (!request.url?.startsWith("/hoox/v1/"))
        return writeV1Error(response, 404, "NOT_FOUND", "未找到");
      let cookies;
      try {
        cookies = new Map(
          (request.headers.cookie ?? "").split(";").map((item) => {
            const separator = item.indexOf("=");
            return separator < 0
              ? [item.trim(), ""]
              : [
                  item.slice(0, separator).trim(),
                  decodeURIComponent(item.slice(separator + 1).trim()),
                ];
          }),
        );
      } catch {
        return writeV1Error(response, 400, "INVALID_REQUEST", "Cookie 格式无效");
      }
      if (cookies.get("hoox_demo_session") !== sessionToken)
        return writeV1Error(response, 401, "UNAUTHORIZED", "请先建立示例会话");
      if (!["GET", "POST", "PUT", "DELETE"].includes(request.method ?? ""))
        return writeV1Error(response, 405, "INVALID_REQUEST", "方法不支持");
      const target = new URL(
        `${upstreamOrigin.origin}${upstreamPrefix}${request.url.slice("/hoox".length)}`,
      );
      if (!target.pathname.startsWith(`${upstreamPrefix}/v1/`))
        return writeV1Error(response, 400, "INVALID_REQUEST", "请求路径无效");
      const headers = new Headers({
        accept: request.headers.accept ?? "application/json",
        authorization: `Bearer ${apiKey}`,
        "hoox-end-user": endUserId,
      });
      for (const name of [
        "content-type",
        "idempotency-key",
        "last-event-id",
        "x-file-name",
        "x-file-media-type",
      ]) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      const controller = new AbortController();
      request.on("aborted", () => controller.abort());
      response.on("close", () => {
        if (!response.writableEnded) controller.abort();
      });
      try {
        const upstream = await fetcher(target, {
          method: request.method,
          headers,
          ...(request.method === "GET" ? {} : { body: Readable.toWeb(request), duplex: "half" }),
          signal: controller.signal,
          redirect: "manual",
        });
        if (upstream.status >= 300 && upstream.status < 400)
          return writeV1Error(response, 502, "DEPENDENCY_UNAVAILABLE", "上游重定向被拒绝", false);
        const forwarded = new Headers();
        for (const name of ["content-type", "cache-control", "retry-after", "x-request-id"]) {
          const value = upstream.headers.get(name);
          if (value) forwarded.set(name, value);
        }
        response.writeHead(upstream.status, Object.fromEntries(forwarded));
        if (upstream.body) {
          try {
            await pipeline(Readable.fromWeb(upstream.body), response, {
              signal: controller.signal,
            });
          } catch {
            if (!response.destroyed && !response.writableEnded) response.destroy();
          }
        } else response.end();
      } catch {
        if (!response.headersSent)
          writeV1Error(response, 502, "DEPENDENCY_UNAVAILABLE", "上游暂时不可用", true);
        else response.destroy();
      }
    } catch {
      if (!response.headersSent) writeV1Error(response, 400, "INVALID_REQUEST", "请求格式无效");
      else if (!response.destroyed) response.destroy();
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const webRequire = createRequire(
    new URL("../../runtime-ts/apps/web/package.json", import.meta.url),
  );
  const { createServer: createViteServer } = await import(webRequire.resolve("vite"));
  const config = {
    apiOrigin: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
    apiKey: process.env.HOOX_API_KEY,
    appOrigin: process.env.APP_ORIGIN ?? "http://127.0.0.1:4173",
    sessionToken: process.env.DEMO_SESSION_TOKEN,
    endUserId: process.env.DEMO_END_USER_ID ?? "Demo:local-user",
  };
  const listenTarget = parseListenTarget(config.appOrigin);
  const agentDefinitionId = process.env.HOOX_AGENT_ID?.trim() || "agent_REPLACE_WITH_PUBLISHED_ID";
  const proxy = createHooxProxy(config);
  const workspace = resolve(root, "../../runtime-ts");
  const vite = await createViteServer({
    root,
    define: {
      __HOOX_AGENT_ID__: JSON.stringify(agentDefinitionId),
    },
    resolve: {
      alias: [
        {
          find: "@hoox/chat-ui/styles.css",
          replacement: resolve(workspace, "packages/chat-ui/styles.css"),
        },
        {
          find: "@hoox/chat-ui",
          replacement: resolve(workspace, "packages/chat-ui/dist/index.js"),
        },
        { find: "@hoox/sdk", replacement: resolve(workspace, "packages/sdk/dist/index.js") },
        {
          find: "@hoox/ui-theme/theme.css",
          replacement: resolve(workspace, "packages/ui-theme/theme.css"),
        },
        { find: "react-dom", replacement: resolve(workspace, "apps/web/node_modules/react-dom") },
        { find: "react", replacement: resolve(workspace, "apps/web/node_modules/react") },
      ],
      dedupe: ["react", "react-dom"],
    },
    server: {
      middlewareMode: true,
      allowedHosts: [...new Set(["127.0.0.1", "localhost", listenTarget.host])],
    },
    appType: "spa",
  });
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/hoox/") || request.url === "/demo-session") {
      void proxy(request, response).catch(() => {
        if (!response.headersSent) {
          writeV1Error(response, 500, "INTERNAL", "代理请求失败", true);
        } else if (!response.destroyed) response.destroy();
      });
    } else {
      void vite.middlewares(request, response, () => response.writeHead(404).end());
    }
  });
  server.listen(listenTarget.port, listenTarget.host, () =>
    console.log(`Chat embed demo: ${listenTarget.origin}`),
  );
}
