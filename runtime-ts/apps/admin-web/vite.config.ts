import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix, resolve } from "node:path";
import type { ClientRequest, IncomingMessage } from "node:http";
import { defineConfig } from "vite";
import { resolveBuildInfo } from "./build-info.js";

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

function bypassInternalApi(request: IncomingMessage): false | undefined {
  try {
    const target = decodeURIComponent(request.url?.slice(4).split("?", 1)[0] ?? "");
    const path = posix.normalize(`/${target.replace(/\\/gu, "/")}`);
    return /^\/internal(?:[/?;#]|$)/iu.test(path) ? false : undefined;
  } catch {
    return false;
  }
}

export default defineConfig(() => {
  return {
    base: "/admin/",
    experimental: {
      renderBuiltUrl(_filename, { hostType }) {
        return hostType === "html" ? undefined : { relative: true };
      },
    },
    plugins: [
      react(),
      {
        name: "admin-asset-licenses",
        generateBundle() {
          const require = createRequire(import.meta.url);
          for (const family of ["geist", "jetbrains-mono"]) {
            this.emitFile({
              type: "asset",
              fileName: `licenses/${family}.txt`,
              source: readFileSync(require.resolve(`@fontsource-variable/${family}/LICENSE`)),
            });
          }
          this.emitFile({
            type: "asset",
            fileName: "licenses/lobe-provider-icons.txt",
            source: readFileSync(
              new URL("../../vendor/lobe-provider-icons/LICENSE", import.meta.url),
            ),
          });
          this.emitFile({
            type: "asset",
            fileName: "licenses/fluent-emoji-animals.txt",
            source: readFileSync(
              new URL("../../vendor/fluent-emoji-animals/LICENSE", import.meta.url),
            ),
          });
        },
      },
    ],
    define: { __HOOX_BUILD_INFO__: JSON.stringify(resolveBuildInfo(process.env)) },
    publicDir: resolve(import.meta.dirname, "../../public"),
    server: {
      host: "127.0.0.1",
      port: 4174,
      proxy: {
        "/api": {
          target: "http://127.0.0.1:3001",
          changeOrigin: false,
          configure: (proxy) => {
            proxy.on("proxyReq", preserveInstallationSource);
          },
          bypass: bypassInternalApi,
          rewrite: (path) => path.replace(/^\/api/u, ""),
        },
        "/v1/admin": {
          target: "http://127.0.0.1:3003",
          changeOrigin: true,
        },
      },
    },
    preview: { host: "127.0.0.1", port: 4174 },
  };
});
