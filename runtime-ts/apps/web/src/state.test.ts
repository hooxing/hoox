import { describe, expect, it } from "vitest";
import { initialWorkspaceState, mergeEvents, workspaceReducer } from "./state.js";

describe("mergeEvents", () => {
  it("流已收到完成状态后，迟到的辅助请求不能把 Run 恢复为运行中", () => {
    const completed = {
      id: "run_1",
      threadId: "thread_1",
      status: "succeeded" as const,
      createdAt: "2026-09-04T00:00:00Z",
      updatedAt: "2026-09-04T00:00:02Z",
    };
    const current = { ...initialWorkspaceState, run: completed };
    expect(
      workspaceReducer(current, {
        type: "run",
        run: { ...completed, status: "running", updatedAt: "2026-09-04T00:00:01Z" },
      }),
    ).toBe(current);
  });
  it("按序号去重并保持事件顺序", () => {
    const event = (sequence: number) => ({
      eventId: `evt_${sequence}`,
      sequence,
      occurredAt: "2026-01-01T00:00:00Z",
      kind: "agent_event",
      type: "text",
      payload: "x",
    });
    expect(
      mergeEvents([event(2)], [event(1), event(2), event(3)]).map((value) => value.sequence),
    ).toEqual([1, 2, 3]);
  });

  it("Attempt 开始产出时舍弃未确认草稿", () => {
    const oldEvent = {
      eventId: "event-1",
      sequence: 1,
      occurredAt: "",
      kind: "agent_event",
      type: "message.delta",
      payload: { delta: "旧" },
    };
    const newEvent = { ...oldEvent, eventId: "attempt_2-1", payload: { delta: "新" } };
    const afterFirst = workspaceReducer(initialWorkspaceState, {
      type: "events",
      page: { attemptId: "attempt_1", items: [oldEvent] },
    });
    const afterRecovery = workspaceReducer(afterFirst, {
      type: "events",
      page: { attemptId: "attempt_2", items: [newEvent] },
    });
    expect(afterRecovery).toMatchObject({
      eventAttemptId: "attempt_2",
      events: [newEvent],
    });
  });

  it("新 Attempt 首次产出前保留草稿，产出后仅保留已进入下一模型轮的前缀", () => {
    const page = (attemptId: string, types: string[]) => ({
      attemptId,
      items: types.map((type, sequence) => ({
        type,
        sequence,
        eventId: attemptId + sequence,
        kind: "agent_event",
        occurredAt: "",
        payload: {},
      })),
    });
    const old = workspaceReducer(initialWorkspaceState, {
      type: "events",
      page: page("old", [
        "message.delta",
        "message.completed",
        "tool.started",
        "tool.completed",
        "thinking.started",
        "message.delta",
        "message.completed",
      ]),
    });
    const waiting = workspaceReducer(old, { type: "events", page: page("new", ["agent.started"]) });
    expect(waiting.events).toHaveLength(8);
    const next = workspaceReducer(waiting, {
      type: "events",
      page: {
        attemptId: "new",
        items: [{ ...page("new", ["message.delta"]).items[0]!, sequence: 1, eventId: "new1" }],
      },
    });
    expect(next.events.map((e) => e.eventId)).toEqual([
      "old0",
      "old1",
      "old2",
      "old3",
      "new0",
      "new1",
    ]);
  });
  it("startRun 清空当前 Run 投影但保留前序 Run 的交付物", () => {
    const run = {
      id: "run_2",
      threadId: "thread_1",
      status: "queued" as const,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const dirty = {
      ...initialWorkspaceState,
      eventAttemptId: "attempt_1",
      events: [
        {
          eventId: "event-9",
          sequence: 9,
          occurredAt: "",
          kind: "agent_event",
          type: "message.delta",
          payload: { delta: "旧" },
        },
      ],
      artifacts: [
        {
          id: "artifact_1",
          name: "旧产物",
          status: "published" as const,
          createdAt: "",
          updatedAt: "",
        },
      ],
      artifactsByRun: {
        run_1: [
          {
            id: "artifact_1",
            name: "旧产物",
            status: "published" as const,
            createdAt: "",
            updatedAt: "",
          },
        ],
      },
    };
    expect(workspaceReducer(dirty, { type: "startRun", run })).toMatchObject({
      run,
      eventAttemptId: undefined,
      events: [],
      artifacts: [],
      artifactsByRun: {
        run_1: [
          { id: "artifact_1", name: "旧产物", status: "published", createdAt: "", updatedAt: "" },
        ],
      },
    });
  });

  it("恢复只接受当前 Thread 的当前选择代次，并清空旧 Run 投影", () => {
    const selected = workspaceReducer(initialWorkspaceState, {
      type: "select",
      threadId: "thread_1",
    });
    const recoveredRun = {
      id: "run_2",
      threadId: "thread_1",
      status: "succeeded" as const,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const stale = workspaceReducer(selected, {
      type: "recoverLatestRun",
      threadId: "thread_1",
      selectionGeneration: 0,
      run: recoveredRun,
    });
    expect(stale).toBe(selected);
    const recovered = workspaceReducer(selected, {
      type: "recoverLatestRun",
      threadId: "thread_1",
      selectionGeneration: selected.selectionGeneration,
      run: recoveredRun,
    });
    expect(recovered).toMatchObject({ run: recoveredRun, events: [], artifacts: [] });
  });

  it("迟到的 Thread 创建与归档只更新列表，不隐式改写当前选择", () => {
    const thread = {
      id: "thread_2",
      title: "新线程",
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const selected = { ...initialWorkspaceState, selectedThreadId: "thread_1" };
    const afterCreate = workspaceReducer(selected, { type: "threadCreated", thread });
    expect(afterCreate).toMatchObject({
      selectedThreadId: "thread_1",
      threads: [thread],
    });
    const renamed = { ...thread, title: "采购合同付款风险", updatedAt: "2026-01-01T00:00:01Z" };
    const afterTitle = workspaceReducer(afterCreate, { type: "threadUpdated", thread: renamed });
    expect(afterTitle).toMatchObject({ selectedThreadId: "thread_1", threads: [renamed] });
    expect(
      workspaceReducer(afterCreate, { type: "threadArchived", threadId: "thread_2" }),
    ).toMatchObject({ selectedThreadId: "thread_1", threads: [] });
  });
});
