import type { Artifact, Run, RunEvent, RunEventPage, Thread, ThreadContextMessage } from "./api.js";

export type WorkspaceState = {
  readonly threads: readonly Thread[];
  readonly selectedThreadId: string | undefined;
  /** 同一 Thread 被再次选中也递增，拒绝跨导航边界的迟到恢复响应。 */
  readonly selectionGeneration: number;
  readonly run: Run | undefined;
  readonly eventAttemptId: string | undefined;
  readonly priorEventCount?: number;
  readonly verifiedEventCount?: number;
  readonly eventsComplete?: boolean;
  readonly events: readonly RunEvent[];
  readonly threadContext: readonly ThreadContextMessage[] | undefined;
  readonly artifacts: readonly Artifact[];
  readonly artifactsByRun: Readonly<Record<string, readonly Artifact[]>>;
};

export const initialWorkspaceState: WorkspaceState = {
  threads: [],
  selectedThreadId: undefined,
  selectionGeneration: 0,
  run: undefined,
  eventAttemptId: undefined,
  priorEventCount: 0,
  verifiedEventCount: 0,
  eventsComplete: false,
  events: [],
  threadContext: undefined,
  artifacts: [],
  artifactsByRun: {},
};

export function isRunRecovering(state: WorkspaceState): boolean {
  if (
    state.eventAttemptId === undefined ||
    (state.run?.status !== "running" && state.run?.status !== "queued")
  ) {
    return false;
  }
  const change = state.events.findLast(
    (event, index) =>
      index >= (state.priorEventCount ?? 0) && event.kind === "attempt_state_changed",
  );
  const payload = change?.payload;
  return (
    typeof payload === "object" &&
    payload !== null &&
    "status" in payload &&
    payload.status === "abandoned"
  );
}

export function mergeEvents(
  existing: readonly RunEvent[],
  incoming: readonly RunEvent[],
): readonly RunEvent[] {
  if (incoming.length === 0) return existing;
  const last = existing.at(-1)?.sequence ?? -1;
  if (incoming.every((event, index) => event.sequence > (incoming[index - 1]?.sequence ?? last))) {
    return [...existing, ...incoming];
  }
  const unique = new Map<number, RunEvent>();
  for (const event of [...existing, ...incoming]) unique.set(event.sequence, event);
  return [...unique.values()].sort((left, right) => left.sequence - right.sequence);
}

function isActiveRunStatus(status: Run["status"] | undefined): boolean {
  return status === "queued" || status === "running";
}

function updateThreadActiveRun(
  threads: readonly Thread[],
  threadId: string,
  active: boolean,
): readonly Thread[] {
  let changed = false;
  const next = threads.map((thread) => {
    if (thread.id !== threadId) return thread;
    const currentlyActive = thread.hasActiveRun === true;
    if (currentlyActive === active) return thread;
    changed = true;
    if (active) return { ...thread, hasActiveRun: true };
    const { hasActiveRun: _ignored, ...rest } = thread;
    return rest;
  });
  return changed ? next : threads;
}

export function workspaceReducer(
  state: WorkspaceState,
  action:
    | { readonly type: "threads"; readonly threads: readonly Thread[] }
    | { readonly type: "threadCreated"; readonly thread: Thread }
    | { readonly type: "threadUpdated"; readonly thread: Thread }
    | { readonly type: "threadArchived"; readonly threadId: string }
    | { readonly type: "select"; readonly threadId: string | undefined }
    | {
        readonly type: "recoverLatestRun";
        readonly threadId: string;
        readonly selectionGeneration: number;
        readonly run: Run | undefined;
      }
    | { readonly type: "startRun"; readonly run: Run }
    | { readonly type: "run"; readonly run: Run }
    | { readonly type: "events"; readonly page: RunEventPage }
    | {
        readonly type: "threadContext";
        readonly items: readonly ThreadContextMessage[] | undefined;
      }
    | {
        readonly type: "artifacts";
        readonly runId: string;
        readonly artifacts: readonly Artifact[];
      },
): WorkspaceState {
  switch (action.type) {
    case "threads":
      return { ...state, threads: action.threads };
    case "threadCreated":
      return {
        ...state,
        threads: [
          action.thread,
          ...state.threads.filter((thread) => thread.id !== action.thread.id),
        ],
      };
    case "threadUpdated":
      return {
        ...state,
        threads: state.threads.map((thread) =>
          thread.id === action.thread.id ? action.thread : thread,
        ),
      };
    case "threadArchived":
      return {
        ...state,
        threads: state.threads.filter((thread) => thread.id !== action.threadId),
      };
    case "select":
      return {
        ...state,
        selectedThreadId: action.threadId,
        selectionGeneration: state.selectionGeneration + 1,
        run: undefined,
        eventAttemptId: undefined,
        priorEventCount: 0,
        verifiedEventCount: 0,
        eventsComplete: false,
        events: [],
        threadContext: undefined,
        artifacts: [],
        artifactsByRun: {},
      };
    case "recoverLatestRun":
      // 仅接受本次选择代次发起的恢复；切走再切回同一 Thread 时旧响应也必须失效。
      if (
        state.selectedThreadId !== action.threadId ||
        state.selectionGeneration !== action.selectionGeneration
      ) {
        return state;
      }
      return {
        ...state,
        threads: updateThreadActiveRun(
          state.threads,
          action.threadId,
          isActiveRunStatus(action.run?.status),
        ),
        run: action.run,
        eventAttemptId: undefined,
        priorEventCount: 0,
        verifiedEventCount: 0,
        eventsComplete: false,
        events: [],
        artifacts: [],
        artifactsByRun: {},
      };
    case "run":
      if (
        state.run?.id === action.run.id &&
        (state.run.updatedAt > action.run.updatedAt ||
          JSON.stringify(state.run) === JSON.stringify(action.run))
      )
        return state;
      return {
        ...state,
        threads: updateThreadActiveRun(
          state.threads,
          action.run.threadId,
          isActiveRunStatus(action.run.status),
        ),
        run: action.run,
      };
    case "startRun":
      return {
        ...state,
        threads: updateThreadActiveRun(
          state.threads,
          action.run.threadId,
          isActiveRunStatus(action.run.status),
        ),
        run: action.run,
        eventAttemptId: undefined,
        priorEventCount: 0,
        verifiedEventCount: 0,
        eventsComplete: false,
        events: [],
        artifacts: [],
      };
    case "events": {
      const changed = action.page.attemptId !== state.eventAttemptId;
      let priorEventCount = changed ? state.events.length : (state.priorEventCount ?? 0);
      let verifiedEventCount = state.verifiedEventCount ?? 0;
      let previous = state.events;
      const items = action.page.items;
      const complete = action.page.hasMore === false;
      if (!changed && !items.length && state.eventsComplete === complete) return state;
      if (changed && state.eventAttemptId) {
        let ended = false;
        for (let i = state.priorEventCount ?? 0; i < previous.length; i++) {
          const type = previous[i]?.type;
          if (
            ended &&
            (type === "message.delta" ||
              type === "thinking.started" ||
              type === "thinking.delta" ||
              type === "message.completed")
          ) {
            verifiedEventCount = i;
            ended = false;
          }
          if (type === "message.completed") ended = true;
        }
      }
      if (
        priorEventCount &&
        items.some(
          (item) =>
            item.type === "message.delta" ||
            item.type.startsWith("thinking.") ||
            item.type.startsWith("tool."),
        )
      ) {
        previous = [...previous.slice(0, verifiedEventCount), ...previous.slice(priorEventCount)];
        priorEventCount = verifiedEventCount;
      }
      const events = [
        ...previous.slice(0, priorEventCount),
        ...mergeEvents(previous.slice(priorEventCount), items),
      ];
      return {
        ...state,
        events,
        eventAttemptId: action.page.attemptId,
        priorEventCount,
        verifiedEventCount,
        eventsComplete: complete,
      };
    }
    case "threadContext":
      return { ...state, threadContext: action.items };
    case "artifacts":
      return {
        ...state,
        artifacts: state.run?.id === action.runId ? action.artifacts : state.artifacts,
        artifactsByRun: { ...state.artifactsByRun, [action.runId]: action.artifacts },
      };
  }
}
