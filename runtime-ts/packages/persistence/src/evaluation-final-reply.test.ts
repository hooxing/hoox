import { describe, expect, it } from "vitest";
import {
  evaluationFinalReply,
  evidenceAttemptFor,
  evidenceBasisOf,
  UNJUDGED_EVIDENCE_ATTEMPT,
} from "./evaluation-final-reply.js";

const delta = (text: string) => ({ type: "message.delta", payload: { delta: text } });
const completed = (stopReason: string) => ({ type: "message.completed", payload: { stopReason } });
const tool = (name: string) => ({ type: "tool.started", payload: { name } });

describe("评测最终回复取文本规则", () => {
  it("工具调用前的文字不进入最终回复，只取最后一段", () => {
    const result = evaluationFinalReply([
      delta("我先查询规则。"),
      completed("toolUse"),
      tool("lookup"),
      delta("银行卡退款通常需要 3 个工作日。"),
      completed("stop"),
    ]);
    expect(result).toEqual({
      finalText: "银行卡退款通常需要 3 个工作日。",
      toolCalls: [{ toolName: "lookup", status: "unknown" }],
    });
  });

  it("最后一段以 toolUse 结束时没有最终回复", () => {
    expect(
      evaluationFinalReply([delta("先查一下"), completed("toolUse")]).finalText,
    ).toBeUndefined();
  });

  it("没有 message.completed 时没有最终回复", () => {
    expect(evaluationFinalReply([delta("未完成")]).finalText).toBeUndefined();
  });

  it("完整回复后还有未完成的正文时，不能用前一段作为最终证据", () => {
    expect(
      evaluationFinalReply([delta("旧正文"), completed("stop"), delta("新版正文")]).finalText,
    ).toBeUndefined();
  });

  it("截断的文本不能用来判断片段是否不存在", () => {
    expect(
      evaluationFinalReply([delta("正文开头"), completed("length")]).finalText,
    ).toBeUndefined();
  });

  it("丢失正文增量时不判分，忽略缺失的工具名", () => {
    const result = evaluationFinalReply([
      { type: "message.delta", payload: { delta: 1 } },
      delta("正文"),
      { type: "tool.started", payload: {} },
      completed("stop"),
    ]);
    expect(result).toEqual({ finalText: undefined, toolCalls: [] });
  });
  it("门控未通过时不能把 NULL 载荷判为空回复", () => {
    expect(
      evaluationFinalReply([
        { type: "message.delta", payload: null },
        { type: "message.completed", payload: null },
      ]),
    ).toEqual({ finalText: undefined, toolCalls: [] });
  });
});

describe("评分 Attempt 选择", () => {
  const attempts = [{ attempt_id: "att_new" }, { attempt_id: "att_old" }];

  it("有结果且记录了评分 Attempt 时只取该 ID，即使它不是最新", () => {
    expect(evidenceAttemptFor(attempts, { evidence_attempt_id: "att_old" })).toEqual({
      attempt_id: "att_old",
    });
  });

  it("记录的 Attempt 不在列表中时不回退到其他 Attempt", () => {
    expect(evidenceAttemptFor(attempts, { evidence_attempt_id: "att_missing" })).toBeUndefined();
  });

  it("历史结果未记录 Attempt 时回退到最新 Attempt，无结果时同样", () => {
    expect(evidenceAttemptFor(attempts, { evidence_attempt_id: null })).toEqual({
      attempt_id: "att_new",
    });
    expect(evidenceAttemptFor(attempts, undefined)).toEqual({ attempt_id: "att_new" });
  });
  it("未取证的新结果绝不回退到最新 Attempt", () => {
    expect(
      evidenceAttemptFor(attempts, { evidence_attempt_id: UNJUDGED_EVIDENCE_ATTEMPT }),
    ).toBeUndefined();
    expect(evidenceBasisOf({ evidence_attempt_id: UNJUDGED_EVIDENCE_ATTEMPT })).toBe("unjudged");
  });

  it("区分三种依据：已取证、历史结果、进行中", () => {
    expect(evidenceBasisOf({ evidence_attempt_id: "att_old" })).toBe("judged");
    expect(evidenceBasisOf({ evidence_attempt_id: null })).toBe("historical");
    expect(evidenceBasisOf(undefined)).toBeUndefined();
  });
});
