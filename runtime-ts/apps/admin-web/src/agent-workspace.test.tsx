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
import { playgroundRunFixture } from "./testing/playground-run.js";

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
        timeline: playgroundRunFixture(replyText, ts).timeline,
      }),
    ),
    readRunContent: vi.fn(),
    readTrajectory: vi.fn(async () => playgroundRunFixture(replyText, ts).trajectory),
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
    expect(cards[0]?.textContent).toContain("公文写作与政策助手");
    expect(cards[0]?.textContent).toContain("用户端使用中");
    expect(cards[0]?.textContent).toContain("起草通知、函、请示和会议纪要。");
    // Agent 列表卡片不展示版本标签，也不放建议问题
    expect(cards[0]?.textContent).not.toContain("第 7 版");
    expect(cards[0]?.textContent).not.toContain("第 8 版");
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

  it("1b. 用户端配置未取得或降级时，Agent 列表不误标默认助手为「用户端使用中」", async () => {
    const revBase = makeRevision({ id: "rev_7", revision: 7, status: "published" });
    const revDefault = makeRevision({
      id: "rev_def_1",
      definitionId: "agent_default",
      revision: 1,
      status: "published",
      content: { ...revBase.content, displayName: "Hoox 默认助手", description: "默认内置助手" },
    });
    const { api } = makeAgentApi({
      listItems: [
        {
          definition: makeDefinition({
            id: "agent_default",
            status: "published",
            currentRevisionId: "rev_def_1",
          }),
          revision: toSummary(revDefault),
          description: "默认内置助手",
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
        },
        {
          definition: makeDefinition({
            id: "agent_gw",
            status: "published",
            currentRevisionId: "rev_7",
          }),
          revision: toSummary(revBase),
          description: "公文写作",
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
        },
      ] as unknown as AdminAgentDefinitionList["items"],
    });

    // 未传入 userAppSettings（加载中或失败）与 degraded=true 时，均不显示「用户端使用中」
    for (const settings of [
      undefined,
      {
        enabled: true,
        boundAgentDefinitionId: "agent_default",
        generation: 0,
        degraded: true as const,
      },
    ]) {
      const view = render(
        <AntApp>
          <AgentDefinitionsPage
            api={api}
            evaluationRedesignApi={makeEvalApi()}
            destination={{ kind: "list" }}
            userAppSettings={settings}
            onOpen={vi.fn()}
            onBack={vi.fn()}
          />
        </AntApp>,
      );
      await settle();
      expect(view.textContent).toContain("Hoox 默认助手");
      expect(view.textContent).not.toContain("用户端使用中");
    }

    // 真实绑定为非默认 Agent 时，只标真实绑定项且排在首位
    const verified = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "list" }}
          userAppSettings={{ enabled: true, boundAgentDefinitionId: "agent_gw", generation: 2 }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();
    const cards = verified.querySelectorAll(".agent-card");
    expect(cards[0]?.textContent).toContain("公文写作与政策助手");
    expect(cards[0]?.textContent).toContain("用户端使用中");
    expect(cards[1]?.textContent).toContain("Hoox 默认助手");
    expect(cards[1]?.textContent).not.toContain("用户端使用中");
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
    expect(startRun.mock.calls[0]?.[0].mocks).toEqual({});

    // 只显示思考、工具调用和回复；时间线里的状态流转、Agent 启停不进对话。
    const chat = view.querySelector(".agent-chat-msgs")!;
    expect(chat.textContent).toContain("先核对值班要求");
    expect(chat.textContent).toContain("这是回复。");
    expect(
      [...chat.querySelectorAll(".agent-step-badge.is-tool")].map((n) => n.textContent),
    ).toEqual(["http__policy_search"]);
    expect(chat.textContent).toContain("元旦值班 → 命中 3 条现行规范");
    expect(chat.textContent).not.toMatch(/attempt_state_changed|agent\.(started|settled)/u);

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

  it("6. 只读角色隐藏右侧试跑面板且配置只读，并从版本内容显示已固定的模型名", async () => {
    const pinnedRev7 = makeRevision({
      id: "rev_7",
      revision: 7,
      status: "published",
      content: {
        ...makeRevision().content,
        model: {
          mode: "pinned",
          providerKey: "openai",
          providerRevision: 2,
          modelId: "gpt-4.1",
        },
      },
    });
    const { api } = makeAgentApi({
      canManage: false,
      revisions: [toSummary(pinnedRev7, true)],
      revisionContents: { rev_7: pinnedRev7 },
    });
    vi.mocked(api.listAgentDefinitions).mockResolvedValueOnce({
      canManage: false,
      defaultHarnessPrompt: "平台默认规则",
      builtinToolLimit: [],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [
        {
          definition: makeDefinition({ currentRevisionId: "rev_7" }),
          revision: toSummary(pinnedRev7),
          description: pinnedRev7.content.description,
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
        },
      ] as unknown as AdminAgentDefinitionList["items"],
    });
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
    expect(
      view.querySelector<HTMLButtonElement>('button[aria-label="模型"]')?.textContent,
    ).toContain("gpt-4.1 · openai");
  });

  it("7. 冲突后点「刷新最新版本」先确认丢弃本地未保存改动；取消不覆盖他人修改，确认后载入他人最新内容", async () => {
    const rev8 = makeRevision({
      id: "rev_8",
      revision: 8,
      status: "draft",
      content: { ...makeRevision().content, operatorInstructions: "原始第 8 版指令" },
    });
    const rev9FromOther = makeRevision({
      id: "rev_9_other",
      revision: 9,
      status: "draft",
      versionNotes: "乙保存的新指令",
      content: { ...rev8.content, operatorInstructions: "乙保存的新指令内容" },
    });
    let currentDef = makeDefinition({ generation: 8 });
    let currentRevisions = [toSummary(rev8, false)];
    const revisionContents: Record<string, AgentRevisionDto> = {
      rev_8: rev8,
      rev_9_other: rev9FromOther,
    };

    const { api } = makeAgentApi({
      definition: currentDef,
      revisions: currentRevisions,
      revisionContents,
    });
    vi.mocked(api.listAgentRevisions).mockImplementation(async () => ({
      definition: currentDef,
      items: currentRevisions,
    }));
    vi.mocked(api.saveAgentRevision).mockImplementation(async (_id, input) => {
      if (input.expectedGeneration !== currentDef.generation) {
        throw new AdminApiError("conflict", 409, false);
      }
      return makeRevision({
        id: input.revisionId,
        revision: 10,
        status: "draft",
        content: input.content,
      });
    });

    const startRun = vi.fn(
      async (_input: PlaygroundInput, _key: string): Promise<PlaygroundReceipt> => ({
        tenantId: "t_1",
        threadId: "thread_conflict",
        runId: "run_after_refresh",
      }),
    );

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

    // 甲修改名称；与此同时乙已把后端推进到 generation=9 与 rev_9_other
    enter(view.querySelector<HTMLInputElement>('input[aria-label="显示名称"]')!, "甲改的名称");
    currentDef = makeDefinition({ generation: 9 });
    currentRevisions = [toSummary(rev9FromOther, false), toSummary(rev8, false)];

    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    const sendBtn = () => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    enter(chatInput, "测试冲突");
    act(() => sendBtn().click());
    await settle();

    // 首次发送收到 409，保留输入且未发送
    expect(api.saveAgentRevision).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.saveAgentRevision).mock.calls[0]?.[1].expectedGeneration).toBe(8);
    expect(startRun).not.toHaveBeenCalled();
    expect(view.textContent).toContain("别人先改过这个 Agent，消息未发送");

    // 点击「刷新最新版本」应先弹出确认；点击「继续编辑」取消后不丢本地改动，再次发送仍带旧 generation=8，绝不覆盖乙的修改
    act(() => button(view, "刷新最新版本").click());
    await settle();
    expect(document.body.textContent).toContain("放弃未保存的改动并刷新");
    act(() => button(document.body, "继续编辑").click());
    await settle();
    expect(view.querySelector<HTMLInputElement>('input[aria-label="显示名称"]')?.value).toBe(
      "甲改的名称",
    );
    act(() => sendBtn().click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.saveAgentRevision).mock.calls[1]?.[1].expectedGeneration).toBe(8);
    expect(startRun).not.toHaveBeenCalled();

    // 再次点击「刷新最新版本」并确认「放弃并刷新」：左栏换成乙的最新内容，随后发送直接跑第 9 版而不覆盖乙
    act(() => button(view, "刷新最新版本").click());
    await settle();
    act(() => button(document.body, "放弃并刷新").click());
    await settle();

    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.value,
    ).toBe("乙保存的新指令内容");
    enter(chatInput, "刷新后发送");
    act(() => sendBtn().click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledTimes(2);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(startRun.mock.calls[0]?.[0].revisionId).toBe("rev_9_other");
  });

  it("8. 新建 Agent 自动保存返回时只更新版本号和 generation，不覆盖请求期间继续修改的输入", async () => {
    const { api } = makeAgentApi();
    const pendingCreate =
      Promise.withResolvers<
        Awaited<ReturnType<AgentDefinitionApiContract["createAgentDefinition"]>>
      >();
    const pendingSave =
      Promise.withResolvers<Awaited<ReturnType<AgentDefinitionApiContract["saveAgentRevision"]>>>();
    vi.mocked(api.createAgentDefinition).mockImplementationOnce(() => pendingCreate.promise);
    vi.mocked(api.saveAgentRevision).mockImplementationOnce(() => pendingSave.promise);

    const startRun = vi.fn(
      async (): Promise<PlaygroundReceipt> => ({
        tenantId: "t_1",
        threadId: "thread_create",
        runId: `run_${startRun.mock.calls.length}`,
      }),
    );

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "create" }}
          playgroundRunApi={makeRunApi()}
          playgroundStartRun={startRun}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    const nameInput = view.querySelector<HTMLInputElement>('input[aria-label="显示名称"]')!;
    const descInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="简介"]')!;
    const instrInput = view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Agent 指令"]',
    )!;
    enter(nameInput, "初版名称");
    enter(descInput, "初版简介");
    enter(instrInput, "初版指令");

    // 首次发送触发 createAgentDefinition；在响应返回前继续修改名称
    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    enter(chatInput, "第一句");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click());
    await settle();
    expect(api.createAgentDefinition).toHaveBeenCalledTimes(1);

    enter(nameInput, "请求期间改的新名称");
    const createPayload = vi.mocked(api.createAgentDefinition).mock.calls[0]?.[0];
    if (!createPayload) throw new Error("缺少创建载荷");
    pendingCreate.resolve({
      definition: makeDefinition({ id: createPayload.id, status: "draft", generation: 1 }),
      revision: makeRevision({
        id: createPayload.revisionId,
        definitionId: createPayload.id,
        revision: 1,
        content: createPayload.content,
      }),
    });
    await settle();

    // 响应返回后，请求期间输入的新名称完好保留
    expect(nameInput.value).toBe("请求期间改的新名称");
    expect(startRun).toHaveBeenCalledTimes(1);

    // 再次发送触发 saveAgentRevision（带 generation=1），在途再次改名也不被响应覆盖
    enter(chatInput, "第二句");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.saveAgentRevision).mock.calls[0]?.[1].expectedGeneration).toBe(1);
    expect(vi.mocked(api.saveAgentRevision).mock.calls[0]?.[1].content.displayName).toBe(
      "请求期间改的新名称",
    );

    enter(nameInput, "第二次在途名称");
    const savePayload = vi.mocked(api.saveAgentRevision).mock.calls[0]?.[1];
    if (!savePayload) throw new Error("缺少保存载荷");
    pendingSave.resolve(
      makeRevision({
        id: savePayload.revisionId,
        definitionId: createPayload.id,
        revision: 2,
        content: savePayload.content,
      }),
    );
    await settle();
    expect(nameInput.value).toBe("第二次在途名称");
  });

  it("9. 切版本时若目标版本详情尚未载入完，左栏显示载入中且禁止发送试跑", async () => {
    const rev8 = makeRevision({
      id: "rev_8",
      revision: 8,
      status: "draft",
      content: { ...makeRevision().content, operatorInstructions: "第 8 版指令内容" },
    });
    const rev5 = makeRevision({
      id: "rev_5",
      revision: 5,
      status: "published",
      content: { ...rev8.content, operatorInstructions: "第 5 版指令内容" },
    });
    const pendingRev5 = Promise.withResolvers<AgentRevisionDto>();
    const { api } = makeAgentApi({
      revisions: [toSummary(rev8, false), toSummary(rev5, true)],
      revisionContents: { rev_8: rev8, rev_5: rev5 },
    });
    vi.mocked(api.readAgentRevision).mockImplementation(async (_id, revId) => {
      if (revId === "rev_5") return pendingRev5.promise;
      return rev8;
    });

    const startRun = vi.fn(
      async (_input: PlaygroundInput, _key: string): Promise<PlaygroundReceipt> => ({
        tenantId: "t_1",
        threadId: "thread_rev5",
        runId: "run_rev5",
      }),
    );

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
    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.value,
    ).toBe("第 8 版指令内容");

    // 切换到第 5 版：详情请求仍挂起时，左栏显示载入中（不展示第 8 版指令），且发送按钮禁用
    const verBtn = view.querySelector<HTMLButtonElement>(".agent-ebar-versions button.agent-ver")!;
    act(() => verBtn.click());
    const verMenu = document.querySelector<HTMLElement>(".agent-ver-menu")!;
    const rev5Option = [...verMenu.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
      el.textContent?.includes("第 5 版"),
    )!;
    act(() => rev5Option.click());
    await settle();

    expect(view.querySelector('textarea[aria-label="Agent 指令"]')).toBeNull();
    expect(view.querySelector(".agent-split-cfg .ant-spin")).not.toBeNull();
    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    const sendBtn = view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    enter(chatInput, "加载期间尝试发送");
    expect(sendBtn.disabled).toBe(true);
    act(() => sendBtn.click());
    await settle();
    expect(startRun).not.toHaveBeenCalled();

    // 第 5 版详情返回后，左栏渲染第 5 版指令且可正常发送第 5 版试跑
    pendingRev5.resolve(rev5);
    await settle();
    expect(
      view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent 指令"]')?.value,
    ).toBe("第 5 版指令内容");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    await settle();
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(startRun.mock.calls[0]?.[0].revisionId).toBe("rev_5");
  });

  it("10. 切到「评测」或「发布与交付」页签再切回「配置」，不清空已开始的试跑对话且续聊保留 threadId", async () => {
    const { api } = makeAgentApi();
    const startRun = vi.fn(
      async (_input: PlaygroundInput, _key: string): Promise<PlaygroundReceipt> => ({
        tenantId: "t_1",
        threadId: "thread_keep_1",
        runId: `run_${startRun.mock.calls.length}`,
      }),
    );

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          playgroundRunApi={makeRunApi("已回复第一轮")}
          playgroundStartRun={startRun}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    const sendBtn = () => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    enter(chatInput, "第一轮对话");
    act(() => sendBtn().click());
    await settle();
    expect(view.querySelector(".agent-chat-msgs")?.textContent).toContain("第一轮对话");

    // 切到「评测」再切到「发布与交付」，最后切回「配置」
    const tab = (label: string) =>
      [...view.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (el) => el.textContent?.trim() === label,
      )!;
    act(() => tab("评测").click());
    await settle();
    act(() => tab("发布与交付").click());
    await settle();
    act(() => tab("配置").click());
    await settle();

    expect(view.querySelector(".agent-chat-msgs")?.textContent).toContain("第一轮对话");
    expect(view.querySelector(".agent-chat-msgs")?.textContent).toContain("已回复第一轮");

    enter(chatInput, "切页签后继续追问");
    act(() => sendBtn().click());
    await settle();
    expect(startRun).toHaveBeenCalledTimes(2);
    expect(startRun.mock.calls[1]?.[0].threadId).toBe("thread_keep_1");
  });

  it("11. 试跑失败后仅修改模拟返回值时必须生成新的幂等键，同内容重试沿用原幂等键", async () => {
    const { api } = makeAgentApi();
    const startRun = vi
      .fn<(input: PlaygroundInput, key: string) => Promise<PlaygroundReceipt>>()
      .mockRejectedValueOnce(new Error("network lost 1"))
      .mockRejectedValueOnce(new Error("network lost 2"))
      .mockResolvedValueOnce({
        tenantId: "t_1",
        threadId: "thread_mock_key",
        runId: "run_mock_ok",
      });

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

    // 没填模拟时入口是平常样子，不催填。
    const entry = view.querySelector(".agent-chat-above .agent-runs-as.is-clickable")!;
    expect(entry.textContent).toBe("模拟返回值");
    expect(entry.classList.contains("is-warn")).toBe(false);

    // 打开模拟返回值抽屉并设置第一份 mock
    act(() =>
      [...view.querySelectorAll<HTMLButtonElement>(".agent-runs-as.is-clickable")][0]!.click(),
    );
    await settle();
    const mockTextarea =
      document.body.querySelector<HTMLTextAreaElement>(".agent-drawer textarea")!;
    enter(mockTextarea, '{"http__policy_search":{"hits":1}}');
    act(() => button(document.body, "完成").click());
    await settle();

    const chatInput = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!;
    const sendBtn = () => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!;
    enter(chatInput, "查政策");

    // 第 1 次失败
    act(() => sendBtn().click());
    await settle();
    // 原样重试第 2 次（也失败）：沿用同一幂等键
    act(() => sendBtn().click());
    await settle();
    expect(startRun).toHaveBeenCalledTimes(2);
    const key1 = startRun.mock.calls[0]?.[1];
    const key2 = startRun.mock.calls[1]?.[1];
    expect(key1).toBeTruthy();
    expect(key2).toBe(key1);

    // 修改模拟返回值后再发同一条消息：必须换新的幂等键
    act(() =>
      [...view.querySelectorAll<HTMLButtonElement>(".agent-runs-as.is-clickable")][0]!.click(),
    );
    await settle();
    enter(
      document.body.querySelector<HTMLTextAreaElement>(".agent-drawer textarea")!,
      '{"http__policy_search":{"hits":2}}',
    );
    act(() => button(document.body, "完成").click());
    await settle();

    act(() => sendBtn().click());
    await settle();
    expect(startRun).toHaveBeenCalledTimes(3);
    const key3 = startRun.mock.calls[2]?.[1];
    expect(key3).toBeTruthy();
    expect(key3).not.toBe(key1);
  });

  it("12. 同页保存草稿后立即从「⋯」导入 YAML，校验使用当前页面最新的 generation", async () => {
    let latestGeneration = 8;
    const { api, rev8 } = makeAgentApi();
    vi.mocked(api.listAgentRevisions).mockImplementation(async () => ({
      definition: makeDefinition({ generation: latestGeneration }),
      items: [toSummary(rev8, false)],
    }));
    vi.mocked(api.saveAgentRevision).mockImplementationOnce(async (_id, input) => {
      latestGeneration = 9;
      return makeRevision({
        id: input.revisionId,
        revision: 9,
        status: "draft",
        content: input.content,
      });
    });

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    // 同页修改并保存，使历史 definition.generation 推进到 9（列表缓存仍为 8）
    enter(view.querySelector<HTMLInputElement>('input[aria-label="显示名称"]')!, "保存后的名称");
    act(() => button(view, "保存").click());
    await settle();

    // 从「⋯」打开导入弹窗并校验
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="更多操作"]')!.click());
    await settle();
    act(() => button(document.body, "导入 YAML 为新草稿").click());
    await settle();
    enter(
      document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent YAML 配置"]')!,
      "schemaVersion: 1\n",
    );
    act(() => button(document.body, "校验配置").click());
    await settle();

    expect(api.validateAgentConfiguration).toHaveBeenCalledWith(
      "schemaVersion: 1\n",
      "agent_gw",
      9,
    );
  });

  it("13. 保存后版本读取失败时保留已存内容；重连读出他人的新草稿时，仍保留继续编辑的内容并按自己的 generation 报冲突", async () => {
    const { api, rev8 } = makeAgentApi();
    const mine = makeRevision({
      id: "rev_9_mine",
      revision: 9,
      content: { ...rev8.content, displayName: "甲保存的名称" },
    });
    const theirs = makeRevision({ id: "rev_10_other", revision: 10 });
    let definition = makeDefinition({ generation: 8 });
    let items = [toSummary(rev8, false)];
    let offline = false;
    vi.mocked(api.listAgentRevisions).mockImplementation(async () => {
      if (offline) throw new Error("network");
      return { definition, items };
    });
    vi.mocked(api.readAgentRevision).mockImplementation(
      async (_id, revisionId) =>
        [rev8, mine, theirs].find((item) => item.id === revisionId) ?? rev8,
    );
    vi.mocked(api.saveAgentRevision)
      .mockImplementationOnce(async () => {
        offline = true;
        return mine;
      })
      .mockRejectedValue(new AdminApiError("conflict", 409, false));
    const startRun = vi.fn(
      async (): Promise<PlaygroundReceipt> => ({ tenantId: "t_1", threadId: "th", runId: "r" }),
    );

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
    const name = () => view.querySelector<HTMLInputElement>('input[aria-label="显示名称"]');
    enter(name()!, "甲保存的名称");
    act(() => button(view, "保存").click());
    await settle();
    expect(name()?.value).toBe("甲保存的名称");

    enter(name()!, "甲继续改的名称");
    offline = false;
    definition = makeDefinition({ generation: 10 });
    items = [toSummary(theirs, false), toSummary(mine, false), toSummary(rev8, false)];
    act(() => button(view, "立即重连").click());
    await settle();
    expect(name()?.value).toBe("甲继续改的名称");

    enter(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!, "试一下");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="发送"]')!.click());
    await settle();
    expect(vi.mocked(api.saveAgentRevision).mock.calls[1]?.[1].expectedGeneration).toBe(9);
    expect(startRun).not.toHaveBeenCalled();
  });

  it("15. 配置页同批次外部工具聚合为「名称 · N 个工具」，长期记忆未开启使用中性灰标签", async () => {
    const rev = makeRevision({
      id: "rev_ext_batch",
      revision: 5,
      status: "draft",
      content: {
        ...makeRevision().content,
        tools: {
          mode: "configured",
          builtinTools: [],
          externalTools: [
            { kind: "mcp", versionId: "etv_1" },
            { kind: "mcp", versionId: "etv_2" },
            { kind: "mcp", versionId: "etv_3" },
            { kind: "mcp", versionId: "etv_revoked" },
          ],
          clientTools: [],
          toolCallingMode: "native",
        },
        memory: { mode: "platform_default" },
      },
    });
    const { api } = makeAgentApi({
      definition: makeDefinition({ status: "draft" }),
      revisions: [toSummary(rev, false)],
      revisionContents: { [rev.id]: rev },
    });
    vi.mocked(api.listAgentDefinitions).mockResolvedValue({
      canManage: true,
      defaultHarnessPrompt: "平台默认规则",
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [
        {
          toolVersionId: "etv_1",
          source: "mcp",
          modelToolName: "lookup_order",
          description: "查订单",
          batchName: "电商售后客服 Mock API",
        },
        {
          toolVersionId: "etv_2",
          source: "mcp",
          modelToolName: "query_logistics",
          description: "查物流",
          batchName: "电商售后客服 Mock API",
        },
        {
          toolVersionId: "etv_3",
          source: "mcp",
          modelToolName: "create_return_request",
          description: "创建退货单",
          batchName: "电商售后客服 Mock API",
        },
      ],
      skillOptions: [],
      items: [
        {
          definition: makeDefinition({ status: "draft" }),
          revision: toSummary(rev, false),
          description: rev.content.description,
          pendingDraftRevisionId: rev.id,
          pendingDraftRevision: rev.revision,
        },
      ] as unknown as AdminAgentDefinitionList["items"],
    });

    const view = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={makeEvalApi()}
          destination={{ kind: "detail", id: "agent_gw" }}
          loadPlatformDefaults={async () => ({
            modelSummary: "腾讯混元 / hy4-flash",
            memoryEnabled: false,
          })}
          playgroundRunApi={makeRunApi()}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    const rows = [...view.querySelectorAll<HTMLElement>(".agent-cap-row")];
    const extRow = rows.find((row) => row.textContent?.includes("外部工具"));
    const extTags = [...(extRow?.querySelectorAll(".agent-tag") ?? [])];
    expect(extTags.map((el) => el.textContent?.trim())).toEqual([
      "电商售后客服 Mock API · 3 个工具",
      "1 项不可用",
    ]);

    const memRow = rows.find((row) => row.textContent?.includes("长期记忆"));
    const inertTag = [...(memRow?.querySelectorAll(".agent-tag") ?? [])].find((el) =>
      el.textContent?.includes("平台未开启"),
    );
    expect(inertTag).toBeDefined();
    expect(inertTag?.classList.contains("is-warn")).toBe(false);

    // 不可用工具在摘要和抽屉里都不露版本编号，仍可逐项移除。
    expect(extRow?.textContent).not.toContain("etv_revoked");
    act(() => extRow?.querySelector<HTMLButtonElement>("button")?.click());
    await settle();
    const gone = [...document.querySelectorAll<HTMLElement>(".agent-drawer-opt")].find((el) =>
      el.textContent?.includes("已不可选版本"),
    );
    expect(gone?.textContent).not.toContain("etv_revoked");
    act(() => gone?.querySelector<HTMLInputElement>("input")?.click());
    await settle();
    expect(extRow?.textContent).not.toContain("项不可用");
  });
});
