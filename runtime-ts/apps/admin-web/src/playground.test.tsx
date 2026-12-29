// @vitest-environment jsdom

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import { AdminControlApi } from "./control-api.js";
import { startPlaygroundRun } from "./playground-api.js";
import type { RunTimelineRecordDto } from "./run-explorer-api.js";
import { button, enter, field, render, select, settle } from "./testing/admin-component.js";

const endpoint = "/api/v1/playground/runs";
const list = "/v1/admin/control/agent-definitions";
const receipt = {
  tenantId: "tenant_personal_receipt",
  threadId: "thread_receipt",
  runId: "run_receipt",
};
const token = "hoox_session_test-placeholder";
const input = {
  definitionId: "agent_first",
  revisionId: "rev_first_draft",
  message: "测试草稿回答",
  mocks: {},
};
const externalToolOptions = [
  { toolVersionId: "http_v1", modelToolName: "http__lookup", source: "http" },
  { toolVersionId: "mcp_v2", modelToolName: "mcp__catalog__search", source: "mcp" },
];
const tools = {
  mode: "configured",
  builtinTools: [],
  externalTools: externalToolOptions.map(({ toolVersionId, source }) => ({
    kind: source,
    versionId: toolVersionId,
  })),
  clientTools: [{ name: "client_lookup" }],
  toolCallingMode: "native",
};

function response(data: unknown) {
  return Response.json({ data });
}

function mount({
  canManage = true,
  contentAccess = false,
  accept = () => Promise.resolve(response(receipt)),
  disabledAgents = [],
  withTools = false,
  records = [],
}: {
  canManage?: boolean;
  contentAccess?: boolean;
  accept?: () => Promise<Response>;
  disabledAgents?: string[];
  withTools?: boolean;
  records?: readonly RunTimelineRecordDto[];
} = {}) {
  const fetcher = vi.fn<typeof fetch>(async (path) => {
    if (path === "/v1/admin/control/access") return response({ allowed: true });
    if (path === "/v1/admin/control/agent-access")
      return response({ canRead: true, canWrite: true, canPublish: true });
    if (path === list)
      return response({
        canManage,
        builtinToolLimit: [],
        pinnedModelOptions: [],
        skillOptions: [],
        externalToolOptions,
        items: ["first", "second", ...disabledAgents].map((name) => ({
          definition: {
            id: `agent_${name}`,
            status: disabledAgents.includes(name) ? "disabled" : "published",
          },
          revision: { displayName: name },
        })),
      });
    for (const name of ["first", "second"]) {
      if (path === `${list}/agent_${name}/revisions`)
        return response({
          definition: { id: `agent_${name}`, status: "published" },
          items: ["draft", "published", "revoked"].map((status, i) => ({
            id: `rev_${name}_${status}`,
            revision: 3 - i,
            status,
            displayName: name,
          })),
        });
      if (path === `${list}/agent_${name}/revisions/rev_${name}_draft`)
        return response({
          id: `rev_${name}_draft`,
          revision: 3,
          content: {
            displayName: name,
            tools: withTools ? tools : { mode: "platform_default" },
            // Agent 页打开版本时还要读这些。
            model: { mode: "platform_default" },
            description: "",
            operatorInstructions: "",
            welcomeMessage: "",
            suggestedQuestions: [],
            skillVersions: [],
            includeTenantSkills: true,
            sandboxIdleAction: "pause",
            memory: { mode: "platform_default" },
          },
        });
    }
    if (path === endpoint) return accept();
    if (path === `/v1/admin/control/runs/${receipt.tenantId}/${receipt.runId}`)
      return response({
        run: {
          ...receipt,
          origin: "playground",
          status: "succeeded",
          modelCalls: 1,
          toolCalls: 2,
          failedToolCalls: 0,
          attempts: [],
          usage: { inputTokens: 15, cacheReadTokens: 2, outputTokens: 7 },
        },
        contentAccess,
        timeline: { records, stats: {} },
      });
    if (path === `/v1/admin/control/runs/${receipt.tenantId}/${receipt.runId}/artifacts`)
      return response({
        items: [{ id: "published_report", name: "季度报告.pdf", sizeBytes: 2048 }],
      });
    if (String(path).endsWith("/published_report/download"))
      return new Response(new Uint8Array(2048), {
        headers: { "content-type": "application/octet-stream" },
      });
    throw Error("意外请求");
  });
  vi.stubGlobal("fetch", fetcher);
  const apiClient = {
    getPublicationAccess: async () => ({ role: "admin", namespaces: [] }),
  } as unknown as SkillAdminApiContract;
  const page = render(
    <App apiClient={apiClient} controlApi={new AdminControlApi()} initialPath="/playground" />,
  );
  return { page, fetcher };
}

function pickRevisionOption(page: HTMLElement, optionText: string) {
  const trigger = page.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="版本"]');
  if (!trigger) throw new Error("未找到版本下拉框");
  act(() => trigger.click());
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
    el.textContent?.includes(optionText),
  );
  if (!option) throw new Error(`未找到版本选项：${optionText}`);
  act(() => option.click());
}

async function chooseDraft(page: HTMLElement) {
  await settle();
  select(field<HTMLSelectElement>(page, "Agent"), input.definitionId);
  await settle();
  pickRevisionOption(page, "第 3 版");
  await settle();
  enter(page.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!, input.message);
}

async function submit(page: HTMLElement) {
  const start = button(page, "发起运行");
  expect(start.closest("form")?.id).toBe("playground-run");
  await act(async () => start.click());
  await settle();
}

beforeEach(() =>
  localStorage.setItem(
    "hoox.admin-session.v1",
    JSON.stringify({ accessToken: token, expiresAt: "2099-01-01T00:00:00Z" }),
  ),
);
afterEach(() => localStorage.clear());

describe("后台 Playground", () => {
  it("在 Mock 配置旁提示 Sandbox 命令仍可联网并产生真实外部副作用", async () => {
    const { page } = mount({ withTools: true });
    await chooseDraft(page);
    const mocksField = field<HTMLTextAreaElement>(page, "模拟工具返回值（JSON）");
    expect(mocksField.closest("details")?.open).toBe(false);
    const helpId = mocksField.getAttribute("aria-describedby");
    expect(helpId).toBeTruthy();
    expect(document.getElementById(helpId ?? "")?.textContent).toContain(
      "沙箱命令和 Skill 脚本仍会真实联网执行。",
    );
  });

  it("「完整运行记录」进入该 Agent 的运行详情，返回写「返回对话」", async () => {
    const { page } = mount();
    await chooseDraft(page);
    await submit(page);
    const link = [...page.querySelectorAll<HTMLElement>(".trace-head a, .trace-head button")].find(
      (item) => item.textContent === "完整运行记录",
    );
    act(() => link?.click());
    await settle();
    expect(page.querySelector(".agent-ebar-back")?.getAttribute("aria-label")).toBe("返回对话");
  });

  it("提示缺少模拟值的工具，并打开设定、聚焦和填入对应键的示例", async () => {
    const { page, fetcher } = mount({ withTools: true });
    await chooseDraft(page);
    const notice = page.querySelector(".playground-mock-notice");
    expect(notice?.textContent).toContain("试跑不会实际调用以下工具");
    for (const name of ["http__lookup", "mcp__catalog__search", "client_lookup"]) {
      expect(notice?.textContent).toContain(name);
    }
    act(() => button(page, "设置模拟返回值").click());
    const mocksField = field<HTMLTextAreaElement>(page, "模拟工具返回值（JSON）");
    expect(mocksField.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(mocksField);
    act(() => button(page, "填入示例").click());
    const example = { http_v1: {}, mcp_v2: {}, client_lookup: {} };
    expect(JSON.parse(mocksField.value)).toEqual(example);
    expect(page.querySelector(".playground-mock-notice")).toBeNull();
    await submit(page);
    const req = fetcher.mock.calls.find(([path]) => path === endpoint)?.[1];
    expect(JSON.parse(String(req?.body))).toEqual({ ...input, mocks: example });
  });

  it("无需模拟工具的版本不显示提示或设置", async () => {
    const { page } = mount();
    await chooseDraft(page);
    expect(page.querySelector(".playground-mock-notice")).toBeNull();
    expect(page.querySelector(".playground-advanced")).toBeNull();
  });

  it("只提示未配置的工具，保留自填内容和空值", async () => {
    const { page } = mount({ withTools: true });
    await chooseDraft(page);
    const mocksField = field<HTMLTextAreaElement>(page, "模拟工具返回值（JSON）");
    const partial = '{"http_v1":null,"mcp_v2":false}';
    enter(mocksField, partial);
    act(() => button(page, "设置模拟返回值").click());
    const notice = page.querySelector(".playground-mock-notice");
    expect(notice?.textContent).toContain("client_lookup");
    expect(notice?.textContent).not.toContain("http__lookup");
    expect(notice?.textContent).not.toContain("mcp__catalog__search");
    expect(page.querySelector(".playground-mock-example")).toBeNull();
    expect(mocksField.value).toBe(partial);
    enter(mocksField, '{"http_v1":null,"mcp_v2":false,"client_lookup":0}');
    expect(page.querySelector(".playground-mock-notice")).toBeNull();
  });

  it("在试跑工具步骤显示缺少模拟值，保留其他失败详情", async () => {
    const step = {
      kind: "tool",
      status: "failed",
      startedAt: "2026-12-26T00:00:00Z",
      summary: "调用工具",
    };
    const records = [
      {
        ...step,
        id: "missing-mock",
        sequence: 1,
        endSequence: 2,
        event: "http__lookup",
        detail: { failure: { code: "PLAYGROUND_MOCK_NOT_CONFIGURED" } },
      },
      {
        ...step,
        id: "real-failure",
        sequence: 3,
        endSequence: 4,
        event: "read",
        detail: { failure: { code: "READ_NOT_FOUND", message: "指定文件或目录不存在" } },
      },
    ];
    const { page } = mount({ withTools: true, contentAccess: true, records });
    await chooseDraft(page);
    await submit(page);
    const [missing, real] = page.querySelectorAll('.run-trace [role="option"]');
    expect(missing?.textContent).toContain("未设置模拟返回值，试跑未实际调用此工具。");
    expect(real?.textContent).toContain("指定文件或目录不存在");
    expect(real?.textContent).not.toContain("未设置模拟返回值");
  });

  it("Agent 下拉不列已停用的 Agent", async () => {
    const { page } = mount({ disabledAgents: ["retired"] });
    await settle();
    const names = [...field<HTMLSelectElement>(page, "Agent").options].map(
      (option) => option.textContent,
    );
    expect(names).toEqual(["选择 Agent", "first", "second"]);
  });

  it("原 Playground 链接归入 Agent，只读角色不能选版本或发起运行", async () => {
    const { page, fetcher } = mount({ canManage: false });
    await settle();
    expect(page.querySelector(".ant-menu-item-selected")?.textContent).toBe("Agent");
    expect(page.textContent).toContain("只有 Agent 管理员");
    expect(page.querySelector("form")).toBeNull();
    expect(
      fetcher.mock.calls
        .map(([path]) => path)
        .filter(
          (path) => path !== "/v1/admin/control/access" && path !== "/v1/admin/control/user-app",
        ),
    ).toEqual([list]);
  });

  it("随本次受理提交 Mock JSON，不自报来源或 Tenant；用受理结果定位 D1 详情", async () => {
    const { page, fetcher } = mount({ withTools: true });
    await chooseDraft(page);
    const mocks = { client_lookup: { answer: "simulated" } };
    enter(field<HTMLTextAreaElement>(page, "模拟工具返回值（JSON）"), JSON.stringify(mocks));
    await submit(page);
    const req = fetcher.mock.calls.find(([path]) => path === endpoint)?.[1];
    expect(req).toMatchObject({ method: "POST", cache: "no-store", credentials: "same-origin" });
    expect(JSON.parse(String(req?.body))).toEqual({ ...input, mocks });
    expect(new Headers(req?.headers).get("Authorization")).toBe(`Bearer ${token}`);
    expect(new Headers(req?.headers).get("Idempotency-Key")).toBeTruthy();
    expect(new Headers(req?.headers).has("X-Tenant-Id")).toBe(false);
    expect(
      fetcher.mock.calls
        .map(([path]) => path)
        .filter(
          (path) => path !== "/v1/admin/control/access" && path !== "/v1/admin/control/user-app",
        ),
    ).toEqual([
      list,
      `${list}/agent_first/revisions`,
      `${list}/agent_first/revisions/${input.revisionId}`,
      endpoint,
      `/v1/admin/control/runs/${receipt.tenantId}/${receipt.runId}`,
    ]);
    expect(page.querySelector(".trace-head")?.textContent).toContain("24 Token");
    expect(button(page, "完整运行记录").closest(".trace-head")).not.toBeNull();
    expect(page.querySelector(".run-trace button")?.textContent ?? "").not.toContain("查看正文");
  });

  it("显示已受理运行的产物名称和大小", async () => {
    const { page } = mount({ contentAccess: true });
    await chooseDraft(page);
    await submit(page);
    expect(page.querySelector(".playground-artifacts")?.textContent).toContain("季度报告.pdf");
    expect(page.querySelector(".playground-artifacts")?.textContent).toContain("2 KB");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = vi.fn(() => "blob:test");
        static override revokeObjectURL = vi.fn();
      },
    );
    const downloaded = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      await act(async () => button(page, "下载").click());
      await settle();
      expect((downloaded.mock.instances[0] as HTMLAnchorElement)?.download).toBe("季度报告.pdf");
    } finally {
      downloaded.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("切换 Agent 时清空旧版本，空白消息和撤销版本不能发起运行", async () => {
    const { page, fetcher } = mount();
    await chooseDraft(page);
    select(field<HTMLSelectElement>(page, "Agent"), "agent_second");
    await settle();
    const trigger = page.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="版本"]')!;
    expect(trigger.textContent).toContain("选择版本");
    act(() => trigger.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const revokedOption = options.find((el) => el.textContent?.includes("第 1 版"));
    expect(revokedOption?.disabled).toBe(true);
    const publishedOption = options.find((el) => el.textContent?.includes("第 2 版"));
    expect(publishedOption).toBeTruthy();
    expect(button(page, "发起运行").disabled).toBe(true);
    act(() => publishedOption!.click());
    enter(page.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!, "   ");
    expect(button(page, "发起运行").disabled).toBe(true);
    expect(fetcher.mock.calls.some(([path]) => path === endpoint)).toBe(false);
  });

  it("受理结果未知时重用原幂等键，已成功后再次运行使用新键", async () => {
    const accept = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(Error("连接中断"))
      .mockImplementation(async () => response(receipt));
    const { page, fetcher } = mount({ accept });
    await chooseDraft(page);
    await submit(page);
    expect(page.textContent).toContain("未能确认运行是否已受理");
    expect(page.querySelector(".run-trace")).toBeNull();
    await submit(page);
    expect(page.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!.value).toBe(
      "",
    );
    enter(
      page.querySelector<HTMLTextAreaElement>('textarea[aria-label="用户消息"]')!,
      input.message,
    );
    await submit(page);
    const keys = fetcher.mock.calls
      .filter(([path]) => path === endpoint)
      .map(([, init]) => new Headers(init?.headers).get("idempotency-key"));
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
    expect(keys[1]).not.toBe(keys[2]);
  });

  it("主 API 拒绝后不读取轨迹，也不回退到普通 Run 入口", async () => {
    const { page, fetcher } = mount({ accept: async () => new Response(null, { status: 403 }) });
    await chooseDraft(page);
    await submit(page);
    expect(page.textContent).toContain("没有发起 Playground 运行的权限");
    expect(
      fetcher.mock.calls
        .map(([path]) => path)
        .filter(
          (path) => path !== "/v1/admin/control/access" && path !== "/v1/admin/control/user-app",
        ),
    ).toEqual([
      list,
      `${list}/agent_first/revisions`,
      `${list}/agent_first/revisions/${input.revisionId}`,
      endpoint,
    ]);
  });

  it("不使用缺失的会话，也不从不完整的受理结果推算 Tenant", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      response({ threadId: receipt.threadId, runId: receipt.runId }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(startPlaygroundRun(input, "test-key")).rejects.toMatchObject({ status: 502 });
    localStorage.clear();
    await expect(startPlaygroundRun(input, "test-key")).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
