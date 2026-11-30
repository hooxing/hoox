import { describe, expect, it } from "vitest";
import { evaluationFinalReply } from "./evaluation-final-reply.js";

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
      toolNames: ["lookup"],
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

  it("忽略非字符串的 delta 与缺失的工具名", () => {
    const result = evaluationFinalReply([
      { type: "message.delta", payload: { delta: 1 } },
      delta("正文"),
      { type: "tool.started", payload: {} },
      completed("stop"),
    ]);
    expect(result).toEqual({ finalText: "正文", toolNames: [] });
  });
});
