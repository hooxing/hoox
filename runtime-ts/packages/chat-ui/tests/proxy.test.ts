import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HooxClient, type HooxError } from "@hoox/sdk";
import { createHooxProxy, parseListenTarget } from "../../../../examples/chat-embed/server.mjs";

describe("示例同源代理", () => {
  let server: ReturnType<typeof createServer> | undefined;

  afterEach(async () => {
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  it("转发时保留上游 /api 前缀与查询参数", async () => {
    const fetcher = vi.fn<typeof fetch>(async (target) => {
      expect(String(target)).toBe("https://hoox.example.invalid/api/v1/threads?limit=2");
      return Response.json({ version: "v1", data: { items: [] } });
    });
    let proxy: ReturnType<typeof createHooxProxy>;
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const appOrigin = `http://127.0.0.1:${address.port}`;
    proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid/api/",
      apiKey: "server-only-key",
      appOrigin,
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher,
    });
    const response = await fetch(`${appOrigin}/hoox/v1/threads?limit=2`, {
      headers: { origin: appOrigin, cookie: "hoox_demo_session=session-placeholder" },
    });
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("示例环境变量契约与占位配置保持同步", async () => {
    const example = await readFile(
      fileURLToPath(new URL("../../../../examples/chat-embed/.env.example", import.meta.url)),
      "utf8",
    );
    const entries = Object.fromEntries(
      example
        .trim()
        .split("\n")
        .map((line) => {
          const separator = line.indexOf("=");
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
    expect(Object.keys(entries).sort()).toEqual(
      [
        "APP_ORIGIN",
        "DEMO_END_USER_ID",
        "DEMO_SESSION_TOKEN",
        "HOOX_AGENT_ID",
        "HOOX_API_KEY",
        "HOOX_API_ORIGIN",
      ].sort(),
    );
    expect(entries.HOOX_API_KEY).toMatch(/^REPLACE_WITH_/u);
    expect(entries.DEMO_SESSION_TOKEN).toMatch(/^REPLACE_WITH_/u);
    expect(entries.HOOX_AGENT_ID).toContain("REPLACE_WITH_");
  });

  it("忽略浏览器凭据并由代理绑定终端用户", async () => {
    const fetcher = vi.fn(async (_input: URL, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer server-only-key");
      expect(new Headers(init.headers).get("hoox-end-user")).toBe("Customer:server-session");
      expect(new Headers(init.headers).get("x-api-key")).toBeNull();
      return Response.json({ version: "v1", requestId: "request", data: { items: [] } });
    });
    let proxy: ReturnType<typeof createHooxProxy>;
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const target = `http://127.0.0.1:${address.port}`;
    const appOrigin = target;
    proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid",
      apiKey: "server-only-key",
      appOrigin,
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher,
    });
    const login = await fetch(`${target}/demo-session`, {
      method: "POST",
      headers: { origin: appOrigin },
    });
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    const response = await fetch(`${target}/hoox/v1/agents`, {
      headers: {
        cookie: cookie ?? "",
        "sec-fetch-site": "same-origin",
        authorization: "Bearer browser-injected-key",
        "hoox-end-user": "Customer:forged-user",
        "x-api-key": "browser-key",
      },
    });
    expect(login.status).toBe(204);
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("拒绝畸形 Cookie 且不产生未处理异常", async () => {
    let proxy: ReturnType<typeof createHooxProxy>;
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const appOrigin = `http://127.0.0.1:${address.port}`;
    proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid",
      apiKey: "server-only-key",
      appOrigin,
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher: vi.fn(),
    });
    const response = await fetch(`${appOrigin}/hoox/v1/agents`, {
      headers: { origin: appOrigin, cookie: "hoox_demo_session=%E0%A4%A" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      version: "v1",
      requestId: expect.stringMatching(/^proxy_/u),
      error: {
        code: "INVALID_REQUEST",
        message: "Cookie 格式无效",
        retryable: false,
      },
    });
  });

  it("捕获上游响应头后的流错误，不使代理服务器崩溃", async () => {
    let proxy: ReturnType<typeof createHooxProxy>;
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const appOrigin = `http://127.0.0.1:${address.port}`;
    let upstreamCalls = 0;
    proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid",
      apiKey: "server-only-key",
      appOrigin,
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher: async () => {
        upstreamCalls += 1;
        if (upstreamCalls > 1) return Response.json({ version: "v1", requestId: "req", data: {} });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
              queueMicrotask(() => controller.error(new Error("private upstream failure")));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const cookie = `hoox_demo_session=${encodeURIComponent("session-placeholder")}`;
    try {
      const failed = await fetch(`${appOrigin}/hoox/v1/agents`, {
        headers: { origin: appOrigin, cookie },
      });
      expect([200, 502]).toContain(failed.status);
    } catch {
      // 上游在响应体中断开时，代理可关闭不完整的下游连接。
    }
    const next = await fetch(`${appOrigin}/hoox/v1/agents`, {
      headers: { origin: appOrigin, cookie },
    });
    expect(next.status).toBe(200);
  });

  it("拒绝跨源请求且不会把请求转发到上游", async () => {
    const fetcher = vi.fn();
    const proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid",
      apiKey: "server-only-key",
      appOrigin: "http://127.0.0.1:4173",
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher,
    });
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const response = await fetch(`http://127.0.0.1:${address.port}/hoox/v1/agents`, {
      headers: { origin: "https://attacker.invalid" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      version: "v1",
      requestId: expect.stringMatching(/^proxy_/u),
      error: {
        code: "FORBIDDEN",
        message: "同源请求校验失败",
        retryable: false,
      },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("从 APP_ORIGIN 解析监听主机与端口", () => {
    expect(parseListenTarget("http://127.0.0.1:4321")).toEqual({
      host: "127.0.0.1",
      port: 4321,
      origin: "http://127.0.0.1:4321",
    });
    expect(parseListenTarget("https://embed.example.invalid/")).toEqual({
      host: "embed.example.invalid",
      port: 443,
      origin: "https://embed.example.invalid",
    });
    expect(() => parseListenTarget("ftp://127.0.0.1:4173")).toThrow("APP_ORIGIN");
  });

  it("放行 PUT 请求转发并在未建立会话时返回 SDK 可解析的 v1 错误信封", async () => {
    const fetcher = vi.fn<typeof fetch>(async (target, init) => {
      expect(String(target)).toBe(
        "https://hoox.example.invalid/api/v1/threads/thread_1/runs/run_1/feedback",
      );
      expect(init?.method).toBe("PUT");
      return Response.json({
        version: "v1",
        requestId: "req_1",
        data: { rating: "up" },
      });
    });
    let proxy: ReturnType<typeof createHooxProxy>;
    server = createServer((request, response) => void proxy(request, response));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("代理测试服务器没有监听地址");
    const appOrigin = `http://127.0.0.1:${address.port}`;
    proxy = createHooxProxy({
      apiOrigin: "https://hoox.example.invalid/api",
      apiKey: "server-only-key",
      appOrigin,
      sessionToken: "session-placeholder",
      endUserId: "Customer:server-session",
      fetcher,
    });

    // 未登录请求返回 v1 错误信封并能被 @hoox/sdk 提取 code/message/status
    const sdkClient = new HooxClient({
      baseUrl: `${appOrigin}/hoox`,
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          headers: { ...Object.fromEntries(new Headers(init?.headers)), origin: appOrigin },
        }),
    });
    await expect(sdkClient.listAgents()).rejects.toMatchObject({
      name: "HooxError",
      status: 401,
      code: "UNAUTHORIZED",
      message: "请先建立示例会话",
      retryable: false,
    } satisfies Partial<HooxError>);

    // 携带有效会话 Cookie 的 PUT 请求被正常放行
    const putResponse = await fetch(`${appOrigin}/hoox/v1/threads/thread_1/runs/run_1/feedback`, {
      method: "PUT",
      headers: {
        origin: appOrigin,
        cookie: "hoox_demo_session=session-placeholder",
        "content-type": "application/json",
      },
      body: JSON.stringify({ rating: "up" }),
    });
    expect(putResponse.status).toBe(200);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
