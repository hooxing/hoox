// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type {
  AdminAgentDefinitionList,
  AgentDefinitionDto,
  AgentRevisionDto,
} from "@hoox/protocol";
import { App as AntApp } from "antd";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { AgentDefinitionsPage } from "./agent-definitions.js";
import { groupConsecutiveDrafts, partitionFoldableRevisions } from "./agent-harness.js";
import { RevisionSelect } from "./agent-ui.js";
import { AdminApiError } from "./api.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { PlaygroundInput, PlaygroundReceipt } from "./playground-api.js";
import type { RunDetailDto, RunExplorerApiContract } from "./run-explorer-api.js";
import { button, enter, render, settle } from "./testing/admin-component.js";

const ts = "2026-12-28T09:00:00.000Z";

function makeDefinition(overrides: Partial<AgentDefinitionDto> = {}): AgentDefinitionDto {
  return {
    id: "agent_gw",
    status: "published",
    currentRevisionId: "rev_7",
    generation: 8,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function makeRevision(overrides: Partial<AgentRevisionDto> = {}): AgentRevisionDto {
  return {
    id: "rev_8",
    definitionId: "agent_gw",
    revision: 8,
    status: "draft",
    digest: "d".repeat(64),
    createdAt: ts,
    createdBy: "user_admin",
    versionNotes: "最新草稿",
    content: {
      displayName: "公文写作与政策助手",
      description: "起草通知、函、请示和会议纪要。",
      operatorInstructions: "按公文规范起草，引用政策写全称和文号。",
      suggestedQuestions: ["起草一份元旦值班通知", "核对政策文件有效期"],
      welcomeMessage: "把来文或要点发给我。",
      model: { mode: "platform_default" },
      tools: {
        mode: "configured",
        builtinTools: ["read", "exec_command"],
        externalTools: [{ kind: "http", versionId: "ext_policy_v3" }],
        clientTools: [],
        toolCallingMode: "native",
      },
      skillVersions: [{ skillId: "skill_docx", version: "2.0.0" }],
      includeTenantSkills: false,
      sandboxIdleAction: "pause",
      memory: { mode: "platform_default" },
    },
    ...overrides,
  };
}

function toSummary(rev: AgentRevisionDto, hasEvaluations = false) {
  const { content, ...rest } = rev;
  return {
    ...rest,
    displayName: content.displayName,
    hasEvaluations,
    changedSections: ["instructions" as const],
  };
}

function makeRunApi(replyText = "初稿已完成。"): RunExplorerApiContract {
  return {
    listRuns: vi.fn(async () => ({ items: [], contentAccess: true })),
    getRun: vi.fn(
      async (tenantId: string, runId: string): Promise<RunDetailDto> => ({
        attemptId: "att_1",
        contentAccess: true,
        run: {
          tenantId,
          runId,
          threadId: "thread_pg_1",
          threadTitle: "试跑",
          status: "succeeded",
          createdAt: ts,
          updatedAt: ts,
          agentDefinitionId: "agent_gw",
          agentRevisionId: "rev_8",
          origin: "playground",
          attemptCount: 1,
          durationMs: 2400,
          modelCalls: 1,
          toolCalls: 1,
          failedToolCalls: 0,
          errorCount: 0,
          usage: {
            inputTokens: 1200,
            outputTokens: 320,
            cacheReadTokens: 0,
            generationDurationMs: 2000,
          },
          attempts: [],
        },
        timeline: {
          records: [
            {
              id: "rec_1",
              sequence: 1,
              endSequence: 1,
              kind: "reasoning",
              event: "reasoning",
              summary: "先核对值班要求",
              status: "completed",
              startedAt: ts,
            },
            {
              id: "rec_2",
              sequence: 2,
              endSequence: 2,
              kind: "assistant",
              event: "assistant",
              summary: replyText,
              status: "completed",
              startedAt: ts,
              detail: { text: replyText },
            },
          ],
          stats: {
            eventCount: 2,
            recordCount: 2,
            modelSteps: 1,
            toolCalls: 0,
            failedToolCalls: 0,
            errors: 0,
          },
        },
      }),
    ),
    readRunContent: vi.fn(),
  };
}

function makeEvalApi(): EvaluationRedesignApiContract {
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    listBatches: vi.fn(async () => ({ items: [] })),
  } as unknown as EvaluationRedesignApiContract;
}

function makeAgentApi(options?: {
  canManage?: boolean;
  listItems?: AdminAgentDefinitionList["items"];
  revisions?: readonly ReturnType<typeof toSummary>[];
  revisionContents?: Record<string, AgentRevisionDto>;
  definition?: AgentDefinitionDto;
}) {
  const canManage = options?.canManage ?? true;
  const def = options?.definition ?? makeDefinition();
  const rev8 = makeRevision({
    id: "rev_8",
    revision: 8,
    status: "draft",
    versionNotes: "最新草稿",
  });
  const rev7Live = makeRevision({
    id: "rev_7",
    revision: 7,
    status: "published",
    versionNotes: "线上版本",
    content: { ...rev8.content, operatorInstructions: "线上版指令" },
  });
  const rev6Draft = makeRevision({
    id: "rev_6",
    revision: 6,
    status: "draft",
    versionNotes: "中间草稿6",
  });
  const rev5EvalDraft = makeRevision({
    id: "rev_5",
    revision: 5,
    status: "draft",
    versionNotes: "评测草稿5",
  });
  const rev4Old = makeRevision({
    id: "rev_4",
    revision: 4,
    status: "published",
    versionNotes: "旧版4",
  });

  const revisionContents: Record<string, AgentRevisionDto> = options?.revisionContents ?? {
    rev_8: rev8,
    rev_7: rev7Live,
    rev_6: rev6Draft,
    rev_5: rev5EvalDraft,
    rev_4: rev4Old,
  };
  const revisions = options?.revisions ?? [
    toSummary(rev8, false),
    toSummary(rev7Live, true),
    toSummary(rev6Draft, false),
    toSummary(rev5EvalDraft, true),
    toSummary(rev4Old, false),
  ];

  const api: AgentDefinitionApiContract = {
    getAgentAccess: vi.fn(async () => ({
      canRead: true,
      canWrite: canManage,
      canPublish: canManage,
    })),
    listAgentDefinitions: vi.fn(async () => ({
      canManage,
      defaultHarnessPrompt: "平台默认规则",
      builtinToolLimit: ["read", "exec_command", "write", "skill"],
      pinnedModelOptions: [
        {
          mode: "pinned" as const,
          providerKey: "deepseek",
          providerRevision: 1,
          modelId: "deepseek-v4",
        },
      ],
      externalToolOptions: [
        {
          toolVersionId: "ext_policy_v3",
          modelToolName: "http__policy_search",
          batchName: "查询政策文件库",
          source: "http" as const,
          description: "检索已入库政策原文",
        },
      ],
      skillOptions: [
        {
          skillId: "skill_docx",
          displayName: "图文 Word 报告",
          description: "生成 Word 文档",
          versions: ["2.0.0", "1.0.0"],
          versionLabels: { "2.0.0": "v2", "1.0.0": "v1" },
        },
      ] as unknown as AdminAgentDefinitionList["skillOptions"],
      items:
        options?.listItems ??
        ([
          {
            definition: def,
            revision: toSummary(rev7Live),
            description: rev7Live.content.description,
            pendingDraftRevisionId: rev8.id,
            pendingDraftRevision: rev8.revision,
          },
        ] as unknown as AdminAgentDefinitionList["items"]),
    })),
    listAgentRevisions: vi.fn(async () => ({
      definition: def,
      items: [...revisions],
    })),
    readAgentRevision: vi.fn(async (_id, revId) => revisionContents[revId] ?? rev8),
    createAgentDefinition: vi.fn(async (input) => ({
      definition: { ...def, id: input.id, status: "draft" as const, generation: 1 },
      revision: makeRevision({
        id: input.revisionId,
        definitionId: input.id,
        revision: 1,
        content: input.content,
      }),
    })),
    saveAgentRevision: vi.fn(async (_id, input) =>
      makeRevision({
        id: input.revisionId,
        revision: 9,
        status: "draft",
        versionNotes: input.versionNotes,
        content: input.content,
      }),
    ),
    restoreAgentDefinition: vi.fn(async (_id, input) => ({
      ...def,
      status: "published" as const,
      currentRevisionId: input.revisionId,
    })),
    deactivateAgentDefinition: vi.fn(async () => ({ ...def, status: "disabled" as const })),
    revokeAgentRevision: vi.fn(async () => def),
    exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(async () => ({ definition: def, revision: rev8 })),
  };
  return { api, def, rev8, rev7Live };
}

describe("Agent 卡片列表、共用顶栏与左配置右试跑", () => {
  it("1. 列表改为卡片，展示简介、待发布草稿与用户端标记，不放建议问题，并可筛出已停用与已撤销", async () => {
    const revPub = makeRevision({ id: "rev_7", revision: 7, status: "published" });
    const revDis = makeRevision({
      id: "rev_d1",
      definitionId: "agent_disabled",
      revision: 1,
      status: "published",
      content: { ...revPub.content, displayName: "已停用助手", description: "停用说明" },
    });
    const revRev = makeRevision({
      id: "rev_r1",
      definitionId: "agent_revoked",
      revision: 2,
      status: "revoked",
      content: { ...revPub.content, displayName: "已撤销助手", description: "撤销说明" },
    });
    const { api } = makeAgentApi({
      listItems: [
        {
          definition: makeDefinition({ id: "agent_disabled", status: "disabled" }),
          revision: toSummary(revDis),
          description: "停用说明",
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
        },
        {
          definition: makeDefinition({
            id: "agent_gw",
            status: "published",
            currentRevisionId: "rev_7",
          }),
          revision: toSummary(revPub),
          description: "起草通知、函、请示和会议纪要。",
          pendingDraftRevisionId: "rev_8",
          pendingDraftRevision: 8,
        },
        {
          definition: makeDefinition({ id: "agent_revoked", status: "revoked" }),
          revision: toSummary(revRev),
          description: "撤销说明",
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
        },
      ] as unknown as AdminAgentDefinitionList["items"],
    });

    const onOpen = vi.fn();
    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "list" }}
          userAppSettings={{ enabled: true, boundAgentDefinitionId: "agent_gw", generation: 1 }}
          onOpen={onOpen}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    // 默认未停用列表不含已停用与已撤销；绑定用户端的排在第一张卡
    const cards = view.querySelectorAll(".agent-card");
    expect(cards).toHaveLength(1);
    expect(cards[0]?.classList.contains("is-bound")).toBe(true);
    expect(cards[0]?.textContent).toContain("公文写作与政策助手");
    expect(cards[0]?.textContent).toContain("用户端使用中");
    expect(cards[0]?.textContent).toContain("起草通知、函、请示和会议纪要。");
    expect(cards[0]?.textContent).toContain("第 7 版");
    expect(cards[0]?.textContent).toContain("第 8 版");
    // 卡片里不放建议问题
    expect(cards[0]?.textContent).not.toContain("起草一份元旦值班通知");

    // 筛出已停用
    act(() =>
      [...view.querySelectorAll<HTMLButtonElement>(".agent-filter-pill")]
        .find((el) => el.textContent?.includes("已停用"))
        ?.click(),
    );
    expect(view.querySelectorAll(".agent-card")).toHaveLength(1);
    expect(view.textContent).toContain("已停用助手");

    // 筛出已撤销（卡片上「已撤销」只出现一次）
    act(() =>
      [...view.querySelectorAll<HTMLButtonElement>(".agent-filter-pill")]
        .find((el) => el.textContent?.includes("已撤销"))
        ?.click(),
    );
    expect(view.querySelectorAll(".agent-card")).toHaveLength(1);
    expect(view.textContent).toContain("已撤销助手");
    expect(view.querySelector(".agent-card")?.textContent?.match(/已撤销/gu)).toHaveLength(2); // 名称里含「已撤销助手」+ 版本标「已撤销」

    // 按简介搜索
    act(() =>
      [...view.querySelectorAll<HTMLButtonElement>(".agent-filter-pill")]
        .find((el) => el.textContent?.includes("未停用"))
        ?.click(),
    );
    enter(view.querySelector<HTMLInputElement>('input[type="search"]')!, "请示和会议纪要");
    expect(view.querySelectorAll(".agent-card")).toHaveLength(1);
    expect(view.textContent).toContain("公文写作与政策助手");
  });

  it("2. 中间未评测草稿在版本菜单、版本历史和版本下拉中均折叠，保留已评测草稿与待发布草稿", async () => {
    const rev8 = makeRevision({
      id: "rev_8",
      revision: 8,
      status: "draft",
      versionNotes: "待发布草稿",
    });
    const rev7 = makeRevision({
      id: "rev_7",
      revision: 7,
      status: "draft",
      versionNotes: "未评测中间草稿7",
    });
    const rev6 = makeRevision({
      id: "rev_6",
      revision: 6,
      status: "draft",
      versionNotes: "跑过评测的草稿6",
    });
    const rev5 = makeRevision({
      id: "rev_5",
      revision: 5,
      status: "published",
      versionNotes: "线上版5",
    });
    const rev4 = makeRevision({
      id: "rev_4",
      revision: 4,
      status: "draft",
      versionNotes: "早于线上的未评测草稿4",
    });
    const items = [
      toSummary(rev8, false),
      toSummary(rev7, false),
      toSummary(rev6, true),
      toSummary(rev5, false),
      toSummary(rev4, false),
    ];

    // 纯函数校验
    const partitioned = partitionFoldableRevisions(items, { pendingDraftId: rev8.id });
    expect(partitioned.visibleItems.map((i) => i.revision)).toEqual([8, 6, 5]);
    expect(partitioned.foldedItems.map((i) => i.revision)).toEqual([7, 4]);

    const grouped = groupConsecutiveDrafts(items, 5);
    expect(grouped.map((g) => g.kind)).toEqual([
      "item",
      "draft-group",
      "item",
      "item",
      "superseded-group",
    ]);

    // RevisionSelect 下拉校验
    const onChange = vi.fn();
    const selectView = render(
      <RevisionSelect
        ariaLabel="测试版本选择"
        items={items}
        definitionId="agent_gw"
        onlineRevisionId="rev_5"
        pendingDraftId="rev_8"
        value="rev_8"
        onChange={onChange}
      />,
    );
    act(() => selectView.querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
    const popover = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(popover.textContent).toContain("待发布草稿");
    expect(popover.textContent).toContain("跑过评测的草稿6");
    expect(popover.textContent).toContain("线上版5");
    expect(popover.textContent).not.toContain("未评测中间草稿7");
    expect(popover.textContent).toContain("已折叠 1 个中间草稿");

    // 展开中间草稿后可选中
    const foldToggle = popover.querySelector<HTMLButtonElement>(".admin-dropdown-fold-toggle")!;
    act(() => foldToggle.click());
    expect(popover.textContent).toContain("未评测中间草稿7");
  });

  it("3. 发消息无改动不新建草稿；有未保存改动时先自动存草稿再跑；支持多轮续聊与新对话", async () => {
    const { api } = makeAgentApi();
    const runApi = makeRunApi("这是回复。");
    const startRun = vi.fn(
      async (_input: PlaygroundInput, _key: string): Promise<PlaygroundReceipt> => ({
        tenantId: "t_1",
        threadId: "thread_pg_1",
        runId: `run_${startRun.mock.calls.length}`,
      }),
    );

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          playgroundRunApi={runApi}
          playgroundStartRun={startRun}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    // 干净状态：显示「跑的是 第 8 版 草稿」
    expect(view.querySelector(".agent-chat-above")?.textContent).toContain("跑的是");
    expect(view.querySelector(".agent-chat-above")?.textContent).toContain("第 8 版");

    // 1) 无改动发第一句：不调用 saveAgentRevision，不带 threadId
    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    const sendBtn = () => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    enter(chatInput, "第一轮问题");
    act(() => sendBtn().click());
    await settle();

    expect(api.saveAgentRevision).not.toHaveBeenCalled();
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(startRun.mock.calls[0]?.[0]).toMatchObject({
      definitionId: "agent_gw",
      revisionId: "rev_8",
      message: "第一轮问题",
    });
    expect(startRun.mock.calls[0]?.[0].threadId).toBeUndefined();

    // 2) 编辑指令产生未保存改动：上方标签变为「发送时先存草稿，跑 第 9 版 草稿」
    const instrInput = view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Agent 指令"]',
    )!;
    enter(instrInput, "新版修改后的指令内容");
    await settle();

    expect(view.querySelector(".agent-save-state")?.textContent).toContain("未保存");
    expect(view.querySelector(".agent-chat-above")?.textContent).toContain("发送时先存草稿");
    expect(view.querySelector(".agent-chat-above")?.textContent).toContain("第 9 版");

    // 3) 接着发第二句：先自动存草稿，再用新版本 + 同一 threadId 续聊
    enter(chatInput, "第二轮追问");
    act(() => sendBtn().click());
    await settle();

    expect(api.saveAgentRevision).toHaveBeenCalledTimes(1);
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(startRun.mock.calls[1]?.[0]).toMatchObject({
      definitionId: "agent_gw",
      message: "第二轮追问",
      threadId: "thread_pg_1",
    });
    expect(view.textContent).toContain("发送时已自动保存");

    // 4) 点击「新对话」后清空对话且下一轮不再传 threadId
    act(() => button(view, "新对话").click());
    await settle();
    expect(view.textContent).not.toContain("第一轮问题");
    enter(chatInput, "全新对话问题");
    act(() => sendBtn().click());
    await settle();
    expect(startRun).toHaveBeenCalledTimes(3);
    expect(startRun.mock.calls[2]?.[0].threadId).toBeUndefined();
  });

  it("4. 自动存草稿遇到 409 冲突时提示别人先改过，且不发送试跑消息", async () => {
    const { api } = makeAgentApi();
    vi.mocked(api.saveAgentRevision).mockRejectedValueOnce(
      new AdminApiError("conflict", 409, false),
    );
    const startRun = vi.fn();

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          playgroundRunApi={makeRunApi()}
          playgroundStartRun={startRun}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    enter(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')!,
      "并发修改内容",
    );
    enter(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!, "测试冲突");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click());
    await settle();

    expect(api.saveAgentRevision).toHaveBeenCalledOnce();
    expect(startRun).not.toHaveBeenCalled();
    expect(view.textContent).toContain("别人先改过这个 Agent，消息未发送");
  });

  it("5. 查看线上版是同一布局只读态，点「编辑为新草稿」可切回编辑；未保存改动离开前先确认", async () => {
    const { api } = makeAgentApi();
    const onBack = vi.fn();

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          playgroundRunApi={makeRunApi()}
          onOpen={vi.fn()}
          onBack={onBack}
        />
      </AntApp>,
    );
    await settle();

    // 从顶栏版本菜单切换到第 7 版线上（只读）
    const verBtn = view.querySelector<HTMLButtonElement>(".agent-ebar-versions button.agent-ver")!;
    act(() => verBtn.click());
    const verMenu = document.querySelector<HTMLElement>(".agent-ver-menu")!;
    const liveOption = [...verMenu.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
      el.textContent?.includes("第 7 版"),
    )!;
    act(() => liveOption.click());
    await settle();

    expect(view.textContent).toContain("正在看线上版，只读");
    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.readOnly,
    ).toBe(true);

    // 点「编辑为新草稿」切回编辑态并产生未保存改动
    act(() => button(view, "编辑为新草稿").click());
    await settle();
    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.readOnly,
    ).toBe(false);

    // 点返回应弹出未保存确认框，取消留在页面，确认才离开
    act(() => view.querySelector<HTMLButtonElement>(".agent-ebar-back")!.click());
    await settle();
    expect(document.body.textContent).toContain("有未保存的改动");
    expect(onBack).not.toHaveBeenCalled();

    act(() => button(document.body, "继续编辑").click());
    await settle();
    expect(onBack).not.toHaveBeenCalled();

    act(() => view.querySelector<HTMLButtonElement>(".agent-ebar-back")!.click());
    await settle();
    act(() => button(document.body, "放弃并离开").click());
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("6. 只读角色隐藏右侧试跑面板且配置只读", async () => {
    const { api } = makeAgentApi({ canManage: false });
    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          playgroundRunApi={makeRunApi()}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    expect(view.querySelector(".agent-split-chat")).toBeNull();
    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.readOnly,
    ).toBe(true);
  });
});
