// @vitest-environment jsdom

import type { AdminMcpDraftDto } from "@hoox/protocol";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import { button, enter, field, render, settle } from "./testing/admin-component.js";

const draft: AdminMcpDraftDto = {
  draftId: "draft_1",
  source: "mcp",
  serverName: "docs",
  displayName: "文档检索",
  endpoint: "https://mcp.example.invalid/tools",
  timeoutMs: 1000,
  maxResponseBytes: 4096,
  sideEffect: "read_only",
  idempotent: true,
  credentialConfigured: false,
  generation: 1,
  publishedBatchCount: 0,
  createdAt: "2026-11-20",
  updatedAt: "2026-11-20",
};
const base = "/v1/admin/control/external-tools";
const overview = (d = draft) => ({ drafts: [d], batches: [] });
const firstTool = {
  accepted: true,
  modelToolName: "mcp__docs__find",
  remoteToolName: "find",
  description: "搜索",
  inputSchemaDigest: "a".repeat(64),
};
const batch = {
  batchId: "batch_1",
  displayName: "文档检索 v1",
  draftGeneration: 1,
  tools: [{ ...firstTool, toolVersionId: "tool_v1" }],
  endpoint: draft.endpoint,
  revoked: false,
};
const ok = (data: unknown) => Response.json({ data });
async function mount(initial: Response, path = "/external-tools") {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(initial);
  vi.stubGlobal("fetch", fetcher);
  const root = render(
    <App
      apiClient={{} as SkillAdminApiContract}
      controlApi={{ getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract}
      initialPath={path}
    />,
  );
  await settle();
  const click = async (name: string) => {
    act(() => button(root, name).click());
    await settle();
  };
  const fill = (name: string, value: string) =>
    enter(field<HTMLInputElement | HTMLTextAreaElement>(root, name), value);
  return { root, click, fill, fetcher };
}
function request(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, suffix: string, method: string) {
  const init = fetcher.mock.calls.find(
    ([url, init]) => url === base + suffix && init?.method === method,
  )?.[1];
  if (!init) throw new Error(`缺少 ${method} ${suffix} 请求`);
  expect(new Headers(init.headers).has("idempotency-key")).toBe(true);
  return JSON.parse(String(init.body));
}

describe("后台外部工具", () => {
  it("新建和管理 MCP 草稿时保留二级页签", async () => {
    const { root, click } = await mount(ok(overview()));
    const tabs = () => root.querySelector('.admin-section-nav [aria-current="page"]')?.textContent;
    await click("新建 MCP 草稿");
    expect(tabs()).toBe("MCP");
    // 表单顶栏的上级链接返回列表。
    await click("MCP");
    await click("管理草稿");
    expect(tabs()).toBe("MCP");
    await click("编辑设置");
    expect(tabs()).toBe("MCP");
  });

  it.each(["/external-tools", "/external-tools/http-preview"])(
    "直接访问 %s 无管理权限时不渲染注册或预览表单",
    async (path) => {
      const { root, fetcher } = await mount(Response.json({ error: {} }, { status: 403 }), path);
      expect(root.querySelector(".ant-menu-item-selected")?.textContent).toContain("工具与 Skill");
      expect(root.querySelector('.admin-section-nav [aria-current="page"]')?.textContent).toBe(
        "MCP",
      );
      expect(root.textContent).toContain("当前账号没有访问控制面的权限");
      expect(root.querySelector("form")).toBeNull();
      expect(root.textContent).not.toContain("新建 MCP 草稿");
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("新建草稿后单独写入凭据；失败信息不回显输入，清除凭据后才能改端点", async () => {
    const { root, click, fill, fetcher } = await mount(ok({ drafts: [], batches: [] }));
    await click("新建 MCP 草稿");
    fill("显示名称", draft.displayName);
    fill("服务标识", draft.serverName);
    fill("HTTPS 端点", draft.endpoint);
    fetcher.mockResolvedValueOnce(ok(draft)).mockResolvedValueOnce(ok(overview()));
    await click("保存草稿");
    expect(request(fetcher, "/mcp-drafts", "POST")).toMatchObject({
      draftId: expect.any(String),
      expectedGeneration: 0,
      settings: { endpoint: draft.endpoint },
    });
    expect(root.textContent).not.toContain("未配置凭据");
    await click("写入凭据");
    const placeholder = "example-placeholder-only";
    fill("新凭据", placeholder);
    fetcher.mockResolvedValueOnce(
      Response.json({ error: { message: placeholder } }, { status: 400 }),
    );
    await click("保存凭据");
    expect(field<HTMLInputElement>(root, "新凭据").value).toBe("");
    expect(root.innerHTML.includes(placeholder)).toBe(false);
    fill("新凭据", placeholder);
    const configured = { ...draft, generation: 2, credentialConfigured: true };
    fetcher.mockResolvedValueOnce(ok(configured)).mockResolvedValueOnce(ok(overview(configured)));
    await click("保存凭据");
    expect(root.textContent).toContain("凭据已配置");
    expect(root.innerHTML.includes(placeholder)).toBe(false);
    await click("编辑设置");
    expect(field<HTMLInputElement>(root, "HTTPS 端点").readOnly).toBe(true);
    expect(root.textContent).toContain("先清除草稿凭据");
    await click(draft.displayName);
    fetcher.mockResolvedValueOnce(
      ok({ draftId: draft.draftId, generation: 2, publishable: true, tools: [firstTool] }),
    );
    await click("探测草稿");
    expect(button(root, "发布整批工具").disabled).toBe(false);
    await click("清除凭据");
    const cleared = { ...draft, generation: 3 };
    fetcher.mockResolvedValueOnce(ok(cleared)).mockResolvedValueOnce(ok(overview(cleared)));
    await click("确认清除");
    expect(button(root, "发布整批工具").disabled).toBe(true);
    expect(
      fetcher.mock.calls
        .filter(([url]) => url === `${base}/mcp-drafts/draft_1/credential`)
        .at(-1)?.[1]?.body,
    ).toBe(JSON.stringify({ expectedGeneration: 2, credential: null }));
    await click("编辑设置");
    expect(field<HTMLInputElement>(root, "HTTPS 端点").readOnly).toBe(false);
    fill("HTTPS 端点", "https://other.example.invalid/mcp");
    fetcher.mockResolvedValueOnce(ok(cleared)).mockResolvedValueOnce(ok(overview(cleared)));
    await click("保存草稿");
    expect(request(fetcher, "/mcp-drafts/draft_1", "PUT")).toMatchObject({
      expectedGeneration: 3,
      settings: { endpoint: "https://other.example.invalid/mcp" },
    });
  });
  it("探测列出通过与拒绝原因；全部通过后发布，撤销需要原因和确认", async () => {
    const { root, click, fill, fetcher } = await mount(ok(overview()));
    await click("管理草稿");
    expect(button(root, "发布整批工具").disabled).toBe(true);
    const report = {
      draftId: draft.draftId,
      generation: 1,
      publishable: false,
      tools: [
        firstTool,
        { accepted: false, remoteToolName: "unsupported", reasonMessage: "不支持的参数类型" },
      ],
    };
    fetcher.mockResolvedValueOnce(ok(report));
    await click("探测草稿");
    expect(root.textContent).toContain("不支持的参数类型");
    expect(root.textContent).toContain(firstTool.modelToolName);
    expect(button(root, "发布整批工具").disabled).toBe(true);
    fetcher.mockResolvedValueOnce(ok({ ...report, publishable: true, tools: [firstTool] }));
    await click("探测草稿");
    expect(button(root, "发布整批工具").disabled).toBe(false);
    const data = { drafts: [draft], batches: [batch] };
    fetcher.mockResolvedValueOnce(ok(batch)).mockResolvedValueOnce(ok(data));
    await click("发布整批工具");
    expect(request(fetcher, "/mcp-drafts/draft_1/publish", "POST")).toEqual({
      expectedGeneration: 1,
    });
    act(() => root.querySelector("summary")?.click());
    expect(root.textContent).toContain("tool_v1");
    await click("撤销批次");
    expect(root.textContent).toContain("撤销后不可再选用，已引用的 Agent 需移除后才能保存或发布");
    fill("撤销原因", "已下线");
    const revoked = { ...batch, revoked: true, revocationReason: "已下线" };
    fetcher
      .mockResolvedValueOnce(ok(revoked))
      .mockResolvedValueOnce(ok({ ...data, batches: [revoked] }));
    await click("确认撤销");
    expect(request(fetcher, "/batches/batch_1/revoke", "POST")).toEqual({ reason: "已下线" });
    expect(root.textContent).toContain("已撤销");
    expect(root.textContent).not.toContain("撤销批次");
  });
  it.each([overview(), { drafts: [], batches: [] }])(
    "外部工具页只提供一个 MCP 新建入口",
    async (tools) => {
      const { root } = await mount(ok(tools));
      const page = root.querySelector(".external-page");
      expect(page?.textContent).not.toContain("HTTP 工具预览");
      expect(page?.querySelector('a[href$="/external-tools/http-preview"]')).toBeNull();
      expect(
        [...(page?.querySelectorAll("button") ?? [])].filter(
          (item) => item.textContent === "新建 MCP 草稿",
        ),
      ).toHaveLength(1);
      if (tools.drafts.length === 0) expect(page?.querySelectorAll(".ant-card")).toHaveLength(1);
    },
  );
  it("HTTP 预览旧链接显示兼容说明且不请求预览", async () => {
    const old = await mount(ok(overview()), "/external-tools/http-preview");
    expect(old.root.textContent).toContain("HTTP 工具预览已不再提供页面入口，预览接口仍然保留");
    expect(old.root.textContent).not.toContain("生成预览");
    expect(old.fetcher).toHaveBeenCalledTimes(1);
    old.fetcher.mockResolvedValueOnce(ok(overview()));
    await old.click("管理外部工具");
    expect(old.root.textContent).toContain("新建 MCP 草稿");
    expect(old.root.textContent).not.toContain("HTTP 工具预览");
  });
});
