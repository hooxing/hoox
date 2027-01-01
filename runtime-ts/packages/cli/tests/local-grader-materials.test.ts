import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const suite = "/v1/admin/control/evaluation-suites/suite_loans";
const batch = `${suite}/batches/batch_loans`;
const runs = "/v1/admin/control/runs";
const receipt = (data: unknown) => Response.json({ version: "v1", requestId: "req_test", data });
const failed = (status: number, code: string) =>
  Response.json(
    { version: "v1", requestId: "req_fail", error: { code, message: code, retryable: false } },
    { status },
  );
function download(content: string) {
  const digest = createHash("sha256").update(content).digest("base64");
  return new Response(content, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(Buffer.byteLength(content)),
      "content-digest": `sha-256=:${digest}:`,
    },
  });
}

// 逐题追加脚本收到的材料和交付文件正文，供断言。
const grader = `
  const fs = require("node:fs");
  const material = JSON.parse(fs.readFileSync(0, "utf8"));
  const contents = (material.files ?? []).map((file) => file.path && fs.readFileSync(file.path, "utf8"));
  fs.appendFileSync(process.argv[1], JSON.stringify({ material, contents }) + "\\n");
  console.log(JSON.stringify({ passed: true, reason: "已核对" }));
`;

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "hoox-materials-test-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

type Events = readonly Record<string, unknown>[];
const pi = (sequence: number, event: Record<string, unknown>) => ({
  sequence,
  type: event.type,
  agentThreadId: "root",
  agentTurnId: "turn",
  event,
});
const start = (sequence: number, toolCallId: string, toolName: string, args: unknown) =>
  pi(sequence, { type: "tool_execution_start", toolCallId, toolName, args });
const end = (sequence: number, toolCallId: string, toolName: string, result: unknown) =>
  pi(sequence, { type: "tool_execution_end", toolCallId, toolName, result, isError: false });
const nested = (sequence: number, event: Record<string, unknown>) =>
  pi(sequence, { type: "runtime_tool_event", event });
const text = (value: string) => ({ content: [{ type: "text", text: value }], details: {} });

const metrics = {
  runUsage: {
    tokens: { input: 900, output: 120, cacheRead: 40 },
    tokenCoverage: { state: "complete", samples: 2, population: 2 },
  },
  averageLatencyMs: 1500.4,
  latencyCoverage: { state: "complete", samples: 2, population: 2 },
};

type Captured = {
  material: Record<string, unknown> & { files: { path: string }[] | null };
  contents: string[];
};

async function grade(options: {
  cases?: readonly string[];
  turns: number;
  toolCalls: readonly unknown[];
  routes: (url: URL, init: RequestInit | undefined) => Response | undefined;
}) {
  const turns = Array.from({ length: options.turns }, () => ({ input: "问", finalReply: "答" }));
  const evidence = {
    name: "贷款",
    input: "问",
    finalReply: "答",
    turns,
    toolCalls: options.toolCalls,
  };
  const cases = options.cases ?? ["case_loan"];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === batch)
      return receipt({
        status: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        target: { definitionId: "agent_loan", revisionId: "rev_loan" },
      });
    if (url.pathname === `${suite}/matrix`)
      return receipt({
        rows: cases.map((caseId) => ({
          name: "贷款",
          caseId,
          cells: [{ batchId: "batch_loans", outcome: "unknown" }],
        })),
      });
    if (url.pathname.endsWith("/grader-evidence")) return receipt(evidence);
    if (url.pathname.endsWith("/local-grader-verdict")) return receipt({ outcome: "passed" });
    const response = options.routes(url, init);
    if (!response) throw new Error(`unexpected request ${url.pathname}`);
    return response;
  });
  const capture = join(directory, "capture.json");
  const stderr = vi.fn();
  const code = await runCli(
    ["eval", "run", "suite_loans", "--batch", "batch_loans", "--json", "--"].concat([
      process.execPath,
      "-e",
      grader,
      capture,
    ]),
    {
      env: { HOOX_LANG: "zh", HOOX_URL: "http://127.0.0.1:11994", HOOX_TOKEN: "placeholder" },
      fetcher,
      stdout: vi.fn(),
      stderr,
      sleep: async () => undefined,
    },
  );
  const printed = stderr.mock.calls.map(([line]) => String(line)).join("");
  expect(code, printed).toBe(0);
  const captured = (await readFile(capture, "utf8")).trim().split("\n");
  const all = captured.map((line) => JSON.parse(line) as Captured);
  return { ...(all[0] as Captured), all, printed, evidence };
}

const detail = (runId: string, artifacts: readonly unknown[], attempts = [`attempt_${runId}`]) =>
  receipt({
    run: { tenantId: "tenant_me", runId, attempts: attempts.map((attemptId) => ({ attemptId })) },
    metrics,
    contentAccess: true,
    content: { actualArtifacts: artifacts },
  });
const trajectory = (events: Events, nextCursor?: string) =>
  receipt({ events, hasMore: nextCursor !== undefined, ...(nextCursor ? { nextCursor } : {}) });

describe("本地评分脚本的补充材料", () => {
  it("多轮题给出各轮交付文件、全部工具调用的返回、用量和耗时，脚本结束后删除文件", async () => {
    const http = {
      tool: "create_loan",
      idempotencyKey: "evc_example",
      request: { method: "POST", path: "/loans", body: "{}" },
      response: { status: 201, body: "{}" },
    };
    const configured = {
      tool: "check_status",
      configured: true,
      response: { status: 200, body: "待审批" },
    };
    const listed = (runId: string, threadId: string, second: number) => ({
      runId,
      threadId,
      createdAt: `2026-01-01T00:00:0${second}.000Z`,
      latestAttemptId: `attempt_${runId}`,
    });
    const result = await grade({
      turns: 2,
      toolCalls: [http, configured],
      routes: (url, init) => {
        const { pathname, searchParams } = url;
        if (pathname === `${batch}/cases/case_loan`)
          return detail("run_second", [{ name: "report.pdf", mediaType: "application/pdf" }]);
        if (pathname === runs) {
          expect(JSON.parse(String(init?.body))).toMatchObject({ agentRevisionId: "rev_loan" });
          return receipt({
            items: [
              listed("run_second", "run_first", 3),
              listed("run_other", "run_other", 2),
              listed("run_first", "run_first", 1),
            ],
          });
        }
        if (pathname === `${runs}/tenant_me/run_first/trajectory`) {
          expect(searchParams.get("attemptId")).toBe("attempt_run_first");
          return trajectory([
            start(1, "call_bash", "bash", { command: "ls" }),
            end(2, "call_bash", "bash", text("a.txt")),
          ]);
        }
        if (pathname === `${runs}/tenant_me/run_second/trajectory`) {
          if (!searchParams.get("cursor"))
            return trajectory(
              [
                start(1, "call_http", "create_loan", {}),
                end(2, "call_http", "create_loan", text("sent")),
                start(3, "call_status", "check_status", {}),
                end(4, "call_status", "check_status", text("待审批")),
                start(5, "call_code", "run_code", { code: "await search()" }),
                nested(6, { type: "tool.started", callId: "call_inner", name: "web_search" }),
              ],
              "page_two",
            );
          return trajectory([
            nested(7, {
              type: "tool.completed",
              callId: "call_inner",
              name: "web_search",
              isError: true,
            }),
            end(8, "call_code", "run_code", text("done")),
            start(9, "call_lost", "bash", { command: "sleep" }),
          ]);
        }
        if (pathname === `${runs}/tenant_me/run_first/artifacts`)
          return receipt({ items: [{ id: "artifact_notes", name: "../notes.txt", sizeBytes: 5 }] });
        if (pathname === `${runs}/tenant_me/run_second/artifacts`)
          return receipt({ items: [{ id: "artifact_report", name: "report.pdf", sizeBytes: 3 }] });
        if (pathname.endsWith("/artifact_notes/download")) return download("notes");
        if (pathname.endsWith("/artifact_report/download")) return download("pdf");
        return undefined;
      },
    });

    const { material, contents, evidence } = result;
    expect(material).toMatchObject(evidence);
    expect(contents).toEqual(["notes", "pdf"]);
    expect(material.files).toMatchObject([
      { turn: 1, name: "../notes.txt", type: null },
      { turn: 2, name: "report.pdf", type: "application/pdf" },
    ]);
    expect(material.files?.some((file) => existsSync(file.path))).toBe(false);
    const sent = (tool: string, value: string) => ({
      turn: 2,
      tool,
      arguments: {},
      result: text(value),
      isError: false,
    });
    expect(material.toolTrace).toEqual([
      {
        turn: 1,
        tool: "bash",
        arguments: { command: "ls" },
        result: text("a.txt"),
        isError: false,
      },
      sent("create_loan", "sent"),
      sent("check_status", "待审批"),
      {
        turn: 2,
        tool: "run_code",
        arguments: { code: "await search()" },
        result: text("done"),
        isError: false,
      },
      { turn: 2, tool: "web_search", arguments: null, result: null, isError: true },
      { turn: 2, tool: "bash", arguments: { command: "sleep" }, result: null, isError: null },
    ]);
    expect(material.usage).toEqual({
      tokens: { input: 900, output: 120, cacheRead: 40 },
      coverage: "complete",
    });
    expect(material.duration).toEqual({ totalMs: 3001, coverage: "complete" });
    expect(material.gaps).toEqual([]);
  });

  it("缺下载授权时说明怎么授权，没有返回的调用不归因于别处的超限事件", async () => {
    const oversized = { ...end(3, "", "", {}), truncated: true };
    const result = await grade({
      turns: 1,
      toolCalls: [],
      routes: ({ pathname }) => {
        if (pathname === `${batch}/cases/case_loan`)
          return detail("run_only", [{ name: "report.pdf", mediaType: "application/pdf" }]);
        if (pathname.endsWith("/trajectory"))
          return trajectory([
            start(1, "call_bash", "bash", {}),
            start(2, "call_other", "read", {}),
            oversized,
          ]);
        if (pathname.endsWith("/artifacts")) return failed(403, "FORBIDDEN");
        if (pathname === "/v1/admin/control/agent-access")
          return receipt({ workspaceId: "tenant_me", delegatedScopes: [] });
        return undefined;
      },
    });

    const notice =
      "第 1 轮：未取得交付文件。当前登录缺少授权「下载本人个人空间里试跑和评测交付的文件（不含真实用户对话里的文件）」。请重新运行 hoox login，在授权页勾选后再试。";
    expect(result.printed).toContain(`贷款 · ${notice}`);
    expect(result.material.files).toBeNull();
    const absent = { turn: 1, arguments: {}, result: null, isError: null };
    expect(result.material.toolTrace).toEqual([
      { ...absent, tool: "bash" },
      { ...absent, tool: "read" },
    ]);
    expect(result.material.gaps).toEqual([
      expect.stringContaining("第 1 轮：1 个事件超过后台单页上限"),
      notice,
    ]);
  });

  it("下载、读轨迹、读详情失败只记缺口，脚本照常启动并继续下一题", async () => {
    const result = await grade({
      cases: ["case_loan", "case_next"],
      turns: 1,
      toolCalls: [],
      routes: ({ pathname }) => {
        if (pathname === `${batch}/cases/case_loan`)
          return detail("run_only", [{ name: "a.txt", mediaType: "text/plain" }]);
        if (pathname === `${batch}/cases/case_next`) return failed(500, "INTERNAL_ERROR");
        if (pathname.endsWith("/trajectory")) throw new TypeError("timeout");
        if (pathname.endsWith("/artifacts"))
          return receipt({
            items: [
              { id: "busy", name: "a.txt", sizeBytes: 1 },
              { id: "gone", name: "b.txt", sizeBytes: 1 },
              { id: "huge", name: "c.bin", sizeBytes: 129 * 1024 * 1024 },
            ],
          });
        if (pathname.endsWith("/busy/download")) return failed(503, "UNAVAILABLE");
        if (pathname.endsWith("/gone/download")) return failed(404, "NOT_FOUND");
        return undefined;
      },
    });

    expect(result.material.files).toEqual([
      { turn: 1, name: "a.txt", type: "text/plain", path: null },
      { turn: 1, name: "b.txt", type: null, path: null },
      { turn: 1, name: "c.bin", type: null, path: null },
    ]);
    expect(result.material.toolTrace).toBeNull();
    expect(result.material.gaps).toEqual([
      expect.stringContaining("未取得工具调用"),
      "第 1 轮：未下载交付文件 a.txt。HTTP 503 UNAVAILABLE",
      "第 1 轮：未下载交付文件 b.txt。HTTP 404 NOT_FOUND",
      expect.stringContaining("超过单题 128 MiB 上限，未下载 c.bin"),
    ]);
    expect(result.all[1]?.material).toMatchObject({
      files: null,
      usage: null,
      gaps: [expect.stringContaining("HTTP 500 INTERNAL_ERROR")],
    });
  });

  it("重试过的运行只取被评分那次的轨迹，交付文件照给并说明来源不确定", async () => {
    const result = await grade({
      turns: 1,
      toolCalls: [],
      routes: ({ pathname, searchParams }) => {
        if (pathname === `${batch}/cases/case_loan`)
          return detail(
            "run_only",
            [{ name: "a.txt", mediaType: "text/plain" }],
            ["interrupted", "judged"],
          );
        if (pathname === `${batch}/cases/case_loan/trajectory`)
          return receipt({ attemptId: "judged" });
        if (pathname.endsWith("/run_only/trajectory")) {
          expect(searchParams.get("attemptId")).toBe("judged");
          return trajectory([start(1, "call_bash", "bash", {})]);
        }
        if (pathname.endsWith("/artifacts"))
          return receipt({
            items: ["old", "new"].map((id) => ({ id, name: "a.txt", sizeBytes: 3 })),
          });
        if (pathname.endsWith("/download")) return download("abc");
        return undefined;
      },
    });

    expect(result.contents).toEqual(["abc", "abc"]);
    expect(result.material.files).toMatchObject([{ type: null }, { type: null }]);
    expect(result.material.gaps).toEqual(["第 1 轮：这轮重试过，交付文件可能含中断前那次的文件"]);
  });

  it("没有交付时不读取文件接口，轨迹过期时工具调用为 null", async () => {
    const result = await grade({
      turns: 1,
      toolCalls: [],
      routes: ({ pathname }) => {
        if (pathname === `${batch}/cases/case_loan`) return detail("run_only", []);
        if (pathname === `${runs}/tenant_me/run_only/trajectory`) return trajectory([]);
        return undefined;
      },
    });
    expect(result.material.files).toEqual([]);
    expect(result.material.toolTrace).toBeNull();
    expect(result.material.gaps).toEqual(["第 1 轮：没有轨迹事件：可能尚未记录，或已超过保留期"]);
  });
});
