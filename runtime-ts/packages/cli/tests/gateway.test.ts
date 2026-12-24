import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const envelope = (data: unknown) =>
  Response.json({ version: "v1", requestId: "req_example", data });
const gatewayPage = (status: number) =>
  new Response("<html>gateway</html>", { status, headers: { "content-type": "text/html" } });
const backendError = (status: number, code: string, retryable: boolean) =>
  Response.json(
    { version: "v1", requestId: "req_example", error: { code, retryable } },
    { status },
  );

async function run(args: string[], fetcher: typeof fetch) {
  let stdout = "";
  let stderr = "";
  const sleeps: number[] = [];
  const code = await runCli([...args, "--json"], {
    env,
    fetcher,
    readFile: async () => JSON.stringify({ reason: "示例", expectedGeneration: 1 }),
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
    },
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, result: JSON.parse(stdout), stderr, sleeps };
}

const status = ["playground", "status", "tenant_example", "run_example"];
const running = () => envelope({ run: { status: "running" } });
const succeeded = () => envelope({ run: { status: "succeeded" } });
const decline = ["agent", "decline", "agent_example", "revision_example", "--input", "in.json"];

describe("部署期间的短暂网关错误", () => {
  it.each([502, 503, 504])("--wait 轮询遇 HTTP %i 退避后继续，不中断等待", async (code) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(running())
      .mockResolvedValueOnce(gatewayPage(code))
      .mockResolvedValueOnce(gatewayPage(code))
      .mockResolvedValueOnce(succeeded());
    const output = await run([...status, "--wait"], fetcher);
    expect(output.code).toBe(0);
    expect(output.sleeps).toEqual([2500, 1000, 2000]);
    expect(output.stderr).toContain(`HTTP ${code}`);
  });

  it("持续故障在固定次数后报错并标为可重试", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => gatewayPage(502));
    const output = await run([...status, "--wait"], fetcher);
    expect(output.code).toBe(4);
    expect(fetcher).toHaveBeenCalledTimes(7);
    expect(output.sleeps).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000]);
    expect(output.result.error).toMatchObject({
      code: "HTTP_502",
      retryable: true,
      nextOperation: "hoox playground status tenant_example run_example --wait",
    });
    expect(output.result.error.message).toContain(
      "恢复后继续等待：hoox playground status tenant_example run_example --wait",
    );
  });

  it("带幂等键的写操作用同一键和正文重试", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(gatewayPage(502))
      .mockResolvedValueOnce(envelope({ id: "revision_example" }));
    const output = await run([...decline, "--idempotency-key", "key-example-0001"], fetcher);
    expect(output.code).toBe(0);
    const sent = fetcher.mock.calls.map(([, init]) => [
      new Headers(init?.headers).get("idempotency-key"),
      init?.body,
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("带幂等键的写操作重试用尽后给出原幂等键", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => gatewayPage(503));
    const output = await run([...decline, "--idempotency-key", "key-example-0001"], fetcher);
    expect(output.result.error).toMatchObject({
      retryable: true,
      idempotencyKey: "key-example-0001",
    });
    expect(output.result.error.message).toContain("--idempotency-key key-example-0001");
  });

  it("没有幂等键的写操作只请求一次", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => gatewayPage(502));
    const output = await run(["eval", "cancel", "suite_example", "batch_example"], fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(output.result.error).toMatchObject({ retryable: false });
    expect(output.result.error.message).toContain("写入结果未知");
  });

  it("后台信封声明不可重试时照办", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => backendError(503, "NOT_CONFIGURED", false));
    const output = await run(status, fetcher);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(output.result.error).toMatchObject({ code: "NOT_CONFIGURED", retryable: false });
  });
});

describe("入口直接返回的 401", () => {
  const rejected = (probe: () => Response) =>
    vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith("/agent-access") ? probe() : gatewayPage(401),
    );

  it.each([
    ["凭据仍有效时说明接口未开放", () => envelope({}), 4, "ENDPOINT_NOT_EXPOSED"],
    ["凭据失效时要求重新登录", () => backendError(401, "UNAUTHORIZED", false), 3, "UNAUTHORIZED"],
    ["无法确认时不下结论", () => gatewayPage(502), 4, "ENTRY_REJECTED"],
  ] as const)("%s", async (_, probe, exit, code) => {
    const output = await run(decline, rejected(probe));
    expect(output.code).toBe(exit);
    expect(output.result.error.code).toBe(code);
    expect(output.result.error.nextOperation).not.toBe("hoox auth status");
  });

  it("后台自己的 401 信封不再探测", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => backendError(401, "UNAUTHORIZED", false));
    const output = await run(decline, fetcher);
    expect(output.code).toBe(3);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
