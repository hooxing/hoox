import type { Artifact, Run, RunEvent, RunEventPage, Thread, ThreadContextMessage } from "./api.js";

export type WorkspaceState = {
  readonly threads: readonly Thread[];
  readonly selectedThreadId: string | undefined;
  /** 同一 Thread 被再次选中也递增，拒绝跨导航边界的迟到恢复响应。 */
  readonly selectionGeneration: number;
  readonly run: Run | undefined;
  readonly eventAttemptId: string | undefined;
  readonly priorEventCount?: number;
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
  events: [],
  threadContext: undefined,
  artifacts: [],
  artifactsByRun: {},
};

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
        run: action.run,
        eventAttemptId: undefined,
        priorEventCount: 0,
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
      return { ...state, run: action.run };
    case "startRun":
      return {
        ...state,
        run: action.run,
        eventAttemptId: undefined,
        priorEventCount: 0,
        events: [],
        artifacts: [],
      };
    case "events": {
      const changed = action.page.attemptId !== state.eventAttemptId;
      if (!changed && !action.page.items.length) return state;
      const priorEventCount = changed ? state.events.length : (state.priorEventCount ?? 0);
      const items = action.page.items;
      const last = state.events.at(-1);
      const events =
        changed || !last || (items[0] && items[0].sequence > last.sequence)
          ? [...state.events, ...items]
          : [
              ...state.events.slice(0, priorEventCount),
              ...mergeEvents(state.events.slice(priorEventCount), items),
            ];
      return { ...state, events, eventAttemptId: action.page.attemptId, priorEventCount };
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
