import { describe, expect, it, vi } from "vitest";
import { HooxAdminClient } from "../src/admin.js";

const baseUrl = "https://admin.example.invalid";
const token = "placeholder-admin-token";
const ok = () => Response.json({ version: "v1", requestId: "req_example", data: {} });

describe("管理 SDK", () => {
  it("从生成契约发送筛查查询，编码路径并保留查询值", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => ok());
    const client = new HooxAdminClient({ baseUrl, token, fetch: fetcher });
    await client.request("getRunTrajectory", {
      path: { tenantId: "tenant:example", runId: "run_example" },
      query: { attemptId: "attempt_example", cursor: "next+page" },
    });
    const [url, request] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `${baseUrl}/v1/admin/control/runs/tenant%3Aexample/run_example/trajectory?attemptId=attempt_example&cursor=next%2Bpage`,
    );
    expect(request).toMatchObject({ method: "GET", redirect: "error" });
    expect(new Headers(request?.headers).get("authorization")).toBe(`Bearer ${token}`);
  });

  it("向工作台 API 发出带幂等键的 Playground 写入，结构化报告失败", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          version: "v1",
          requestId: "req_example",
          error: { code: "TRANSACTION_OUTCOME_UNKNOWN", retryable: false, message: "敏感上游信息" },
        },
        { status: 500 },
      ),
    );
    const client = new HooxAdminClient({ baseUrl, token, fetch: fetcher });
    const body = { definitionId: "agent_example", revisionId: "rev_example", message: "办事指南" };
    await expect(
      client.request("startPlaygroundRun", {
        headers: { "idempotency-key": "key_example" },
        body,
      }),
    ).rejects.toMatchObject({
      code: "TRANSACTION_OUTCOME_UNKNOWN",
      status: 500,
      requestId: "req_example",
      retryable: false,
      message: "管理 API 未能完成请求",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, request] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${baseUrl}/api/v1/playground/runs`);
    expect(new Headers(request?.headers).get("idempotency-key")).toBe("key_example");
    expect(request?.body).toBe(JSON.stringify(body));
  });

  it("返回 YAML 原文并拒绝把令牌发到明文远程地址", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response("schemaVersion: 1", {
          headers: { "content-type": "application/yaml; charset=utf-8" },
        }),
    );
    const input = { path: { definitionId: "agent_example", revisionId: "rev_example" } };
    const client = new HooxAdminClient({ baseUrl, token, fetch: fetcher });
    await expect(client.request("exportAgentRevision", input)).resolves.toBe("schemaVersion: 1");
    const unsafeClient = new HooxAdminClient({
      baseUrl: "http://admin.example.invalid",
      token,
      fetch: fetcher,
    });
    await expect(unsafeClient.request("exportAgentRevision", input)).rejects.toMatchObject({
      code: "INVALID_URL",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
