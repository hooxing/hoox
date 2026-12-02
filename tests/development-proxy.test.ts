import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi, afterEach } from "vitest";
import webConfig, {
  preserveInstallationSource as webSource,
  serveWorkspaceShell,
} from "../runtime-ts/apps/web/vite.config.js";
import adminConfig, {
  preserveInstallationSource as adminSource,
} from "../runtime-ts/apps/admin-web/vite.config.js";

describe.each([
  ["工作台", webSource],
  ["后台", adminSource],
] as const)("%s 开发代理安装来源", (_name, preserve) => {
  it.each(["192.0.2.1", "::ffff:192.0.2.1", undefined])(
    "远程或未知 socket %s 不能被代理洗为本地请求",
    (remoteAddress) => {
      const setHeader = vi.fn();
      preserve(
        { setHeader } as unknown as ClientRequest,
        { socket: { remoteAddress }, headers: { host: "127.0.0.1" } } as unknown as IncomingMessage,
      );
      expect(setHeader).toHaveBeenCalledWith("x-forwarded-for", remoteAddress ?? "unknown");
    },
  );
  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])(
    "真实回环 %s 允许无令牌安装",
    (remoteAddress) => {
      const setHeader = vi.fn();
      preserve(
        { setHeader } as unknown as ClientRequest,
        { socket: { remoteAddress } } as unknown as IncomingMessage,
      );
      expect(setHeader).not.toHaveBeenCalled();
    },
  );
});

describe.each([
  ["工作台", webConfig],
  ["后台", adminConfig],
] as const)("%s 开发代理内部 API", (_name, config) => {
  const proxy = config({ mode: "test", command: "serve" }).server?.proxy?.["/api"];
  if (typeof proxy !== "object" || !proxy.bypass) throw new Error("缺少 API 代理门控");
  const check = (url: string) =>
    proxy.bypass?.({ url } as IncomingMessage, {} as ServerResponse, proxy);

  it.each([
    "/api/internal",
    "/api/internal/evaluation-command",
    "/api/internal/evaluation-attachment-command?x=1",
    "/api//%69nternal%2Fevaluation-attachment-command",
    "/api/v1/../internal/evaluation-attachment-command",
  ])("不转发 %s", async (url) => {
    expect(await check(url)).toBe(false);
  });

  it.each(["/api/v1/playground/runs", "/api/api/auth/sign-in/email", "/api/ready"])(
    "继续转发 %s",
    async (url) => {
      expect(await check(url)).toBeUndefined();
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("工作台开发与预览入口", () => {
  it.each([
    "/",
    "/app",
    "/index.html",
    "/workspace.html",
    "/app%2F新会话",
    "/%2Findex.html",
    "//index.html",
    "/app%2F..%2Fworkspace.html",
  ])("关闭时同等处理页面路径 %s", async (url) => {
    const fetcher = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetcher);
    const end = vi.fn();
    const writeHead = vi.fn(() => ({ end }));
    const next = vi.fn();
    await serveWorkspaceShell("http://127.0.0.1:3000")(
      { method: "HEAD", url } as IncomingMessage,
      { writeHead } as unknown as ServerResponse,
      next,
    );
    expect(writeHead).toHaveBeenCalledWith(404, { "Cache-Control": "no-store" });
    expect(end).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it("开放时保留工作台查询参数，静态资源不查用户端设置", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const middleware = serveWorkspaceShell("http://127.0.0.1:3000");
    const page = { method: "GET", url: "/app?thread=example" };
    const next = vi.fn();
    await middleware(page as IncomingMessage, {} as ServerResponse, next);
    expect(page.url).toBe("/workspace.html?thread=example");
    const asset = { method: "GET", url: "/assets/entry.js" };
    await middleware(asset as IncomingMessage, {} as ServerResponse, next);
    expect(asset.url).toBe("/assets/entry.js");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledTimes(2);
  });
});
