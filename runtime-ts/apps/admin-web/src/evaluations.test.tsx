// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { EvaluationSuite } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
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
});
