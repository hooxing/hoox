import { describe, expect, it, vi } from "vitest";
import { decideRunScreening, ruleScreening } from "./run-screening.js";

const evidence = {
  status: "failed",
  negativeFeedback: true,
  input:
    "请导出表格。email sample@example.invalid phone 212-555-0199 URL https://example.invalid/private",
  reply: "未能完成导出",
  events: [
    {
      attemptId: "attempt_1",
      sequence: 14,
      type: "tool_error",
      name: "export",
      code: "INVALID_ARGUMENT",
    },
  ],
} as const;

function decisionResponse(
  body: string,
  evidenceSlot: string,
  { category = "model", issue = 1, withLabel = true } = {},
) {
  const payload = JSON.parse(body) as {
    questions: Record<string, { criteria: Record<string, string> }>;
  };
  const answer = (question: string, choice: string) => ({
    type: "choice",
    choice,
    confidence: 1,
    probabilities: Object.fromEntries(
      Object.keys(payload.questions[question]?.criteria ?? {}).map((key) => [
        key,
        key === choice ? 1 : 0,
      ]),
    ),
  });
  return Response.json({
    answers: {
      issue: { type: "noul", noul: issue, confidence: Math.max(issue, 1 - issue) },
      category: answer("category", category),
      ...(withLabel ? { label: answer("label", "invalid_tool_parameters") } : {}),
      evidence: answer("evidence", evidenceSlot),
    },
    usage: { total_input_tokens: 32 },
  });
}

describe("运行筛查判别", () => {
  it("使用脱敏的共享正文和固定题组，将概率结果关联到真实事件", async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
      expect(init?.redirect).toBe("error");
      const body = String(init?.body);
      expect(body).not.toMatch(
        /sample@example\.invalid|example\.invalid\/private|212-555-0199|attempt_1/,
      );
      expect(body).toContain("请导出表格");
      return decisionResponse(body, "event_1");
    });
    expect(await decideRunScreening(evidence, "example-key", request)).toMatchObject({
      tokens: 32,
      result: {
        category: "model",
        label: "invalid_tool_parameters",
        reason: "tool_failed",
        status: "completed",
        evidence: { attemptId: "attempt_1", sequence: 14 },
      },
    });
  });

  it("拒绝空证据槽，安全拦截和异常响应保留规则证据", async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) =>
      decisionResponse(String(init?.body), "event_2"),
    );
    expect(await decideRunScreening(evidence, "example-key", request)).toMatchObject({
      result: {
        status: "needs_review",
        category: "insufficient_evidence",
        reason: "screening_uncertain",
      },
    });
    const blocked = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { code: "safety" } }, { status: 400 }),
    );
    expect(await decideRunScreening(evidence, "example-key", blocked)).toMatchObject({
      result: { status: "needs_review", failure: "provider_blocked", source: "rule" },
    });
    const invalid = vi.fn<typeof fetch>(async () =>
      Response.json({ answers: {}, usage: { total_input_tokens: 19 } }),
    );
    expect(await decideRunScreening(evidence, "example-key", invalid)).toMatchObject({
      tokens: 19,
      result: { failure: "invalid_response", evidence: { sequence: 14 } },
    });
  });

  it.each([
    [429, "provider_rate_limited"],
    [400, "provider_request_rejected"],
    [403, "provider_request_rejected"],
    [408, "provider_timeout"],
    [503, "provider_unavailable"],
  ])("区分 Decision API 的 HTTP %s", async (status, failure) => {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { code: status } }, { status }),
    );
    expect(await decideRunScreening(evidence, "example-key", request)).toMatchObject({
      tokens: 0,
      result: { failure, status: "needs_review" },
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("读取 429 的 Retry-After 秒数和 HTTP 日期", async () => {
    const request = (header: string) =>
      vi.fn<typeof fetch>(
        async () => new Response(null, { status: 429, headers: { "Retry-After": header } }),
      );
    const seconds = await decideRunScreening(evidence, "example-key", request("45"));
    expect(seconds).toMatchObject({
      retryAfterMs: 45_000,
      result: { failure: "provider_rate_limited" },
    });
    const time = new Date(Date.now() + 360_000).toUTCString();
    const absolute = await decideRunScreening(evidence, "example-key", request(time));
    expect(absolute.retryAfterMs).toBeGreaterThan(358_000);
    expect(absolute.retryAfterMs).toBeLessThanOrEqual(360_000);
    const invalid = await decideRunScreening(evidence, "example-key", request("12.5"));
    expect(invalid.retryAfterMs).toBeUndefined();
  });

  it("允许预期的错误回报和澄清通过，题目冲突时保留候选但不标置信度", async () => {
    const sample = { ...evidence, status: "succeeded", negativeFeedback: false } as const;
    const issueAnswer = (issue: number) =>
      vi.fn<typeof fetch>(async (_, init) =>
        decisionResponse(String(init?.body), "none", {
          category: "no_issue",
          issue,
          withLabel: false,
        }),
      );
    expect(await decideRunScreening(sample, "example-key", issueAnswer(0.4))).toMatchObject({
      tokens: 32,
      result: { status: "completed", category: "no_issue", confidence: 1 },
    });
    expect(
      await decideRunScreening(
        { ...sample, replyIncomplete: true },
        "example-key",
        issueAnswer(0.4),
      ),
    ).toMatchObject({ result: { status: "needs_review", category: "insufficient_evidence" } });
    const disagreement = await decideRunScreening(sample, "example-key", issueAnswer(0.8));
    expect(disagreement.result).toMatchObject({
      status: "needs_review",
      category: "insufficient_evidence",
      candidates: expect.arrayContaining([{ category: "no_issue", probability: 1 }]),
    });
    expect(disagreement.result.confidence).toBeUndefined();
  });

  it("凭终态解释协议与持久化中断，不把之前的工具错误当成归因", async () => {
    const request = vi.fn<typeof fetch>();
    const tool = evidence.events[0];
    const protocol = { attemptId: tool.attemptId, sequence: 15, type: "error", code: "PROTOCOL" };
    expect(
      await decideRunScreening(
        {
          ...evidence,
          events: [
            tool,
            protocol,
            { ...protocol, sequence: 17, type: "runtime.notice", code: "IDEMPOTENCY_CONFLICT" },
          ],
        },
        "example-key",
        request,
      ),
    ).toMatchObject({
      tokens: 0,
      result: { category: "other", reason: "protocol_failed", evidence: { sequence: 15 } },
    });
    const interrupted = (code: string) =>
      decideRunScreening(
        {
          ...evidence,
          status: "cancelled",
          events: [{ ...protocol, type: "runtime.notice", code }],
        },
        "example-key",
        request,
      );
    expect(await interrupted("PERSISTENCE_UNAVAILABLE")).toMatchObject({
      result: { category: "other", reason: "persistence_failed" },
    });
    expect(await interrupted("CANCELLED")).toMatchObject({
      result: { category: "insufficient_evidence", reason: "run_cancelled" },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("保留长回复首尾和成功步骤，屏蔽 URL 主机、路径与密钥", async () => {
    const request = vi.fn<typeof fetch>(async (_, init) => {
      const body = String(init?.body);
      expect(body).toContain("保留这个开头");
      expect(body).toContain("末尾的重要限制");
      expect(body).toContain("[middle omitted]");
      expect(body).toContain("[url: reserved .invalid]");
      expect(body).toContain("tool_success");
      expect(body).toContain("previousFileDelivery");
      expect(body).not.toMatch(/example-secret-key|hidden-host|sensitive-path/);
      return decisionResponse(body, "event_1");
    });
    await decideRunScreening(
      {
        ...evidence,
        input:
          "检查 https://hidden-host.invalid/sensitive-path 和 https://hidden-host.test/sensitive-path",
        reply: `保留这个开头 ${"甲".repeat(8000)} 末尾的重要限制 example-secret-key`,
        previousFileDelivery: true,
        events: [evidence.events[0], { ...evidence.events[0], sequence: 16, type: "tool_success" }],
      },
      "example-secret-key",
      request,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("规则保留差评及确切的失败信号", () => {
    expect(ruleScreening({ ...evidence, status: "succeeded", events: [] })).toMatchObject({
      reason: "negative_feedback",
      category: "insufficient_evidence",
    });
    expect(
      ruleScreening({
        ...evidence,
        events: [{ ...evidence.events[0], type: "attempt_failed", code: "SANDBOX_FAILED" }],
      }),
    ).toMatchObject({ reason: "sandbox_failed", category: "sandbox" });
  });
});
