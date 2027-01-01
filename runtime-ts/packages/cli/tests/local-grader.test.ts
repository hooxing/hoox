import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const suite = "/v1/admin/control/evaluation-suites/suite_loans";
const batch = `${suite}/batches/batch_loans`;
const receipt = (data: unknown) => Response.json({ version: "v1", requestId: "req_test", data });
const cases = [
  { id: "case_retry", name: "查询失败", termMonths: 24 },
  { id: "case_exact", name: "24 期", termMonths: 24 },
  { id: "case_wrong", name: "12 期", termMonths: 12 },
];
const grader = `
  const { name, toolCalls, turns, input, finalReply } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (turns.length!==2 || turns[0].input!==input || turns[1].finalReply!==finalReply) process.exit(98);
  if (process.env.HOOX_TOKEN || process.env.HOOX_CREDENTIAL_DIR) process.exit(99);
  if (name === "查询失败" && !process.argv.includes("--fixed")) {
    console.error("测试贷款表暂时不可用");
    process.exit(2);
  }
  const call = toolCalls.find(({ tool }) => tool === "create_loan");
  const loan = JSON.parse(process.env.TEST_LOANS)[call.idempotencyKey];
  const sent = JSON.parse(call.request.body);
  const matches = (row) => row?.customerRef === "C-2048" && row.amount === 80000 && row.termMonths === 24;
  const passed = matches(sent) && matches(loan) && call.response.status === 201;
  console.log(JSON.stringify({ passed, score: Number(passed), reason: passed ? "贷款记录一致" : "期数不符" }));
`;
const loan = (termMonths: number) => ({ customerRef: "C-2048", amount: 80000, termMonths });
const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "http://127.0.0.1:11994",
  HOOX_TOKEN: "placeholder",
  HOOX_CREDENTIAL_DIR: "/example/credentials",
  TEST_LOANS: JSON.stringify(
    Object.fromEntries(cases.map((row) => [row.id, loan(row.termMonths)])),
  ),
};

describe("eval run 本地脚本评分", () => {
  it("预检发起、等待、核对期数，修好脚本后同批覆盖判定", async () => {
    const saved = new Map<string, { passed: boolean; score?: number; reason: string }>();
    let polls = 0;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const { pathname, searchParams } = new URL(String(input));
      if (pathname.endsWith("/agent_loan/revisions")) {
        return receipt({ definition: { currentRevisionId: "rev_loan", status: "published" } });
      }
      if (pathname === suite) return receipt({ contentVersion: 2 });
      if (pathname === `${suite}/batch-preview` || pathname === `${suite}/batches`) {
        expect(JSON.parse(String(init?.body))).toEqual({
          expectedContentVersion: 2,
          maxConcurrency: 1,
          targets: [{ definitionId: "agent_loan", revisionId: "rev_loan" }],
        });
        if (pathname.endsWith("/batch-preview")) return receipt({ totalRuns: cases.length });
        expect(new Headers(init?.headers).get("idempotency-key")).toBe("loan-launch-test");
        return receipt({ batchId: "batch_loans" });
      }
      if (pathname === batch)
        return receipt({
          status: ++polls === 1 ? "running" : "completed",
          target: { definitionId: "agent_loan", revisionId: "rev_loan" },
          createdAt: "2026-01-01T00:00:00.000Z",
        });
      // 补充材料另有测试，这里只给最少的回执。
      if (pathname.endsWith("/v1/admin/control/runs")) return receipt({ items: [] });
      if (pathname.endsWith("/trajectory")) return receipt({ events: [], hasMore: false });
      if (pathname.endsWith("/artifacts")) return receipt({ items: [] });
      if (cases.some(({ id }) => pathname === `${batch}/cases/${id}`))
        return receipt({
          run: { tenantId: "tenant_me", runId: "run_loan", attempts: [{ attemptId: "att_loan" }] },
          metrics: {
            runUsage: { tokens: null, tokenCoverage: { state: "missing" } },
            averageLatencyMs: null,
            latencyCoverage: { state: "missing", samples: 0 },
          },
        });
      if (pathname === `${suite}/matrix`) {
        expect(searchParams.get("batchIds")).toBe("batch_loans");
        return receipt({
          rows: cases.map(({ id, name }) => ({
            name,
            caseId: id,
            cells: [
              {
                batchId: "batch_loans",
                outcome: !saved.has(id) ? "unknown" : saved.get(id)?.passed ? "passed" : "failed",
              },
            ],
          })),
        });
      }
      const row = cases.find(({ id }) => pathname.startsWith(`${batch}/cases/${id}/`));
      if (!row) throw new Error("unexpected evaluation request");
      if (pathname.endsWith("/grader-evidence")) {
        return receipt({
          name: row.name,
          input: "请帮客户申请 8 万元贷款，分 24 期。",
          finalReply: "已提交。",
          turns: [
            { input: "请帮客户申请 8 万元贷款，分 24 期。", finalReply: "确认提交吗？" },
            { input: "确认", finalReply: "已提交。" },
          ],
          toolCalls: [
            {
              tool: "create_loan",
              idempotencyKey: row.id,
              request: {
                method: "POST",
                path: "/loans",
                body: JSON.stringify(loan(row.termMonths)),
              },
              response: { status: 201, body: "{}" },
            },
          ],
        });
      }
      expect(pathname).toBe(`${batch}/cases/${row.id}/local-grader-verdict`);
      const verdict = JSON.parse(String(init?.body));
      saved.set(row.id, verdict);
      return receipt({ outcome: verdict.passed ? "passed" : "failed", score: verdict.score });
    });
    const stdout = vi.fn();
    const stderr = vi.fn();
    const deps = { env, fetcher, stdout, stderr, sleep: async () => undefined };
    expect(
      await runCli(
        [
          "eval",
          "run",
          "suite_loans",
          "--agent",
          "agent_loan",
          "--json",
          "--idempotency-key",
          "loan-launch-test",
          "--",
          process.execPath,
          "-e",
          grader,
        ],
        deps,
      ),
      JSON.stringify({ stdout: stdout.mock.calls.at(-1), stderr: stderr.mock.calls.at(-1) }),
    ).toBe(7);
    const firstPayload = JSON.parse(stdout.mock.calls[0]?.[0]);
    expect(firstPayload.ok).toBe(false);
    expect(firstPayload.data.items).toMatchObject([
      {
        caseId: "case_retry",
        name: "查询失败",
        outcome: "unknown",
        scriptOutcome: "unknown",
        scriptError: "exit",
      },
      {
        caseId: "case_exact",
        name: "24 期",
        outcome: "passed",
        scriptVerdict: { passed: true, score: 1, reason: "贷款记录一致" },
      },
      {
        caseId: "case_wrong",
        name: "12 期",
        outcome: "failed",
        scriptVerdict: { passed: false, score: 0, reason: "期数不符" },
      },
    ]);
    const firstStderr = stderr.mock.calls.map(([line]) => String(line)).join("");
    expect(firstStderr).toContain("查询失败 · 无法判定 · 脚本退出（2）\n");
    expect(firstStderr).not.toContain("case_retry");
    expect(stderr).toHaveBeenCalledWith("测试贷款表暂时不可用\n");
    expect(stderr.mock.calls.at(-1)?.[0]).toBe("1 道题未得到有效脚本判定。\n");
    expect(saved.has("case_retry")).toBe(false);

    fetcher.mockClear();
    stdout.mockClear();
    stderr.mockClear();
    expect(
      await runCli(
        [
          "eval",
          "run",
          "suite_loans",
          "--batch",
          "batch_loans",
          "--json",
          "--",
          process.execPath,
          "-e",
          grader,
          "--",
          "--fixed",
          "--json",
        ],
        deps,
      ),
    ).toBe(0);
    const secondPayload = JSON.parse(stdout.mock.calls[0]?.[0]);
    expect(secondPayload.ok).toBe(true);
    expect(secondPayload.data.items.map((item: { outcome: string }) => item.outcome)).toEqual([
      "passed",
      "passed",
      "failed",
    ]);
    expect(saved.get("case_retry")?.passed).toBe(true);
    expect(
      fetcher.mock.calls
        .filter(([url, init]) => init?.method === "POST" && !String(url).endsWith("/control/runs"))
        .map(([url]) => String(url)),
    ).toEqual(cases.map(({ id }) => `${env.HOOX_URL}${batch}/cases/${id}/local-grader-verdict`));

    stdout.mockClear();
    stderr.mockClear();
    expect(
      await runCli(
        [
          "eval",
          "run",
          "suite_loans",
          "--batch",
          "batch_loans",
          "--json",
          "--",
          process.execPath,
          "-e",
          grader,
        ],
        deps,
      ),
    ).toBe(7);
    const regradePayload = JSON.parse(stdout.mock.calls[0]?.[0]);
    expect(regradePayload.ok).toBe(false);
    expect(regradePayload.data.items[0]).toMatchObject({
      caseId: "case_retry",
      name: "查询失败",
      outcome: "passed",
      scriptOutcome: "unknown",
      scriptError: "exit",
    });
    expect(stderr.mock.calls.at(-1)?.[0]).toBe("1 道题未得到有效脚本判定，已保留旧判定。\n");

    stdout.mockClear();
    stderr.mockClear();
    expect(
      await runCli(
        [
          "eval",
          "run",
          "suite_loans",
          "--batch",
          "batch_loans",
          "--json",
          "--",
          process.execPath,
          "-e",
          grader,
        ],
        { ...deps, env: { ...env, HOOX_LANG: "en" } },
      ),
    ).toBe(7);
    const enStderr = stderr.mock.calls.map(([line]) => String(line)).join("");
    expect(enStderr).toContain("查询失败 · Unable to grade · Script exited (2)\n");
    expect(enStderr).not.toContain("case_retry");
    expect(stderr.mock.calls.at(-1)?.[0]).toBe(
      "1 case did not receive a valid script verdict; previous verdict was kept.\n",
    );
  });

  it("评分材料被拒绝时保留旧判定，输出 HTTP 状态及 API 错误", async () => {
    const message = "凭据无权执行此操作";
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const { pathname } = new URL(String(url));
      if (pathname === batch) return receipt({ status: "completed" });
      if (pathname === `${suite}/matrix`)
        return receipt({
          rows: [
            {
              name: "查询订单",
              caseId: "case_order",
              cells: [{ batchId: "batch_loans", outcome: "passed", score: 1 }],
            },
          ],
        });
      expect(pathname).toBe(`${batch}/cases/case_order/grader-evidence`);
      return Response.json(
        {
          version: "v1",
          requestId: "req_denied",
          error: {
            code: "FORBIDDEN",
            message,
            retryable: false,
          },
        },
        { status: 403 },
      );
    });
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(
      await runCli(
        ["eval", "run", "suite_loans", "--batch", "batch_loans", "--json", "--", "unused-command"],
        { env, fetcher, stdout, stderr },
      ),
    ).toBe(7);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data.items).toEqual([
      {
        name: "查询订单",
        caseId: "case_order",
        outcome: "passed",
        score: 1,
        scriptOutcome: "unknown",
        evidenceError: { status: 403, code: "FORBIDDEN", message },
      },
    ]);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`HTTP 403 FORBIDDEN · ${message}`));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["--agent", "agent_loan"],
    ["--agent", "agent_loan", "--batch", "batch_loans", "--", "node"],
    ["--batch", "batch_loans", "--revision", "rev_loan", "--", "node"],
  ])("本地参数不完整或冲突时拒绝请求 %j", async (...args) => {
    const fetcher = vi.fn<typeof fetch>();
    expect(
      await runCli(["eval", "run", "suite_loans", ...args], {
        env,
        fetcher,
        stderr: vi.fn(),
      }),
    ).toBe(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
