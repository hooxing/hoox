// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run, RunEvent, ThreadContextMessage } from "./api.js";
import { TICKER_INTERVAL_MS } from "./process-timeline.js";
import { ThreadTranscript } from "./workspace-view.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const run: Run = {
  id: "run-1",
  threadId: "thread-1",
  status: "running",
  createdAt: "2026-12-23T00:00:00.000Z",
  updatedAt: "2026-12-23T00:00:00.000Z",
};

function events(
  ...items: readonly (readonly [string, Readonly<Record<string, unknown>>?])[]
): readonly RunEvent[] {
  return items.map(([type, payload], index) => ({
    eventId: `e${index}`,
    sequence: index,
    occurredAt: `2026-12-23T00:00:${String(index).padStart(2, "0")}.000Z`,
    kind: "agent_event",
    type,
    payload: payload ?? {},
  }));
}

const thinking = (text: string) => ["thinking.delta", { delta: text }] as const;
const node = (id: string, text: string) => ["milestone.recorded", { id, text }] as const;
const command = (callId: string, title: string) =>
  [
    "tool.started",
    { callId, name: "exec_command", presentation: { action: "command", title } },
  ] as const;

describe("过程时间轴", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const render = (element: React.ReactElement) => act(() => root.render(element));
  const rows = () => [...container.querySelectorAll<HTMLElement>(".pt-row:not([hidden])")];
  const lines = () => rows().map((row) => row.querySelector(".pt-line")?.textContent);
  const rolling = () => container.querySelector(".pt-ticker-line:not(.is-leave)")?.textContent;

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  const transcript = (items: readonly RunEvent[], status: Run["status"] = "running") => (
    <ThreadTranscript
      messages={[]}
      currentRun={{ ...run, status }}
      currentRunEvents={items}
      displayDetail="milestones"
    />
  );

  it("只看结果档：思考转成外文后滚动行显示「正在思考」，展开内容不过滤", () => {
    const english = 'I decided "市人民政府办公室".\n';
    const result = (items: readonly RunEvent[]) => (
      <ThreadTranscript
        messages={[]}
        currentRun={run}
        currentRunEvents={items}
        displayDetail="result"
      />
    );
    render(result(events(command("a", "查阅公文写作规范"))));
    expect(rolling()).toBe("查阅公文写作规范");
    render(result(events(command("a", "查阅公文写作规范"), thinking(english))));
    act(() => vi.advanceTimersByTime(TICKER_INTERVAL_MS));
    expect(rolling()).toBe("正在思考");
    act(() => container.querySelector<HTMLButtonElement>("button.pt-line")?.click());
    expect(container.querySelector(".pt-panel")?.textContent).toContain("I decided");
  });

  it("滚动行按固定节奏换句，只跳到最新一句，读屏不播报", () => {
    render(transcript(events(thinking("先看规范。"))));
    expect(rolling()).toBe("先看规范。");
    render(transcript(events(thinking("先看规范。"), thinking("再核对日期。"))));
    render(transcript(events(thinking("先看规范。"), thinking("再核对日期。起草正文。"))));
    expect(rolling()).toBe("先看规范。");
    act(() => vi.advanceTimersByTime(TICKER_INTERVAL_MS));
    expect(rolling()).toBe("起草正文。");
    expect(container.querySelector(".pt-ticker-line.is-leave")?.textContent).toBe("先看规范。");
    expect(container.querySelector(".pt-ticker")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector("button.pt-line")?.getAttribute("aria-label")).toBe(
      "查看过程, 进行中",
    );
    // 新句子不可显示时保留上一句。
    render(transcript(events(thinking("先看规范。"), thinking("起草正文。password=abc。"))));
    act(() => vi.advanceTimersByTime(TICKER_INTERVAL_MS));
    expect(rolling()).not.toContain("password");
  });

  it("思考里没有可显示的句子时给出已用时和上一步，按十秒更新", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:02.000Z"));
    const english = thinking("Let me lay out the totals first.\n");
    render(
      transcript(
        events(
          command("a", "核对各月合计"),
          ["tool.completed", { callId: "a", name: "exec_command" }],
          english,
        ),
      ),
    );
    expect(rolling()).toBe("正在思考 · 上一步：核对各月合计");
    act(() => vi.advanceTimersByTime(9_000));
    expect(rolling()).toBe("正在思考 · 上一步：核对各月合计");
    act(() => vi.advanceTimersByTime(1_000));
    act(() => vi.advanceTimersByTime(TICKER_INTERVAL_MS));
    expect(rolling()).toBe("正在思考 · 10 秒 · 上一步：核对各月合计");
    act(() => vi.advanceTimersByTime(60_000));
    act(() => vi.advanceTimersByTime(TICKER_INTERVAL_MS));
    expect(rolling()).toBe("正在思考 · 1 分 10 秒 · 上一步：核对各月合计");
  });

  it("节点到达时并入当前行，已展开的行保持展开和焦点，并播报节点", () => {
    const before = [thinking("先看规范。"), command("c1", "查阅公文写作规范")] as const;
    render(transcript(events(...before)));
    const button = container.querySelector<HTMLButtonElement>("button.pt-line");
    button?.focus();
    act(() => button?.click());
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    render(transcript(events(...before, node("m1", "先按公文格式起草"))));
    const after = container.querySelector<HTMLButtonElement>("button.pt-line");
    expect(after).toBe(button);
    expect(document.activeElement).toBe(after);
    expect(after?.getAttribute("aria-expanded")).toBe("true");
    expect(after?.textContent).toBe("先按公文格式起草");
    expect(container.querySelector(".pt-panel .pt-caption")?.textContent).toBe(
      "得出这条进展前的过程",
    );
    expect(container.querySelector(".pt-panel")?.textContent).toContain("查阅公文写作规范");
    expect(container.querySelector("[aria-live]")?.textContent).toBe("先按公文格式起草");

    act(() => {
      after?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector(".pt-panel")).toBeNull();
    expect(document.activeElement).toBe(after);
  });

  it("超过五个节点只露最近四个，更早的可展开；文字里不出现步数", () => {
    const items = Array.from({ length: 6 }, (_, index) => [
      command(`c${index}`, "核对材料"),
      node(`m${index}`, `第${index + 1}项材料已核对`),
    ]).flat();
    render(transcript(events(...items), "succeeded"));
    expect(lines()).toEqual([
      "查看更早的进展",
      "第3项材料已核对",
      "第4项材料已核对",
      "第5项材料已核对",
      "第6项材料已核对",
    ]);
    act(() => rows()[0]?.querySelector("button")?.click());
    expect(lines()).toHaveLength(7);
    expect(container.textContent).not.toMatch(/\d+\s*步/u);
  });

  it("完成后给出用时和查看过程，回复直接显示", () => {
    render(
      transcript(
        events(
          command("c1", "查阅规范"),
          ["tool.completed", { callId: "c1", name: "exec_command" }],
          ["message.delta", { delta: "通知已经起草好。" }],
          ["message.completed", {}],
        ),
        "succeeded",
      ),
    );
    expect(lines()).toEqual(["已完成 · 用时 3 秒 · 查看过程"]);
    expect(container.querySelector(".agent-answer-block")?.textContent).toBe("通知已经起草好。");
  });

  it("历史回复的节点和其余过程都在点开时才读取", async () => {
    const messages: readonly ThreadContextMessage[] = [
      {
        sequence: 1,
        runId: "run-old",
        role: "assistant",
        phase: "commentary",
        text: "日期已经核对",
        milestones: [
          {
            id: "m1",
            text: "日期已经核对",
            process: { runId: "run-old", attemptId: "a1", after: -1, before: 2 },
          },
        ],
        createdAt: run.createdAt,
      },
      {
        sequence: 2,
        runId: "run-old",
        role: "assistant",
        phase: "final_answer",
        text: "通知已经起草好。",
        createdAt: run.updatedAt,
      },
    ];
    const loadProcessRange = vi.fn(async () => events(command("c1", "核对星期")));
    const loadRunEvents = vi.fn(async () =>
      events(command("c1", "核对星期"), node("m1", "日期已经核对"), command("c2", "生成文档"), [
        "message.delta",
        { delta: "通知已经起草好。" },
      ]),
    );
    render(
      <ThreadTranscript
        messages={messages}
        displayDetail="milestones"
        loadRunEvents={loadRunEvents}
        loadProcessRange={loadProcessRange}
      />,
    );
    expect(lines()).toEqual(["日期已经核对", "查看其余过程"]);
    expect(container.textContent).toContain("通知已经起草好。");
    expect(loadProcessRange).not.toHaveBeenCalled();
    expect(loadRunEvents).not.toHaveBeenCalled();

    await act(async () => rows()[0]?.querySelector("button")?.click());
    expect(loadProcessRange).toHaveBeenCalledExactlyOnceWith(messages[0]?.milestones?.[0]?.process);
    expect(rows()[0]?.querySelector(".pt-panel")?.textContent).toContain("核对星期");

    await act(async () => rows()[1]?.querySelector("button")?.click());
    const rest = rows()[1]?.querySelector(".pt-panel")?.textContent;
    expect(rest).toContain("生成文档");
    expect(rest).not.toContain("核对星期");
    expect(rest).not.toContain("通知已经起草好");
  });

  it("没做过多步工作的历史回答不挂查看过程", () => {
    render(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: "run-old",
            role: "assistant",
            phase: "final_answer",
            text: "是星期一。",
            createdAt: run.createdAt,
          },
        ]}
        displayDetail="result"
        loadRunEvents={vi.fn(async () => [])}
      />,
    );
    expect(container.querySelector(".process-timeline")).toBeNull();
    expect(container.textContent).toContain("是星期一。");
  });

  const reply = (extra: Partial<ThreadContextMessage>): ThreadContextMessage => ({
    sequence: 1,
    runId: "run-old",
    role: "assistant",
    phase: "final_answer",
    text: "通知已经起草好。",
    createdAt: run.createdAt,
    ...extra,
  });
  const readProcess = () =>
    vi.fn(async () =>
      events(command("c1", "生成文档"), ["message.delta", { delta: "通知已经起草好。" }]),
    );

  it.each(["milestones", "result"] as const)(
    "%s 档：只调过工具、没写中间说明的历史回复给查看过程",
    async (displayDetail) => {
      const loadRunEvents = readProcess();
      render(
        <ThreadTranscript
          messages={[reply({ hasProcess: true })]}
          displayDetail={displayDetail}
          loadRunEvents={loadRunEvents}
        />,
      );
      expect(lines()).toEqual(["查看过程"]);
      await act(async () => rows()[0]?.querySelector("button")?.click());
      const panel = rows()[0]?.querySelector(".pt-panel")?.textContent;
      expect(panel).toContain("生成文档");
      expect(panel).not.toContain("通知已经起草好");
    },
  );

  it.each(["milestones", "result"] as const)(
    "%s 档：没有最终回复的历史记录，调过工具才给查看过程",
    (displayDetail) => {
      const stopped = { phase: "commentary", text: "先读取附件。" } as const;
      const show = (hasProcess: boolean) =>
        render(
          <ThreadTranscript
            messages={[reply({ ...stopped, ...(hasProcess ? { hasProcess } : {}) })]}
            displayDetail={displayDetail}
            loadRunEvents={readProcess()}
          />,
        );
      show(false);
      expect(container.querySelector(".process-timeline")).toBeNull();
      show(true);
      expect(lines()).toEqual(["查看过程"]);
      expect(container.textContent).toContain("先读取附件。");
    },
  );

  it.each([
    ["有最终回复", "final_answer"],
    ["没有最终回复", "commentary"],
  ] as const)("详细档：%s的历史回复调过工具时能读到过程", async (_, phase) => {
    const loadRunEvents = readProcess();
    render(
      <ThreadTranscript
        messages={[reply({ phase, hasProcess: true })]}
        loadRunEvents={loadRunEvents}
      />,
    );
    const details = container.querySelector<HTMLDetailsElement>(".final-answer-process");
    expect(loadRunEvents).not.toHaveBeenCalled();
    await act(async () => {
      if (details === null) throw new Error("缺少过程折叠区");
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(container.querySelector(".final-answer-process")?.textContent).toContain("生成文档");
    expect(container.textContent?.split("通知已经起草好。")).toHaveLength(2);
  });

  it.each(["detailed", "milestones", "result"] as const)(
    "%s 档：没有收起标志的历史回复只把最终回复放在正文",
    async (displayDetail) => {
      const table = "| 项目 | 结果 |\n| --- | --- |\n| 日期 | 一致 |";
      const step = (sequence: number, text: string, extra: Partial<ThreadContextMessage> = {}) => ({
        sequence,
        runId: "run-old",
        role: "assistant" as const,
        text,
        hasProcess: true,
        createdAt: run.createdAt,
        ...extra,
      });
      render(
        <ThreadTranscript
          messages={[
            step(1, "先读取附件。\n附件已经读完", {
              milestones: [{ id: "m1", text: "附件已经读完" }],
            }),
            step(2, table),
            step(3, "通知已经起草好。", { finalReply: true }),
          ]}
          displayDetail={displayDetail}
          loadRunEvents={readProcess()}
        />,
      );
      // 收起的过程区之外才是正文。
      const body = [...container.querySelectorAll(".agent-answer-block")]
        .filter((block) => block.closest("details") === null)
        .map((block) => block.textContent)
        .join("");
      expect(body).not.toContain("先读取附件");
      expect(body).toContain("日期");
      expect(container.textContent?.split("通知已经起草好。")).toHaveLength(2);
      if (displayDetail === "detailed") {
        expect(container.querySelector(".final-answer-process")?.textContent).toContain(
          "先读取附件",
        );
      } else {
        expect(container.textContent).not.toContain("先读取附件");
        expect(lines()).toEqual(
          displayDetail === "milestones" ? ["附件已经读完", "查看其余过程"] : ["查看过程"],
        );
      }
    },
  );

  it.each(["detailed", "milestones", "result"] as const)(
    "%s 档：同一段有收起标志时不采用推断",
    (displayDetail) => {
      render(
        <ThreadTranscript
          messages={[
            reply({
              phase: "commentary",
              text: "先整理一下。",
              hasProcess: true,
              finalReply: true,
            }),
            reply({ sequence: 2, hasProcess: true }),
          ]}
          displayDetail={displayDetail}
          loadRunEvents={readProcess()}
        />,
      );
      const body = [...container.querySelectorAll(".agent-answer-block")]
        .filter((block) => block.closest("details") === null)
        .map((block) => block.textContent);
      expect(body).toEqual(["通知已经起草好。"]);
    },
  );

  const appendedAt = "2026-12-23T00:00:10.000Z";
  const appendedMessages: readonly ThreadContextMessage[] = [
    { sequence: 1, runId: run.id, role: "user", text: "写通知", createdAt: run.createdAt },
    reply({
      sequence: 2,
      runId: run.id,
      phase: "commentary",
      text: "先确认生成环境。",
      hasProcess: true,
    }),
    { sequence: 3, runId: run.id, role: "user", text: "加上联系人", createdAt: appendedAt },
    reply({
      sequence: 4,
      runId: run.id,
      phase: "commentary",
      text: "通知已经起草好。",
      hasProcess: true,
      finalReply: true,
      createdAt: "2026-12-23T00:00:20.000Z",
    }),
  ];
  const appendedEvents = events(
    command("c1", "检查环境"),
    ["tool.completed", { callId: "c1", name: "exec_command" }],
    ["message.delta", { delta: "先确认生成环境。" }],
    ["message.completed", {}],
  ).concat(
    events(command("c2", "生成文档"), ["message.delta", { delta: "通知已经起草好。" }]).map(
      (event, index) => ({
        ...event,
        eventId: `late${index}`,
        sequence: 10 + index,
        occurredAt: `2026-12-23T00:00:${15 + index}.000Z`,
      }),
    ),
  );
  const card = {
    id: "file-1",
    runId: run.id,
    name: "通知.docx",
    mediaType: "application/octet-stream",
    sizeBytes: 10,
    status: "published" as const,
    createdAt: "2026-12-23T00:00:18.000Z",
    updatedAt: "2026-12-23T00:00:18.000Z",
  };

  it.each(
    (["detailed", "milestones", "result"] as const).flatMap((displayDetail) =>
      (["running", "succeeded", "history"] as const).map((state) => ({ displayDetail, state })),
    ),
  )(
    "$displayDetail 档 $state：追加输入之前的半段不当回复，交付卡片只出现一次",
    ({ displayDetail, state }) => {
      render(
        <ThreadTranscript
          messages={state === "running" ? appendedMessages.slice(0, 3) : appendedMessages}
          {...(state === "history"
            ? { loadRunEvents: async () => appendedEvents }
            : { currentRun: { ...run, status: state }, currentRunEvents: appendedEvents })}
          displayDetail={displayDetail}
          artifactsByRun={{ [run.id]: [card] }}
          onPreviewArtifact={() => {}}
          onDownloadArtifact={() => {}}
        />,
      );
      expect(container.querySelectorAll(".inline-artifact-delivery")).toHaveLength(1);
      const [upper] = container.querySelectorAll(".agent-turn");
      expect(upper?.textContent).not.toContain("已完成 · 用时");
      // 卡片在追加输入之后的那一段。
      const appendedMessage = container.querySelectorAll(".user-request")[1];
      const delivery = container.querySelector(".inline-artifact-delivery");
      expect(delivery && appendedMessage?.compareDocumentPosition(delivery)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if (displayDetail !== "detailed") {
        expect(upper?.querySelector(".agent-answer-block")).toBeNull();
        expect(upper?.querySelector(".process-timeline")).not.toBeNull();
      }
    },
  );

  // 服务重启后任务重新执行，事件接口只返回最近一次执行：前半段没有任何过程事件。
  it.each(
    (["milestones", "result"] as const).flatMap((displayDetail) =>
      (["running", "succeeded", "history"] as const).map((state) => ({ displayDetail, state })),
    ),
  )(
    "$displayDetail 档 $state：重新执行后读不到前半段的事件，中间说明仍收在过程里",
    async ({ displayDetail, state }) => {
      const latest = appendedEvents.filter((event) => event.eventId.startsWith("late"));
      render(
        <ThreadTranscript
          messages={state === "running" ? appendedMessages.slice(0, 3) : appendedMessages}
          {...(state === "history"
            ? { loadRunEvents: async () => latest }
            : { currentRun: { ...run, status: state }, currentRunEvents: latest })}
          displayDetail={displayDetail}
        />,
      );
      const [upper] = container.querySelectorAll(".agent-turn");
      expect(upper?.querySelector(".agent-answer-block")).toBeNull();
      expect(upper?.textContent).not.toContain("先确认生成环境");
      const toggle = upper?.querySelector<HTMLButtonElement>("button.pt-line");
      expect(toggle?.textContent).toBe("查看过程");
      await act(async () => toggle?.click());
      expect(upper?.querySelector(".pt-panel")?.textContent).toContain("先确认生成环境");
    },
  );

  it("重新执行后详细档照旧显示前半段的中间说明", () => {
    render(
      <ThreadTranscript
        messages={appendedMessages}
        currentRun={{ ...run, status: "succeeded" }}
        currentRunEvents={appendedEvents.filter((event) => event.eventId.startsWith("late"))}
        displayDetail="detailed"
      />,
    );
    expect(container.querySelector(".agent-turn")?.textContent).toContain("先确认生成环境");
  });

  it.each(["succeeded", "history"] as const)(
    "%s：追加输入的前半段没有点赞点踩，最后一段照常给出",
    async (state) => {
      const feedbackApi = {
        getRunFeedback: async () => ({ feedback: null }),
        putRunFeedback: vi.fn(),
        deleteRunFeedback: vi.fn(),
      };
      await render(
        <ThreadTranscript
          threadId={run.threadId}
          messages={appendedMessages}
          {...(state === "history"
            ? {}
            : { currentRun: { ...run, status: state }, currentRunEvents: appendedEvents })}
          feedbackApi={feedbackApi}
          displayDetail="milestones"
        />,
      );
      const controls = container.querySelectorAll(".run-feedback");
      expect(controls).toHaveLength(1);
      const appendedMessage = container.querySelectorAll(".user-request")[1];
      expect(controls[0] && appendedMessage?.compareDocumentPosition(controls[0])).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    },
  );

  it.each(["milestones", "result"] as const)(
    "%s 档：停止的运行没有最终回复时正文照常显示",
    (displayDetail) => {
      render(
        <ThreadTranscript
          messages={[
            reply({ phase: "commentary", text: "先读取附件。", hasProcess: true }),
            {
              sequence: 2,
              runId: "run-old",
              role: "runtime",
              text: "运行已取消。",
              createdAt: run.createdAt,
            },
          ]}
          displayDetail={displayDetail}
          loadRunEvents={readProcess()}
        />,
      );
      expect(container.querySelector(".agent-answer-block")?.textContent).toBe("先读取附件。");
    },
  );
});
