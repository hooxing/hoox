import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { AliyunSandboxGateway } from "./aliyun-gateway.js";
import { E2BSandboxGateway } from "./e2b-gateway.js";
import { TencentAgsSandboxGateway } from "./tencent-ags-gateway.js";

const requireFromHere = createRequire(import.meta.url);
const e2bRequire = createRequire(requireFromHere.resolve("e2b"));
const undici8 = e2bRequire("undici8") as {
  Agent: { prototype: { dispatch(options: { origin?: string | URL }, handler: unknown): boolean } };
};

describe.each([
  { provider: "e2b", Gateway: E2BSandboxGateway, domain: "sandbox.example.invalid" },
  { provider: "tencent-ags", Gateway: TencentAgsSandboxGateway, domain: "sandbox.example.invalid" },
  { provider: "aliyun", Gateway: AliyunSandboxGateway, domain: "cn-beijing.sandbox.aliyuncs.com" },
])("$provider 创建响应丢失后的 HTTP 对账", ({ Gateway, provider, domain }) => {
  it.each([
    "wrong-id",
    "missing-id",
    "wrong-uuid",
    "missing-uuid",
    "duplicate-on-next-page",
    "next-page-error",
    "unique",
    "unique-on-next-page",
    "cancel-before-wrong-id",
  ])("%s", async (scenario) => {
    const abort = new AbortController();
    const cancelled = scenario === "cancel-before-wrong-id";
    const requests: string[] = [];
    const record = vi.fn();
    const paginated = scenario.includes("page");
    const unique = scenario.startsWith("unique");
    let metadata: Record<string, string> = {};
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = `${req.method} ${url.pathname}`;
      requests.push(route);
      res.setHeader("content-type", "application/json");
      if (route === "POST /sandboxes") {
        let body = "";
        for await (const chunk of req) body += chunk;
        metadata = JSON.parse(body).metadata;
        if (cancelled) abort.abort("worker_shutdown");
        res.writeHead(503).end(JSON.stringify({ message: "response lost" }));
        return;
      }
      const owned = { sandboxID: "owned", state: "paused", envdVersion: "0.2.0", metadata };
      if (route === "GET /v2/sandboxes") {
        if (url.searchParams.get("nextToken") === "page-two") {
          if (scenario === "next-page-error") res.writeHead(503).end("{}");
          else res.end(JSON.stringify([{ ...owned, sandboxID: unique ? "owned" : "other" }]));
          return;
        }
        if (paginated) res.setHeader("x-next-token", "page-two");
        const unrelated = { ...owned, sandboxID: "unrelated", metadata: {} };
        res.end(JSON.stringify([scenario === "unique-on-next-page" ? unrelated : owned]));
        return;
      }
      if (route === "GET /sandboxes/owned" || route === "POST /sandboxes/owned/connect") {
        res.end(
          JSON.stringify({
            ...owned,
            sandboxID:
              scenario === "wrong-id" || cancelled
                ? "other"
                : scenario === "missing-id"
                  ? undefined
                  : "owned",
            metadata:
              scenario === "wrong-uuid"
                ? { agentRuntimeCreateRequestId: "other" }
                : scenario === "missing-uuid"
                  ? undefined
                  : metadata,
          }),
        );
        return;
      }
      if (route === "DELETE /sandboxes/owned") res.writeHead(204).end();
      else res.writeHead(404).end("{}");
    });
    const observedOrigins: string[] = [];
    let dispatchSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("模拟服务未监听");
      const localOrigin = `http://127.0.0.1:${address.port}`;
      if (provider === "aliyun") {
        // 阿里云固定地域域名并忽略全局 E2B_API_URL；在传输层校验原始目标后改道到本地回环桩。
        vi.stubEnv("E2B_API_URL", "https://attacker.example.invalid");
        const originalDispatch = undici8.Agent.prototype.dispatch;
        dispatchSpy = vi.spyOn(undici8.Agent.prototype, "dispatch").mockImplementation(function (
          this: unknown,
          options,
          handler,
        ) {
          const origin = String(options.origin ?? "");
          observedOrigins.push(origin);
          if (origin !== `https://api.${domain}`) {
            throw new Error(`阿里云请求发往了非预期目标：${origin}`);
          }
          return originalDispatch.call(this, { ...options, origin: localOrigin }, handler);
        });
      } else {
        vi.stubEnv("E2B_API_URL", localOrigin);
      }
      vi.stubEnv("E2B_ACCESS_TOKEN", "");
      vi.stubEnv("E2B_DEBUG", "false");
      vi.stubEnv("E2B_VALIDATE_API_KEY", "false");
      const gateway = new Gateway({
        apiKey: "test-placeholder",
        domain,
        onUncertainLifecycle: record,
      });
      const result = await gateway
        .create({ templateId: "test-template" }, { signal: abort.signal })
        .catch((error: unknown) => error);
      if (cancelled) {
        expect(result).toMatchObject({ code: "CANCELLED", cause: { code: "UNKNOWN" } });
        await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
      }
      expect(requests).toEqual([
        "POST /sandboxes",
        "GET /v2/sandboxes",
        ...(paginated ? ["GET /v2/sandboxes"] : []),
        ...(!paginated || unique ? ["GET /sandboxes/owned"] : []),
        ...(unique ? ["DELETE /sandboxes/owned"] : []),
      ]);
      if (provider === "aliyun") {
        expect(observedOrigins.length).toBeGreaterThanOrEqual(requests.length);
        expect(new Set(observedOrigins)).toEqual(new Set([`https://api.${domain}`]));
      }
      expect(metadata.agentRuntimeCreateRequestId).toBeTruthy();
      if (unique) {
        expect(result).toMatchObject({ code: "UPSTREAM" });
        expect(record).not.toHaveBeenCalled();
      } else {
        const event = {
          providerKey: provider,
          requestId: metadata.agentRuntimeCreateRequestId,
          stage: paginated ? "create_response" : "cleanup_after_reconcile",
        };
        if (!cancelled) expect(result).toMatchObject({ code: "UNKNOWN", event });
        expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(event));
      }
    } finally {
      dispatchSpy?.mockRestore();
      vi.unstubAllEnvs();
      server.close();
      server.closeAllConnections();
    }
  });
});
