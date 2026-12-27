// @vitest-environment jsdom

import { MAX_ATTACHMENTS_PER_INPUT, MAX_RESOURCE_UPLOAD_BYTES } from "@hoox/protocol/upload-limits";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type Artifact, type HistoryFile, type Run, type RunEvent } from "./api.js";
import {
  activeHistoryMention,
  ConversationComposer,
  EmptyConversation,
  formatArtifactSize,
  formatArtifactType,
  InlineArtifactDelivery,
  NavigationSidebar,
  NewThreadAgentWelcome,
  RunTimeline,
  RunTranscript,
  shouldInitiallyCollapseUserRequest,
  ThreadCreate,
  ThreadHeader,
  ThreadTranscript,
  userRequestCollapsedHeight,
} from "./workspace-view.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function agentEvent(
  sequence: number,
  type: string,
  payload: unknown,
  occurredAt = "2026-08-16T00:00:00.000Z",
): RunEvent {
  return {
    eventId: `agent-event-${sequence}`,
    sequence,
    occurredAt,
    kind: "agent_event",
    type,
    payload,
  };
}

describe("工作台展示组件", () => {
  const running: Run = {
    id: "run-1",
    threadId: "thread-1",
    status: "running",
    createdAt: "2026-07-29T00:00:00.000Z",
    updatedAt: "2026-07-29T00:00:00.000Z",
  };
  it("对已结束助手回答使用线性图标回显、提交附言与撤销反馈，默认不展示附言文字按钮", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const feedbackApi = {
      getRunFeedback: vi.fn(async () => ({ feedback: null })),
      putRunFeedback: vi.fn(
        async (_threadId: string, _runId: string, rating: "up" | "down", comment?: string) => ({
          feedback: {
            runId: "run-1",
            revisionId: "revision-1",
            userId: "user-1",
            rating,
            ...(comment ? { comment } : {}),
            createdAt: "2026-11-20T00:00:00.000Z",
            updatedAt: "2026-11-20T00:00:00.000Z",
          },
        }),
      ),
      deleteRunFeedback: vi.fn(async () => ({ feedback: null })),
    };
    try {
      await act(async () =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={{ ...running, status: "succeeded" }}
            threadId="thread-1"
            feedbackApi={feedbackApi}
          />,
        ),
      );
      expect(feedbackApi.getRunFeedback).toHaveBeenCalledWith("thread-1", "run-1");
      const fieldset = container.querySelector<HTMLFieldSetElement>(".run-feedback");
      expect(fieldset?.dataset.state).toBe("default");
      const initialButtons = container.querySelectorAll<HTMLButtonElement>(".run-feedback button");
      expect(initialButtons).toHaveLength(2);
      expect(container.textContent).not.toContain("👍");
      expect(container.textContent).not.toContain("👎");
      expect(container.textContent).not.toContain("附言");
      expect(initialButtons[0]?.getAttribute("aria-label")).toBe("有帮助");
      expect(initialButtons[1]?.getAttribute("aria-label")).toBe("没帮助");
      expect(initialButtons[0]?.querySelector("svg")).not.toBeNull();
      expect(initialButtons[1]?.querySelector("svg")).not.toBeNull();

      await act(async () => initialButtons[0]?.click());
      // 点击即保存，附言框只用于补充同一条反馈。
      expect(feedbackApi.putRunFeedback).toHaveBeenCalledExactlyOnceWith(
        "thread-1",
        "run-1",
        "up",
        undefined,
      );
      expect(fieldset?.dataset.state).toBe("expanded");
      expect(container.querySelector(".rf-panel-title")?.textContent).toContain("评价已保存");
      expect(container.querySelector<HTMLButtonElement>(".rf-btn-submit")?.disabled).toBe(true);
      const textarea = container.querySelector<HTMLTextAreaElement>(".run-feedback textarea");
      if (textarea === null) throw new Error("反馈附言输入框缺失");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          textarea,
          "结构清晰，可直接用于周报汇总",
        );
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const submit = container.querySelector<HTMLButtonElement>(".rf-btn-submit");
      expect(submit?.textContent).toBe("保存附言");
      await act(async () => submit?.click());
      expect(feedbackApi.putRunFeedback).toHaveBeenCalledWith(
        "thread-1",
        "run-1",
        "up",
        "结构清晰，可直接用于周报汇总",
      );
      expect(fieldset?.dataset.state).toBe("submitted");
      expect(container.querySelector(".run-feedback textarea")).toBeNull();
      expect(container.textContent).toContain("感谢反馈");
      expect(container.textContent).toContain("结构清晰，可直接用于周报汇总");
      expect(container.textContent).toContain("编辑附言");

      const revoke = container.querySelector<HTMLButtonElement>(".rf-text-action.is-revoke");
      expect(revoke?.textContent).toBe("撤销");
      await act(async () => revoke?.click());
      expect(feedbackApi.deleteRunFeedback).toHaveBeenCalledWith("thread-1", "run-1");
      expect(fieldset?.dataset.state).toBe("default");
      expect(container.textContent).not.toContain("感谢反馈");
    } finally {
      await act(async () => root.unmount());
    }
  });
  it.each([403, 404])("反馈读取返回 %i 时隐藏不可用的反馈控件", async (status) => {
    const feedbackApi = {
      getRunFeedback: vi.fn(async () => {
        throw new ApiError("反馈不可用", status, false);
      }),
      putRunFeedback: vi.fn(),
      deleteRunFeedback: vi.fn(),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={{ ...running, status: "succeeded" }}
            threadId="thread-1"
            feedbackApi={feedbackApi}
          />,
        ),
      );
      expect(feedbackApi.getRunFeedback).toHaveBeenCalledExactlyOnceWith("thread-1", "run-1");
      expect(container.querySelector(".run-feedback")).toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
  it("反馈读取暂不可用时安静降级，仍可主动提交反馈", async () => {
    let resolvePut!: (value: {
      feedback: {
        runId: string;
        revisionId: string;
        userId: string;
        rating: "up" | "down";
        createdAt: string;
        updatedAt: string;
      };
    }) => void;
    const feedbackApi = {
      getRunFeedback: vi.fn(async () => {
        throw new Error("读取失败");
      }),
      putRunFeedback: vi.fn(
        () =>
          new Promise<Parameters<typeof resolvePut>[0]>((resolve) => {
            resolvePut = resolve;
          }),
      ),
      deleteRunFeedback: vi.fn(async () => ({ feedback: null })),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={{ ...running, status: "succeeded" }}
            threadId="thread-1"
            feedbackApi={feedbackApi}
          />,
        ),
      );
      expect(container.querySelector('[role="alert"]')).toBeNull();
      const buttons = container.querySelectorAll<HTMLButtonElement>(".run-feedback .rf-icon-btn");
      await act(async () => buttons[0]?.click());
      expect(container.querySelector(".rf-panel-title")?.textContent).toBe("正在保存评价…");
      const textarea = container.querySelector<HTMLTextAreaElement>(".run-feedback textarea");
      expect(textarea?.disabled).toBe(true);
      await act(async () =>
        resolvePut({
          feedback: {
            runId: "run-1",
            revisionId: "revision-1",
            userId: "user-1",
            rating: "up",
            createdAt: "2026-11-20T00:00:00.000Z",
            updatedAt: "2026-11-20T00:00:00.000Z",
          },
        }),
      );
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.querySelector(".rf-panel-title")?.textContent).toContain("评价已保存");
      await act(async () => container.querySelector<HTMLButtonElement>(".rf-btn-cancel")?.click());
      expect(container.textContent).toContain("感谢反馈");
      expect(container.textContent).toContain("补充附言");
    } finally {
      await act(async () => root.unmount());
    }
  });
  it("已有反馈读回前禁用评分按钮，避免覆盖已保存的附言", async () => {
    let resolveFeedback!: (value: { feedback: null }) => void;
    const feedbackApi = {
      getRunFeedback: vi.fn(
        () => new Promise<{ feedback: null }>((resolve) => (resolveFeedback = resolve)),
      ),
      putRunFeedback: vi.fn(),
      deleteRunFeedback: vi.fn(),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={{ ...running, status: "succeeded" }}
            threadId="thread-1"
            feedbackApi={feedbackApi}
          />,
        ),
      );
      const buttons = container.querySelectorAll<HTMLButtonElement>(".run-feedback .rf-icon-btn");
      expect(buttons[0]?.disabled).toBe(true);
      await act(async () => resolveFeedback({ feedback: null }));
      expect(buttons[0]?.disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });
  it("改评分立即保存并保留附言，保存失败时按钮恢复原状并提示", async () => {
    const feedbackApi = {
      getRunFeedback: vi.fn(async () => ({
        feedback: {
          runId: "run-1",
          revisionId: "revision-1",
          userId: "user-1",
          rating: "up" as const,
          comment: "原附言",
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      })),
      putRunFeedback: vi.fn(async () => ({
        feedback: {
          runId: "run-1",
          revisionId: "revision-1",
          userId: "user-1",
          rating: "down" as const,
          createdAt: "2026-11-20T00:00:00.000Z",
          updatedAt: "2026-11-20T00:00:00.000Z",
        },
      })),
      deleteRunFeedback: vi.fn(async () => ({ feedback: null })),
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={{ ...running, status: "succeeded" }}
            threadId="thread-1"
            feedbackApi={feedbackApi}
          />,
        ),
      );
      await act(async () => await Promise.resolve());
      const buttons = container.querySelectorAll<HTMLButtonElement>(".run-feedback .rf-icon-btn");
      expect(buttons[0]?.getAttribute("aria-label")).toBe("已评有帮助");
      expect(buttons[1]?.getAttribute("aria-label")).toBe("改评为没帮助");
      await act(async () => buttons[1]?.click());
      expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
      expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");
      expect(feedbackApi.putRunFeedback).toHaveBeenCalledExactlyOnceWith(
        "thread-1",
        "run-1",
        "down",
        "原附言",
      );
      await act(async () => container.querySelector<HTMLButtonElement>(".rf-btn-cancel")?.click());
      expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");

      feedbackApi.putRunFeedback.mockRejectedValueOnce(new Error("写入失败"));
      await act(async () => buttons[0]?.click());
      expect(buttons[0]?.getAttribute("aria-pressed")).toBe("false");
      expect(buttons[1]?.getAttribute("aria-pressed")).toBe("true");
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "反馈没有保存成功，请重试。",
      );
    } finally {
      await act(async () => root.unmount());
    }
  });
  it.each(["native", "PTC"])("%s 真实组件共用安全工具展示，失败不混入模型正文", (mode) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const child = mode === "PTC" ? { parentCallId: "parent" } : {};
    const message = '<img src="x"> **文件暂时无法读取**';
    const raw = JSON.stringify({
      presentation: { title: "原始参数不可展示" },
      failure: { code: "FORGED_ERROR", message: "原始输出不可展示" },
    });
    const started = [
      agentEvent(0, "message.delta", { delta: "独立模型正文。" }),
      agentEvent(1, "message.completed", {}),
      agentEvent(2, "tool.started", {
        name: "run_code",
        callId: "parent",
        presentation: { action: "other", title: "编排工具调用" },
      }),
      agentEvent(3, "tool.started", {
        ...child,
        name: "read",
        callId: "read",
        presentation: { action: "read", title: "需求说明.md" },
        args: raw,
      }),
    ];
    const completed = [
      ...started,
      agentEvent(4, "tool.completed", { ...child, name: "read", callId: "read" }),
      agentEvent(5, "tool.started", {
        ...child,
        name: "exec_command",
        callId: "exec",
        presentation: { action: "command", title: "检查运行环境" },
      }),
      agentEvent(6, "tool.completed", {
        ...child,
        name: "exec_command",
        callId: "exec",
        isError: true,
        failure: { code: "EXEC_UNAVAILABLE", message },
        output: raw,
      }),
      agentEvent(7, "tool.completed", { name: "run_code", callId: "parent" }),
      agentEvent(8, "tool.failed", { ...child, name: "read", callId: "legacy", output: raw }),
    ];
    try {
      act(() => root.render(<RunTranscript run={running} events={started} />));
      expect(container.querySelector(".activity-group > summary")?.textContent).toContain(
        "正在读取 · 需求说明.md",
      );
      act(() => root.render(<RunTranscript run={running} events={completed} />));
      const tools = container.querySelectorAll(".tool-activity");
      expect(tools).toHaveLength(2);
      expect(tools[0]?.textContent).toBe("已完成· 编排工具调用");
      expect(tools[1]?.textContent).toBe("已读取· 需求说明.md");
      expect(container.querySelector(".tool-failure-detail")).toBeNull();
      expect(container.textContent).not.toContain("EXEC_UNAVAILABLE");
      expect(container.querySelector(".assistant-markdown")?.textContent).toBe("独立模型正文。");
      expect(container.querySelector(".assistant-markdown .tool-failure-detail")).toBeNull();
      expect(container.textContent).not.toContain("原始参数不可展示");
      expect(container.textContent).not.toContain("原始输出不可展示");
      expect(container.textContent).not.toContain("FORGED_ERROR");
      const replay = document.createElement("div");
      replay.innerHTML = renderToStaticMarkup(<RunTranscript run={running} events={completed} />);
      expect(Array.from(tools, (tool) => tool.textContent)).toEqual(
        Array.from(replay.querySelectorAll(".tool-activity"), (tool) => tool.textContent),
      );
    } finally {
      act(() => root.unmount());
    }
  });
  it("流式回复进入持久对话后保留正文 DOM", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const events = [agentEvent(0, "message.delta", { delta: "持续显示的回复" })];
    try {
      act(() =>
        root.render(
          <ThreadTranscript messages={[]} currentRun={running} currentRunEvents={events} />,
        ),
      );
      const paragraph = container.querySelector(".assistant-markdown p");
      expect(paragraph?.textContent).toBe("持续显示的回复");
      act(() =>
        root.render(
          <ThreadTranscript
            messages={[
              {
                role: "assistant",
                runId: running.id,
                sequence: 1,
                text: "持续显示的回复",
                createdAt: running.createdAt,
              },
            ]}
            currentRun={{ ...running, status: "succeeded" }}
            currentRunEvents={[...events, agentEvent(1, "message.completed", {})]}
          />,
        ),
      );
      expect(container.querySelector(".assistant-markdown p")).toBe(paragraph);
      expect(container.querySelectorAll(".assistant-markdown p")).toHaveLength(1);
    } finally {
      act(() => root.unmount());
    }
  });

  it("欢迎页不展示 Agent 简介与开场白，仅在有推荐问题时展示可点击问题列表", () => {
    const boundAgent = {
      id: "agent_legal",
      displayName: "法务合规顾问",
      description: "审阅采购、SaaS 与保密协议条款，输出风险评级与修订建议。",
      welcomeMessage: "发来合同文本或合规问题，我来按公司审阅口径标出风险条款。",
      suggestedQuestions: ["核查这份补充协议里的违约责任上限", "整理保密协议签署前自查清单"],
    };
    const onSuggestedQuestion = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <NewThreadAgentWelcome agent={boundAgent} onSuggestedQuestion={onSuggestedQuestion} />,
        ),
      );
      expect(container.querySelector("select")).toBeNull();
      expect(container.textContent).not.toContain("法务合规顾问");
      expect(container.textContent).not.toContain("审阅采购、SaaS 与保密协议条款");
      expect(container.textContent).not.toContain("发来合同文本或合规问题");
      const suggestions = [...container.querySelectorAll<HTMLButtonElement>(".suggested-question")];
      expect(suggestions.map((item) => item.textContent)).toEqual([
        "核查这份补充协议里的违约责任上限",
        "整理保密协议签署前自查清单",
      ]);
      act(() => suggestions[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      expect(onSuggestedQuestion).toHaveBeenCalledWith("核查这份补充协议里的违约责任上限");

      act(() =>
        root.render(
          <NewThreadAgentWelcome
            agent={{ ...boundAgent, suggestedQuestions: [] }}
            onSuggestedQuestion={onSuggestedQuestion}
          />,
        ),
      );
      expect(container.innerHTML).toBe("");
    } finally {
      act(() => root.unmount());
    }
  });

  it("空会话去掉旧说明与 Logo，有推荐问题时展示推荐问题，无推荐问题时返回空", () => {
    expect(renderToStaticMarkup(<EmptyConversation />)).toBe("");
    expect(renderToStaticMarkup(<EmptyConversation suggestedQuestions={[]} />)).toBe("");

    const onSuggestedQuestion = vi.fn();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <EmptyConversation
            suggestedQuestions={["梳理本季度华东渠道毛利变动", "对比华东与华南返利执行效率"]}
            onSuggestedQuestion={onSuggestedQuestion}
          />,
        ),
      );
      expect(container.textContent).not.toContain("从一个明确的目标开始");
      expect(container.querySelector(".welcome-logo")).toBeNull();
      const buttons = [...container.querySelectorAll<HTMLButtonElement>(".suggested-question")];
      expect(buttons.map((button) => button.textContent)).toEqual([
        "梳理本季度华东渠道毛利变动",
        "对比华东与华南返利执行效率",
      ]);
      act(() => buttons[0]?.click());
      expect(onSuggestedQuestion).toHaveBeenCalledWith("梳理本季度华东渠道毛利变动");
    } finally {
      act(() => root.unmount());
    }
  });

  it("恢复期间暂停执行动画和累计运行时间", () => {
    const events: readonly RunEvent[] = [
      {
        eventId: "thinking-started",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.started",
        payload: {},
      },
      {
        eventId: "thinking-delta",
        sequence: 2,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.delta",
        payload: { delta: "中断前的思考。" },
      },
    ];
    const timeline = renderToStaticMarkup(<RunTimeline run={running} events={events} recovering />);
    const transcript = renderToStaticMarkup(
      <ThreadTranscript
        messages={[]}
        currentRun={running}
        currentRunEvents={events}
        recoveringRun
      />,
    );

    expect(timeline).toContain("正在恢复");
    expect(timeline).not.toContain("中断前的思考。");
    expect(timeline).not.toContain("spin");
    expect(timeline).not.toContain("已运行");
    expect(transcript).toContain("正在恢复");
    expect(transcript).toContain("中断前的思考。");
  });

  it.each([
    ["running", "正在处理"],
    ["queued", "排队中"],
    ["waiting", "等待你的输入"],
    ["cancelled", "已停止"],
  ] as const)("进度条继续展示 %s 状态", (status, label) => {
    const html = renderToStaticMarkup(<RunTimeline run={{ ...running, status }} events={[]} />);
    expect(html).toContain("run-progress-primary");
    expect(html).toContain(label);
  });

  it("恢复期间不提示人工结束运行", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <ThreadTranscript
            messages={[]}
            currentRun={running}
            recoveringRun
            currentRunEvents={[
              agentEvent(0, "runtime.notice", {
                level: "error",
                code: "PERSISTENCE_UNAVAILABLE",
                message: "运行状态暂时无法可靠保存，本次任务已中断。",
              }),
            ]}
          />,
        ),
      );
      expect(container.querySelector(".run-failure-notice")).toBeNull();
      expect(container.textContent).not.toContain("结束本次运行");
      expect(container.textContent).not.toContain("PERSISTENCE_UNAVAILABLE");
    } finally {
      act(() => root.unmount());
    }
  });

  it("失败运行没有模型回复时仍显示按稳定错误码生成的兜底回复", () => {
    const failed: Run = { ...running, status: "failed" };
    const html = renderToStaticMarkup(
      <RunTranscript
        run={failed}
        events={[
          {
            eventId: "failed-state",
            sequence: 1,
            occurredAt: "",
            kind: "attempt_state_changed",
            type: "attempt_state_changed",
            payload: { status: "failed", stage: "finished", code: "SANDBOX_FAILED" },
          },
        ]}
      />,
    );

    expect(html).toContain("模型出错，请联系开发者");
  });

  it("失败快照等最后一页到达才显示兜底；已有持久化收尾直接显示", () => {
    const run = { ...running, status: "failed" as const };
    const stored = {
      sequence: 2,
      runId: run.id,
      role: "assistant" as const,
      text: "已核对原始凭证，剩余附件未保存。",
      phase: "final_answer" as const,
      createdAt: run.createdAt,
    };
    for (const eventsComplete of [false, true]) {
      const loading = renderToStaticMarkup(
        <ThreadTranscript currentRun={run} messages={[]} eventsComplete={eventsComplete} />,
      );
      expect(loading.includes("模型出错，请联系开发者")).toBe(eventsComplete);
      const withReply = renderToStaticMarkup(
        <ThreadTranscript currentRun={run} messages={[stored]} eventsComplete={eventsComplete} />,
      );
      expect(withReply).toContain(stored.text);
      expect(withReply).not.toContain("模型出错");
    }
    expect(renderToStaticMarkup(<ThreadTranscript messages={[stored]} />)).toContain(stored.text);
  });
  it("已有 Runtime 兜底回复时不再追加第二条页面兜底", () => {
    const failed: Run = { ...running, status: "failed" };
    const message = "模型服务调用失败，本次任务未能完成，请稍后重试。";
    const html = renderToStaticMarkup(
      <RunTranscript
        run={failed}
        events={[
          {
            eventId: "runtime-notice",
            sequence: 1,
            occurredAt: "",
            kind: "agent_event",
            type: "runtime.notice",
            payload: {
              level: "error",
              code: "PROVIDER",
              message,
              source: "terminal_fallback",
            },
          },
        ]}
      />,
    );

    expect(html.match(/模型出错，请联系开发者/gu)).toHaveLength(1);
  });

  it("详细档不因最终答复提交而收起过程；重要节点档把过程收成一行，最终消息仍是正文", () => {
    const completed: Run = { ...running, status: "succeeded" };
    const events = [
      agentEvent(1, "message.delta", { delta: "过程说明。" }),
      agentEvent(2, "message.completed", { stopReason: "stop" }),
      agentEvent(3, "finalization.started", { callId: "call-final" }),
      agentEvent(4, "message.delta", { delta: "清晰的最终答复" }),
      agentEvent(5, "message.completed", { stopReason: "stop" }),
      agentEvent(6, "final_answer.committed", { callId: "call-final" }),
    ];
    const detailed = document.createElement("div");
    detailed.innerHTML = renderToStaticMarkup(<RunTranscript run={completed} events={events} />);
    expect(detailed.querySelector(".final-answer-process")).toBeNull();
    expect(
      [...detailed.querySelectorAll(".agent-answer-block")].map((node) => node.textContent),
    ).toEqual(["过程说明。", "清晰的最终答复"]);

    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(<RunTranscript run={completed} events={events} displayDetail="milestones" />),
    );
    expect(container.textContent).not.toContain("过程说明");
    expect(container.querySelector(".agent-turn-blocks > .agent-answer-block")?.textContent).toBe(
      "清晰的最终答复",
    );
    act(() => container.querySelector<HTMLButtonElement>(".process-timeline button")?.click());
    expect(container.querySelector(".pt-panel")?.textContent).toContain("过程说明");
    act(() => root.unmount());
  });

  it("阶段尚未提交时显示整理状态，异常终止后不再显示", () => {
    const phaseEvents = [
      agentEvent(1, "message.delta", { delta: "尚未完成的过程" }),
      agentEvent(2, "message.completed", { stopReason: "stop" }),
      agentEvent(3, "finalization.started", { callId: "call-pending" }),
    ];
    const live = renderToStaticMarkup(<RunTranscript run={running} events={phaseEvents} />);
    expect(live).toContain("尚未完成的过程");
    expect(live).toContain("正在整理最终答复…");

    const failed = renderToStaticMarkup(
      <RunTranscript run={{ ...running, status: "failed" }} events={phaseEvents} />,
    );
    expect(failed).toContain("尚未完成的过程");
    expect(failed).not.toContain("正在整理最终答复…");
  });

  it("历史最终答复先用 phase 折叠，用户展开后才加载完整过程事件", async () => {
    const loadRunEvents = vi.fn(async () => [
      agentEvent(1, "message.delta", { delta: "从原始事件恢复的过程" }),
      agentEvent(2, "message.completed", { stopReason: "stop" }),
      agentEvent(3, "finalization.started", { callId: "call-history" }),
      agentEvent(4, "message.delta", { delta: "历史最终答复" }),
      agentEvent(5, "message.completed", { stopReason: "stop" }),
      agentEvent(6, "final_answer.committed", { callId: "call-history" }),
    ]);
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(
        <ThreadTranscript
          messages={[
            {
              sequence: 1,
              runId: "run-history",
              role: "assistant",
              text: "持久化过程摘要",
              phase: "commentary",
              createdAt: "2026-08-16T00:00:00.000Z",
            },
            {
              sequence: 2,
              runId: "run-history",
              role: "assistant",
              text: "历史最终答复",
              phase: "final_answer",
              createdAt: "2026-08-16T00:00:01.000Z",
            },
          ]}
          loadRunEvents={loadRunEvents}
        />,
      ),
    );

    expect(loadRunEvents).not.toHaveBeenCalled();
    const details = container.querySelector<HTMLDetailsElement>(".final-answer-process");
    expect(details?.open).toBe(false);
    await act(async () => {
      if (details === null) throw new Error("测试缺少过程折叠区");
      details.open = true;
      details.dispatchEvent(new Event("toggle", { bubbles: false }));
      await Promise.resolve();
    });

    expect(loadRunEvents).toHaveBeenCalledWith("run-history");
    expect(container.textContent).toContain("从原始事件恢复的过程");
    act(() => root.unmount());
  });

  it("历史回复保留并显示归属该 Run 的交付文件", () => {
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: "run_first",
            role: "assistant",
            text: "第一轮已交付",
            phase: "final_answer",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ]}
        artifactsByRun={{
          run_first: [
            {
              id: "artifact_first",
              name: "release-plan.md",
              status: "published",
              createdAt: "",
              updatedAt: "",
              mediaType: "text/markdown",
            },
          ],
        }}
        onPreviewArtifact={() => undefined}
        onDownloadArtifact={() => undefined}
      />,
    );
    expect(html).toContain("第一轮已交付");
    expect(html).toContain("交付文件");
    expect(html).toContain("release-plan.md");
  });

  it("把 steer 与 follow-up 作为对话中的用户消息展示，而不是替换当前任务", () => {
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            role: "user",
            text: "先生成项目",
            createdAt: "2026-08-01T00:00:00.000Z",
          },
          {
            sequence: 2,
            role: "assistant",
            text: "正在处理",
            createdAt: "2026-08-01T00:00:01.000Z",
          },
        ]}
        pendingInputs={[
          {
            localId: "follow-up-1",
            text: "完成后再改成深色主题",
            disposition: "queued",
          },
        ]}
      />,
    );

    expect(html).toContain("先生成项目");
    expect(html).toContain("正在处理");
    expect(html).toContain("完成后再改成深色主题");
    expect(html).toContain("当前任务结束后处理");
    const container = document.createElement("div");
    container.innerHTML = html;
    expect(container.querySelector(".user-request .message-avatar")).toBeNull();
    expect(container.querySelector(".user-request-toggle")).toBeNull();
    expect(container.querySelector(".assistant-message")?.getAttribute("aria-label")).toBe("Hoox");
    expect(container.querySelector(".assistant-message .message-label")?.textContent).toBe("Hoox");
    expect(container.querySelector(".assistant-message .message-avatar")?.textContent).toContain(
      "H",
    );
    expect(container.textContent).not.toContain("你的请求");
  });

  it("用户消息在发送后继续展示图片附件，并在等价消息刷新时复用预览", async () => {
    const loadAttachmentUrl = vi.fn(async () => "https://example.test/sunflower.png");
    const container = document.createElement("div");
    const root = createRoot(container);
    const renderTranscript = () => (
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            role: "user",
            text: "这是啥东西",
            attachments: [
              {
                resourceId: "resource_sunflower",
                versionId: "version_sunflower",
                name: "向日葵.png",
                mediaType: "image/png",
                sizeBytes: 940,
              },
            ],
            createdAt: "2026-08-25T00:00:00.000Z",
          },
        ]}
        loadAttachmentUrl={loadAttachmentUrl}
      />
    );

    await act(async () => {
      root.render(renderTranscript());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadAttachmentUrl).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: "resource_sunflower", versionId: "version_sunflower" }),
    );
    expect(container.querySelector<HTMLImageElement>(".user-request-attachment img")?.src).toBe(
      "https://example.test/sunflower.png",
    );
    expect(container.querySelector(".user-request-attachment-meta")?.textContent).toContain(
      "向日葵.png",
    );
    expect(container.querySelector(".message-card .user-request-attachments")).toBeNull();
    expect(container.querySelector(".user-request > .user-request-attachments")).not.toBeNull();

    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="预览图片 向日葵.png"]')?.click(),
    );
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
      "图片预览：向日葵.png",
    );
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="关闭图片预览"]')?.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      root.render(renderTranscript());
      await Promise.resolve();
    });

    expect(loadAttachmentUrl).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLImageElement>(".user-request-attachment img")?.src).toBe(
      "https://example.test/sunflower.png",
    );
    act(() => root.unmount());
  });

  it("短用户消息完整展示，长用户消息默认折叠并可展开", () => {
    expect(shouldInitiallyCollapseUserRequest("简短请求")).toBe(false);
    expect(shouldInitiallyCollapseUserRequest("x".repeat(601))).toBe(true);
    expect(userRequestCollapsedHeight).toBe(264);

    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(600);
    const container = document.createElement("div");
    const root = createRoot(container);

    act(() =>
      root.render(
        <ThreadTranscript
          messages={[
            {
              sequence: 1,
              role: "user",
              text: "x".repeat(601),
              createdAt: "2026-08-06T00:00:00.000Z",
            },
          ]}
        />,
      ),
    );

    const content = container.querySelector(".user-request-content");
    const toggle = container.querySelector<HTMLButtonElement>(".user-request-toggle");
    expect(content?.classList.contains("is-collapsed")).toBe(true);
    expect(toggle?.textContent).toContain("展开");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle?.click());

    expect(content?.classList.contains("is-collapsed")).toBe(false);
    expect(toggle?.textContent).toContain("收起");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");

    act(() => root.unmount());
    scrollHeight.mockRestore();
  });

  it("隐藏重复的运行完成通知，但保留失败等需要用户关注的状态", () => {
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            role: "runtime",
            text: "运行已完成。",
            createdAt: "2026-08-01T00:00:00.000Z",
          },
          {
            sequence: 2,
            role: "runtime",
            text: "本次运行未产生 Workspace revision。",
            createdAt: "2026-08-01T00:00:01.000Z",
          },
          {
            sequence: 3,
            role: "runtime",
            text: "运行失败；未提交工作不视为成功。",
            createdAt: "2026-08-01T00:00:02.000Z",
          },
        ]}
      />,
    );

    expect(html).not.toContain("运行已完成。");
    expect(html).not.toContain("本次运行未产生 Workspace revision。");
    expect(html).not.toContain("运行失败；未提交工作不视为成功。");
  });

  it("交付物同时内联在 Agent 正文之后，抽屉不取代阅读路径", () => {
    const artifact: Artifact = {
      id: "artifact-inline",
      name: "summary.md",
      status: "published",
      createdAt: "2026-07-30T00:00:00.000Z",
      updatedAt: "2026-07-30T00:00:00.000Z",
    };
    const html = renderToStaticMarkup(
      <InlineArtifactDelivery
        artifacts={[artifact]}
        onPreview={() => undefined}
        onDownload={() => undefined}
      />,
    );

    expect(html).toContain("inline-artifact-delivery");
    expect(html).toContain("交付文件");
    expect(html).toContain("summary.md");
    expect(html).toContain("MD 文件");
    expect(html).toContain("下载");
  });

  it("交付文件使用用户可读的格式和大小，不直接暴露 MIME", () => {
    expect(
      formatArtifactType(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "方案.docx",
      ),
    ).toBe("Word 文档");
    expect(formatArtifactType(undefined, "数据.parquet")).toBe("PARQUET 文件");
    expect(formatArtifactSize(41)).toBe("41 B");
    expect(formatArtifactSize(4_200)).toBe("4.1 KB");
    expect(formatArtifactSize(2_621_440)).toBe("2.5 MB");
  });

  it("会话标题仅保留任务标题与可用操作", () => {
    const html = renderToStaticMarkup(
      <ThreadHeader
        thread={{
          id: "thread-1",
          title: "视觉改版",
          status: "active",
          createdAt: "2026-07-30T00:00:00.000Z",
          updatedAt: "2026-07-30T00:00:00.000Z",
        }}
        run={running}
        actionLoading={false}
        onCancel={() => undefined}
        onFork={() => undefined}
        onPublishToTeam={() => undefined}
      />,
    );

    expect(html).toContain("停止运行");
    expect(html).toContain("新建分支");
    expect(html).toContain("发布到团队");
    expect(html).not.toContain("归档");
    expect(html).not.toContain("执行中");
    expect(html).not.toContain("产物");
    expect(html).not.toContain("诊断");
    expect(html).not.toContain("activity-panel");
    expect(html).not.toContain("工作区正在恢复");
    expect(html).not.toContain("后续任务");
    expect(html).not.toContain("上下文窗口");
    expect(html).not.toContain("运行 run-1");
    expect(html).not.toContain("providerSandboxId");
  });

  it("运行组件仅展示紧凑进度，隐藏内部事件和工具调用标识", () => {
    const events: readonly RunEvent[] = [
      {
        eventId: "event-1",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.started",
        payload: { name: "web_search", callId: "call-private", secret: "不应展示" },
      },
      {
        eventId: "event-2",
        sequence: 2,
        occurredAt: "",
        kind: "agent_event",
        type: "received runtime event",
        payload: { secret: "仍不应展示" },
      },
    ];
    const html = renderToStaticMarkup(<RunTimeline run={running} events={events} />);

    expect(html).toContain("正在联网查找");
    expect(html).toContain("已运行");
    expect(html).not.toContain("run-progress-track");
    expect(html).not.toContain("call-private");
    expect(html).not.toContain("不应展示");
    expect(html).not.toContain("received runtime event");
  });

  it("在运行进度区域展示 Agent 的 Todo 步骤和完成情况", () => {
    const events: readonly RunEvent[] = [
      {
        eventId: "event-todo",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "todo.updated",
        payload: {
          snapshot: {
            schemaVersion: 1,
            version: 2,
            todos: [
              { id: "confirm", content: "确认目标", status: "completed" },
              { id: "deliver", content: "完成交付", status: "in_progress" },
            ],
          },
        },
      },
    ];

    const html = renderToStaticMarkup(<RunTimeline run={running} events={events} />);

    expect(html).toContain('aria-label="任务清单"');
    expect(html).toContain("1/2");
    expect(html).toContain("确认目标");
    expect(html).toContain("完成交付");
    expect(html).toContain("<strong>完成交付</strong><span>1/2</span>");
    expect(html).toContain("is-completed");
    expect(html).toContain("is-in_progress");
    expect(html).toContain("run-progress-details");
    expect(html).toContain("<summary");
    expect(html).toContain('open=""');

    const completedHtml = renderToStaticMarkup(
      <RunTimeline run={{ ...running, status: "succeeded" }} events={events} />,
    );
    expect(completedHtml).toContain('<details class="run-progress-details">');
    expect(completedHtml).not.toContain('open=""');
  });

  it("运行中与失败后的部分正文始终在状态卡外完整可见", () => {
    const events: readonly RunEvent[] = [
      {
        eventId: "event-body",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "message.delta",
        payload: { delta: "## 已完成的部分\n\n仍保留这段正文。" },
      },
    ];
    for (const run of [running, { ...running, status: "failed" as const }]) {
      const html = renderToStaticMarkup(
        <>
          <RunTimeline run={run} events={events} />
          <RunTranscript run={run} events={events} />
        </>,
      );
      expect(html).toContain("已完成的部分");
      expect(html).toContain("仍保留这段正文。");
      expect(html.indexOf("run-progress")).toBeLessThan(html.indexOf("assistant-transcript"));
      expect(html).not.toContain("final-answer");
    }
  });

  it("状态栏只展示当前状态，单个已结束思考只保留一层折叠", () => {
    const baseEvents: readonly RunEvent[] = [
      {
        eventId: "thinking-start",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.started",
        payload: { type: "thinking.started" },
      },
      {
        eventId: "thinking-delta",
        sequence: 2,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.delta",
        payload: { type: "thinking.delta", delta: "先检查依赖，再生成文档。" },
      },
    ];
    const settledEvents: readonly RunEvent[] = [
      ...baseEvents,
      {
        eventId: "thinking-end",
        sequence: 3,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.completed",
        payload: { type: "thinking.completed" },
      },
    ];
    const activeStatusHtml = renderToStaticMarkup(
      <RunTimeline run={running} events={baseEvents} />,
    );
    const activeHtml = renderToStaticMarkup(<RunTranscript run={running} events={baseEvents} />);
    const settledStatusHtml = renderToStaticMarkup(
      <RunTimeline run={{ ...running, status: "succeeded" }} events={settledEvents} />,
    );
    const settledHtml = renderToStaticMarkup(
      <RunTranscript run={{ ...running, status: "succeeded" }} events={settledEvents} />,
    );

    const active = document.createElement("div");
    active.innerHTML = activeHtml;
    const activeGroup = active.querySelector<HTMLDetailsElement>(".activity-group");
    if (activeGroup === null) throw new Error("未渲染执行阶段折叠区");

    expect(activeStatusHtml).toContain("正在思考");
    expect(activeStatusHtml).not.toContain("run-progress-track");
    expect(activeStatusHtml).not.toContain("先检查依赖，再生成文档。");
    expect(activeGroup.closest(".assistant-message")).not.toBeNull();
    expect(activeGroup.open).toBe(false);
    expect(activeGroup.querySelector(":scope > summary")?.textContent).toContain("正在思考");
    expect(activeGroup.querySelector(".activity-group-content")).toBeNull();
    expect(activeHtml).not.toContain("先检查依赖，再生成文档。");

    const settled = document.createElement("div");
    settled.innerHTML = settledHtml;
    const settledDetails = settled.querySelector<HTMLDetailsElement>(".thinking-activity");
    expect(settledStatusHtml).toContain("已完成");
    expect(settledStatusHtml).not.toContain("已完成分析");
    expect(settled.querySelector(".activity-group")).toBeNull();
    expect(settledDetails?.open).toBe(false);
    expect(settledDetails?.textContent).toContain("思考完成");
    expect(settledDetails?.querySelector("summary")?.textContent).toBe("思考完成");
    expect(settledDetails?.textContent).toContain("先检查依赖，再生成文档。");
  });

  it("已收口运行的未配对文件工具事件不会继续显示进行中", () => {
    const running: Run = {
      id: "run_file",
      threadId: "thread_file",
      status: "running",
      createdAt: "",
      updatedAt: "",
    };
    const events: readonly RunEvent[] = [
      {
        eventId: "file-start",
        sequence: 0,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.started",
        payload: {
          name: "write_file",
          callId: "file",
          presentation: { action: "write", title: "hello.md" },
        },
      },
    ];
    const live = renderToStaticMarkup(<RunTranscript run={running} events={events} />);
    expect(live).toContain("正在写入");
    expect(live).toContain("tool-activity is-running");
    const settled = renderToStaticMarkup(
      <RunTranscript run={{ ...running, status: "succeeded" }} events={events} />,
    );
    expect(settled).not.toContain("正在写入");
    expect(settled).not.toContain("tool-activity is-running");
    expect(settled).toContain("工具步骤未记录结果");

    const failed = renderToStaticMarkup(
      <RunTranscript run={{ ...running, status: "failed" }} events={events} />,
    );
    expect(failed).toContain("工具步骤未记录结果");
    expect(failed).not.toContain("已停止，未完成");
  });

  it("用户主动停止的运行展开过程时，没有结果的步骤显示「已停止，未完成」而非「工具步骤未记录结果」（含英文与历史回看）", async () => {
    const cancelled: Run = {
      id: "run_stopped",
      threadId: "thread_stopped",
      status: "cancelled",
      createdAt: "2026-12-27T04:44:23.000Z",
      updatedAt: "2026-12-27T04:44:27.000Z",
    };
    const events: readonly RunEvent[] = [
      {
        eventId: "cmd-start",
        sequence: 1,
        occurredAt: "2026-12-27T04:44:25.000Z",
        kind: "agent_event",
        type: "tool.started",
        payload: {
          name: "exec_command",
          callId: "call_stop_1",
          presentation: {
            action: "command",
            title: "计算从2027年1月1日起每14天一次、共26次的巡检日期",
          },
        },
      },
      {
        eventId: "notice-cancel",
        sequence: 2,
        occurredAt: "2026-12-27T04:44:27.000Z",
        kind: "agent_event",
        type: "runtime.notice",
        payload: { code: "CANCELLED", message: "任务已取消；未完成或未提交的工作不视为成功。" },
      },
      {
        eventId: "attempt-cancel",
        sequence: 3,
        occurredAt: "2026-12-27T04:44:27.000Z",
        kind: "attempt_state_changed",
        type: "attempt_state_changed",
        payload: { status: "cancelled", stage: "finished", code: "CANCELLED" },
      },
    ];

    const zhHtml = renderToStaticMarkup(<RunTranscript run={cancelled} events={events} />);
    expect(zhHtml).toContain("已停止，未完成");
    expect(zhHtml).not.toContain("工具步骤未记录结果");

    const enHtml = renderToStaticMarkup(
      <UiLocaleProvider initialLocale="en">
        <RunTranscript run={cancelled} events={events} />
      </UiLocaleProvider>,
    );
    expect(enHtml).toContain("Stopped before finishing");
    expect(enHtml).not.toContain("No result recorded for this step");

    // 历史回看（已停止运行后再继续对话后展开旧过程）同样通过事件识别已停止
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() => {
        root.render(
          <ThreadTranscript
            displayDetail="milestones"
            messages={[
              {
                sequence: 1,
                role: "user",
                text: "请计算26次巡检安排",
                createdAt: "2026-12-27T04:44:23.000Z",
              },
              {
                sequence: 2,
                role: "assistant",
                runId: "run_stopped",
                text: "已停止",
                hasProcess: true,
                createdAt: "2026-12-27T04:44:27.000Z",
              },
            ]}
            loadRunEvents={async () => events}
          />,
        );
      });
      const toggle = [...host.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes("查看过程"),
      );
      expect(toggle).toBeDefined();
      await act(async () => {
        toggle?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host.textContent).toContain("已停止，未完成");
      expect(host.textContent).not.toContain("工具步骤未记录结果");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("单个已结束工具活动直接展示，多个活动仍使用执行阶段折叠区", () => {
    const singleToolEvents: readonly RunEvent[] = [
      {
        eventId: "tool-start",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.started",
        payload: {
          name: "read",
          callId: "call-1",
          presentation: { action: "read", title: "需求说明.md" },
        },
      },
      {
        eventId: "tool-end",
        sequence: 2,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.completed",
        payload: { name: "read", callId: "call-1", isError: false },
      },
    ];
    const answerEvent: RunEvent = {
      eventId: "answer",
      sequence: 5,
      occurredAt: "",
      kind: "agent_event",
      type: "message.delta",
      payload: { delta: "处理完成。" },
    };
    const singleHtml = renderToStaticMarkup(
      <RunTranscript
        run={{ ...running, status: "succeeded" }}
        events={[...singleToolEvents, answerEvent]}
      />,
    );
    const multipleHtml = renderToStaticMarkup(
      <RunTranscript
        run={{ ...running, status: "succeeded" }}
        events={[
          {
            eventId: "thinking-delta",
            sequence: 1,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.delta",
            payload: { delta: "先确认文件。" },
          },
          {
            eventId: "thinking-end",
            sequence: 2,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.completed",
            payload: {},
          },
          ...singleToolEvents.map((event) => ({ ...event, sequence: event.sequence + 2 })),
          answerEvent,
        ]}
      />,
    );

    const single = document.createElement("div");
    single.innerHTML = singleHtml;
    expect(single.querySelector(".activity-group")).toBeNull();
    expect(single.querySelector(".tool-activity")?.textContent).toContain("已读取· 需求说明.md");

    const multiple = document.createElement("div");
    multiple.innerHTML = multipleHtml;
    expect(multiple.querySelector(".activity-group")).not.toBeNull();
    expect(multiple.querySelector(".thinking-activity")?.tagName).toBe("DETAILS");
  });

  it("正文后的新一轮思考不会留下多个正在思考状态", () => {
    const html = renderToStaticMarkup(
      <RunTranscript
        run={running}
        events={[
          {
            eventId: "thinking-first",
            sequence: 1,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.delta",
            payload: { delta: "先分析请求。" },
          },
          {
            eventId: "answer",
            sequence: 2,
            occurredAt: "",
            kind: "agent_event",
            type: "message.delta",
            payload: { delta: "好的，我先执行工具。" },
          },
          {
            eventId: "answer-end",
            sequence: 3,
            occurredAt: "",
            kind: "agent_event",
            type: "message.completed",
            payload: { stopReason: "toolUse" },
          },
          {
            eventId: "thinking-second",
            sequence: 4,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.delta",
            payload: { delta: "根据工具结果继续分析。" },
          },
        ]}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;

    expect(container.querySelectorAll(".activity-group.is-running")).toHaveLength(1);
    expect(container.textContent?.match(/正在思考/gu)).toHaveLength(1);
    expect(container.querySelector(".thinking-activity > summary")?.textContent).toBe("思考完成");
    expect(container.textContent).toContain("好的，我先执行工具。");
  });
  it("当前 Run 的回答进入连续上下文后，思考仍与最终回答位于同一 Agent 消息", () => {
    const succeeded: Run = { ...running, status: "succeeded" };
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: running.id,
            role: "assistant",
            text: "这是最终回答。",
            createdAt: "2026-08-03T00:00:00.000Z",
          },
        ]}
        currentRun={succeeded}
        currentRunEvents={[
          {
            eventId: "thinking-delta",
            sequence: 1,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.delta",
            payload: { delta: "先确认问题范围。" },
          },
          {
            eventId: "thinking-completed",
            sequence: 2,
            occurredAt: "",
            kind: "agent_event",
            type: "thinking.completed",
            payload: {},
          },
        ]}
      />,
    );

    const container = document.createElement("div");
    container.innerHTML = html;
    const assistant = container.querySelectorAll(".assistant-message");
    expect(assistant).toHaveLength(1);
    expect(assistant[0]?.querySelector(".thinking-activity")?.textContent).toContain("思考完成");
    expect(assistant[0]?.textContent).toContain("先确认问题范围。");
    expect(assistant[0]?.textContent).toContain("这是最终回答。");
    expect(html.indexOf("思考完成")).toBeLessThan(html.indexOf("这是最终回答。"));
  });

  it("同一历史 Run 的多段回答只渲染一个 Agent 身份", () => {
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: "run-history",
            role: "assistant",
            text: "第一段回答。",
            createdAt: "2026-08-03T00:00:00.000Z",
          },
          {
            sequence: 2,
            runId: "run-history",
            role: "assistant",
            text: "第二段回答。",
            createdAt: "2026-08-03T00:00:01.000Z",
          },
        ]}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;

    expect(container.querySelectorAll(".assistant-message")).toHaveLength(1);
    expect(container.querySelectorAll(".message-avatar")).toHaveLength(1);
    expect(container.textContent).toContain("第一段回答。");
    expect(container.textContent).toContain("第二段回答。");
  });

  it("同一 Run 的 steer 用户消息切开前后 Agent 段并保持上下文顺序", () => {
    const succeeded: Run = { ...running, status: "succeeded" };
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: running.id,
            role: "user",
            text: "创建 hello.py",
            createdAt: "2026-08-16T00:00:00.000Z",
          },
          {
            sequence: 2,
            runId: running.id,
            role: "assistant",
            text: "好的，我来创建文件。",
            createdAt: "2026-08-16T00:00:01.000Z",
          },
          {
            sequence: 3,
            runId: running.id,
            role: "user",
            text: "算了，不要了",
            createdAt: "2026-08-16T00:00:02.000Z",
          },
          {
            sequence: 4,
            runId: running.id,
            role: "assistant",
            text: "好的，已停止后续操作。",
            createdAt: "2026-08-16T00:00:03.000Z",
          },
        ]}
        currentRun={succeeded}
        currentRunEvents={[
          agentEvent(1, "thinking.delta", { delta: "准备创建文件。" }, "2026-08-16T00:00:00.200Z"),
          agentEvent(2, "thinking.completed", {}, "2026-08-16T00:00:00.300Z"),
          agentEvent(
            3,
            "message.delta",
            { delta: "好的，我来创建文件。" },
            "2026-08-16T00:00:00.400Z",
          ),
          agentEvent(4, "message.completed", { stopReason: "toolUse" }, "2026-08-16T00:00:00.500Z"),
          agentEvent(
            5,
            "thinking.delta",
            { delta: "用户取消了任务。" },
            "2026-08-16T00:00:02.200Z",
          ),
          agentEvent(6, "thinking.completed", {}, "2026-08-16T00:00:02.300Z"),
          agentEvent(
            7,
            "message.delta",
            { delta: "好的，已停止后续操作。" },
            "2026-08-16T00:00:02.400Z",
          ),
          agentEvent(8, "message.completed", { stopReason: "stop" }, "2026-08-16T00:00:02.500Z"),
        ]}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;
    const transcript = container.querySelector(".assistant-transcript");
    const messages = Array.from(transcript?.children ?? []);

    expect(messages).toHaveLength(4);
    expect(messages.map((message) => message.className)).toEqual([
      "message user-request",
      "message assistant-message agent-turn",
      "message user-request",
      "message assistant-message agent-turn",
    ]);
    expect(messages[1]?.textContent).toContain("准备创建文件。");
    expect(messages[1]?.textContent).toContain("好的，我来创建文件。");
    expect(messages[1]?.textContent).not.toContain("用户取消了任务。");
    expect(messages[3]?.textContent).toContain("用户取消了任务。");
    expect(messages[3]?.textContent).toContain("好的，已停止后续操作。");
    expect(messages[3]?.textContent).not.toContain("准备创建文件。");
  });

  it("steer 后的新回复尚未写入上下文时仍显示在用户消息之后", () => {
    const html = renderToStaticMarkup(
      <ThreadTranscript
        messages={[
          {
            sequence: 1,
            runId: running.id,
            role: "user",
            text: "创建 hello.py",
            createdAt: "2026-08-16T00:00:00.000Z",
          },
          {
            sequence: 2,
            runId: running.id,
            role: "assistant",
            text: "好的，我来创建文件。",
            createdAt: "2026-08-16T00:00:01.000Z",
          },
          {
            sequence: 3,
            runId: running.id,
            role: "user",
            text: "算了，不要了",
            createdAt: "2026-08-16T00:00:02.000Z",
          },
        ]}
        currentRun={running}
        currentRunEvents={[
          agentEvent(
            1,
            "message.delta",
            { delta: "好的，我来创建文件。" },
            "2026-08-16T00:00:00.400Z",
          ),
          agentEvent(2, "message.completed", { stopReason: "toolUse" }, "2026-08-16T00:00:00.500Z"),
          agentEvent(
            3,
            "message.delta",
            { delta: "正在响应取消请求。" },
            "2026-08-16T00:00:02.200Z",
          ),
        ]}
      />,
    );
    const container = document.createElement("div");
    container.innerHTML = html;
    const transcript = container.querySelector(".assistant-transcript");
    const messages = Array.from(transcript?.children ?? []);

    expect(messages).toHaveLength(4);
    expect(messages[1]?.textContent).toContain("好的，我来创建文件。");
    expect(messages[1]?.textContent).not.toContain("正在响应取消请求。");
    expect(messages[2]?.textContent).toContain("算了，不要了");
    expect(messages[3]?.textContent).toContain("正在响应取消请求。");
  });

  it("执行阶段只展开已结束项目，并在状态更新时保持用户选择", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const liveEvents: readonly RunEvent[] = [
      {
        eventId: "thinking-start",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.started",
        payload: {},
      },
      {
        eventId: "thinking-delta",
        sequence: 2,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.delta",
        payload: { delta: "先检查环境。" },
      },
      {
        eventId: "thinking-end",
        sequence: 3,
        occurredAt: "",
        kind: "agent_event",
        type: "thinking.completed",
        payload: {},
      },
      {
        eventId: "tool-start",
        sequence: 4,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.started",
        payload: {
          name: "exec_command",
          callId: "call-1",
          presentation: { action: "command", title: "查看当前目录中的文件" },
        },
      },
    ];

    act(() => root.render(<RunTranscript run={running} events={liveEvents} />));
    const group = container.querySelector<HTMLDetailsElement>(".activity-group");
    if (group === null) throw new Error("未渲染执行阶段折叠区");
    expect(group.open).toBe(false);
    expect(group.querySelector(":scope > summary")?.textContent).toContain(
      "正在执行命令 · 查看当前目录中的文件",
    );
    expect(group.querySelectorAll(".activity-group-content > .tool-activity")).toHaveLength(0);
    expect(group.querySelectorAll(".activity-group-content > .thinking-activity")).toHaveLength(1);

    const liveSummary = group.querySelector<HTMLElement>(":scope > summary");
    if (liveSummary === null) throw new Error("未渲染执行阶段摘要按钮");
    act(() => liveSummary.click());
    expect(group.open).toBe(true);

    const completedEvents: readonly RunEvent[] = [
      ...liveEvents,
      {
        eventId: "tool-end",
        sequence: 5,
        occurredAt: "",
        kind: "agent_event",
        type: "tool.completed",
        payload: { name: "exec_command", callId: "call-1", isError: false },
      },
    ];
    act(() => root.render(<RunTranscript run={running} events={completedEvents} />));
    expect(group.open).toBe(true);
    expect(group.querySelector(":scope > summary")?.textContent).toContain(
      "已执行命令 · 查看当前目录中的文件",
    );
    expect(group.querySelectorAll(".activity-group-content > .tool-activity")).toHaveLength(1);

    act(() => root.unmount());
  });

  it("waiting 状态卡不混入问题或正文，普通 Agent 正文保留二者", () => {
    const waiting: Run = { ...running, status: "waiting" };
    const events: readonly RunEvent[] = [
      {
        eventId: "event-1",
        sequence: 1,
        occurredAt: "",
        kind: "agent_event",
        type: "message.delta",
        payload: { delta: "请先确认范围。" },
      },
      {
        eventId: "event-2",
        sequence: 2,
        occurredAt: "",
        kind: "run_waiting",
        type: "run_waiting",
        payload: { question: "需要处理哪个地区？", checkpointId: "不应展示" },
      },
    ];
    const statusHtml = renderToStaticMarkup(<RunTimeline run={waiting} events={events} />);
    const transcriptHtml = renderToStaticMarkup(<RunTranscript run={waiting} events={events} />);

    expect(statusHtml).toContain("等待你的输入");
    expect(statusHtml).not.toContain("需要处理哪个地区？");
    expect(statusHtml).not.toContain("请先确认范围。");
    expect(statusHtml).not.toContain("spin");
    expect(transcriptHtml).toContain("需要处理哪个地区？");
    expect(transcriptHtml).toContain("请先确认范围。");
    expect(transcriptHtml).toContain("assistant-transcript");
    expect(transcriptHtml).not.toContain("run-progress");
  });

  it("新建会话不要求填写标题，后续点击仍然有效", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const onCreate = vi.fn();

    act(() => {
      root.render(<ThreadCreate actionLoading={false} onCreate={onCreate} />);
    });
    const button = container.querySelector("button");
    if (button === null) throw new Error("未渲染新建会话按钮");
    act(() => {
      button.click();
      button.click();
    });
    expect(onCreate).toHaveBeenCalledTimes(2);

    act(() => {
      root.render(<ThreadCreate actionLoading onCreate={onCreate} />);
    });
    const disabledButton = container.querySelector("button");
    expect(disabledButton?.disabled).toBe(true);
    act(() => disabledButton?.click());
    expect(onCreate).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });

  it("任务输入框固定尺寸，发送操作不会被纵向拖拽推出应用壳", () => {
    const html = renderToStaticMarkup(
      <ConversationComposer
        input=""
        files={[]}
        disabled={false}
        onChange={() => undefined}
        onFilesChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );

    expect(html).toContain("resize:none");
  });

  it("支持从输入框粘贴上传，并为图片显示预览、为普通文件显示类型图标", async () => {
    const createObjectURL = vi.fn(() => "blob:composer-preview");
    const revokeObjectURL = vi.fn();
    const createObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const image = new File(["image"], "截图.png", { type: "image/png", lastModified: 1 });
    const archive = new File(["archive"], "材料.zip", {
      type: "application/zip",
      lastModified: 2,
    });
    const container = document.createElement("div");
    const root = createRoot(container);

    function Harness() {
      const [files, setFiles] = useState<readonly File[]>([]);
      return (
        <ConversationComposer
          input=""
          files={files}
          disabled={false}
          onChange={() => undefined}
          onFilesChange={setFiles}
          onSubmit={() => undefined}
        />
      );
    }

    try {
      act(() => root.render(<Harness />));
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
      if (textarea === null) throw new Error("未渲染任务输入框");
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { files: [image, archive], items: [] } as unknown as DataTransfer,
      });
      await act(async () => {
        textarea.dispatchEvent(paste);
        await Promise.resolve();
      });

      expect(paste.defaultPrevented).toBe(true);
      const textPaste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(textPaste, "clipboardData", {
        value: { files: [], items: [] } as unknown as DataTransfer,
      });
      act(() => textarea.dispatchEvent(textPaste));
      expect(textPaste.defaultPrevented).toBe(false);
      expect(container.querySelectorAll(".composer-file")).toHaveLength(2);
      expect(createObjectURL).toHaveBeenCalledWith(image);
      expect(container.querySelector<HTMLImageElement>(".composer-file-preview")?.src).toBe(
        "blob:composer-preview",
      );
      act(() =>
        container.querySelector<HTMLButtonElement>('[aria-label="预览图片 截图.png"]')?.click(),
      );
      expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(
        "图片预览：截图.png",
      );
      act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(
        container.querySelector('[data-file-kind="archive"] [data-file-icon="zip"]'),
      ).not.toBeNull();
      expect(container.querySelector<HTMLButtonElement>(".send-button")?.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:composer-preview");
      if (createObjectUrlDescriptor === undefined)
        delete (URL as { createObjectURL?: unknown }).createObjectURL;
      else Object.defineProperty(URL, "createObjectURL", createObjectUrlDescriptor);
      if (revokeObjectUrlDescriptor === undefined)
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
      else Object.defineProperty(URL, "revokeObjectURL", revokeObjectUrlDescriptor);
    }
  });

  it("为已选择的历史图片加载缩略图预览", async () => {
    const historyImage: HistoryFile = {
      threadId: "thread_image",
      taskName: "图片分析",
      resourceId: "resource_image",
      versionId: "version_image",
      name: "现场照片.jpg",
      entryName: "现场照片.jpg",
      path: "/resources/resource_image/version_image/现场照片.jpg",
      mediaType: "image/jpeg",
      sizeBytes: 1024,
      attachedAt: "2026-08-28T01:00:00.000Z",
    };
    const previewHistoryFile = vi.fn(async () => "https://example.test/history-preview.jpg");
    const container = document.createElement("div");
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ConversationComposer
          input=""
          files={[]}
          selectedHistoryFiles={[historyImage]}
          historyFileApi={{ listHistoryFiles: vi.fn(), previewHistoryFile }}
          disabled={false}
          onChange={() => undefined}
          onFilesChange={() => undefined}
          onHistoryFilesChange={() => undefined}
          onSubmit={() => undefined}
        />,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(previewHistoryFile).toHaveBeenCalledWith(historyImage);
    expect(container.querySelector<HTMLImageElement>(".composer-file-preview")?.src).toBe(
      "https://example.test/history-preview.jpg",
    );
    act(() => root.unmount());
  });

  it("只把输入末尾的 @ 查询识别为历史文件选择", () => {
    expect(activeHistoryMention("@合同")).toEqual({ start: 0, end: 3, query: "合同" });
    expect(activeHistoryMention("请比较 @采购合同")).toEqual({
      start: 4,
      end: 9,
      query: "采购合同",
    });
    expect(activeHistoryMention("邮箱 user@example.com")).toBeUndefined();
    expect(activeHistoryMention("@合同 后续文字")).toBeUndefined();
  });

  it("输入 @ 后可用上下键选择云盘文件，选中后只保留文件框", async () => {
    vi.useFakeTimers();
    const historyFile: HistoryFile = {
      threadId: "thread_contract",
      taskName: "采购合同审查",
      resourceId: "resource_contract",
      versionId: "version_contract",
      name: "采购合同.docx",
      entryName: "采购合同.docx",
      path: "/resources/resource_contract/version_contract/采购合同.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 2048,
      attachedAt: "2026-08-07T08:00:00.000Z",
    };
    const secondHistoryFile: HistoryFile = {
      ...historyFile,
      resourceId: "resource_attachment",
      versionId: "version_attachment",
      name: "采购附件.xlsx",
      entryName: "采购附件.xlsx",
      path: "/resources/resource_attachment/version_attachment/采购附件.xlsx",
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
    const listHistoryFiles = vi.fn(async () => ({
      items: [
        {
          threadId: historyFile.threadId,
          name: historyFile.taskName,
          createdAt: "2026-08-07T07:00:00.000Z",
          lastFileAt: historyFile.attachedAt,
          fileCount: 1,
          files: [historyFile, secondHistoryFile],
        },
      ],
      range: { activeAfter: "2026-02-07T00:00:00.000Z" },
      hasMore: false,
      hasOlder: false,
    }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    function Harness() {
      const [value, setValue] = useState("请分析 @采购");
      const [selected, setSelected] = useState<readonly HistoryFile[]>([]);
      return (
        <ConversationComposer
          input={value}
          files={[]}
          selectedHistoryFiles={selected}
          historyFileApi={{ listHistoryFiles }}
          disabled={false}
          onChange={setValue}
          onFilesChange={() => undefined}
          onHistoryFilesChange={setSelected}
          onSubmit={() => undefined}
        />
      );
    }

    act(() => root.render(<Harness />));
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listHistoryFiles).toHaveBeenCalledWith({ query: "采购", limit: 8 });
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    const options = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    act(() =>
      textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    act(() =>
      textarea?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(textarea?.value).toBe("请分析");
    expect(container.querySelector(".composer-file.is-history")?.textContent).toContain(
      "采购附件.xlsx",
    );
    expect(container.querySelector(".composer-file.is-history")?.textContent).not.toContain("@");

    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("移动会话抽屉管理 inert、Escape 与焦点往返", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const returnFocusRef = createRef<HTMLButtonElement>();
    const onClose = vi.fn();
    const renderDrawer = (isOpen: boolean) => (
      <>
        <button ref={returnFocusRef} type="button">
          打开导航
        </button>
        <NavigationSidebar
          isCompact
          isOpen={isOpen}
          returnFocusRef={returnFocusRef}
          onClose={onClose}
        >
          <input data-navigation-initial-focus aria-label="标题" />
        </NavigationSidebar>
      </>
    );

    act(() => root.render(renderDrawer(true)));
    const input = container.querySelector<HTMLInputElement>("input");
    expect(container.querySelector(".brand")?.textContent).toBe("");
    expect(container.querySelector<HTMLImageElement>(".brand-logo")?.getAttribute("src")).toBe(
      "/brand/hoox-horizontal-transparent.png",
    );
    expect(container.querySelector<HTMLImageElement>(".brand-logo")?.getAttribute("alt")).toBe(
      "Hoox",
    );
    expect(document.activeElement).toBe(input);
    act(() => input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => root.render(renderDrawer(false)));
    const sidebar = container.querySelector("aside");
    expect(sidebar?.hasAttribute("inert")).toBe(true);
    expect(sidebar?.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(returnFocusRef.current);

    act(() => root.unmount());
    container.remove();
  });

  it("区分 web_fetch 与 web_search 文案，并在折叠摘要与思考区中保留成功网页调用与干净 URL", async () => {
    const failedFetchHtml = renderToStaticMarkup(
      <RunTranscript
        run={{
          id: "run-fetch-fail",
          threadId: "t-1",
          status: "failed",
          createdAt: "",
          updatedAt: "",
        }}
        events={[
          agentEvent(1, "thinking.delta", { delta: "准备读取两个文档页面。" }),
          agentEvent(2, "tool.started", { name: "web_fetch", callId: "f-1" }),
          agentEvent(3, "tool.started", { name: "web_fetch", callId: "f-2" }),
          agentEvent(4, "tool.completed", {
            name: "web_fetch",
            callId: "f-1",
            isError: true,
            failure: { code: "EFFECT_REJECTED", message: "调用已取消" },
          }),
          agentEvent(5, "tool.completed", {
            name: "web_fetch",
            callId: "f-2",
            isError: true,
            failure: { code: "EFFECT_REJECTED", message: "调用已取消" },
          }),
        ]}
      />,
    );
    const failedRoot = document.createElement("div");
    failedRoot.innerHTML = failedFetchHtml;
    expect(failedRoot.querySelector(".tool-activity.is-failed")).toBeNull();
    expect(failedRoot.textContent).not.toContain("搜索步骤未完成");
    expect(failedRoot.textContent).not.toContain("搜索网页未完成");

    const singleSearchHtml = renderToStaticMarkup(
      <RunTranscript
        run={{
          id: "run-search-ok",
          threadId: "t-1",
          status: "succeeded",
          createdAt: "",
          updatedAt: "",
        }}
        events={[
          agentEvent(1, "thinking.delta", {
            delta: "参考 https://www.bjnews.com.cn/detail-1.html、搜狐",
          }),
          agentEvent(2, "tool.started", { name: "web_search", callId: "s-1" }),
          agentEvent(3, "tool.completed", { name: "web_search", callId: "s-1" }),
          agentEvent(4, "thinking.delta", { delta: "整理搜索结果。" }),
          agentEvent(5, "thinking.completed", {}),
          agentEvent(6, "message.delta", { delta: "以下是 3 条重点新闻。" }),
        ]}
      />,
    );
    const searchRoot = document.createElement("div");
    searchRoot.innerHTML = singleSearchHtml;
    expect(searchRoot.querySelector(".activity-group > summary")?.textContent).toBe(
      "已搜索网页 · 思考完成",
    );
    expect(searchRoot.querySelector(".thinking-activity a")?.getAttribute("href")).toBe(
      "https://www.bjnews.com.cn/detail-1.html",
    );

    const multiFetchHtml = renderToStaticMarkup(
      <RunTranscript
        run={{
          id: "run-fetch-ok",
          threadId: "t-1",
          status: "succeeded",
          createdAt: "",
          updatedAt: "",
        }}
        events={[
          agentEvent(1, "tool.started", { name: "web_fetch", callId: "f-1" }),
          agentEvent(2, "tool.completed", { name: "web_fetch", callId: "f-1" }),
          agentEvent(3, "tool.started", { name: "web_fetch", callId: "f-2" }),
          agentEvent(4, "tool.completed", { name: "web_fetch", callId: "f-2" }),
          agentEvent(5, "thinking.delta", { delta: "对比完成。" }),
          agentEvent(6, "thinking.completed", {}),
          agentEvent(7, "message.delta", { delta: "Vue 与 Vite 对比如下。" }),
        ]}
      />,
    );
    const multiRoot = document.createElement("div");
    multiRoot.innerHTML = multiFetchHtml;
    expect(multiRoot.querySelector(".activity-group > summary")?.textContent).toBe(
      "已读取 2 个网页 · 思考完成",
    );

    const historyEvents = [
      agentEvent(1, "tool.started", {
        name: "web_search",
        callId: "s-1",
        presentation: { action: "search", title: "DeepSeek 新闻" },
      }),
      agentEvent(2, "tool.completed", { name: "web_search", callId: "s-1" }),
      agentEvent(3, "finalization.started", { callId: "fin-1" }),
      agentEvent(4, "message.delta", { delta: "最终回复。" }),
      agentEvent(5, "final_answer.committed", { callId: "fin-1" }),
    ];
    const finalRoot = document.createElement("div");
    const historyRoot = createRoot(finalRoot);
    act(() =>
      historyRoot.render(
        <ThreadTranscript
          messages={[
            {
              sequence: 1,
              runId: "run-final",
              role: "assistant",
              text: "过程",
              phase: "commentary",
              createdAt: "",
            },
            {
              sequence: 2,
              runId: "run-final",
              role: "assistant",
              text: "最终回复。",
              phase: "final_answer",
              createdAt: "",
            },
          ]}
          loadRunEvents={async () => historyEvents}
        />,
      ),
    );
    await act(async () => {
      const details = finalRoot.querySelector<HTMLDetailsElement>(".final-answer-process");
      if (details === null) return;
      details.open = true;
      details.dispatchEvent(new Event("toggle", { bubbles: false }));
      await Promise.resolve();
    });
    expect(finalRoot.querySelector(".final-answer-process > summary")?.textContent).toBe(
      "查看执行过程 · 已搜索网页 · DeepSeek 新闻",
    );
    act(() => historyRoot.unmount());

    // 失败的网页读取后紧跟思考时，不得误报「已读取网页」。
    const failedThenThinkHtml = renderToStaticMarkup(
      <RunTranscript
        run={{ id: "run-404", threadId: "t-1", status: "succeeded", createdAt: "", updatedAt: "" }}
        events={[
          agentEvent(1, "tool.started", { name: "web_fetch", callId: "f-404" }),
          agentEvent(2, "tool.completed", { name: "web_fetch", callId: "f-404", isError: true }),
          agentEvent(3, "thinking.delta", { delta: "页面不存在，如实告知用户。" }),
          agentEvent(4, "thinking.completed", {}),
          agentEvent(5, "message.delta", { delta: "目标页面返回 404。" }),
        ]}
      />,
    );
    const f404Root = document.createElement("div");
    f404Root.innerHTML = failedThenThinkHtml;
    expect(f404Root.textContent).toContain("思考完成");
    expect(f404Root.querySelector(".tool-activity")).toBeNull();
  });

  it("详细档收起行：做过工具调用就说最近一次，纯思考才显示思考完成", async () => {
    const run: Run = {
      id: "run-title",
      threadId: "t-1",
      status: "succeeded",
      createdAt: "",
      updatedAt: "",
    };
    let sequence = 0;
    const next = (type: string, payload: Record<string, unknown> = {}) =>
      agentEvent(++sequence, type, payload);
    const think = (text: string) => [
      next("thinking.delta", { delta: text }),
      next("thinking.completed"),
    ];
    const tool = (callId: string, name: string, action: string, title: string, isError = false) => [
      next("tool.started", { name, callId, presentation: { action, title } }),
      next("tool.completed", { name, callId, isError }),
    ];
    const summaryOf = (events: readonly RunEvent[]) => {
      const host = document.createElement("div");
      host.innerHTML = renderToStaticMarkup(<RunTranscript run={run} events={events} />);
      return host.querySelector(".activity-group > summary")?.textContent;
    };

    expect(summaryOf([...think("先核对。"), ...think("再想想。")])).toBe("思考完成");
    expect(
      summaryOf([
        ...tool("c1", "exec_command", "command", "查阅规范"),
        ...tool("c2", "exec_command", "command", "核对会议日期"),
        ...think("日期无误。"),
      ]),
    ).toBe("已执行命令 · 核对会议日期");
    // 搜索之后又执行了命令：联网汇总保留，命令不被思考盖住。
    expect(
      summaryOf([
        ...tool("s1", "web_search", "search", "公文格式"),
        ...tool("c3", "exec_command", "command", "核对会议日期"),
        ...think("整理结果。"),
      ]),
    ).toBe("已搜索网页 · 公文格式 · 已执行命令 · 核对会议日期");

    // 历史过程保留失败步骤：后面的成功调用和思考不能把它盖住。
    const failed = [
      ...tool("c4", "exec_command", "command", "生成文档", true),
      ...tool("c5", "exec_command", "command", "核对页码"),
      ...think("改用另一种方式。"),
    ];
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
      root.render(
        <ThreadTranscript
          messages={[
            {
              sequence: 1,
              runId: "run-title",
              role: "assistant",
              text: "过程",
              phase: "commentary",
              createdAt: "",
            },
            {
              sequence: 2,
              runId: "run-title",
              role: "assistant",
              text: "完成。",
              phase: "final_answer",
              createdAt: "",
            },
          ]}
          loadRunEvents={async () => [
            ...failed,
            next("finalization.started", { callId: "fin" }),
            next("message.delta", { delta: "完成。" }),
            next("final_answer.committed", { callId: "fin" }),
          ]}
        />,
      ),
    );
    await act(async () => {
      const details = container.querySelector<HTMLDetailsElement>(".final-answer-process");
      if (details === null) throw new Error("缺少历史过程入口");
      details.open = true;
      details.dispatchEvent(new Event("toggle", { bubbles: false }));
      await Promise.resolve();
    });
    expect(container.querySelector(".activity-group > summary")?.textContent).toBe(
      "已执行命令 · 核对页码 · 另有步骤未完成",
    );
    act(() => root.unmount());
  });

  it("超过单个文件上限或数量上限的附件在挂载时就拒绝并说明上限", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const changed: string[][] = [];
    function Harness() {
      const [files, setFiles] = useState<readonly File[]>([]);
      return (
        <ConversationComposer
          input=""
          files={files}
          disabled={false}
          onChange={() => undefined}
          onFilesChange={(next) => {
            changed.push(next.map((file) => file.name));
            setFiles(next);
          }}
          onSubmit={() => undefined}
        />
      );
    }
    const choose = async (files: readonly File[]) => {
      const input = container.querySelector<HTMLInputElement>('input[type="file"]');
      if (input === null) throw new Error("缺少文件输入框");
      Object.defineProperty(input, "files", { value: files, configurable: true });
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    };
    const sized = (name: string, size: number) => {
      const file = new File(["x"], name);
      Object.defineProperty(file, "size", { value: size });
      return file;
    };
    try {
      await act(async () => root.render(<Harness />));
      await choose([
        sized("大文件.bin", MAX_RESOURCE_UPLOAD_BYTES + 1),
        sized("刚好.bin", MAX_RESOURCE_UPLOAD_BYTES),
      ]);
      expect(changed.at(-1)).toEqual(["刚好.bin"]);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "「大文件.bin」超过单个文件 16 MB 的上限，未添加。",
      );
      await choose(
        Array.from({ length: MAX_ATTACHMENTS_PER_INPUT + 1 }, (_, index) =>
          sized(`附件-${index}.txt`, 1),
        ),
      );
      expect(changed.at(-1)).toHaveLength(MAX_ATTACHMENTS_PER_INPUT);
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "每条消息最多 20 个附件，超出的 2 个未添加。",
      );
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("离线时状态栏说明会自动继续，不显示为失败", () => {
    const html = renderToStaticMarkup(<RunTimeline run={running} events={[]} offline />);
    expect(html).toContain("网络已断开，恢复后会自动继续");
    expect(html).not.toContain("已运行");
    const settled = renderToStaticMarkup(
      <RunTimeline run={{ ...running, status: "succeeded" }} events={[]} offline />,
    );
    expect(settled).not.toContain("网络已断开");
  });

  it("停止后的当前回合只保留一处停止说明", () => {
    const notice = {
      sequence: 1,
      role: "runtime" as const,
      runId: running.id,
      text: "运行已取消。",
      createdAt: running.createdAt,
    };
    const stopped = { ...running, status: "cancelled" as const };
    const current = renderToStaticMarkup(
      <ThreadTranscript messages={[notice]} currentRun={stopped} eventsComplete />,
    );
    expect(current).toContain("已停止");
    expect(current).not.toContain("运行已取消");
    // 成为历史轮次后仍由持久化通知说明。
    expect(renderToStaticMarkup(<ThreadTranscript messages={[notice]} />)).toContain("运行已取消");
  });
});
