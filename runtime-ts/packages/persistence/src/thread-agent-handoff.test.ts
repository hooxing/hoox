import {
  assertThreadActiveHistory,
  type ThreadHistoryMessageV1,
  threadActiveHistoryDigest,
} from "@hoox/run-contracts";
import { describe, expect, it } from "vitest";
import { projectAgentHandoffHistory } from "./thread-agent-handoff.js";

const oldAssistant = {
  sequence: 2,
  role: "assistant",
  timestamp: 2,
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-sonnet",
  stopReason: "toolUse",
  content: [
    { type: "text", text: "我先核对账单。" },
    { type: "thinking", thinking: "旧模型推理", thinkingSignature: "signature-old" },
    { type: "thinking", thinking: "", redacted: true, thinkingSignature: "encrypted-old" },
    {
      type: "toolCall",
      id: "toolu_paid",
      name: "billing_lookup",
      arguments: { month: "11月" },
      thoughtSignature: "tool-signature-old",
    },
    { type: "toolCall", id: "toolu_pending", name: "billing_export", arguments: { year: 2026 } },
  ],
} satisfies ThreadHistoryMessageV1;

describe("projectAgentHandoffHistory", () => {
  it("保留异模型的对话原文和工具事实，但不暴露旧协议或未结算工具状态", () => {
    const user = { sequence: 1, role: "user", text: "请核对 11 月账单。", timestamp: 1 } as const;
    const newCall = {
      sequence: 5,
      role: "assistant",
      timestamp: 5,
      api: "openai-completions",
      provider: "openai",
      model: "gpt",
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "call_gpt", name: "invoice_lookup", arguments: {} }],
    } as const;
    const newResult = {
      sequence: 6,
      role: "toolResult",
      toolCallId: "call_gpt",
      toolName: "invoice_lookup",
      timestamp: 6,
      text: "发票已开具",
      isError: false,
    } as const;
    const messages = [
      user,
      oldAssistant,
      {
        sequence: 4,
        role: "toolResult",
        toolCallId: "toolu_paid",
        toolName: "billing_lookup",
        text: `已结清\n${"明细".repeat(2000)}`,
        timestamp: 4,
        isError: false,
      },
      newCall,
      newResult,
    ] satisfies ThreadHistoryMessageV1[];
    const projected = projectAgentHandoffHistory(messages, new Set([1, 2, 4]));
    expect(projected.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "toolResult",
    ]);
    expect(projected[0]).toBe(user);
    expect(projected.slice(2)).toEqual([newCall, newResult]);
    expect(projected[1]).toMatchObject({
      stopReason: "stop",
      content: [
        { type: "text", text: "我先核对账单。" },
        { type: "text", text: expect.stringContaining("billing_lookup") },
        { type: "text", text: expect.stringContaining("billing_export") },
        { type: "text", text: expect.stringContaining("已截断") },
      ],
    });
    const json = JSON.stringify(projected[1]);
    expect(json).toContain("成功");
    expect(json).toContain("已结清");
    expect(json).not.toMatch(/toolu_|thinking|signature|encrypted|�/u);
    expect(json.length).toBeLessThan(2_000);
    expect(oldAssistant.content).toHaveLength(5);
    const unsigned = {
      schemaVersion: 1,
      projectionSchemaVersion: 1,
      throughSequence: 6,
      messages: projected,
    } as const;
    assertThreadActiveHistory({ ...unsigned, digest: threadActiveHistoryDigest(unsigned) });
  });

  it("拒绝把另一轮工具结果伪装成旧工具的回执", () => {
    expect(() =>
      projectAgentHandoffHistory(
        [
          oldAssistant,
          {
            sequence: 3,
            role: "toolResult",
            toolCallId: "toolu_paid",
            toolName: "invoice_lookup",
            timestamp: 3,
            text: "已开票",
            isError: false,
          },
        ],
        new Set([2, 3]),
      ),
    ).toThrow("配对 call");
  });
});
