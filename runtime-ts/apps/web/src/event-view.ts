import type { Milestone, RunEvent } from "./api.js";
import type { MessageKey } from "./i18n/copy.js";
import { type Translate, zh } from "./i18n/copy.js";
import { currentRunPhase, runPhaseLabel, toolPhase } from "./run-phase.js";

export type UserFacingStep = {
  readonly id: string;
  readonly label: string;
  readonly status: "running" | "completed" | "failed";
  readonly count: number;
};

export type UserFacingTodo = {
  readonly version: number;
  readonly todos: readonly {
    readonly id: string;
    readonly content: string;
    readonly status: "pending" | "in_progress" | "completed";
  }[];
};

export type RunProgress = {
  readonly currentAction: string;
  readonly steps: readonly UserFacingStep[];
  readonly todo: UserFacingTodo | undefined;
  readonly thinking:
    | { readonly text: string; readonly status: "running" | "completed" }
    | undefined;
  readonly finalMessage: string | undefined;
  readonly waitingQuestion: string | undefined;
};

export type ConversationBlock =
  | {
      readonly id: string;
      readonly type: "thinking";
      readonly text: string;
      readonly status: "running" | "completed";
      readonly startedAt?: string;
    }
  | {
      readonly id: string;
      readonly type: "answer";
      readonly noticeCode?: string;
      readonly text: string;
      readonly status: "streaming" | "completed";
    }
  | {
      readonly id: string;
      readonly type: "tool";
      readonly action: ToolAction;
      readonly title?: string;
      readonly titleKey?: MessageKey;
      readonly titleSubject?: string;
      readonly failure?: { readonly code: string; readonly message: string };
      readonly status: "running" | "completed" | "failed";
      readonly callId: string;
      readonly startedAt?: string;
    }
  | {
      readonly id: string;
      readonly type: "finalization";
      readonly callId: string;
      readonly status: "started" | "committed" | "cancelled";
    }
  | {
      readonly id: string;
      readonly type: "milestone";
      readonly milestone: Milestone;
    }
  | ConversationSignal;

/** 只供滚动行与时间轴使用的提示，详细过程里不出现。 */
export type ConversationSignal = {
  readonly id: string;
  readonly type: "signal";
  /** thinking 表示正在思考但还没有任何文字。 */
  readonly signal: "thinking" | "preparing" | "writing" | "todo" | "todoDone";
  /** preparing 存阶段类别，其余存可直接显示的文字。 */
  readonly text: string;
  readonly startedAt?: string;
};

export type ToolAction =
  | "search"
  | "fetch"
  | "read"
  | "create"
  | "write"
  | "edit"
  | "deliver"
  | "command"
  | "other";

export type ConversationSection =
  | Extract<ConversationBlock, { type: "answer" | "tool" }>
  | {
      readonly id: string;
      readonly type: "activity";
      readonly items: readonly (
        | Extract<ConversationBlock, { type: "thinking" }>
        | Extract<ConversationBlock, { type: "tool" }>
      )[];
    };

function processRange(value: unknown): Milestone["process"] {
  const range = object(value);
  return typeof range?.runId === "string" &&
    typeof range.attemptId === "string" &&
    Number.isSafeInteger(range.after) &&
    Number.isSafeInteger(range.before)
    ? {
        runId: range.runId,
        attemptId: range.attemptId,
        after: range.after as number,
        before: range.before as number,
      }
    : undefined;
}

export function parseMilestone(value: unknown): Milestone | undefined {
  const item = object(value);
  if (typeof item?.id !== "string" || item.id.length === 0) return undefined;
  if (typeof item.text !== "string" || item.text.trim().length === 0) return undefined;
  const range = processRange(item.process);
  return {
    id: item.id,
    text: item.text.trim(),
    ...(range === undefined ? {} : { process: range }),
  };
}

function object(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim().slice(0, 500)
    : undefined;
}

/** waiting 问题是用户可见正文，不能沿用工具字段的展示截断。 */
function waitingQuestionText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function normalizedWholeText(value: string): string {
  return value.trim().replace(/\s+/gu, " ");
}

function todoSnapshot(value: unknown): UserFacingTodo | undefined {
  const snapshot = object(value);
  const version = snapshot?.version;
  const rawTodos = snapshot?.todos;
  if (
    snapshot?.schemaVersion !== 1 ||
    !Number.isSafeInteger(version) ||
    (version as number) < 1 ||
    !Array.isArray(rawTodos) ||
    rawTodos.length < 1 ||
    rawTodos.length > 20
  ) {
    return undefined;
  }
  const ids = new Set<string>();
  let inProgressCount = 0;
  const todos = rawTodos.flatMap((raw) => {
    const todo = object(raw);
    const id = todo?.id;
    const content = todo?.content;
    const status = todo?.status;
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9_]{0,63}$/u.test(id) ||
      ids.has(id) ||
      typeof content !== "string" ||
      content.trim().length === 0 ||
      content.trim().length > 240 ||
      (status !== "pending" && status !== "in_progress" && status !== "completed")
    ) {
      return [];
    }
    ids.add(id);
    if (status === "in_progress") inProgressCount += 1;
    return [
      {
        id,
        content: content.trim(),
        status: status as "pending" | "in_progress" | "completed",
      },
    ];
  });
  if (todos.length !== rawTodos.length || inProgressCount > 1) return undefined;
  return { version: version as number, todos };
}

/** 工具名只用于归类，不把调用标识或工具协议直接暴露给用户。 */
export function toolActionLabel(name: string | undefined, t: Translate = zh): string {
  return runPhaseLabel(toolPhase(name), t);
}

function toolAction(name: string | undefined): ToolAction {
  const normalized = name?.toLowerCase() ?? "";
  if (/(fetch|crawl|browse)/u.test(normalized)) return "fetch";
  if (/(search|web)/u.test(normalized)) return "search";
  if (/(write|artifact|export|generate.*file|create.*file|deliver_file)/u.test(normalized)) {
    return "create";
  }
  if (/(shell|command|code|python|node|execute|run)/u.test(normalized)) return "command";
  if (/(read|list|inspect|open)/u.test(normalized)) return "read";
  return "other";
}

function toolPresentationAction(
  payload: Readonly<Record<string, unknown>> | undefined,
): ToolAction | undefined {
  const action = text(object(payload?.presentation)?.action);
  return action === "search" ||
    action === "fetch" ||
    action === "read" ||
    action === "create" ||
    action === "write" ||
    action === "edit" ||
    action === "deliver" ||
    action === "command" ||
    action === "other"
    ? action
    : undefined;
}

/** 展示标题只能来自服务端显式提供的安全摘要，前端不解析或泄露原始工具参数。 */
function toolPresentationTitle(payload: Readonly<Record<string, unknown>> | undefined) {
  const presentation = object(payload?.presentation);
  return text(presentation?.title);
}

const toolTitleKeys: Readonly<Record<string, MessageKey>> = {
  run_code: "orchestrateTools",
  list_agents: "listCollaborators",
  spawn_agent: "startCollaborativeTask",
  wait_agent: "waitForCollaborativeTask",
  send_message: "sendCollaborativeMessage",
  followup_task: "followUpCollaborativeTask",
  interrupt_agent: "stopCollaborativeTask",
  todo_write: "updateTaskChecklist",
  automation_update: "manageScheduledTasks",
};

function toolTitleCopy(name: string | undefined, title: string | undefined) {
  if (name === undefined || title === undefined) return {};
  const prefix =
    name === "skill"
      ? zh("loadSkill")
      : name === "declare_deliverables"
        ? zh("prepareDeliverables")
        : undefined;
  if (prefix !== undefined && (title === prefix || title.startsWith(`${prefix} `))) {
    const subject = title.slice(prefix.length).trim();
    return {
      titleKey:
        name === "skill" ? (subject ? "loadNamedSkill" : "loadSkill") : "prepareNamedDeliverables",
      titleSubject: subject,
    } as const;
  }
  const key = Object.hasOwn(toolTitleKeys, name) ? toolTitleKeys[name] : undefined;
  return key === undefined ? {} : { titleKey: key };
}

function toolFailure(payload: Readonly<Record<string, unknown>> | undefined) {
  const failure = object(payload?.failure);
  const code = text(failure?.code);
  const message = text(failure?.message);
  return code !== undefined && /^[A-Z][A-Z0-9_]{0,79}$/u.test(code) && message !== undefined
    ? { code, message }
    : undefined;
}

/**
 * 保留模型回复、思考与工具调用的原始先后关系；callId 只用于更新对应工具块。
 */
export function createConversationProjector() {
  const blocks: ConversationBlock[] = [];
  const tools = new Map<string, number>();
  const finalizations = new Map<string, number>();
  let activeThinking: number | undefined;
  let activeAnswer: number | undefined;
  // Provider 可能缺少 thinking_end；进入后续语义阶段前必须先收敛旧思考。
  const completeActiveThinking = () => {
    const index = activeThinking;
    const block = index === undefined ? undefined : blocks[index];
    if (index !== undefined && block?.type === "thinking") {
      blocks[index] = { ...block, status: "completed" };
    }
    activeThinking = undefined;
  };

  const milestones = new Set<string>();
  const finishedTodos = new Set<string>();
  let todoSeen = false;
  // 同类的最新提示原地替换，长时间生成参数时不会堆积成千上万个块。
  const signal = (
    id: string,
    kind: ConversationSignal["signal"],
    value: string,
    startedAt: string,
  ) => {
    const last = blocks.at(-1);
    if (kind !== "todoDone" && last?.type === "signal" && last.signal === kind) {
      blocks[blocks.length - 1] = { ...last, text: value };
    } else {
      blocks.push({ id, type: "signal", signal: kind, text: value, startedAt });
    }
  };

  return {
    append(events: readonly RunEvent[]): readonly ConversationBlock[] {
      for (const event of events) {
        const payload = object(event.payload);
        if (event.type === "milestone.recorded") {
          const milestone = parseMilestone(payload);
          if (milestone === undefined || milestones.has(milestone.id)) continue;
          milestones.add(milestone.id);
          completeActiveThinking();
          activeAnswer = undefined;
          blocks.push({ id: event.eventId, type: "milestone", milestone });
          continue;
        }
        if (event.type === "tool.arguments.preview") {
          const preview = text(payload?.text);
          if (preview !== undefined) signal(event.eventId, "writing", preview, event.occurredAt);
          continue;
        }
        if (event.type === "todo.updated") {
          const snapshot = todoSnapshot(payload?.snapshot);
          // 从中途开始读（追加输入切开的后半段、重新执行）时，已完成的步骤不是这一段做的。
          const inherited = !todoSeen && (snapshot?.version ?? 1) > 1;
          if (snapshot !== undefined) todoSeen = true;
          for (const todo of snapshot?.todos ?? []) {
            if (todo.status !== "completed" || finishedTodos.has(todo.id)) continue;
            finishedTodos.add(todo.id);
            if (inherited) continue;
            signal(`${event.eventId}-${todo.id}`, "todoDone", todo.content, event.occurredAt);
          }
          const current = snapshot?.todos.find((todo) => todo.status === "in_progress");
          if (current !== undefined)
            signal(event.eventId, "todo", current.content, event.occurredAt);
          continue;
        }
        if (event.type === "thinking.started") {
          activeAnswer = undefined;
          completeActiveThinking();
          activeThinking = blocks.length;
          blocks.push({
            id: event.eventId,
            type: "thinking",
            text: "",
            status: "running",
            startedAt: event.occurredAt,
          });
          continue;
        }
        if (event.type === "thinking.delta") {
          activeAnswer = undefined;
          if (activeThinking === undefined) {
            activeThinking = blocks.length;
            blocks.push({
              id: event.eventId,
              type: "thinking",
              text: "",
              status: "running",
              startedAt: event.occurredAt,
            });
          }
          const block = blocks[activeThinking];
          const delta = payload?.delta;
          if (block?.type === "thinking" && typeof delta === "string") {
            blocks[activeThinking] = { ...block, text: `${block.text}${delta}` };
          }
          continue;
        }
        if (event.type === "thinking.completed") {
          completeActiveThinking();
          continue;
        }
        if (event.type === "message.delta") {
          completeActiveThinking();
          const delta = payload?.delta;
          if (typeof delta !== "string") continue;
          if (activeAnswer === undefined) {
            activeAnswer = blocks.length;
            blocks.push({ id: event.eventId, type: "answer", text: "", status: "streaming" });
          }
          const block = blocks[activeAnswer];
          if (block?.type === "answer")
            blocks[activeAnswer] = { ...block, text: `${block.text}${delta}` };
          continue;
        }
        if (event.type === "agent.started") {
          completeActiveThinking();
          activeAnswer = undefined;
          continue;
        }
        if (event.type === "runtime.notice") {
          completeActiveThinking();
          activeAnswer = undefined;
          const message = text(payload?.message);
          if (message !== undefined) {
            blocks.push({
              id: `runtime-notice-${event.eventId}`,
              type: "answer",
              noticeCode: text(payload?.code) ?? "",
              text: message,
              status: "completed",
            });
          }
          continue;
        }
        if (event.type === "message.completed") {
          const answerIndex = activeAnswer;
          const answer = answerIndex === undefined ? undefined : blocks[answerIndex];
          if (answerIndex !== undefined && answer?.type === "answer") {
            blocks[answerIndex] = { ...answer, status: "completed" };
          }
          completeActiveThinking();
          activeAnswer = undefined;
          continue;
        }
        if (event.type === "finalization.started") {
          activeAnswer = undefined;
          completeActiveThinking();
          const callId = text(payload?.callId);
          if (callId === undefined) continue;
          finalizations.set(callId, blocks.length);
          blocks.push({
            id: event.eventId,
            type: "finalization",
            callId,
            status: "started",
          });
          continue;
        }
        if (event.type === "finalization.cancelled" || event.type === "final_answer.committed") {
          const callId = text(payload?.callId);
          const index = callId === undefined ? undefined : finalizations.get(callId);
          const block = index === undefined ? undefined : blocks[index];
          if (index !== undefined && block?.type === "finalization") {
            blocks[index] = {
              ...block,
              status: event.type === "final_answer.committed" ? "committed" : "cancelled",
            };
          }
          continue;
        }
        if (event.type === "activity.preparing") {
          completeActiveThinking();
          signal(event.eventId, "preparing", text(payload?.action) ?? "other", event.occurredAt);
          continue;
        }
        if (!event.type.startsWith("tool.")) continue;
        activeAnswer = undefined;
        completeActiveThinking();
        const name = text(payload?.name);
        // 阶段标志由 finalization 事件展示，不能再出现一个误导性的普通工具卡片。
        if (name === "collapse_process_for_final_answer" || name === "begin_final_answer") {
          continue;
        }
        const callId = text(payload?.callId) ?? `${name ?? "unknown"}:${event.sequence}`;
        const index = tools.get(callId);
        const status =
          event.type === "tool.failed" || payload?.isError === true
            ? "failed"
            : event.type === "tool.completed"
              ? "completed"
              : "running";
        const failure = status === "failed" ? toolFailure(payload) : undefined;
        if (index === undefined) {
          const title = toolPresentationTitle(payload);
          tools.set(callId, blocks.length);
          blocks.push({
            id: event.eventId,
            type: "tool",
            action: toolPresentationAction(payload) ?? toolAction(name),
            status,
            callId,
            startedAt: event.occurredAt,
            ...(title === undefined ? {} : { title }),
            ...toolTitleCopy(name, title),
            ...(failure === undefined ? {} : { failure }),
          });
        } else {
          const block = blocks[index];
          if (block?.type === "tool") {
            const title = toolPresentationTitle(payload) ?? block.title;
            const { failure: _previousFailure, ...previousBlock } = block;
            blocks[index] = {
              ...previousBlock,
              status,
              ...(title === undefined ? {} : { title }),
              ...(failure === undefined ? {} : { failure }),
            };
          }
        }
      }

      return blocks.flatMap((block): ConversationBlock[] => {
        if ((block.type !== "thinking" && block.type !== "answer") || block.text.length > 0)
          return [block];
        return block.type === "thinking" && block.status === "running"
          ? [
              {
                id: block.id,
                type: "signal",
                signal: "thinking",
                text: "",
                ...(block.startedAt === undefined ? {} : { startedAt: block.startedAt }),
              },
            ]
          : [];
      });
    },
  };
}

export function buildConversationBlocks(events: readonly RunEvent[]): readonly ConversationBlock[] {
  return createConversationProjector()
    .append(events)
    .filter((block) => block.type !== "signal");
}

/**
 * 回答是执行阶段的硬边界；创建和修改文件保持直出，其余过程在相邻区间内折叠聚合。
 */
export function buildConversationSections(
  blocks: readonly ConversationBlock[],
): readonly ConversationSection[] {
  const sections: ConversationSection[] = [];
  let grouped: Array<
    Extract<ConversationBlock, { type: "thinking" }> | Extract<ConversationBlock, { type: "tool" }>
  > = [];
  const flush = () => {
    if (grouped.length === 0) return;
    sections.push({
      id: `activity-${grouped[0]?.id ?? sections.length}`,
      type: "activity",
      items: grouped,
    });
    grouped = [];
  };

  for (const block of blocks) {
    if (block.type === "signal" || block.type === "milestone") continue;
    if (block.type === "finalization") {
      flush();
    } else if (block.type === "answer") {
      flush();
      sections.push(block);
    } else if (
      block.type === "tool" &&
      (block.action === "create" ||
        block.action === "write" ||
        block.action === "edit" ||
        block.action === "deliver")
    ) {
      flush();
      sections.push(block);
    } else {
      grouped.push(block);
    }
  }
  flush();
  return sections;
}

function toolDescriptor(
  event: RunEvent,
  t: Translate,
): { readonly key: string; readonly label: string } | undefined {
  if (!event.type.startsWith("tool.")) return undefined;
  const payload = object(event.payload);
  const name = text(payload?.name);
  if (name === "collapse_process_for_final_answer" || name === "begin_final_answer") {
    return undefined;
  }
  // callId 仅作前端聚合键，不能进入可见文案。
  const key = text(payload?.callId) ?? `${name ?? "unknown"}:${event.sequence}`;
  return { key, label: toolActionLabel(name, t) };
}

/**
 * 将底层事件投影为有限的用户动作。未知生命周期事件被刻意忽略，避免页面成为调试日志。
 */
export function buildRunProgress(events: readonly RunEvent[], t: Translate = zh): RunProgress {
  const byTool = new Map<string, number>();
  const steps: UserFacingStep[] = [];
  const messageDeltas: string[] = [];
  const thinkingBlocks: string[] = [];
  let activeThinkingBlock = -1;
  let thinkingActive = false;
  let waitingQuestion: string | undefined;
  let todo: UserFacingTodo | undefined;
  // 当前状态必须与对话投影共享“最多一个活动思考”的边界。
  const completeThinking = () => {
    thinkingActive = false;
    activeThinkingBlock = -1;
  };

  for (const event of events) {
    if (event.type === "thinking.started") {
      thinkingBlocks.push("");
      activeThinkingBlock = thinkingBlocks.length - 1;
      thinkingActive = true;
      continue;
    }
    if (event.type === "thinking.delta") {
      const delta = object(event.payload)?.delta;
      if (typeof delta === "string") {
        if (activeThinkingBlock < 0 || !thinkingActive) {
          thinkingBlocks.push("");
          activeThinkingBlock = thinkingBlocks.length - 1;
        }
        thinkingBlocks[activeThinkingBlock] =
          `${thinkingBlocks[activeThinkingBlock] ?? ""}${delta}`;
        thinkingActive = true;
      }
      continue;
    }
    if (event.type === "thinking.completed") {
      completeThinking();
      continue;
    }
    if (event.type === "message.delta") {
      completeThinking();
      const delta = object(event.payload)?.delta;
      // 每个字符串片段（包括独立空格和换行）都是 Markdown 结构的一部分。
      if (typeof delta === "string") {
        messageDeltas.push(delta);
      }
      continue;
    }
    if (event.type === "message.completed") {
      // 兼容缺少 thinking_end 的 Provider：assistant message 结束即视为本轮思考结束。
      completeThinking();
      continue;
    }
    if (event.type === "run_waiting") {
      waitingQuestion =
        waitingQuestionText(object(event.payload)?.question) ?? t("waitingForInformation");
      continue;
    }
    if (event.type === "todo.updated") {
      const snapshot = todoSnapshot(object(event.payload)?.snapshot);
      if (snapshot !== undefined) todo = snapshot;
      continue;
    }
    if (
      event.type.startsWith("tool.") ||
      event.type === "activity.preparing" ||
      event.type === "finalization.started"
    ) {
      completeThinking();
    }
    const descriptor = toolDescriptor(event, t);
    if (descriptor === undefined) continue;
    const index = byTool.get(descriptor.key);
    const nextStatus =
      event.type === "tool.failed" || object(event.payload)?.isError === true
        ? "failed"
        : event.type === "tool.completed"
          ? "completed"
          : "running";
    if (index === undefined) {
      byTool.set(descriptor.key, steps.length);
      steps.push({ id: descriptor.key, label: descriptor.label, status: nextStatus, count: 1 });
    } else {
      const previous = steps[index];
      if (previous !== undefined) steps[index] = { ...previous, status: nextStatus };
    }
  }

  // 相邻的同类完成动作压缩为一步，降低重复工具调用的视觉噪声。
  const compacted: UserFacingStep[] = [];
  for (const step of steps) {
    const previous = compacted.at(-1);
    if (
      previous?.label === step.label &&
      previous.status === step.status &&
      step.status !== "running"
    ) {
      compacted[compacted.length - 1] = { ...previous, count: previous.count + step.count };
    } else {
      compacted.push(step);
    }
  }
  const finalMessage = messageDeltas.join("");
  const thinkingText = thinkingBlocks.filter((block) => block.length > 0).join("\n\n");
  return {
    currentAction: runPhaseLabel(currentRunPhase(events), t),
    steps: compacted,
    todo,
    thinking:
      thinkingText.length === 0
        ? undefined
        : { text: thinkingText, status: thinkingActive ? "running" : "completed" },
    finalMessage: messageDeltas.length > 0 ? finalMessage : undefined,
    waitingQuestion:
      waitingQuestion !== undefined &&
      normalizedWholeText(finalMessage) !== normalizedWholeText(waitingQuestion)
        ? waitingQuestion
        : undefined,
  };
}
