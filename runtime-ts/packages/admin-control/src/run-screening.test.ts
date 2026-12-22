import { describe, expect, it, vi } from "vitest";
import { prepareScreeningFile } from "./run-screening-files.js";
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
      toolResultAvailable: true,
    },
  ],
} as const;

function decisionResponse(
  body: string,
  evidenceSlot: string,
  { category = "model", issue = 1, withLabel = true, full = false } = {},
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
      ...(full
        ? {
            verifiable: answer("verifiable", "verifiable"),
            expected: answer("expected", "deliver"),
            completed: { type: "noul", noul: 0, confidence: 1 },
            completeness: {
              type: "score",
              score: 2,
              confidence: 1,
              probabilities: { 0: 0, 1: 0, 2: 1, 3: 0, 4: 0 },
            },
            constraints: answer("constraints", "current"),
            facts: answer("facts", "conflict"),
            outcome_evidence: answer("outcome_evidence", evidenceSlot),
            better_path: { type: "noul", noul: 1, confidence: 1 },
            better_path_step: answer("better_path_step", evidenceSlot),
            better_path_kind: answer("better_path_kind", "fewer_steps"),
          }
        : {}),
    },
    usage: { total_input_tokens: 32 },
  });
}

describe("运行筛查判别", () => {
  it("完整模式发送稳定的 17 题，保留可核对的质量结果与原事件引用", async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = String(init?.body);
      expect(Object.keys(JSON.parse(body).questions)).toHaveLength(17);
      expect(body).toContain("sample@example.invalid");
      expect(body).toContain("报告应保留单位");
      expect(body).not.toMatch(
        /attempt_1|private\.internal|opaque-platform-credential|signed-fixture/,
      );
      return decisionResponse(body, "event_1", { full: true });
    });
    const result = await decideRunScreening(
      {
        ...evidence,
        input: `${evidence.input} opaque-platform-credential https://public.invalid/path?signature=signed-fixture private.internal`,
        platformSecrets: ["opaque-platform-credential"],
        profile: { mode: "full", redact: false, includeFiles: false },
        full: {
          sections: [{ source: "history", text: "报告应保留单位" }],
          missing: [],
          reduced: [],
        },
      },
      "example-key",
      request,
    );
    expect(result.result.metrics).toMatchObject({
      questionSetVersion: "full-context-v3",
      completed: false,
      completeness: { value: 2 },
      constraints: "current",
      facts: "conflict",
      improvement: { kind: "fewer_steps", evidence: { attemptId: "attempt_1", sequence: 14 } },
    });
    expect(result.result.assessment?.questions).toHaveLength(17);
    expect(result.result.assessment?.questions).toContainEqual(
      expect.objectContaining({
        question: "facts",
        state: "accepted",
        confidence: 1,
        distribution: expect.objectContaining({ conflict: 1 }),
        evidence: { attemptId: "attempt_1", sequence: 14 },
      }),
    );
  });

  it("以发布回执独立采纳完成题，证据依赖和二元低置信分开记录", async () => {
    const input = {
      ...evidence,
      status: "succeeded",
      negativeFeedback: false,
      input: "请生成并交付工作笔记",
      reply: "已交付工作笔记",
      events: [
        { attemptId: "attempt_1", sequence: 17, type: "tool_success", name: "deliver_file" },
      ],
      profile: { mode: "full", redact: true, includeFiles: true },
      full: { sections: [], missing: ["history"], reduced: ["files"] },
      fileFacts: [
        {
          role: "deliverable",
          published: true,
          readable: false,
          sent: false,
          reason: "unavailable",
        },
      ],
    } as const;
    const request = (p: number) =>
      vi.fn<typeof fetch>(async (_, init) => {
        const body = String(init?.body);
        expect(JSON.parse(JSON.parse(body).input).completionEvidence.published).toEqual([
          "event_1",
        ]);
        const response = (await decisionResponse(body, "none", {
          full: true,
          category: "no_issue",
          issue: 0,
        }).json()) as {
          answers: Record<string, unknown>;
        };
        response.answers.verifiable = {
          type: "choice",
          choice: "partial",
          confidence: 1,
          probabilities: { partial: 1, verifiable: 0, insufficient: 0 },
        };
        response.answers.completed = { type: "noul", noul: p, confidence: p };
        return Response.json(response);
      });
    const strong = await decideRunScreening(input, "example-key", request(0.9));
    expect(strong.result.metrics).toMatchObject({
      completed: true,
      verifiability: "partial",
      outcomeEvidence: { sequence: 17 },
    });
    expect(strong.result.assessment?.questions).toContainEqual(
      expect.objectContaining({
        question: "outcome_evidence",
        state: "insufficient_evidence",
      }),
    );
    const weak = await decideRunScreening(input, "example-key", request(0.6));
    expect(weak.result.metrics?.completed).toBeUndefined();
    expect(weak.result.assessment?.questions).toContainEqual(
      expect.objectContaining({
        question: "completed",
        state: "below_threshold",
        probability: 0.6,
      }),
    );
  });

  it("自动收缩超长证据并弃权覆盖有缺口的完成和路径指标", async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = String(init?.body);
      expect(Buffer.byteLength(body)).toBeLessThan(262_144);
      const input = JSON.parse(JSON.parse(body).input);
      expect(input.coverage.reduced).toContain("tools");
      expect(input.sections[0].text).toMatch(/^开头.*末尾$/su);
      return decisionResponse(body, "event_1", { full: true });
    });
    const result = await decideRunScreening(
      {
        ...evidence,
        profile: { mode: "full", redact: true, includeFiles: false },
        full: {
          sections: [{ source: "tools", text: `开头${"结果 ".repeat(100_000)}末尾` }],
          missing: [],
          reduced: [],
        },
      },
      "example-key",
      request,
    );
    expect(result.result.metrics).toMatchObject({ coverage: { reduced: ["tools"] } });
    expect(result.result.metrics?.completed).toBeUndefined();
    expect(result.result.metrics?.improvement).toBeUndefined();
  });

  it("回放已尝试报告错误、早期交付与覆盖不足的运行口径", async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = String(init?.body);
      const input = JSON.parse(JSON.parse(body).input);
      expect(input.previousFileDelivery).toBe(true);
      const base = (await decisionResponse(body, "event_1", {
        category: "no_issue",
        issue: 0,
        full: true,
      }).json()) as { answers: Record<string, unknown> };
      if (input.userInput.includes("只尝试一次")) {
        base.answers.expected = {
          type: "choice",
          choice: "report",
          confidence: 1,
          probabilities: {
            deliver: 0,
            acknowledge: 0,
            clarify: 0,
            refuse: 0,
            report: 1,
            cancelled: 0,
            insufficient: 0,
          },
        };
      }
      return Response.json(base);
    });
    const base = {
      ...evidence,
      status: "succeeded",
      negativeFeedback: false,
      attemptCount: 2,
      previousFileDelivery: true,
      profile: { mode: "full", redact: true, includeFiles: false },
    } as const;
    const report = await decideRunScreening(
      {
        ...base,
        input: "只尝试一次并回报结果",
        reply: "首次请求返回 404",
        full: { sections: [], missing: [], reduced: [] },
      },
      "example-key",
      request,
    );
    expect(report.result).toMatchObject({
      category: "no_issue",
      metrics: { expectedOutcome: "report" },
    });
    expect(report.result.metrics?.completed).toBeUndefined();
    const partial = await decideRunScreening(
      {
        ...base,
        input: "检查所有已配置工具",
        reply: "已检查若干项工具",
        full: { sections: [], missing: ["tools", "instructions"], reduced: [] },
      },
      "example-key",
      request,
    );
    expect(partial.result.metrics).toMatchObject({
      coverage: { missing: ["tools", "instructions"] },
    });
    expect(partial.result.metrics?.completed).toBeUndefined();
  });

  it("单独问候不计为交付，带问候的任务仍按任务判别", async () => {
    const request = vi.fn<typeof fetch>(async (_, init) => {
      const body = String(init?.body);
      expect(Object.keys(JSON.parse(body).questions.expected.criteria)).toContain("acknowledge");
      return decisionResponse(body, "event_1", { full: true });
    });
    const sample = {
      ...evidence,
      status: "succeeded",
      input: "你好！",
      reply: "你好，接下来需要我做什么？",
      events: [{ attemptId: "attempt_1", sequence: 31, type: "message.completed" }],
      profile: { mode: "full", redact: true, includeFiles: false },
      full: { sections: [], missing: [], reduced: [] },
    } as const;
    const greeting = (await decideRunScreening(sample, "example-key", request)).result;
    expect(greeting.metrics?.expectedOutcome).toBe("acknowledge");
    expect(greeting.metrics?.completed).toBeUndefined();
    expect(greeting.assessment?.questions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ question: "expected", basis: "standalone_greeting" }),
        expect.objectContaining({ question: "completed", state: "not_applicable" }),
      ]),
    );
    const task = await decideRunScreening(
      { ...sample, input: "你好！请导出表格" },
      "example-key",
      request,
    );
    expect(task.result.metrics?.expectedOutcome).toBe("deliver");
  });

  it("允许有局部回执的减少步骤建议，拒绝空槽、最终回复和缺失的回执", async () => {
    const sample = {
      ...evidence,
      status: "succeeded",
      input: "生成笔记",
      reply: "笔记已生成",
      events: [
        ...evidence.events,
        { attemptId: "attempt_1", sequence: 30, type: "message.completed" },
        { attemptId: "attempt_1", sequence: 31, type: "tool_error", name: "write" },
      ],
      profile: { mode: "full", redact: true, includeFiles: false },
      full: { sections: [], missing: [], reduced: ["tools"] },
    } as const;
    const request = (slot: string, confidence = 0.58, p = 0.74, kind = "fewer_steps") =>
      vi.fn<typeof fetch>(async (_, init) => {
        const body = String(init?.body);
        const response = (await decisionResponse(body, slot, { full: true }).json()) as {
          answers: Record<string, unknown>;
        };
        const criteria = Object.keys(JSON.parse(body).questions.better_path_kind.criteria);
        response.answers.better_path = { type: "noul", noul: p, confidence: p };
        response.answers.better_path_kind = {
          type: "choice",
          choice: kind,
          confidence,
          probabilities: Object.fromEntries(
            criteria.map((key) => [
              key,
              key === kind ? confidence : (1 - confidence) / (criteria.length - 1),
            ]),
          ),
        };
        return Response.json(response);
      });
    const grounded = (await decideRunScreening(sample, "example-key", request("event_1"))).result;
    expect(grounded.metrics?.improvement).toEqual({
      kind: "fewer_steps",
      evidence: { attemptId: "attempt_1", sequence: 14 },
    });
    expect(
      grounded.assessment?.questions
        .filter((q) => q.question.startsWith("better_path"))
        .map((q) => q.state),
    ).toEqual(["accepted", "accepted", "accepted"]);
    for (const unsupported of [
      request("event_2"),
      request("event_3"),
      request("event_4"),
      request("event_1", 0.39, 0.81),
      request("event_1", 0.9, 0.81, "replace_tool"),
    ]) {
      const outcome = await decideRunScreening(sample, "example-key", unsupported);
      expect(outcome.result.metrics?.improvement).toBeUndefined();
    }
  });

  it("可检查文件重新生成 PDF，通过目标端点上传并在判别后删除", async () => {
    const file = {
      role: "attachment",
      mediaType: "application/octet-stream",
      previewName: "report.md",
      bytes: Buffer.from("汇总 120 条\nCookie: private-cookie\nsample@example.invalid"),
    } as const;
    const projected = await prepareScreeningFile(file, "example-key", true);
    expect(projected?.document.subarray(0, 5).toString()).toBe("%PDF-");
    expect(
      await prepareScreeningFile(
        { ...file, bytes: Uint8Array.of(0, 12, 255) },
        "example-key",
        true,
      ),
    ).toBeUndefined();
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = getDocument({ data: new Uint8Array(projected?.document ?? []), verbosity: 0 });
    try {
      const page = await (await doc.promise).getPage(1);
      const text = (await page.getTextContent()).items
        .flatMap((item) => ("str" in item ? [item.str] : []))
        .join("");
      expect(text).toContain("汇总 120 条");
      expect(text).not.toMatch(/private-cookie|sample@example/);
    } finally {
      await doc.destroy();
    }
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const address = String(url);
      if (address.endsWith("/upload/v1beta/files"))
        return new Response(null, {
          headers: { "x-goog-upload-url": `${address}?upload_id=fixture` },
        });
      if (address.includes("upload_id=fixture"))
        return Response.json({
          file: {
            name: "files/file-fixture",
            uri: "https://generativelanguage.googleapis.com/v1beta/files/file-fixture",
          },
        });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const raw = String(init?.body);
      expect(JSON.parse(raw).input).toContainEqual({
        type: "document",
        mime_type: "application/pdf",
        uri: "https://generativelanguage.googleapis.com/v1beta/files/file-fixture",
        resolution: "low",
      });
      return decisionResponse(raw, "event_1");
    });
    const result = await decideRunScreening(
      {
        ...evidence,
        files: [file],
        profile: { mode: "summary", redact: true, includeFiles: true },
      },
      "example-key",
      request,
    );
    expect(result.tokens).toBe(32);
    expect(result.result.assessment?.files).toEqual([
      { role: "attachment", published: false, readable: true, sent: true },
    ]);
    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenLastCalledWith(
      expect.stringContaining("/v1beta/files/file-fixture"),
      expect.objectContaining({ method: "DELETE" }),
    );
    const rejectDocument = vi.fn<typeof fetch>(async (url, init) => {
      if (!String(url).endsWith("/decisions")) return request(url, init);
      return Response.json(
        {
          error: {
            code: "invalid_request",
            status: "INVALID_ARGUMENT",
            type: "private-echo-value",
            message: "private-message",
            details: ["private-details"],
          },
        },
        { status: 400 },
      );
    });
    const rejected = await decideRunScreening(
      {
        ...evidence,
        files: [file],
        profile: { mode: "summary", redact: true, includeFiles: true },
      },
      "example-key",
      rejectDocument,
    );
    expect(rejected.result.providerError).toEqual({
      httpStatus: 400,
      code: "invalid_request",
      status: "invalid_argument",
    });
    expect(rejected.result.assessment?.files).toEqual([
      { role: "attachment", published: false, readable: true, sent: false },
    ]);
    expect(JSON.stringify(rejected)).not.toMatch(/private-/);
  });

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
