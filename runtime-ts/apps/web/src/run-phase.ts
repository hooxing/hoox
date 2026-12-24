import type { RunEvent } from "./api.js";
import type { MessageKey, Translate } from "./i18n/copy.js";

/**
 * 「当前在做什么」的唯一来源：只由事件里的类别推出通俗说法，
 * 不使用工具名、文件名、命令或模型写的标题；没有信号时为 working，不猜测进度。
 */
export type RunPhase =
  | "thinking"
  | "answering"
  | "research"
  | "web"
  | "processing"
  | "writing"
  | "delivering"
  | "working";

const phaseKeys: Readonly<Record<RunPhase, MessageKey>> = {
  thinking: "thinkingEllipsis",
  answering: "phaseAnswering",
  research: "phaseResearching",
  web: "phaseBrowsing",
  processing: "phaseProcessing",
  writing: "phaseWriting",
  delivering: "phaseDelivering",
  working: "processingEllipsis",
};

export function runPhaseLabel(phase: RunPhase, t: Translate): string {
  return t(phaseKeys[phase]);
}

export function toolPhase(name: string | undefined): RunPhase {
  const normalized = name?.toLowerCase() ?? "";
  if (/(fetch|crawl|browse|search|web)/u.test(normalized)) return "web";
  if (/(deliver|publish)/u.test(normalized)) return "delivering";
  if (/(write|edit|artifact|export|generate.*file|create.*file)/u.test(normalized)) {
    // todo_write 只是更新清单，不是在编写用户要的内容。
    return normalized === "todo_write" ? "working" : "writing";
  }
  if (/(shell|command|code|python|node|execute|run)/u.test(normalized)) return "processing";
  if (/(read|list|inspect|open|skill)/u.test(normalized)) return "research";
  return "working";
}

const actionPhases: Readonly<Record<string, RunPhase>> = {
  search: "web",
  read: "research",
  create: "writing",
  write: "writing",
  edit: "writing",
  deliver: "delivering",
  command: "processing",
};

export function currentRunPhase(events: readonly RunEvent[]): RunPhase {
  const running = new Map<string, RunPhase>();
  let thinking = false;
  let answering = false;
  let preparing: RunPhase | undefined;
  for (const event of events) {
    const payload =
      typeof event.payload === "object" && event.payload !== null
        ? (event.payload as Readonly<Record<string, unknown>>)
        : {};
    const callId = typeof payload.callId === "string" ? payload.callId : undefined;
    if (event.type === "thinking.started" || event.type === "thinking.delta") {
      thinking = true;
      answering = false;
      preparing = undefined;
    } else if (event.type === "thinking.completed") {
      thinking = false;
    } else if (event.type === "message.delta") {
      thinking = false;
      answering = true;
      preparing = undefined;
    } else if (event.type === "message.completed") {
      // 部分 Provider 在整段响应结束时才补发结束事件，准备中的工具要保留到它真正开始。
      thinking = false;
      answering = false;
      if (payload.stopReason !== "toolUse") preparing = undefined;
    } else if (event.type === "activity.preparing") {
      thinking = false;
      answering = false;
      preparing = actionPhases[String(payload.action)] ?? "working";
    } else if (event.type.startsWith("tool.")) {
      thinking = false;
      answering = false;
      preparing = undefined;
      const key = callId ?? String(payload.name);
      if (event.type === "tool.completed" || event.type === "tool.failed") running.delete(key);
      else if (!running.has(key)) {
        running.set(key, toolPhase(typeof payload.name === "string" ? payload.name : undefined));
      }
    }
  }
  if (thinking) return "thinking";
  return preparing ?? [...running.values()].at(-1) ?? (answering ? "answering" : "working");
}
