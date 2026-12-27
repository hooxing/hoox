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
    "deferred-unique-on-next-page",
    "deferred-duplicate-on-next-page",
    "deferred-next-page-error",
    "deferred-wrong-id",
    "deferred-wrong-uuid",
    "deferred-authentication",
    "deferred-forbidden",
    "deferred-still-present",
    "deferred-unconfirmed",
    "deferred-in-use",
  ])("%s", async (testName) => {
    const deferred = testName.startsWith("deferred-");
    const scenario = testName.replace(/^deferred-/, "");
    const requestId = "a54b435e-2929-490a-a3ef-fda51cc916dd";
    let visible = !deferred;
    let deleted = false;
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
        if (!visible) return void res.end("[]");
        if (scenario === "authentication") return void res.writeHead(401).end('{"code":401}');
        if (scenario === "forbidden") return void res.writeHead(403).end('{"code":403}');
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
        if (deleted && scenario === "unconfirmed")
          return void res.writeHead(503).end('{"message":"not found"}');
        if (deleted) return void res.writeHead(404).end('{"code":404}');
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
      if (route === "DELETE /sandboxes/owned") {
        deleted =
          scenario !== "still-present" || requests.filter((item) => item === route).length > 1;
        res.writeHead(204).end();
      } else res.writeHead(404).end("{}");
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
        .create(
          { templateId: "test-template", ...(deferred && { threadCreateRequestId: requestId }) },
          { signal: abort.signal },
        )
        .catch((error: unknown) => error);
      if (deferred) {
        expect(result).toMatchObject({
          code: "UNKNOWN",
          event: { requestId, providerKey: provider },
        });
        expect(metadata.agentRuntimeCreateRequestId).toBe(requestId);
        expect(requests).toEqual(["POST /sandboxes"]);
        const authorize = vi.fn(async () => scenario !== "in-use");
        const input = { requestId, sandboxId: null, verified: false };
        expect(await gateway.reconcileCreate(input, authorize, 2000)).toBe("retry");
        expect(authorize).not.toHaveBeenCalled();
        visible = true;
        const outcome = await gateway.reconcileCreate(input, authorize, 2000);
        const expected = new Map([
          ["unique-on-next-page", "confirmed"],
          ["duplicate-on-next-page", "multiple"],
          ["next-page-error", "retry"],
          ["wrong-id", "identity"],
          ["wrong-uuid", "identity"],
          ["authentication", "authentication"],
          ["forbidden", "authentication"],
          ["still-present", "retry"],
          ["unconfirmed", "retry"],
          ["in-use", "in_use"],
        ]);
        expect(outcome).toBe(expected.get(scenario));
        expect(requests.filter((route) => route.startsWith("POST"))).toEqual(["POST /sandboxes"]);
        if (unique || scenario === "unconfirmed" || scenario === "still-present") {
          expect(authorize).toHaveBeenCalledExactlyOnceWith("owned");
          expect(requests.slice(-3)).toEqual([
            "GET /sandboxes/owned",
            "DELETE /sandboxes/owned",
            "GET /sandboxes/owned",
          ]);
          expect(
            await gateway.reconcileCreate(
              { ...input, sandboxId: "owned", verified: true },
              authorize,
              2000,
            ),
          ).toBe(scenario === "still-present" ? "confirmed" : outcome);
          expect(authorize).toHaveBeenCalledTimes(scenario === "still-present" ? 2 : 1);
          if (scenario === "still-present")
            expect(requests.slice(-5)).toEqual([
              "GET /sandboxes/owned",
              "GET /v2/sandboxes",
              "GET /sandboxes/owned",
              "DELETE /sandboxes/owned",
              "GET /sandboxes/owned",
            ]);
        } else {
          expect(authorize).toHaveBeenCalledTimes(scenario === "in-use" ? 1 : 0);
          expect(requests.some((route) => route.startsWith("DELETE"))).toBe(false);
        }
        return;
      }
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
