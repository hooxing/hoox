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

function decisionResponse(body: string, evidenceSlot: string) {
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
      issue: { type: "noul", noul: 1, confidence: 1 },
      category: answer("category", "model"),
      label: answer("label", "invalid_tool_parameters"),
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
      result: { status: "needs_review", category: "insufficient_evidence" },
    });
    const blocked = vi.fn<typeof fetch>(async () =>
      Response.json({ error: { code: "safety" } }, { status: 400 }),
    );
    expect(await decideRunScreening(evidence, "example-key", blocked)).toMatchObject({
      result: { status: "needs_review", failure: "provider_blocked", source: "rule" },
    });
    const invalid = vi.fn<typeof fetch>(async () => Response.json({ answers: {} }));
    expect(await decideRunScreening(evidence, "example-key", invalid)).toMatchObject({
      result: { failure: "invalid_response", evidence: { sequence: 14 } },
    });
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
