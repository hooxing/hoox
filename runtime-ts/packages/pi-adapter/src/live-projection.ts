import { MilestoneScanner, type MilestoneScan } from "@hoox/run-contracts/milestone";
import { mapPiEvent, type PiAgentEvent, type RuntimeAgentEvent } from "./events.js";
import { ToolArgumentPreview } from "./tool-argument-preview.js";

/**
 * 单个订阅的公开事件投影：正文去掉节点标记，并补出节点与参数正文预览。
 * 节点只在该回复确实继续调用工具时放出；最终回复只去标记。Thread Context 走 turn_end 原文。
 */
export function createLiveProjection(
  emit: (event: RuntimeAgentEvent) => void,
): (event: PiAgentEvent) => void {
  const scanner = new MilestoneScanner();
  const preview = new ToolArgumentPreview();
  let candidates: string[] = [];
  let callingTools = false;

  const release = () => {
    for (const text of candidates) emit({ type: "milestone.recorded", text });
    candidates = [];
  };
  const apply = (scan: MilestoneScan) => {
    if (scan.text !== "") emit({ type: "message.delta", delta: scan.text });
    candidates.push(...scan.milestones);
    if (callingTools) release();
  };
  const reset = () => {
    scanner.finish();
    preview.resetMessage();
    candidates = [];
    callingTools = false;
  };

  return (event) => {
    if (event.type === "message_start" || event.type === "agent_settled") reset();
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update.type === "text_delta") return apply(scanner.push(update.delta));
      if (update.type === "text_end") return apply(scanner.finish());
      if (update.type === "toolcall_start") {
        callingTools = true;
        apply(scanner.finish());
      }
      if (update.type === "toolcall_delta") {
        const block = update.partial.content[update.contentIndex];
        if (block?.type !== "toolCall") return;
        const text = preview.update(update.contentIndex, block.name, block.arguments);
        if (text !== undefined) emit({ type: "tool.arguments.preview", text });
        return;
      }
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      apply(scanner.finish());
      if (event.message.stopReason === "toolUse") release();
      reset();
    }
    const mapped = mapPiEvent(event);
    if (mapped !== undefined) emit(mapped);
  };
}
