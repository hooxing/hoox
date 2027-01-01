import { type EvaluationCaseJudgement, RunScreeningLabelSchema } from "@hoox/protocol";
import { describe, expect, it } from "vitest";
import {
  draftEvaluationCase,
  evaluationCaseJudgement,
  evaluationDraftName,
  evaluationReplayLimitations,
  judgementHasIssue,
  priorTurnsUnavailableMessage,
} from "./evaluation-case-draft.js";

const issue = (fields: Partial<EvaluationCaseJudgement> = {}): EvaluationCaseJudgement => ({
  category: "model",
  ...fields,
});
describe("从筛查判断提取用例事实", () => {
  it("每个细分标签都有中英文名称", () => {
    for (const { const: label } of RunScreeningLabelSchema.anyOf)
      for (const locale of ["zh", "en"] as const)
        expect(draftEvaluationCase(issue({ label }), locale).title, `${label}/${locale}`).not.toBe(
          "",
        );
  });

  it.each([
    [issue({ label: "constraint_ignored", facts: "conflict" }), "未遵守限制"],
    [issue({ constraints: "history", facts: "conflict" }), "未遵守限制"],
    [issue({ constraints: "followed", facts: "unsupported" }), "数据或事实有误"],
    [issue({ completed: false }), "任务没做完"],
    [issue({ category: "context_memory" }), "丢失前文"],
    [issue({ category: "sandbox" }), "外部或沙箱故障"],
    [issue({ category: "user_input" }), "用户信息不足"],
    [issue({ category: "other" }), "其他问题"],
    [issue({ category: "instructions" }), "其他问题"],
    [issue({ category: "other", completed: false }), "任务没做完"],
    [issue({ category: "no_issue", label: "wrong_tool" }), "真实对话"],
    [issue({ category: "insufficient_evidence", completed: false }), "真实对话"],
    [undefined, "真实对话"],
  ])("%j 使用「%s」作为问题类型", (judgement, name) => {
    expect(draftEvaluationCase(judgement).title).toBe(name);
  });

  it.each([
    { screening: { reason: "protocol_failed" as const } },
    { screening: { reason: "persistence_failed" as const } },
    { screening: { reason: "observed_issue" as const }, failureCode: "INTERNAL" },
    { screening: { reason: "reviewed" as const }, failureCode: "PROTOCOL" },
  ])("系统或协议错误标为运行故障：%j", (run) => {
    const judgement = issue({ category: "other", completed: false });
    expect(draftEvaluationCase(judgement, "zh", run).title).toBe("运行故障");
    expect(draftEvaluationCase(judgement, "en", run).title).toBe("Run failure");
  });

  it("超时等可能与做法有关的失败，以及已有具体类型的问题，不算运行故障", () => {
    const other = issue({ category: "other" });
    expect(draftEvaluationCase(other, "zh", { failureCode: "TIMEOUT" }).title).toBe("其他问题");
    expect(
      draftEvaluationCase(issue({ label: "data_misread" }), "zh", { failureCode: "INTERNAL" })
        .title,
    ).toBe("数据或事实有误");
  });

  it("名称用问题类型、Agent 名和指定时区的运行时间区分，不超过名称上限", () => {
    const createdAt = new Date("2026-12-10T19:30:00.000Z");
    const run = { agentName: " 运营复盘助理 ", createdAt };
    const zh = { locale: "zh", timeZone: "Asia/Shanghai" } as const;
    expect(evaluationDraftName("未遵守限制", run, zh)).toBe(
      "未遵守限制 · 运营复盘助理 · 12/11 03:30",
    );
    expect(
      evaluationDraftName("Constraint not followed", run, { locale: "en", timeZone: "UTC" }),
    ).toBe("Constraint not followed · 运营复盘助理 · Dec 10 19:30");
    expect(evaluationDraftName("未遵守限制", { createdAt }, zh)).toBe("未遵守限制 · 12/11 03:30");
    const long = evaluationDraftName("未遵守限制", { agentName: "🚲".repeat(300), createdAt }, zh);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/🚲 · 12\/11 03:30$/u);
  });

  it("只有筛查认为问题与前文有关时才标为需要前文", () => {
    expect(draftEvaluationCase(issue({ constraints: "history" })).needsHistory).toBe(true);
    expect(draftEvaluationCase(issue({ category: "context_memory" })).needsHistory).toBe(true);
    expect(draftEvaluationCase(issue({ label: "data_misread" })).needsHistory).toBe(false);
    expect(
      draftEvaluationCase(issue({ category: "no_issue", constraints: "history" })).needsHistory,
    ).toBe(false);
  });

  it("判断保留分类、原因、指标和证据位置", () => {
    const reasonText = { zh: "请核对原运行轨迹。", en: "Check the run timeline." };
    expect(
      evaluationCaseJudgement({
        status: "completed",
        category: "model",
        label: "data_misread",
        source: "decision",
        reason: "llm_decision",
        reasonText,
        metrics: {
          completed: true,
          completeness: { value: 3, evidence: [] },
          constraints: "followed",
          facts: "conflict",
          betterPath: true,
          improvement: { kind: "verify_source", evidence: [] },
        },
        evidence: { attemptId: "attempt_1", sequence: 7, excerpt: "原文" },
      } as never),
    ).toEqual({
      category: "model",
      label: "data_misread",
      source: "decision",
      reasonText,
      completed: true,
      completeness: 3,
      constraints: "followed",
      facts: "conflict",
      betterPath: "verify_source",
      evidence: { attemptId: "attempt_1", sequence: 7 },
    });
    expect(evaluationCaseJudgement(undefined)).toBeUndefined();
    expect(evaluationCaseJudgement({ status: "queued" })).toBeUndefined();
    expect(judgementHasIssue(undefined)).toBe(false);
  });

  it("前文带到最早一轮时用「如果」说明，不断言对话是转入的", () => {
    const priorTurns = [{ toolCalls: 0, assistantText: "好的" }];
    const code = "prior_turns_may_be_elsewhere";
    expect(evaluationReplayLimitations({ priorTurns, reachesFirstTurn: true })).toContain(code);
    expect(evaluationReplayLimitations({ priorTurns })).not.toContain(code);
    expect(priorTurnsUnavailableMessage(1)).toMatch(/最多能带 1 轮前文。如果.*转入或分出/u);
    expect(priorTurnsUnavailableMessage(1, "en")).toMatch(/At most 1 .*If this conversation/u);
  });

  it("自动带的前文少带时如实说明", () => {
    const code = "prior_turns_omitted";
    expect(evaluationReplayLimitations({ priorTurns: [], priorTurnsOmitted: true })).toContain(
      code,
    );
    expect(evaluationReplayLimitations({ priorTurns: [] })).not.toContain(code);
  });

  it("如实列出不能重现的条件", () => {
    const always = ["personal_context", "steering_inputs", "external_data"];
    expect(evaluationReplayLimitations({ priorTurns: [] })).toEqual(always);
    expect(
      evaluationReplayLimitations({
        judgement: issue({ category: "external" }),
        priorTurns: [{ toolCalls: 1, assistantText: "已查询" }, { toolCalls: 0 }],
      }),
    ).toEqual([
      "prior_tool_calls",
      "prior_workspace",
      "prior_reply_missing",
      ...always,
      "environment_failure",
    ]);
  });
});
