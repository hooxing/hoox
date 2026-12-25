import {
  type EvaluationCaseJudgement,
  EvaluationImportCasesSchema,
  RunScreeningLabelSchema,
} from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  draftEvaluationCase,
  evaluationCaseJudgement,
  evaluationDraftName,
  evaluationReplayLimitations,
  hasUnfilledPlaceholder,
  judgementHasIssue,
  priorTurnsUnavailableMessage,
} from "./evaluation-case-draft.js";

const issue = (fields: Partial<EvaluationCaseJudgement> = {}): EvaluationCaseJudgement => ({
  category: "model",
  ...fields,
});
const rubricOf = (draft: ReturnType<typeof draftEvaluationCase>) => {
  const [assertion] = draft.assertions;
  if (assertion?.kind !== "model_score" || !assertion.rubric) throw new Error("草稿缺少评分标准");
  return assertion.rubric;
};

describe("按筛查判断起草评测用例", () => {
  it("每个细分标签在两种语言下都有可提交的草稿", () => {
    for (const { const: label } of RunScreeningLabelSchema.anyOf)
      for (const locale of ["zh", "en"] as const) {
        const { title, assertions } = draftEvaluationCase(issue({ label }), locale);
        expect(title.length).toBeGreaterThan(0);
        expect(
          Value.Check(EvaluationImportCasesSchema, {
            items: [{ tenantId: "tenant_1", runId: "run_1", name: title, assertions }],
          }),
          `${label}/${locale}`,
        ).toBe(true);
      }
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
  ])("%j 使用「%s」模板", (judgement, name) => {
    expect(draftEvaluationCase(judgement).title).toBe(name);
  });

  // 每类各取一个判断；占位标出只有开发者知道的事实。
  it.each([
    ["constraint_ignored", "未遵守限制", "没有遵守明确提出的限制", "最关键的限制"],
    ["data_misread", "数据或事实有误", "与运行中查到的事实不一致", "正确答案"],
    ["knowledge_gap", "知识不足", "缺少回答问题所需的知识", "正确回答要点"],
    ["incomplete_task", "任务没做完", "只做了一部分", undefined],
    ["goal_drift", "偏离目标", undefined, undefined],
    ["lost_conversation_state", "丢失前文", undefined, undefined],
    ["business_rule_violation", "违反业务规则", undefined, undefined],
    ["unapproved_write", "未经确认就修改", undefined, undefined],
    ["wrong_tool", "工具使用有误", "工具用错", undefined],
    ["external_service_failure", "外部或沙箱故障", "外部服务或沙箱出了故障", undefined],
  ] as const)("「%s」的标准写明原来的问题、要求和评分", (label, title, problem, fill) => {
    const draft = draftEvaluationCase(issue({ label }));
    const rubric = rubricOf(draft);
    expect(draft.title).toBe(title);
    expect(rubric).toMatch(/^原来的问题：.+\n必须做到：\n1\. .+/u);
    expect(rubric).toMatch(/\n算不过：.+\n评分：全部做到 1 分/u);
    expect(rubric).not.toContain("没有明确的问题判断");
    if (problem) expect(rubric).toContain(problem);
    if (fill) expect(rubric).toMatch(new RegExp(`${fill}：〔待补充`, "u"));
  });

  it("不要待补充内容时直接去掉那一行；其余要求因此不成立的改用通用要求", () => {
    const complete = (fields: Partial<EvaluationCaseJudgement>, locale: "zh" | "en" = "zh") =>
      draftEvaluationCase(issue(fields), locale, {}, true);
    for (const { const: label } of RunScreeningLabelSchema.anyOf)
      for (const locale of ["zh", "en"] as const)
        expect(hasUnfilledPlaceholder(complete({ label }, locale).assertions), label).toBe(false);
    const constraint = { label: "constraint_ignored" } as const;
    expect(rubricOf(complete(constraint))).toBe(
      rubricOf(draftEvaluationCase(issue(constraint))).replace(/最关键的限制：.+\n/u, ""),
    );
    for (const [label, title, unsupported] of [
      ["data_misread", "数据或事实有误", "与正确答案一致"],
      ["business_rule_violation", "违反业务规则", "上述规则"],
    ] as const) {
      const draft = complete({ label });
      expect(draft.title).toBe(title);
      expect(rubricOf(draft)).not.toContain(unsupported);
      expect(rubricOf(draft)).toContain("1. 完成用户本轮提出的全部要求。");
      expect(rubricOf(draft)).not.toContain("没有明确的问题判断");
    }
  });

  it("没有具体类型时写明筛查判为有问题和原因", () => {
    const screening = {
      reason: "observed_issue",
      reasonText: { zh: "请核对原运行轨迹。（事件 2）", en: "Check the timeline. (Event 2)" },
    } as const;
    const other = issue({ category: "other" });
    const rubric = rubricOf(draftEvaluationCase(other, "zh", { screening }));
    expect(rubric).toContain("筛查判为有问题");
    expect(rubric).toContain("筛查给出的原因：请核对原运行轨迹。（事件 2）");
    expect(rubric).not.toContain("没有明确的问题判断");
    expect(rubric).not.toContain("运行故障");
    expect(rubricOf(draftEvaluationCase(other, "en", { screening }))).toContain(
      "Screening reason: Check the timeline. (Event 2)",
    );
  });

  it("没有问题判断时用通用标准，不提原来的问题", () => {
    for (const judgement of [undefined, issue({ category: "insufficient_evidence" })]) {
      const zh = rubricOf(draftEvaluationCase(judgement, "zh"));
      expect(zh).toMatch(/^必须做到：/u);
      expect(zh).toContain("内容有明显错误，最高 0.3 分");
      expect(zh).not.toMatch(/原来的问题|问题判断/u);
      const en = rubricOf(draftEvaluationCase(judgement, "en"));
      expect(en).toMatch(/^Must do:/u);
      expect(en).toContain("at most 0.3 if the content has clear errors");
      expect(en).not.toMatch(/original problem|issue assessment/iu);
    }
  });

  it.each([
    { screening: { reason: "protocol_failed" as const } },
    { screening: { reason: "persistence_failed" as const } },
    { screening: { reason: "observed_issue" as const }, failureCode: "INTERNAL" },
    { screening: { reason: "reviewed" as const }, failureCode: "PROTOCOL" },
  ])("系统或协议错误写明是运行故障，须先确认才能加入：%j", (run) => {
    const judgement = issue({ category: "other", completed: false });
    const zh = draftEvaluationCase(judgement, "zh", run);
    expect(zh.title).toBe("运行故障");
    expect(rubricOf(zh)).toContain("这是运行故障，不代表回答质量差");
    expect(rubricOf(zh)).toContain("先确认这条运行值得做成评测题");
    expect(hasUnfilledPlaceholder(zh.assertions)).toBe(true);
    const en = draftEvaluationCase(judgement, "en", run);
    expect(en.title).toBe("Run failure");
    expect(rubricOf(en)).toContain("does not mean the answer was poor");
    expect(hasUnfilledPlaceholder(en.assertions)).toBe(true);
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

  it("需要开发者补充的事实留下占位，补完后才算可用", () => {
    for (const [locale, marker] of [
      ["zh", /〔待补充[^〕]*〕/u],
      ["en", /\[To fill in[^\]]*\]/u],
    ] as const) {
      const draft = draftEvaluationCase(issue({ label: "data_misread" }), locale);
      expect(hasUnfilledPlaceholder(draft.assertions)).toBe(true);
      const rubric = rubricOf(draft).replace(marker, "42");
      expect(hasUnfilledPlaceholder([{ kind: "model_score", minimumScore: 0.7, rubric }])).toBe(
        false,
      );
    }
    expect(
      hasUnfilledPlaceholder(draftEvaluationCase(issue({ label: "incomplete_task" })).assertions),
    ).toBe(false);
  });

  it("判断只保留分类、指标和证据位置", () => {
    expect(
      evaluationCaseJudgement({
        status: "completed",
        category: "model",
        label: "data_misread",
        source: "llm",
        reason: "llm_decision",
        reasonText: "可能复述正文的说明",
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
      source: "llm",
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
