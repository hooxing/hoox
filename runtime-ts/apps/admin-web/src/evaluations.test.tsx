// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { EvaluationSuite } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import { EvaluationsPage } from "./evaluations.js";
import { AdminApiError } from "./api.js";
import { button, enter, render, settle } from "./testing/admin-component.js";

describe("评测集页面", () => {
  it("按名称选择草稿 Agent，为该草稿建立带确定性断言的评测集", async () => {
    const saveEvaluationSuite = vi.fn(async (_suite: EvaluationSuite) => null);
    const listEvaluationSuites = vi.fn(async () => []);
    const agentApi = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
          {
            definition: { id: "agent_draft", status: "draft" },
            revision: { displayName: "订单助手" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const api = {
      listEvaluationSuites,
      listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
      checkEvaluationImportAccess: async () => ({ contentAccess: true }),
      saveEvaluationSuite,
      listEvaluationRuns: async () => [],
      startEvaluationRun: async () => ({ id: "run_1" }),
      readEvaluationRun: async () => ({ run: { id: "run_1" }, results: [] }),
      cancelEvaluationRun: async () => true,
      compareEvaluationRuns: async () => ({ cases: [] }),
    };
    const page = render(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={api as never} />
      </MemoryRouter>,
    );
    await settle();
    const combo = page.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!combo) throw new Error("缺少 Agent 选择器");
    enter(combo, "订单助手");
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === "订单助手（草稿）",
    );
    expect(option).toBeDefined();
    act(() => option?.click());
    await settle();
    expect(listEvaluationSuites).toHaveBeenCalledExactlyOnceWith("agent_draft");
    expect(page.textContent).toContain("订单助手（草稿）");
    act(() => button(page, "新建评测集").click());
    const name = page.querySelector<HTMLInputElement>('[aria-label="评测集名称"]');
    const input = page.querySelector<HTMLTextAreaElement>('[aria-label="用户输入"]');
    const assertion = page.querySelector<HTMLInputElement>('[aria-label="断言值"]');
    if (!name || !input || !assertion) throw new Error("评测表单字段缺失");
    enter(name, "验收集");
    enter(input, "查询订单");
    enter(assertion, "订单存在");
    act(() => button(page, "保存评测集").click());
    await settle();
    expect(saveEvaluationSuite.mock.calls[0]?.[0].definitionId).toBe("agent_draft");
    expect(saveEvaluationSuite.mock.calls[0]?.[0].cases[0]?.assertions[0]).toEqual({
      kind: "text_contains",
      value: "订单存在",
    });
    expect(page.textContent).not.toContain("从真实 Thread 导入尚未启用");
  });

  it("无正文权限时禁用从真实对话导入入口并隐藏导入正文与附件", async () => {
    const api = {
      listEvaluationReviewerModels: async () => ({ contentAccess: false, models: [] }),
      listEvaluationSuites: vi.fn(async () => [
        {
          id: "suite_hidden",
          definitionId: "agent_default",
          name: "脱敏集",
          description: "",
          contentAccess: false,
          cases: [
            {
              id: "case_imported",
              name: "来自真实对话",
              inputText: "",
              attachments: [],
              assertions: [{ kind: "text_contains", value: "完成" }],
            },
          ],
        },
      ]),
      checkEvaluationImportAccess: vi.fn(async () => ({ contentAccess: false })),
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: vi.fn(async () => []),
      startEvaluationRun: vi.fn(),
      readEvaluationRun: vi.fn(),
      cancelEvaluationRun: vi.fn(),
      compareEvaluationRuns: vi.fn(),
    };
    const agentApi = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const page = render(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={api as never} contentAccess={false} />
      </MemoryRouter>,
    );
    await settle();
    const combo = page.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!combo) throw new Error("缺少 Agent 选择器");
    enter(combo, "默认 Agent");
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === "默认 Agent",
    );
    act(() => option?.click());
    await settle();
    const importBtn = button(page, "从真实对话导入");
    expect(importBtn.hasAttribute("disabled")).toBe(true);
    expect(page.textContent).toContain("无正文访问权限");
    act(() => button(page, "脱敏集").click());
    await settle();
    expect(page.textContent).toContain("无正文访问权限，输入与附件内容已隐藏");
    expect(page.querySelector('[aria-label="用户输入"]')).toBeNull();
  });

  it("有正文权限的管理员可检索正式对话、选轮、预览并导入", async () => {
    const searchEvaluationImportRuns = vi.fn(async () => ({
      items: [
        {
          tenantId: "tenant_a",
          threadId: "thread_real",
          threadTitle: "订单咨询会话",
          runId: "run_1",
          origin: "normal" as const,
          status: "succeeded",
          agentDefinitionId: "agent_default",
          agentRevisionId: "rev_1",
          userInputPreview: "查询订单 1001",
          createdAt: "2026-11-27T00:00:00.000Z",
          latestAttemptId: "attempt_1",
        },
      ],
    }));
    const listEvaluationImportTurns = vi.fn(async () => ({
      items: [
        {
          tenantId: "tenant_a",
          threadId: "thread_real",
          threadTitle: "订单咨询会话",
          runId: "run_2",
          origin: "api" as const,
          status: "succeeded",
          agentDefinitionId: "agent_default",
          agentRevisionId: "rev_1",
          userInputPreview: "附上发票请核对",
          attachmentCount: 1,
          createdAt: "2026-11-27T00:01:00.000Z",
          latestAttemptId: "attempt_2",
        },
      ],
    }));
    const previewEvaluationImportRun = vi.fn(async (_def, input) => ({
      auditId: "audit_preview_1",
      tenantId: "tenant_a",
      threadId: "thread_real",
      threadTitle: "订单咨询会话",
      runId: "run_2",
      origin: "api" as const,
      status: "succeeded",
      createdAt: "2026-11-27T00:01:00.000Z",
      inputText: "附上发票请核对",
      attachments: [
        {
          resourceId: "res_1",
          versionId: "ver_1",
          name: "invoice.pdf",
          mediaType: "application/pdf",
          sizeBytes: 128,
        },
      ],
      ...(input.includeAssistantReply
        ? {
            assistantReply: "已核对发票金额 100 元",
            suggestedAssertions: [
              { kind: "text_contains" as const, value: "已核对发票金额 100 元" },
            ],
          }
        : { suggestedAssertions: [] }),
    }));
    const importedCase = {
      id: "case_imported_1",
      name: "发票核对用例",
      inputText: "附上发票请核对",
      attachments: [
        {
          kind: "protected_copy" as const,
          copyId: "eval_copy_1",
          name: "invoice.pdf",
          mediaType: "application/pdf",
          sizeBytes: 128,
        },
      ],
      assertions: [],
      source: {
        origin: "api" as const,
        tenantId: "tenant_a",
        threadId: "thread_real",
        runId: "run_2",
        importedAt: "2026-11-27T00:02:00.000Z",
        importedByUserId: "user_admin",
        importAuditId: "audit_import_1",
      },
    };
    const listEvaluationSuites = vi
      .fn<() => Promise<EvaluationSuite[]>>()
      .mockResolvedValueOnce([
        {
          id: "suite_1",
          definitionId: "agent_default",
          name: "回归评测集",
          description: "",
          contentAccess: true,
          cases: [],
        },
      ])
      .mockResolvedValue([
        {
          id: "suite_1",
          definitionId: "agent_default",
          name: "回归评测集",
          description: "",
          contentAccess: true,
          cases: [importedCase],
        },
      ]);
    const importEvaluationCaseFromRun = vi.fn(async () => ({
      suiteId: "suite_1",
      auditId: "audit_import_1",
      testCase: importedCase,
    }));
    const api = {
      listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
      listEvaluationSuites,
      checkEvaluationImportAccess: async () => ({ contentAccess: true }),
      searchEvaluationImportRuns,
      listEvaluationImportTurns,
      previewEvaluationImportRun,
      importEvaluationCaseFromRun,
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: vi.fn(async () => []),
      startEvaluationRun: vi.fn(),
      readEvaluationRun: vi.fn(),
      cancelEvaluationRun: vi.fn(),
      compareEvaluationRuns: vi.fn(),
    };
    const agentApi = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const page = render(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={api as never} />
      </MemoryRouter>,
    );
    await settle();
    const combo = page.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!combo) throw new Error("缺少 Agent 选择器");
    enter(combo, "默认 Agent");
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === "默认 Agent",
    );
    act(() => option?.click());
    await settle();
    act(() => button(page, "从真实对话导入").click());
    await settle();
    expect(searchEvaluationImportRuns).toHaveBeenCalledTimes(1);
    act(() => button(document.body, "选择 Thread").click());
    await settle();
    expect(listEvaluationImportTurns).toHaveBeenCalledWith(
      "agent_default",
      "tenant_a",
      "thread_real",
    );
    act(() => button(document.body, "预览本轮").click());
    await settle();
    expect(previewEvaluationImportRun).toHaveBeenCalledWith("agent_default", {
      tenantId: "tenant_a",
      runId: "run_2",
      includeAssistantReply: false,
    });
    expect(document.body.textContent).toContain("invoice.pdf");
    const nameInput = document.body.querySelector<HTMLInputElement>('[aria-label="导入用例名称"]');
    if (!nameInput) throw new Error("缺少导入用例名称输入框");
    // 默认导入名称绝不能从用户输入摘要、Thread 标题或 Run ID 派生，避免泄露到 operator 可见列。
    expect(nameInput.value).toBe("真实对话导入用例");
    expect(nameInput.value).not.toContain("附上发票");
    expect(nameInput.value).not.toContain("run_2");
    enter(nameInput, "发票核对用例");
    act(() => button(document.body, "确认导入").click());
    await settle();
    expect(importEvaluationCaseFromRun).toHaveBeenCalledWith(
      "agent_default",
      "suite_1",
      expect.objectContaining({
        tenantId: "tenant_a",
        runId: "run_2",
        caseName: "发票核对用例",
        includeAssistantReply: false,
      }),
    );
    expect(page.textContent).toContain("invoice.pdf（受保护副本 · 128 B）");
    expect(page.textContent).toContain("导入来源：api");
  });

  it("权限校验加载中或失败时保持导入禁用，权限失活时自动关闭导入向导并隔离脱敏用例", async () => {
    const agentApi = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };

    // 1. 探测失败或加载中均不得开启导入入口
    const sharedClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const mountIsolated = (element: React.ReactElement) => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      act(() =>
        root.render(<QueryClientProvider client={sharedClient}>{element}</QueryClientProvider>),
      );
      return {
        container,
        unmount: () => {
          act(() => root.unmount());
          container.remove();
        },
      };
    };

    let resolveAccess!: (v: { contentAccess: boolean }) => void;
    const pendingApi = {
      listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
      listEvaluationSuites: vi.fn(async () => []),
      checkEvaluationImportAccess: vi.fn(
        () =>
          new Promise<{ contentAccess: boolean }>((resolve) => {
            resolveAccess = resolve;
          }),
      ),
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: vi.fn(async () => []),
      startEvaluationRun: vi.fn(),
      readEvaluationRun: vi.fn(),
      cancelEvaluationRun: vi.fn(),
      compareEvaluationRuns: vi.fn(),
    };
    const loadingMount = mountIsolated(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={pendingApi as never} />
      </MemoryRouter>,
    );
    await settle();
    const selectAgentOption = (root: ParentNode, label = "默认 Agent") => {
      const box = root.querySelector<HTMLInputElement>('[role="combobox"]');
      if (!box) throw new Error("缺少 Agent 选择器");
      enter(box, label);
    };
    selectAgentOption(loadingMount.container);
    await settle();
    act(() =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === "默认 Agent")
        ?.click(),
    );
    await settle();
    expect(button(loadingMount.container, "从真实对话导入").hasAttribute("disabled")).toBe(true);
    expect(loadingMount.container.textContent).toContain("正在确认正文访问权限");

    resolveAccess({ contentAccess: false });
    await settle();
    expect(button(loadingMount.container, "从真实对话导入").hasAttribute("disabled")).toBe(true);
    expect(loadingMount.container.textContent).toContain("无正文访问权限");
    loadingMount.unmount();

    const errorApi = {
      ...pendingApi,
      checkEvaluationImportAccess: vi.fn(async () => {
        throw new Error("network error");
      }),
    };
    const errorMount = mountIsolated(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={errorApi as never} />
      </MemoryRouter>,
    );
    await settle();
    selectAgentOption(errorMount.container);
    await settle();
    act(() =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === "默认 Agent")
        ?.click(),
    );
    await settle();
    expect(button(errorMount.container, "从真实对话导入").hasAttribute("disabled")).toBe(true);
    expect(errorMount.container.textContent).toContain("正文访问权限校验失败");
    errorMount.unmount();

    // 2. 脱敏导入用例的用例名称与断言输入必须禁用，且不开放添加断言/删除用例
    const redactedApi = {
      listEvaluationReviewerModels: async () => ({ contentAccess: false, models: [] }),
      listEvaluationSuites: vi.fn(async () => [
        {
          id: "suite_redacted",
          definitionId: "agent_default",
          name: "脱敏集",
          description: "",
          contentAccess: false,
          cases: [
            {
              id: "case_imported_redacted",
              name: "[已脱敏导入用例]",
              inputText: "",
              attachments: [],
              assertions: [],
            },
          ],
        },
      ]),
      checkEvaluationImportAccess: vi.fn(async () => ({ contentAccess: false })),
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: vi.fn(async () => []),
      startEvaluationRun: vi.fn(),
      readEvaluationRun: vi.fn(),
      cancelEvaluationRun: vi.fn(),
      compareEvaluationRuns: vi.fn(),
    };
    const redactedMount = mountIsolated(
      <MemoryRouter>
        <EvaluationsPage
          agents={agentApi as never}
          api={redactedApi as never}
          contentAccess={false}
        />
      </MemoryRouter>,
    );
    await settle();
    selectAgentOption(redactedMount.container);
    await settle();
    act(() =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === "默认 Agent")
        ?.click(),
    );
    await settle();
    act(() => button(redactedMount.container, "脱敏集").click());
    await settle();
    const redactedCaseName =
      redactedMount.container.querySelector<HTMLInputElement>('[aria-label="用例名称"]');
    expect(redactedCaseName?.value).toBe("[已脱敏导入用例]");
    expect(redactedCaseName?.disabled).toBe(true);
    expect(redactedMount.container.textContent).not.toContain("添加断言");
    expect(redactedMount.container.textContent).not.toContain("删除用例");
    redactedMount.unmount();

    // 3. 向导打开后权限被收回时立即关闭向导并清除预览状态，同时按 API/会话隔离 Query 缓存
    sharedClient.clear();
    const secretText = "仅管理员可见机密用户输入_9988";
    const adminApiForDowngrade = {
      listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
      listEvaluationSuites: vi.fn(async () => [
        {
          id: "suite_admin_view",
          definitionId: "agent_default",
          name: "机密集",
          description: "",
          contentAccess: true,
          cases: [
            {
              id: "case_secret",
              name: "机密导入",
              inputText: secretText,
              attachments: [],
              assertions: [],
            },
          ],
        },
      ]),
      checkEvaluationImportAccess: vi.fn(async () => ({ contentAccess: true })),
      searchEvaluationImportRuns: vi.fn(async () => ({
        items: [
          {
            tenantId: "tenant_a",
            threadId: "thread_real",
            threadTitle: "机密会话",
            runId: "run_secret",
            origin: "normal" as const,
            status: "succeeded",
            agentDefinitionId: "agent_default",
            agentRevisionId: "rev_1",
            userInputPreview: secretText,
            createdAt: "2026-11-27T00:00:00.000Z",
            latestAttemptId: "attempt_1",
          },
        ],
      })),
      listEvaluationImportTurns: vi.fn(async () => ({ items: [] })),
      previewEvaluationImportRun: vi.fn(async () => ({
        auditId: "audit_1",
        tenantId: "tenant_a",
        threadId: "thread_real",
        threadTitle: "机密会话",
        runId: "run_secret",
        origin: "normal" as const,
        status: "succeeded",
        createdAt: "2026-11-27T00:00:00.000Z",
        inputText: secretText,
        attachments: [],
        suggestedAssertions: [],
      })),
      importEvaluationCaseFromRun: vi.fn(),
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: vi.fn(async () => []),
      startEvaluationRun: vi.fn(),
      readEvaluationRun: vi.fn(),
      cancelEvaluationRun: vi.fn(),
      compareEvaluationRuns: vi.fn(),
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        <QueryClientProvider client={sharedClient}>
          <MemoryRouter>
            <EvaluationsPage
              agents={agentApi as never}
              api={adminApiForDowngrade as never}
              contentAccess={true}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await settle();
    selectAgentOption(host);
    await settle();
    act(() =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((item) => item.textContent === "默认 Agent")
        ?.click(),
    );
    await settle();
    act(() => button(host, "机密集").click());
    await settle();
    expect(host.textContent).toContain(secretText);
    act(() => button(host, "从真实对话导入").click());
    await settle();
    act(() => button(document.body, "直接预览").click());
    await settle();
    expect(document.body.textContent).toContain("从真实对话导入评测用例");
    expect(document.body.textContent).toContain(secretText);

    // 权限重检失败时，已打开的正文编辑状态也必须清空。
    act(() =>
      root.render(
        <QueryClientProvider client={sharedClient}>
          <MemoryRouter>
            <EvaluationsPage
              agents={agentApi as never}
              api={
                {
                  ...adminApiForDowngrade,
                  checkEvaluationImportAccess: vi.fn(async () => {
                    throw new Error("permission probe unavailable");
                  }),
                } as never
              }
              contentAccess={true}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await settle();
    expect(host.textContent).not.toContain(secretText);

    // 切换为无正文权限操作者（同一 QueryClient + 新 api 实例）
    act(() =>
      root.render(
        <QueryClientProvider client={sharedClient}>
          <MemoryRouter>
            <EvaluationsPage
              agents={agentApi as never}
              api={redactedApi as never}
              contentAccess={false}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await settle();
    expect(document.body.textContent).not.toContain("导入预览");
    expect(document.body.textContent).not.toContain(secretText);
    expect(
      [...host.querySelectorAll("button")].some(
        (item) => item.textContent?.includes("从真实对话导入") && !item.disabled,
      ),
    ).toBe(false);
    act(() => root.unmount());
    sharedClient.clear();
  });
  it("同一会话降权后移除已完成详情和对比缓存，忽略旧权限的迟到响应", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const lateComparison = Promise.withResolvers<unknown>();
    const definitionId = "agent_default";
    const summary = (id: string, revisionId: string) => ({
      id,
      revisionId,
      suiteId: "suite_cache",
      status: "completed",
      totalCases: 1,
      passedCases: 1,
      failedCases: 0,
      unknownCases: 0,
      cancelledCases: 0,
      passRate: 1,
    });
    const left = { ...summary("run_left", "左版本"), status: "running" };
    const right = summary("run_right", "右版本");
    const detailSecret = "不得留在缓存的用例名称";
    const compareSecret = "不得留在缓存的对比名称";
    const comparison = (caseName: string) => ({
      leftPassRate: 1,
      rightPassRate: 0,
      cases: [
        {
          caseId: "compared_case",
          caseName,
          leftOutcome: "passed",
          rightOutcome: "failed",
          changed: true,
        },
      ],
    });
    const readEvaluationRun = vi.fn(async () => ({
      run: left,
      results: [{ caseId: "protected_case", caseName: detailSecret, outcome: "passed" }],
    }));
    const cancelEvaluationRun = vi.fn(async () => undefined);
    const api = {
      listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
      cancelEvaluationRun,
      listEvaluationSuites: vi.fn(async () => [
        {
          id: "suite_cache",
          definitionId,
          name: "缓存测试集",
          contentAccess: true,
          cases: [],
        },
      ]),
      checkEvaluationImportAccess: vi.fn(async () => ({ contentAccess: true })),
      readEvaluationRun,
      compareEvaluationRuns: vi.fn(),
      listEvaluationRuns: vi.fn(async () => [left, right]),
    };
    const agents = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: definitionId, status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <MemoryRouter>
              <EvaluationsPage agents={agents as never} api={api as never} />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await settle();
      const agent = host.querySelector<HTMLInputElement>('[aria-label="选择 Agent"]');
      if (!agent) throw new Error("缺少 Agent 选择器");
      enter(agent, "默认 Agent");
      await settle();
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (item) => item.textContent === "默认 Agent",
      );
      if (!option) throw new Error("缺少默认 Agent 选项");
      act(() => option.click());
      await settle();
      act(() => button(host, "缓存测试集").click());
      await settle();
      act(() => button(host, "左版本 · running · 1/1").click());
      await settle();
      const compareKey = client.getQueryCache().find({
        queryKey: ["admin-evaluation"],
        exact: false,
        predicate: (query) =>
          query.queryKey[0] === "admin-evaluation" &&
          query.queryKey[2] === "compare" &&
          query.queryKey[3] === definitionId,
      })?.queryKey;
      if (!compareKey) throw new Error("缺少对比查询缓存");
      act(() => client.setQueryData(compareKey, comparison(compareSecret)));
      await settle();
      expect(host.textContent).toContain(detailSecret);
      expect(host.textContent).toContain(compareSecret);
      const compareInFlight = vi.fn(() => lateComparison.promise);
      act(() => {
        void client
          .fetchQuery({ queryKey: compareKey, queryFn: compareInFlight })
          .catch(() => undefined);
      });
      await settle();
      expect(compareInFlight).toHaveBeenCalledOnce();
      act(() =>
        client.setQueriesData(
          {
            predicate: (query) =>
              query.queryKey[0] === "admin-evaluation" &&
              query.queryKey[2] === "import-access" &&
              query.queryKey[3] === definitionId,
          },
          { contentAccess: false },
        ),
      );
      await settle();
      expect(host.textContent).not.toContain(detailSecret);
      expect(host.textContent).not.toContain(compareSecret);
      const detailReads = readEvaluationRun.mock.calls.length;
      act(() => button(host, "取消评测").click());
      await settle();
      expect(cancelEvaluationRun).toHaveBeenCalledExactlyOnceWith(definitionId, left.id);
      expect(readEvaluationRun).toHaveBeenCalledTimes(detailReads);
      lateComparison.resolve(comparison("迟到的敏感结果"));
      await settle();
      expect(host.textContent).not.toContain("迟到的敏感结果");
      const bodyEntries = client.getQueriesData({
        predicate: (query) =>
          query.queryKey[0] === "admin-evaluation" &&
          ["run", "compare"].includes(String(query.queryKey[2])) &&
          query.queryKey[3] === definitionId,
      });
      expect(bodyEntries.every(([, data]) => data === undefined)).toBe(true);
    } finally {
      lateComparison.resolve(undefined);
      act(() => root.unmount());
      client.clear();
    }
  });

  it("operator 对现有评测集只读，不能新增评测集", async () => {
    const listEvaluationSuites = async () => [
      {
        id: "suite_readonly",
        definitionId: "agent_default",
        name: "只读集",
        description: "",
        contentAccess: false,
        cases: [
          { id: "case_readonly", name: "隐藏正文", inputText: "", attachments: [], assertions: [] },
        ],
      },
    ];
    const agentApi = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const api = {
      listEvaluationSuites,
      listEvaluationReviewerModels: async () => ({ contentAccess: false, models: [] }),
      saveEvaluationSuite: vi.fn(async () => null),
      listEvaluationRuns: async () => [],
      startEvaluationRun: async () => ({ id: "run_1" }),
      readEvaluationRun: async () => ({ run: { id: "run_1" }, results: [] }),
      cancelEvaluationRun: async () => true,
      compareEvaluationRuns: async () => ({ cases: [] }),
    };
    const page = render(
      <MemoryRouter>
        <EvaluationsPage agents={agentApi as never} api={api as never} />
      </MemoryRouter>,
    );
    await settle();
    const selector = page.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!selector) throw new Error("缺少 Agent 选择器");
    enter(selector, "默认 Agent");
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent === "默认 Agent",
    );
    if (!option) throw new Error("缺少默认 Agent 选项");
    act(() => option.click());
    await settle();
    act(() => button(page, "只读集").click());
    await settle();
    expect(page.querySelector('[aria-label="评审模型"]')).toBeNull();
    expect(button(page, "保存评测集").hasAttribute("disabled")).toBe(true);
    expect(
      [...page.querySelectorAll("button")].some((item) => item.textContent?.includes("新建评测集")),
    ).toBe(false);
    expect(api.saveEvaluationSuite).not.toHaveBeenCalled();
  });

  it.each(["详情拒绝", "角色降权", "会话切换"])(
    "展示完成评测的理由后，%s 清除所有正文缓存",
    async (scenario) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let revoked = false;
      const run = {
        id: "run_1",
        revisionId: "revision_1",
        status: "completed",
        passedCases: 1,
        totalCases: 1,
        passRate: 1,
      };
      const suite = {
        id: "suite_sensitive",
        definitionId: "agent_default",
        name: "含正文集",
        description: "敏感描述",
        reviewerRubric: "秘密评分标准",
        contentAccess: true,
        cases: [
          {
            id: "case_sensitive",
            name: "秘密用例",
            inputText: "秘密输入正文",
            attachments: [],
            assertions: [],
          },
        ],
      };
      const agentApi = {
        listAgentDefinitions: async () => ({
          items: [
            {
              definition: { id: "agent_default", status: "published" },
              revision: { displayName: "默认 Agent" },
            },
          ],
        }),
        listAgentRevisions: async () => ({ items: [] }),
      };
      const api = {
        listEvaluationSuites: async () => [suite],
        listEvaluationReviewerModels: async () => ({ contentAccess: true, models: [] }),
        checkEvaluationImportAccess: async () => ({ contentAccess: true }),
        saveEvaluationSuite: vi.fn(async () => null),
        listEvaluationRuns: async () => [run],
        startEvaluationRun: async () => ({ id: "run_1" }),
        readEvaluationRun: async () => {
          if (revoked && scenario === "详情拒绝") throw new AdminApiError("forbidden", 401, false);
          return {
            run,
            contentAccess: !revoked,
            results: [
              {
                caseId: "case1",
                caseName: "case1",
                outcome: "passed",
                ...(revoked ? {} : { reason: "管理员可读的评审理由" }),
              },
            ],
          };
        },
        cancelEvaluationRun: async () => true,
        compareEvaluationRuns: async () => ({ cases: [] }),
      };
      const page = render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <EvaluationsPage agents={agentApi as never} api={api as never} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await settle();
      const selector = page.querySelector<HTMLInputElement>('[role="combobox"]');
      if (!selector) throw new Error("缺少 Agent 选择器");
      enter(selector, "默认 Agent");
      await settle();
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (item) => item.textContent === "默认 Agent",
      );
      if (!option) throw new Error("缺少默认 Agent 选项");
      act(() => option.click());
      await settle();
      act(() => button(page, "含正文集").click());
      await settle();
      act(() => button(page, "revision_1 · completed · 1/1").click());
      await settle();
      expect(page.textContent).toContain("管理员可读的评审理由");
      const detail = client
        .getQueryCache()
        .findAll()
        .find((q) => q.queryKey[2] === "run" && q.queryKey.at(-1) === "run_1");
      if (!detail) throw new Error("缺少已授权的详情缓存");
      const prefix = detail.queryKey.slice(0, 2);
      client.setQueryData([...prefix, "suites", "other-agent"], [suite]);
      client.setQueryData([...prefix, "compare", "other-agent"], { reason: "另一个 Agent 的正文" });
      revoked = true;
      if (scenario === "会话切换") {
        localStorage.setItem(
          "hoox.auth-session.v2",
          JSON.stringify({
            accessToken: "hoox_session_placeholder_rotated",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }),
        );
        act(() =>
          window.dispatchEvent(new StorageEvent("storage", { key: "hoox.auth-session.v2" })),
        );
      } else await act(() => client.invalidateQueries({ queryKey: detail.queryKey }));
      await settle();
      expect(page.textContent).not.toContain("管理员可读的评审理由");
      expect(page.querySelector('[aria-label="评审标准"]')).toBeNull();
      for (const q of client.getQueryCache().findAll({ queryKey: prefix }))
        if (q.queryKey[2] !== "definitions") expect(q.state.data).toBeUndefined();
      if (scenario === "会话切换") localStorage.removeItem("hoox.auth-session.v2");
      else expect(page.textContent).toContain("会话失效或权限已变化");
    },
  );

  it.each([
    ["切换为低权限会话", undefined],
    ["同会话下载收到 401", 401],
    ["同会话下载收到 403", 403],
  ] as const)("%s 会中止在途附件请求，丢弃忽略中止的迟到响应", async (_scenario, status) => {
    const oldToken = "hoox_session_download_admin_placeholder";
    const pending = Promise.withResolvers<Blob>();
    const late = Promise.withResolvers<Blob>();
    const readEvaluationProtectedAttachment = vi
      .fn(
        (
          _definitionId: string,
          _suiteId: string,
          _caseId: string,
          _copyId: string,
          _signal: AbortSignal,
        ) => pending.promise,
      )
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(() => late.promise);
    const canRead = () => readAdminAccessToken() === oldToken;
    const api = {
      listEvaluationReviewerModels: async () => ({ contentAccess: canRead(), models: [] }),
      listEvaluationSuites: async () =>
        canRead()
          ? [
              {
                id: "suite_download",
                definitionId: "agent_default",
                contentAccess: true,
                name: "下载测试集",
                description: "",
                cases: [
                  {
                    id: "case_download",
                    name: "附件",
                    inputText: "正文",
                    assertions: [],
                    attachments: [
                      {
                        kind: "protected_copy",
                        copyId: "copy_test",
                        name: "secret.pdf",
                        mediaType: "application/pdf",
                        sizeBytes: 1,
                      },
                    ],
                  },
                ],
              },
            ]
          : [],
      checkEvaluationImportAccess: async () => ({ contentAccess: canRead() }),
      listEvaluationRuns: async () => [],
      readEvaluationProtectedAttachment,
    };
    const agents = {
      listAgentDefinitions: async () => ({
        items: [
          {
            definition: { id: "agent_default", status: "published" },
            revision: { displayName: "默认 Agent" },
          },
        ],
      }),
      listAgentRevisions: async () => ({ items: [] }),
    };
    const createObjectURL = vi.fn(() => "blob:test-placeholder");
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
          <EvaluationsPage agents={agents as never} api={api as never} />
        </MemoryRouter>,
      );
      const chooseAgent = async () => {
        await settle();
        const selector = page.querySelector<HTMLInputElement>('[aria-label="选择 Agent"]');
        if (!selector) throw new Error("缺少 Agent 选择器");
        enter(selector, "默认 Agent");
        await settle();
        const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
          (item) => item.textContent === "默认 Agent",
        );
        if (!option) throw new Error("缺少默认 Agent 选项");
        act(() => option.click());
        await settle();
      };
      await chooseAgent();
      act(() => button(page, "下载测试集").click());
      await settle();
      act(() => button(page, "下载受保护副本").click());
      const call = readEvaluationProtectedAttachment.mock.calls[0];
      expect(call?.slice(0, 4)).toEqual([
        "agent_default",
        "suite_download",
        "case_download",
        "copy_test",
      ]);
      expect(call?.[4].aborted).toBe(false);
      if (status === undefined) {
        act(() =>
          storeAdminSession({
            accessToken: "hoox_session_download_operator_placeholder",
            expiresAt,
          }),
        );
        await chooseAgent();
        expect(button(page, "从真实对话导入").disabled).toBe(true);
        expect(call?.[4].aborted).toBe(true);
        pending.resolve(new Blob(["旧会话正文"]));
        await settle();
      } else {
        act(() => button(page, "下载受保护副本").click());
        const secondSignal = readEvaluationProtectedAttachment.mock.calls[1]?.[4];
        expect(secondSignal?.aborted).toBe(false);
        // 两个响应在 React 提交前到达；第二个下载忽略中止信号。
        await act(async () => {
          pending.reject(new AdminApiError("正文权限已撤销", status, false));
          late.resolve(new Blob(["迟到的受保护正文"]));
        });
        expect(readAdminAccessToken()).toBe(oldToken);
        expect(createObjectURL).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
        expect(call?.[4].aborted).toBe(true);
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

  it.each([
    ["后台轮询重拉期间，评测集与用例、导入入口、结果详情和对比区域保持挂载不闪烁", "stable"],
    ["未选评测集，详情先返回降权，其他授权请求挂起时立即隐藏旧对比正文", "detail"],
    ["未选评测集，对比先返回降权，其他授权请求挂起时立即隐藏旧详情正文", "compare"],
  ])("%s", async (_name, mode) => {
    vi.useFakeTimers();
    const pendingModels = Promise.withResolvers<{ contentAccess: boolean; models: never[] }>();
    const pendingSuites = Promise.withResolvers<readonly EvaluationSuite[]>();
    const pendingImportAccess = Promise.withResolvers<{ contentAccess: boolean }>();
    const pendingDetail = Promise.withResolvers<unknown>();
    const pendingComparison = Promise.withResolvers<unknown>();
    try {
      const suite: EvaluationSuite = {
        id: "suite_stable",
        definitionId: "agent_default",
        name: "稳定集",
        description: "验证后台重拉不闪烁",
        contentAccess: true,
        cases: [
          {
            id: "case_1",
            name: "用例 1",
            inputText: "测试输入",
            attachments: [],
            assertions: [{ kind: "text_contains", value: "通过" }],
          },
        ],
      };
      const runLeft = {
        id: "run_left",
        revisionId: "revision_1",
        status: "completed",
        passedCases: 1,
        failedCases: 0,
        unknownCases: 0,
        cancelledCases: 0,
        totalCases: 1,
        passRate: 1,
      };
      const runRight = {
        id: "run_right",
        revisionId: "revision_2",
        status: "completed",
        passedCases: 0,
        failedCases: 1,
        unknownCases: 0,
        cancelledCases: 0,
        totalCases: 1,
        passRate: 0,
      };
      const detailPayload = {
        run: runLeft,
        contentAccess: true,
        results: [
          {
            caseId: "case_1",
            caseName: "用例 1",
            outcome: "passed",
            reason: "后台重拉期间应持续可见的评审理由",
          },
        ],
      };
      const comparisonPayload = {
        contentAccess: true,
        leftPassRate: 1,
        rightPassRate: 0,
        cases: [
          {
            caseId: "case_1",
            caseName: "用例 1",
            leftOutcome: "passed",
            rightOutcome: "failed",
            changed: true,
          },
        ],
      };
      const listEvaluationReviewerModels = vi
        .fn()
        .mockResolvedValueOnce({ contentAccess: true, models: [] })
        .mockReturnValueOnce(pendingModels.promise)
        .mockResolvedValue({ contentAccess: true, models: [] });
      const listEvaluationSuites = vi
        .fn()
        .mockResolvedValueOnce([suite])
        .mockReturnValueOnce(pendingSuites.promise)
        .mockResolvedValue([suite]);
      const checkEvaluationImportAccess = vi
        .fn()
        .mockResolvedValueOnce({ contentAccess: true })
        .mockReturnValueOnce(pendingImportAccess.promise)
        .mockResolvedValue({ contentAccess: true });
      const readEvaluationRun = vi
        .fn()
        .mockResolvedValueOnce(detailPayload)
        .mockReturnValueOnce(pendingDetail.promise)
        .mockResolvedValue(detailPayload);
      const compareEvaluationRuns = vi
        .fn()
        .mockResolvedValueOnce(comparisonPayload)
        .mockReturnValueOnce(pendingComparison.promise)
        .mockResolvedValue(comparisonPayload);
      const agentApi = {
        listAgentDefinitions: async () => ({
          items: [
            {
              definition: { id: "agent_default", status: "published" },
              revision: { displayName: "默认 Agent" },
            },
          ],
        }),
        listAgentRevisions: async () => ({ items: [] }),
      };
      const api = {
        listEvaluationSuites,
        listEvaluationReviewerModels,
        checkEvaluationImportAccess,
        saveEvaluationSuite: vi.fn(async () => null),
        listEvaluationRuns: async () => [runLeft, runRight],
        startEvaluationRun: async () => ({ id: "run_left" }),
        readEvaluationRun,
        cancelEvaluationRun: async () => true,
        compareEvaluationRuns,
      };
      const flush = async (ms = 0) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      const pickSelectOption = async (ariaLabel: string, optionText: string) => {
        const combobox = page.querySelector<HTMLElement>(`[aria-label="${ariaLabel}"]`);
        if (!combobox) throw new Error(`缺少下拉框：${ariaLabel}`);
        act(() => combobox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
        await flush(10);
        const options = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")];
        const target = options.findLast((item) => item.textContent === optionText);
        if (!target) throw new Error(`缺少下拉选项：${optionText}`);
        act(() => target.click());
        await flush(10);
      };

      const page = render(
        <MemoryRouter>
          <EvaluationsPage agents={agentApi as never} api={api as never} />
        </MemoryRouter>,
      );
      await flush(10);
      const selector = page.querySelector<HTMLInputElement>('[role="combobox"]');
      if (!selector) throw new Error("缺少 Agent 选择器");
      enter(selector, "默认 Agent");
      await flush(10);
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (item) => item.textContent === "默认 Agent",
      );
      if (!option) throw new Error("缺少默认 Agent 选项");
      act(() => option.click());
      await flush(10);
      if (mode === "stable") {
        act(() => button(page, "稳定集").click());
        await flush(10);
      }
      act(() => button(page, "revision_1 · completed · 1/1").click());
      await flush(10);
      await pickSelectOption("对比左侧运行", "revision_1 · completed · 1/1");
      await pickSelectOption("对比右侧运行", "revision_2 · completed · 0/1");

      const suiteNameBefore = page.querySelector<HTMLInputElement>('[aria-label="评测集名称"]');
      expect(Boolean(suiteNameBefore)).toBe(mode === "stable");
      expect(button(page, "从真实对话导入").hasAttribute("disabled")).toBe(false);
      if (mode === "stable") expect(page.textContent).toContain("评测集与用例");
      expect(page.textContent).toContain("通过率 100.0%");
      expect(page.textContent).toContain("后台重拉期间应持续可见的评审理由");
      expect(page.textContent).toContain("通过率：100.0% → 0.0%");
      expect(page.textContent).toContain("用例 1：passed → failed");

      // 推进 2000ms 触发全部 reauthorize 查询（含 importAccess）进入后台重拉，且第 2 次响应均保持挂起。
      await flush(2000);
      expect(listEvaluationReviewerModels).toHaveBeenCalledTimes(2);
      expect(listEvaluationSuites).toHaveBeenCalledTimes(2);
      expect(checkEvaluationImportAccess).toHaveBeenCalledTimes(2);
      expect(readEvaluationRun).toHaveBeenCalledTimes(2);
      expect(compareEvaluationRuns).toHaveBeenCalledTimes(2);

      // 重拉在途期间（isFetching = true），导入入口与三块区域都必须保持挂载，不得闪烁卸载。
      expect(button(page, "从真实对话导入").hasAttribute("disabled")).toBe(false);
      expect(page.textContent).not.toContain("正在确认正文访问权限");
      expect(page.querySelector<HTMLInputElement>('[aria-label="评测集名称"]')).toBe(
        suiteNameBefore,
      );
      if (mode === "stable") expect(page.textContent).toContain("评测集与用例");
      expect(page.textContent).toContain("通过率 100.0%");
      expect(page.textContent).toContain("后台重拉期间应持续可见的评审理由");
      expect(page.textContent).toContain("通过率：100.0% → 0.0%");
      expect(page.textContent).toContain("用例 1：passed → failed");

      if (mode !== "stable") {
        if (mode === "detail")
          pendingDetail.resolve({ ...detailPayload, contentAccess: false, results: [] });
        else pendingComparison.resolve({ ...comparisonPayload, contentAccess: false, cases: [] });
        await flush(10);
        expect(page.textContent).not.toContain("用例 1：passed → failed");
        expect(page.textContent).not.toContain("后台重拉期间应持续可见的评审理由");
        expect(page.textContent).toContain("会话失效或权限已变化");
        return;
      }
      pendingModels.resolve({ contentAccess: true, models: [] });
      pendingSuites.resolve([suite]);
      pendingImportAccess.resolve({ contentAccess: true });
      pendingDetail.resolve(detailPayload);
      pendingComparison.resolve(comparisonPayload);
      await flush(10);

      expect(button(page, "从真实对话导入").hasAttribute("disabled")).toBe(false);
      expect(page.querySelector<HTMLInputElement>('[aria-label="评测集名称"]')).toBe(
        suiteNameBefore,
      );
      expect(page.textContent).toContain("后台重拉期间应持续可见的评审理由");
      expect(page.textContent).toContain("用例 1：passed → failed");
    } finally {
      pendingModels.resolve({ contentAccess: true, models: [] });
      pendingSuites.resolve([]);
      pendingImportAccess.resolve({ contentAccess: true });
      pendingDetail.resolve(undefined);
      pendingComparison.resolve(undefined);
      vi.useRealTimers();
    }
  });
});
