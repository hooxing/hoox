import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const launch = {
  expectedContentVersion: 1,
  maxConcurrency: 1,
  targets: [{ definitionId: "agent_example", revisionId: "revision_example" }],
};
const notFound = () =>
  Response.json(
    { version: "v1", requestId: "req_missing", error: { code: "NOT_FOUND", retryable: false } },
    { status: 404 },
  );

async function run(args: string[], fetcher: typeof fetch, input: unknown = {}) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    env,
    fetcher,
    readFile: async () => JSON.stringify(input),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

describe("评测发起的输入", () => {
  it.each(["preview", "start"])("eval %s 缺字段时一次列全且不发请求", async (action) => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await run(
      ["eval", action, "suite_example", "--input", "in.json", "--json"],
      fetcher,
      { targets: [{ definitionId: "agent_example" }] },
    );
    expect(result.code).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.parse(result.stdout).error.errors).toEqual(
      expect.arrayContaining(
        ["/expectedContentVersion", "/maxConcurrency", "/targets/0/revisionId"].map((path) => ({
          path,
          code: "REQUIRED",
          message: "缺少必填项",
        })),
      ),
    );
  });

  it("字段齐全时取值仍交给服务端校验", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ version: "v1", requestId: "req_example", data: { estimate: null } }),
    );
    const result = await run(
      ["eval", "preview", "suite_example", "--input", "in.json", "--json"],
      fetcher,
      { ...launch, maxConcurrency: 99 },
    );
    expect(result.code).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    [["eval", "preview"], "必填：expectedContentVersion"],
    [["eval", "start"], "必填：expectedContentVersion"],
    [["eval", "add-cases"], "--input <cases.jsonl|cases.json>"],
    [["eval", "update"], "hoox eval save-cases"],
  ])("%j 的帮助说明输入", async (command, expected) => {
    const result = await run([...command, "--help"], vi.fn<typeof fetch>());
    expect(result.stdout).toContain(expected);
  });
});

it("顶部帮助的退出码包含等待时被中断的 130 和 143", async () => {
  const result = await run(["--help"], vi.fn<typeof fetch>());
  expect(result.stdout).toContain("130 等待时按 Ctrl+C，143 等待时收到终止信号（SIGTERM）");
  expect(result.stdout).toContain("任务不受影响、仍在后台执行");
});

describe("找不到对象时的报错", () => {
  it.each([
    [
      ["eval", "case", "suite_example", "batch_example", "case_example"],
      "评测集、评测批次或评测用例",
    ],
    [["screening", "status", "tenant_example", "batch_example"], "指定的筛查批次"],
    [["playground", "status", "tenant_example", "run_example"], "指定的运行"],
    [["agent", "revision", "agent_example", "revision_example"], "指定的 Agent 或 Agent 版本。"],
  ])("%j 说明找的是哪类对象，默认输出带 requestId，退出码 2", async (args, kinds) => {
    const result = await run(
      args,
      vi.fn<typeof fetch>(async () => notFound()),
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("NOT_FOUND: 找不到");
    expect(result.stderr).toContain(kinds);
    expect(result.stderr).toContain("requestId: req_missing\n");
  });

  it("请求体引用对象时一并说明", async () => {
    const result = await run(
      ["eval", "preview", "suite_example", "--input", "in.json"],
      vi.fn<typeof fetch>(async () => notFound()),
      launch,
    );
    expect(result.stderr).toContain("指定的评测集，或请求内容里引用的 Agent、版本或用例");
  });

  it("没有错误信封的 404 不说成对象找不到", async () => {
    const result = await run(
      ["eval", "suite", "suite_example"],
      vi.fn<typeof fetch>(async () => new Response("missing", { status: 404 })),
    );
    expect(result.stderr).not.toContain("找不到");
  });

  it("pull 的报错也带 requestId", async () => {
    const result = await run(
      ["pull", "agent_example"],
      vi.fn<typeof fetch>(async () => notFound()),
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("找不到指定的 Agent 或版本");
    expect(result.stderr).toContain("requestId: req_missing\n");
  });
});

it.each(["start", "status"])("screening %s 的回执同时给出 batchId 和 id", async (action) => {
  const args =
    action === "start"
      ? ["screening", "start", "--input", "in.json", "--json"]
      : ["screening", "status", "tenant_example", "batch_example", "--json"];
  const result = await run(
    args,
    vi.fn<typeof fetch>(async () =>
      Response.json({
        version: "v1",
        requestId: "req_example",
        data: { id: "batch_example", total: 1 },
      }),
    ),
  );
  expect(JSON.parse(result.stdout).data).toMatchObject({
    id: "batch_example",
    batchId: "batch_example",
  });
});

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe.skipIf(process.platform === "win32")("--wait 被中断", () => {
  it.each(["SIGINT", "SIGTERM"] as const)(
    "收到 %s 时给出续查命令后按该信号退出",
    async (signal) => {
      let requested = () => {};
      const firstRequest = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const server = createServer((_, response) => {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_example",
            data: { run: { status: "running" } },
          }),
        );
        requested();
      });
      const origin = await listen(server);
      try {
        const child = spawn(
          process.execPath,
          [
            fileURLToPath(new URL("../dist/hoox.js", import.meta.url)),
            "playground",
            "status",
            "tenant_example",
            "run_example",
            "--wait",
          ],
          { env: { ...process.env, HOOX_LANG: "zh", HOOX_URL: origin, HOOX_TOKEN: "placeholder" } },
        );
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        const closed = new Promise<NodeJS.Signals | null>((resolve) =>
          child.on("close", (_, received) => resolve(received)),
        );
        await firstRequest;
        child.kill(signal);
        expect(await closed).toBe(signal);
        expect(stderr).toContain(
          "继续查看：hoox playground status tenant_example run_example --wait\n",
        );
        expect(stderr).toContain("任务不受影响");
      } finally {
        server.close();
        server.closeAllConnections();
      }
    },
    20_000,
  );
});
