// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import { AdminApiError } from "./api.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import { EvaluationSuitesPage } from "./evaluation-suites-page.js";
import { button, render, settle } from "./testing/admin-component.js";

const timestamp = "2026-11-29T18:00:00.000Z";

function agentsFixture(): EvaluationRedesignAgentApiContract {
  return {
    listAgentDefinitions: async () => ({
      canManage: true,
      defaultHarnessPrompt: "1. 仅使用本次 Session 声明的工具。",
      builtinToolLimit: [],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [
        {
          description: "",
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
          definition: {
            id: "agent_refund",
            status: "published",
            currentRevisionId: "rev_published",
            generation: 1,

            createdAt: timestamp,
            updatedAt: timestamp,
          },
          revision: {
            id: "rev_published",
            definitionId: "agent_refund",
            revision: 1,
            status: "published",
            digest: "a".repeat(64),
            createdAt: timestamp,
            createdBy: "admin",
            displayName: "退款助手",
          },
        },
      ],
    }),
    listAgentRevisions: async () => ({
      definition: {
        id: "agent_refund",
        status: "published",
        currentRevisionId: "rev_published",
        generation: 1,

        createdAt: timestamp,
        updatedAt: timestamp,
      },
      items: [],
    }),
  };
}

function suiteRedacted() {
  const {
    permissions: _p,
    contentAccess: _c,
    reviewer: _r,
    ...summary
  } = evaluationRedesignFixtures.suiteVisible.data;
  return {
    ...summary,
    contentAccess: false as const,
    permissions: { canWrite: false as const, canExport: false as const, canLaunch: false as const },
  };
}

function baseApi(
  overrides: Partial<EvaluationRedesignApiContract> = {},
): EvaluationRedesignApiContract {
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    createSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    getSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    updateSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    archiveSuite: vi.fn(async () => ({
      suiteId: "suite_refund",
      contentVersion: 8,
      status: "archived" as const,
    })),
    listCases: vi.fn(async () => evaluationRedesignFixtures.casesVisible.data),
    updateCases: vi.fn(async () => ({
      suiteId: "suite_refund",
      contentVersion: 8,
      changedCaseIds: [],
    })),
    importCaseFile: vi.fn(),
    exportCaseFile: vi.fn(),
    listReviewerModels: vi.fn(async () => ({ contentAccess: true as const, models: [] })),
    getImportSourceAccess: vi.fn(async () => ({ contentAccess: true })),
    searchImportSources: vi.fn(async () => ({
      items: [
        {
          tenantId: "tenant_a",
          threadId: "thread_secret",
          threadTitle: "机密会话",
          runId: "run_secret",
          origin: "normal" as const,
          status: "succeeded",
          agentDefinitionId: "agent_refund",
          agentRevisionId: "rev_published",
          userInputPreview: "仅管理员可见机密用户输入_9988",
          createdAt: timestamp,
          latestAttemptId: "attempt_1",
        },
      ],
    })),
    listImportTurns: vi.fn(async () => ({ items: [] })),
    previewImportSource: vi.fn(async () => ({
      auditId: "audit_1",
      tenantId: "tenant_a",
      threadId: "thread_secret",
      threadTitle: "机密会话",
      runId: "run_secret",
      origin: "normal" as const,
      status: "succeeded",
      createdAt: timestamp,
      inputText: "仅管理员可见机密用户输入_9988",
      attachments: [],
      suggestedAssertions: [],
    })),
    importSourceCase: vi.fn(),
    draftImportCases: vi.fn(),
    importSourceCases: vi.fn(),
    downloadAttachment: vi.fn(async () => new Blob(["secret"])),
    previewBatch: vi.fn(),
    launchBatches: vi.fn(),
    listBatches: vi.fn(async () => ({ items: [] })),
    getBatch: vi.fn(),
    cancelBatch: vi.fn(async () => ({
      batchId: "batch_current",
      cancellation: "requested" as const,
    })),
    getMatrix: vi.fn(async () => evaluationRedesignFixtures.matrix.data),
    getBatchCase: vi.fn(async () => evaluationRedesignFixtures.detailVisible.data),
    getCaseTrajectory: vi.fn(async () => ({
      contentAccess: true as const,
      attemptId: "attempt_fixture",
      evidenceStatus: "available" as const,
      events: [],
    })),
    publishRevision: vi.fn(),
    ...overrides,
  };
}

describe("评测改版前端安全行为（迁移 D5 与 #129 不变量）", () => {
  it("无正文权限时隐藏用例正文与附件、禁用写与导入入口、且无脱敏切换开关", async () => {
    const api = baseApi({
      getSuite: vi.fn(async () => suiteRedacted()),
      listReviewerModels: vi.fn(async () => ({ contentAccess: false as const, models: [] })),
      listCases: vi.fn(async () => evaluationRedesignFixtures.casesRedacted.data),
      getBatchCase: vi.fn(async () => evaluationRedesignFixtures.detailRedacted.data),
      getCaseTrajectory: vi.fn(async () => ({
        contentAccess: false as const,
        attemptId: "attempt_fixture",
        evidenceStatus: "redacted" as const,
        events: [],
      })),
    });

    const page = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={agentsFixture()}
          suiteId="suite_refund"
          defaultTab="cases"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();

    expect(page.textContent).toContain("只读脱敏视图");
    expect(page.textContent).toContain("[已脱敏导入用例]");
    expect(page.textContent).toContain("无正文访问权限，用户输入、附件与断言内容已隐藏");
    expect(page.querySelector('[aria-label^="用户输入"]')).toBeNull();
    expect(page.textContent).not.toContain("请退款，测试订单 123");
    expect(page.textContent).not.toContain("从真实对话导入");
    expect(page.textContent).not.toContain("导出 JSONL");
    expect(page.textContent).not.toContain("新增用例");
  });

  it("导入权限探测中或失败保持导入禁用，权限收回时立即关闭向导并隔离不同会话缓存", async () => {
    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveAccess!: (v: { contentAccess: boolean }) => void;
    const pendingApi = baseApi({
      getImportSourceAccess: vi.fn(
        () =>
          new Promise<{ contentAccess: boolean }>((resolve) => {
            resolveAccess = resolve;
          }),
      ),
    });

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          <QueryClientProvider client={sharedClient}>
            <MemoryRouter>
              <EvaluationSuiteDetailPage
                api={pendingApi}
                agents={agentsFixture()}
                suiteId="suite_refund"
                defaultTab="cases"
                onBack={vi.fn()}
                onOpenLaunch={vi.fn()}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await settle();
      expect(button(host, "从真实对话导入").disabled).toBe(true);
      expect(button(host, "从真实对话导入").parentElement?.tabIndex).toBe(0);

      resolveAccess({ contentAccess: false });
      await settle();
      expect(button(host, "从真实对话导入").disabled).toBe(true);

      // 切换为有正文权限的管理员并打开导入向导预览机密正文
      const secretText = "仅管理员可见机密用户输入_9988";
      const adminApi = baseApi();
      act(() =>
        root.render(
          <QueryClientProvider client={sharedClient}>
            <MemoryRouter>
              <EvaluationSuiteDetailPage
                api={adminApi}
                agents={agentsFixture()}
                suiteId="suite_refund"
                defaultTab="cases"
                contentAccess={true}
                onBack={vi.fn()}
                onOpenLaunch={vi.fn()}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await settle();
      act(() => button(host, "从真实对话导入").click());
      await settle();
      act(() => button(document.body, "直接预览").click());
      await settle();
      expect(document.body.textContent).toContain(secretText);
      const importName = document.body.querySelector<HTMLInputElement>(
        '[aria-label="导入用例名称"]',
      );
      expect(importName?.value).toBe("真实对话导入用例");
      expect(importName?.value).not.toContain("机密");
      expect(importName?.value).not.toContain("run_secret");

      // 切换为无正文权限操作者（同一 QueryClient + 新 api 实例）
      const redactedApi = baseApi({
        getSuite: vi.fn(async () => suiteRedacted()),
        listReviewerModels: vi.fn(async () => ({ contentAccess: false as const, models: [] })),
        listCases: vi.fn(async () => evaluationRedesignFixtures.casesRedacted.data),
      });
      act(() =>
        root.render(
          <QueryClientProvider client={sharedClient}>
            <MemoryRouter>
              <EvaluationSuiteDetailPage
                api={redactedApi}
                agents={agentsFixture()}
                suiteId="suite_refund"
                defaultTab="cases"
                contentAccess={false}
                onBack={vi.fn()}
                onOpenLaunch={vi.fn()}
              />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await settle();
      expect(document.body.textContent).not.toContain("导入预览");
      expect(document.body.textContent).not.toContain(secretText);
    } finally {
      resolveAccess({ contentAccess: false });
      act(() => root.unmount());
      host.remove();
      sharedClient.clear();
    }
  });

  it.each(["详情拒绝", "角色降权", "会话切换"])(
    "展示结果抽屉评审理由后，%s 立即隐藏正文并清除会话缓存",
    async (scenario) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let revoked = false;
      const api = baseApi({
        getBatchCase: vi.fn(async () => {
          if (revoked && scenario === "详情拒绝") {
            throw new AdminApiError("unauthorized", 401, false);
          }
          if (revoked && scenario === "角色降权") {
            return evaluationRedesignFixtures.detailRedacted.data;
          }
          return evaluationRedesignFixtures.detailVisible.data;
        }),
      });

      const page = render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <EvaluationSuiteDetailPage
              api={api}
              agents={agentsFixture()}
              suiteId="suite_refund"
              onBack={vi.fn()}
              onOpenLaunch={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await settle();

      const cellBtn = page.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
      if (!cellBtn) throw new Error("缺少矩阵单元格按钮");
      act(() => cellBtn.click());
      await settle();
      expect(document.body.textContent).toContain("单次调用匹配两个参数。");

      const detailQuery = client
        .getQueryCache()
        .findAll()
        .find((q) => q.queryKey[0] === "admin-eval-redesign" && q.queryKey[2] === "batch-case");
      if (!detailQuery) throw new Error("缺少结果详情缓存");
      const prefix = detailQuery.queryKey.slice(0, 2);

      revoked = true;
      if (scenario === "会话切换") {
        localStorage.setItem(
          "hoox.admin-session.v1",
          JSON.stringify({
            accessToken: "hoox_session_redesign_rotated",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        );
        act(() =>
          window.dispatchEvent(new StorageEvent("storage", { key: "hoox.admin-session.v1" })),
        );
      } else {
        await act(() => client.invalidateQueries({ queryKey: detailQuery.queryKey }));
      }
      await settle();

      expect(document.body.textContent).not.toContain("单次调用匹配两个参数。");
      for (const q of client.getQueryCache().findAll({ queryKey: prefix })) {
        expect(q.state.data).toBeUndefined();
      }
      if (scenario === "会话切换") {
        localStorage.removeItem("hoox.admin-session.v1");
      } else {
        expect(page.textContent).toContain("会话失效或权限已变化");
      }
    },
  );

  it.each([
    ["切换为低权限会话", undefined],
    ["同会话下载收到 401", 401],
    ["同会话下载收到 403", 403],
  ] as const)("%s 同步中止所有在途受保护附件下载并丢弃迟到响应", async (_label, status) => {
    const oldToken = "hoox_session_redesign_admin_token";
    const pending = Promise.withResolvers<Blob>();
    const late = Promise.withResolvers<Blob>();
    const downloadAttachment = vi
      .fn(
        (_suiteId: string, _caseId: string, _copyId: string, _signal?: AbortSignal) =>
          pending.promise,
      )
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(() => late.promise);
    const canRead = () => readAdminAccessToken() === oldToken;
    const api = baseApi({
      getSuite: vi.fn(async () =>
        canRead() ? evaluationRedesignFixtures.suiteVisible.data : suiteRedacted(),
      ),
      listReviewerModels: vi.fn(async () =>
        canRead()
          ? { contentAccess: true as const, models: [] }
          : { contentAccess: false as const, models: [] },
      ),
      listCases: vi.fn(async () =>
        canRead()
          ? evaluationRedesignFixtures.casesVisible.data
          : evaluationRedesignFixtures.casesRedacted.data,
      ),
      getImportSourceAccess: vi.fn(async () => ({ contentAccess: canRead() })),
      downloadAttachment,
    });

    const createObjectURL = vi.fn(() => "blob:redesign-placeholder");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = vi.fn();
      },
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    storeAdminSession({ accessToken: oldToken, expiresAt });

    try {
      const page = render(
        <MemoryRouter>
          <EvaluationSuiteDetailPage
            api={api}
            agents={agentsFixture()}
            suiteId="suite_refund"
            defaultTab="cases"
            onBack={vi.fn()}
            onOpenLaunch={vi.fn()}
          />
        </MemoryRouter>,
      );
      await settle();

      act(() => button(page, "下载受保护副本").click());
      const firstCall = downloadAttachment.mock.calls[0];
      expect(firstCall?.slice(0, 3)).toEqual(["suite_refund", "case_refund", "copy_fixture"]);
      expect(firstCall?.[3]?.aborted).toBe(false);

      if (status === undefined) {
        act(() =>
          storeAdminSession({
            accessToken: "hoox_session_redesign_operator_token",
            expiresAt,
          }),
        );
        await settle();
        expect(firstCall?.[3]?.aborted).toBe(true);
        pending.resolve(new Blob(["旧会话机密附件"]));
        await settle();
      } else {
        act(() => button(page, "下载受保护副本").click());
        const secondSignal = downloadAttachment.mock.calls[1]?.[3];
        expect(secondSignal?.aborted).toBe(false);
        await act(async () => {
          pending.reject(new AdminApiError("正文权限已撤销", status, false));
          late.resolve(new Blob(["迟到的受保护正文"]));
        });
        expect(readAdminAccessToken()).toBe(oldToken);
        expect(firstCall?.[3]?.aborted).toBe(true);
        expect(secondSignal?.aborted).toBe(true);
        expect(page.textContent).toContain("会话失效或权限已变化");
      }

      expect(createObjectURL).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    } finally {
      pending.resolve(new Blob());
      late.resolve(new Blob());
      act(() => storeAdminSession());
      click.mockRestore();
    }
  });

  it("后台重新鉴权期间已确认权限的界面保持挂载不闪烁，降权返回后立即隐藏", async () => {
    vi.useFakeTimers();
    const pendingSuite =
      Promise.withResolvers<typeof evaluationRedesignFixtures.suiteVisible.data>();
    const pendingModels = Promise.withResolvers<{ contentAccess: true; models: never[] }>();
    const pendingCases =
      Promise.withResolvers<typeof evaluationRedesignFixtures.casesVisible.data>();
    const pendingImportAccess = Promise.withResolvers<{ contentAccess: boolean }>();
    const pendingDetail = Promise.withResolvers<
      | typeof evaluationRedesignFixtures.detailVisible.data
      | typeof evaluationRedesignFixtures.detailRedacted.data
    >();

    try {
      const getSuite = vi
        .fn()
        .mockResolvedValueOnce(evaluationRedesignFixtures.suiteVisible.data)
        .mockReturnValueOnce(pendingSuite.promise)
        .mockResolvedValue(evaluationRedesignFixtures.suiteVisible.data);
      const listReviewerModels = vi
        .fn()
        .mockResolvedValueOnce({ contentAccess: true as const, models: [] })
        .mockReturnValueOnce(pendingModels.promise)
        .mockResolvedValue({ contentAccess: true as const, models: [] });
      const listCases = vi
        .fn()
        .mockResolvedValueOnce(evaluationRedesignFixtures.casesVisible.data)
        .mockReturnValueOnce(pendingCases.promise)
        .mockResolvedValue(evaluationRedesignFixtures.casesVisible.data);
      const getImportSourceAccess = vi
        .fn()
        .mockResolvedValueOnce({ contentAccess: true })
        .mockReturnValueOnce(pendingImportAccess.promise)
        .mockResolvedValue({ contentAccess: true });
      const getBatchCase = vi
        .fn()
        .mockResolvedValueOnce(evaluationRedesignFixtures.detailVisible.data)
        .mockReturnValueOnce(pendingDetail.promise)
        .mockResolvedValue(evaluationRedesignFixtures.detailVisible.data);

      const api = baseApi({
        getSuite,
        listReviewerModels,
        listCases,
        getImportSourceAccess,
        getBatchCase,
      });

      const flush = async (ms = 0) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };

      const page = render(
        <MemoryRouter>
          <EvaluationSuiteDetailPage
            api={api}
            agents={agentsFixture()}
            suiteId="suite_refund"
            defaultTab="cases"
            onBack={vi.fn()}
            onOpenLaunch={vi.fn()}
          />
        </MemoryRouter>,
      );
      await flush(10);

      const nameInputBefore = page.querySelector<HTMLTextAreaElement>(
        '[aria-label="用例名称 测试退款请求"]',
      );
      if (!nameInputBefore) throw new Error("未挂载用例输入框");
      expect(button(page, "从真实对话导入").disabled).toBe(false);

      // 推进 2000ms 触发全部 reauthorize 查询进入后台重拉且挂起
      await flush(2000);
      expect(getSuite).toHaveBeenCalledTimes(2);
      expect(listReviewerModels).toHaveBeenCalledTimes(2);
      expect(listCases).toHaveBeenCalledTimes(2);
      expect(getImportSourceAccess).toHaveBeenCalledTimes(2);

      // 后台重拉在途期间，DOM 节点保持同一实例，绝不闪烁卸载
      expect(page.querySelector<HTMLTextAreaElement>('[aria-label="用例名称 测试退款请求"]')).toBe(
        nameInputBefore,
      );
      expect(button(page, "从真实对话导入").disabled).toBe(false);
      expect(page.textContent).not.toContain("正在确认评测集权限");

      // 正常完成重拉后依然保持稳定
      pendingSuite.resolve(evaluationRedesignFixtures.suiteVisible.data);
      pendingModels.resolve({ contentAccess: true, models: [] });
      pendingCases.resolve(evaluationRedesignFixtures.casesVisible.data);
      pendingImportAccess.resolve({ contentAccess: true });
      await flush(10);
      expect(page.querySelector<HTMLTextAreaElement>('[aria-label="用例名称 测试退款请求"]')).toBe(
        nameInputBefore,
      );

      // 切到结果矩阵并打开详情抽屉，再验证抽屉后台降权立即隐藏
      const runsTab = [...page.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) =>
        item.textContent?.includes("结果矩阵"),
      );
      if (!runsTab) throw new Error("未找到结果矩阵标签");
      act(() => runsTab.click());
      await flush(10);

      const cellBtn = page.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
      if (!cellBtn) throw new Error("未找到矩阵单元格");
      act(() => cellBtn.click());
      await flush(10);
      expect(document.body.textContent).toContain("单次调用匹配两个参数。");

      await flush(2000);
      expect(getBatchCase).toHaveBeenCalledTimes(2);
      // 挂起期间抽屉正文保持挂载
      expect(document.body.textContent).toContain("单次调用匹配两个参数。");

      // 降权返回后立即隐藏并提示会话/权限变化
      pendingDetail.resolve(evaluationRedesignFixtures.detailRedacted.data);
      await flush(10);
      expect(document.body.textContent).not.toContain("单次调用匹配两个参数。");
      expect(page.textContent).toContain("会话失效或权限已变化");
    } finally {
      pendingSuite.resolve(evaluationRedesignFixtures.suiteVisible.data);
      pendingModels.resolve({ contentAccess: true, models: [] });
      pendingCases.resolve(evaluationRedesignFixtures.casesVisible.data);
      pendingImportAccess.resolve({ contentAccess: true });
      pendingDetail.resolve(evaluationRedesignFixtures.detailVisible.data);
      vi.useRealTimers();
    }
  });

  it("operator 对评测集列表和详情完全只读，不能新建或归档，但可查看矩阵并取消活跃批次且不读取正文", async () => {
    const cancelBatch = vi.fn(async () => ({
      batchId: "batch_running",
      cancellation: "requested" as const,
    }));
    const [baseColumn, currentColumn] = evaluationRedesignFixtures.matrix.data.columns;
    if (!baseColumn || !currentColumn) throw new Error("缺少矩阵夹具列");
    const runningColumn = {
      ...currentColumn,
      batchId: "batch_running",
      status: "running" as const,
      canCancel: true,
    };
    const suiteSummary = {
      suiteId: "suite_refund",
      name: "退款回归",
      description: "只读套件",
      contentVersion: 7,
      status: "active" as const,
      caseCount: 1,
      usedDefinitionIds: [],
      updatedAt: timestamp,
    };
    const api = baseApi({
      listSuites: vi.fn(async () => ({ canCreate: false, items: [suiteSummary] })),
      getSuite: vi.fn(async () => suiteRedacted()),
      listReviewerModels: vi.fn(async () => ({ contentAccess: false as const, models: [] })),
      listCases: vi.fn(async () => evaluationRedesignFixtures.casesRedacted.data),
      getMatrix: vi.fn(async () => ({
        ...evaluationRedesignFixtures.matrix.data,
        columns: [baseColumn, runningColumn],
      })),
      listBatches: vi.fn(async () => ({ items: [runningColumn] })),
      cancelBatch,
    });

    const listView = render(
      <MemoryRouter>
        <EvaluationSuitesPage
          api={api}
          agents={agentsFixture()}
          onOpenSuite={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    expect(listView.textContent).toContain("退款回归");
    const listButtons = [...listView.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(listButtons).not.toContain("新建评测集");
    expect(listButtons).not.toContain("归档");
    expect(listButtons).not.toContain("发起运行");

    const detailView = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={agentsFixture()}
          suiteId="suite_refund"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    expect(detailView.textContent).toContain("只读脱敏视图");
    expect(detailView.textContent).not.toContain("编辑评测集");
    expect(detailView.textContent).not.toContain("发起运行");

    act(() => button(detailView, "取消批次").click());
    await settle();
    expect(cancelBatch).toHaveBeenCalledExactlyOnceWith("suite_refund", "batch_running");
    expect(api.getBatchCase).not.toHaveBeenCalled();
    expect(api.getCaseTrajectory).not.toHaveBeenCalled();
  });

  it("同一会话降权后清除已完成详情与轨迹缓存，并忽略旧权限的迟到响应", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const lateTrajectory = Promise.withResolvers<{
      contentAccess: true;
      attemptId: string;
      evidenceStatus: "available";
      events: {
        sequence: number;
        occurredAt: string;
        lane: "tool";
        kind: string;
        content: { toolName: string; text: string };
      }[];
    }>();
    let downgraded = false;
    const getCaseTrajectory = vi
      .fn()
      .mockResolvedValueOnce({
        contentAccess: true as const,
        attemptId: "attempt_fixture",
        evidenceStatus: "available" as const,
        events: [
          {
            sequence: 1,
            occurredAt: timestamp,
            lane: "tool" as const,
            kind: "tool.completed",
            content: { toolName: "refund", text: "首屏机密轨迹正文" },
          },
        ],
      })
      .mockReturnValueOnce(lateTrajectory.promise);

    const api = baseApi({
      getSuite: vi.fn(async () =>
        downgraded ? suiteRedacted() : evaluationRedesignFixtures.suiteVisible.data,
      ),
      listReviewerModels: vi.fn(async () =>
        downgraded
          ? { contentAccess: false as const, models: [] }
          : { contentAccess: true as const, models: [] },
      ),
      getCaseTrajectory,
    });

    try {
      const page = render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <EvaluationSuiteDetailPage
              api={api}
              agents={agentsFixture()}
              suiteId="suite_refund"
              onBack={vi.fn()}
              onOpenLaunch={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await settle();

      const cellBtn = page.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
      if (!cellBtn) throw new Error("缺少矩阵单元格按钮");
      act(() => cellBtn.click());
      await settle();
      expect(document.body.textContent).toContain("单次调用匹配两个参数。");

      const trajQuery = client
        .getQueryCache()
        .findAll()
        .find((q) => q.queryKey[0] === "admin-eval-redesign" && q.queryKey[2] === "trajectory");
      if (!trajQuery) throw new Error("缺少轨迹缓存");
      const sessionPrefix = trajQuery.queryKey.slice(0, 2);

      // 触发在途轨迹重拉后发生同会话降权
      act(() => {
        void client.invalidateQueries({ queryKey: trajQuery.queryKey });
      });
      await settle();
      expect(getCaseTrajectory).toHaveBeenCalledTimes(2);

      downgraded = true;
      await act(() =>
        client.invalidateQueries({
          queryKey: [...sessionPrefix, "suite"],
        }),
      );
      await settle();

      // 迟到的旧权限轨迹响应到达后必须被忽略，绝不渲染或重新落入正文
      lateTrajectory.resolve({
        contentAccess: true,
        attemptId: "attempt_fixture",
        evidenceStatus: "available",
        events: [
          {
            sequence: 2,
            occurredAt: timestamp,
            lane: "tool",
            kind: "tool.completed",
            content: { toolName: "refund", text: "迟到的机密轨迹正文" },
          },
        ],
      });
      await settle();

      expect(document.body.textContent).not.toContain("单次调用匹配两个参数。");
      expect(document.body.textContent).not.toContain("迟到的机密轨迹正文");
      expect(page.textContent).toContain("会话失效或权限已变化");
      for (const q of client.getQueryCache().findAll({ queryKey: sessionPrefix })) {
        expect(q.state.data).toBeUndefined();
      }
    } finally {
      lateTrajectory.resolve({
        contentAccess: true,
        attemptId: "attempt_fixture",
        evidenceStatus: "available",
        events: [],
      });
      client.clear();
    }
  });
});
