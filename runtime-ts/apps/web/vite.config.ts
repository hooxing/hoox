import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, loadEnv } from "vite";
import { userAppClosed } from "./user-app-gate.mjs";
import { landingHtml } from "./landing-html.mjs";
import { resolveApiTarget } from "./src/config.js";

// 代理不得把远程安装请求伪装成本地回环；保留 Host 并标记原始远程来源。
export function preserveInstallationSource(
  proxyRequest: ClientRequest,
  request: IncomingMessage,
): void {
  const address = request.socket.remoteAddress;
  if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") {
    proxyRequest.setHeader("x-forwarded-for", address ?? "unknown");
  }
}

export function serveWorkspaceShell(apiOrigin: string) {
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (request.method === "GET" || request.method === "HEAD") {
      const target = request.url ?? "/";
      const url = target.startsWith("/") ? URL.parse(`http://127.0.0.1${target}`) : null;
      if (url) {
        let pathname = url.pathname;
        try {
          pathname = posix.normalize(decodeURIComponent(pathname).replace(/\\/gu, "/"));
        } catch {
          /* Vite 处理非法编码。 */
        }
        const isApp =
          pathname === "/app" ||
          pathname.startsWith("/app/") ||
          pathname === "/join" ||
          pathname === "/join/" ||
          pathname === "/workspace.html";
        const isLanding =
          pathname === "/" ||
          pathname === "/index.html" ||
          pathname === "/en" ||
          pathname === "/en/" ||
          pathname === "/en/index.html";
        if ((isApp || isLanding) && (await userAppClosed(apiOrigin))) {
          response.writeHead(404, { "Cache-Control": "no-store" }).end();
          return;
        }
        if (pathname === "/en") {
          response.writeHead(308, { Location: `/en/${url.search}` }).end();
          return;
        }
        if (isApp || (isLanding && url.searchParams.has("error"))) {
          request.url = `/workspace.html${url.search}`;
        }
      }
    }
    next();
  };
}

function bypassInternalApi(request: IncomingMessage): false | undefined {
  try {
    const target = decodeURIComponent(request.url?.slice(4).split("?", 1)[0] ?? "");
    const path = posix.normalize(`/${target.replace(/\\/gu, "/")}`);
    return /^\/internal(?:[/?;#]|$)/iu.test(path) ? false : undefined;
  } catch {
    return false;
  }
}

export default defineConfig(({ mode, command }) => {
  // loadEnv 同时读取 .env 文件与进程环境中的 VITE_ 前缀变量，进程环境优先。
  const target = resolveApiTarget(loadEnv(mode, process.cwd(), "VITE_"));
  return {
    worker: { format: "es" },
    // 文件预览通过动态 import 加载下列依赖（含 Worker 内的 exceljs）。冷缓存下若等到用户点击才被 Vite 发现，
    // 会触发一次整页重载并丢失预览面板；预先打包可让依赖在启动时就绪。
    optimizeDeps: {
      include: [
        "exceljs",
        "jszip",
        "docx-preview",
        "@aiden0z/pptx-renderer",
        "html-to-image",
        "pdfjs-dist",
      ],
    },
    plugins: [
      react(),
      ...(command === "serve" ? [landingHtml()] : []),
      {
        name: "web-asset-licenses",
        generateBundle(options) {
          if (options.format === "es" && this.environment?.config.build.ssr) return;
          this.emitFile({
            type: "asset",
            fileName: "licenses/fluent-emoji-animals.txt",
            source: readFileSync(
              new URL("../../vendor/fluent-emoji-animals/LICENSE", import.meta.url),
            ),
          });
        },
      },
      {
        name: "hoox-workspace-shell",
        configureServer(server) {
          server.middlewares.use(serveWorkspaceShell(target));
        },
        configurePreviewServer(server) {
          server.middlewares.use(serveWorkspaceShell(target));
        },
      },
    ],
    publicDir: resolve(import.meta.dirname, "../../public"),
    server: {
      proxy: {
        "/landing-preview/admin.html": {
          target: "http://127.0.0.1:4174",
          rewrite: (path) => `/admin${path}`,
        },
        "/admin": {
          target: "http://127.0.0.1:4174",
          changeOrigin: false,
          ws: true,
          configure: (proxy) => {
            proxy.on("proxyReq", preserveInstallationSource);
          },
        },
        "/v1/admin": { target: "http://127.0.0.1:3003", changeOrigin: false },
        "/api": {
          target,
          changeOrigin: false,
          configure: (proxy) => {
            proxy.on("proxyReq", preserveInstallationSource);
          },
          bypass: bypassInternalApi,
          rewrite: (path) => path.replace(/^\/api/u, ""),
        },
      },
    },
    preview: { port: 4173 },
  };
});
