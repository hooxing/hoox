import { describe, expect, it } from "vitest";
import type { PiAgentEvent, RuntimeAgentEvent } from "./events.js";
import { createLiveProjection } from "./live-projection.js";

function run(events: readonly object[]): RuntimeAgentEvent[] {
  const emitted: RuntimeAgentEvent[] = [];
  const project = createLiveProjection((event) => emitted.push(event));
  for (const event of events) project(event as PiAgentEvent);
  return emitted;
}

const update = (assistantMessageEvent: object) => ({
  type: "message_update",
  assistantMessageEvent,
});
const toolCall = (name: string, args: object) => ({
  contentIndex: 0,
  partial: { content: [{ type: "toolCall", name, arguments: args }] },
});
const end = (stopReason: string) => ({
  type: "message_end",
  message: { role: "assistant", stopReason, content: [] },
});
const text = (events: readonly RuntimeAgentEvent[]) =>
  events.flatMap((event) => (event.type === "message.delta" ? [event.delta] : [])).join("");
const nodes = (events: readonly RuntimeAgentEvent[]) =>
  events.flatMap((event) => (event.type === "milestone.recorded" ? [event.text] : []));

describe("在线事件投影", () => {
  it("开始组织工具调用时放出节点，不等参数写完", () => {
    const emitted = run([
      update({ type: "text_delta", delta: "【节" }),
      update({ type: "text_delta", delta: "点】材料已看完" }),
      update({ type: "toolcall_start", ...toolCall("write", {}) }),
    ]);
    expect(text(emitted)).toBe("材料已看完");
    expect(emitted.map((event) => event.type)).toEqual([
      "message.delta",
      "milestone.recorded",
      "activity.preparing",
    ]);
  });

  it.each(["stop", "length", "error"])("没有继续调用工具（%s）只去标记", (stopReason) => {
    const emitted = run([
      update({ type: "text_delta", delta: "【节点】核对发现合计不符。" }),
      end(stopReason),
    ]);
    expect(text(emitted)).toBe("核对发现合计不符。");
    expect(nodes(emitted)).toEqual([]);
  });

  it("思考内容里的标记不处理", () => {
    const emitted = run([update({ type: "thinking_delta", delta: "按约定写【节点】甲" })]);
    expect(emitted).toEqual([{ type: "thinking.delta", delta: "按约定写【节点】甲" }]);
  });

  it("上一条回复的节点和半截标记不串到下一条", () => {
    const emitted = run([
      update({ type: "text_delta", delta: "【节点】最终答复的首行\n【节" }),
      end("stop"),
      { type: "message_start", message: { role: "assistant" } },
      update({ type: "text_delta", delta: "【节点】新的进展" }),
      update({ type: "toolcall_start", ...toolCall("read", {}) }),
    ]);
    expect(nodes(emitted)).toEqual(["新的进展"]);
    expect(text(emitted)).toBe("最终答复的首行\n【节新的进展");
  });

  it("参数增量只放出过滤后的正文句子", () => {
    const emitted = run([
      update({
        type: "toolcall_delta",
        ...toolCall("write", { path: "a.md", content: "各单位要按时参加培训。" }),
      }),
    ]);
    expect(emitted).toEqual([{ type: "tool.arguments.preview", text: "各单位要按时参加培训。" }]);
  });
});
