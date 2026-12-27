import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { E2BSandboxGateway } from "./e2b-gateway.js";
import { TencentAgsSandboxGateway } from "./tencent-ags-gateway.js";

describe.each([
  { provider: "e2b", Gateway: E2BSandboxGateway },
  { provider: "tencent-ags", Gateway: TencentAgsSandboxGateway },
])("$provider 创建响应丢失后的 HTTP 对账", ({ Gateway, provider }) => {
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
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("模拟服务未监听");
      vi.stubEnv("E2B_API_URL", `http://127.0.0.1:${address.port}`);
      vi.stubEnv("E2B_ACCESS_TOKEN", "");
      vi.stubEnv("E2B_DEBUG", "false");
      vi.stubEnv("E2B_VALIDATE_API_KEY", "false");
      const gateway = new Gateway({
        apiKey: "test-placeholder",
        domain: "sandbox.example.invalid",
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
      vi.unstubAllEnvs();
      server.close();
      server.closeAllConnections();
    }
  });
});
