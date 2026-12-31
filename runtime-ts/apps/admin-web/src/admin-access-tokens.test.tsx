// @vitest-environment jsdom

import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AdminAccessTokensPage } from "./admin-access-tokens.js";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type {
  AdminAccessTokenApiContract,
  AdminAccessTokenDto,
  AdminControlApiContract,
} from "./control-api.js";
import { button, enter, field, render, settle } from "./testing/admin-component.js";

const accessToken: AdminAccessTokenDto = {
  id: "f670e4a5-9a43-4240-9e93-d39bba5bc9f1",
  name: "CI 配置同步",
  scopes: ["agent-config:read", "agent-config:write"],
  createdBy: "admin_user",
  createdAt: "2026-11-21T00:00:00.000Z",
  lastUsedAt: "2026-12-22T12:00:00.000Z",
  autoRenew: true,
  expiresAt: "2027-02-19T00:00:00.000Z",
  revokedAt: null,
};

describe("后台凭据", () => {
  it("识别后台凭据页顶栏，并给评测集菜单项提供可访问名称", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data: { items: [], nextCursor: null } })),
    );
    const root = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        initialPath="/access-tokens"
      />,
    );
    await settle();
    expect(root.querySelector(".platform-page-context strong")?.textContent).toBe("后台凭据");
    expect(root.querySelector("h1")?.textContent).toBe("后台凭据");
    expect(root.querySelector('[role="menuitem"][aria-label="评测集"]')).not.toBeNull();
  });

  it("创建时仅展示一次明文，并允许撤销", async () => {
    const token = "hoox_at_placeholder-token-value";
    let revoked = false;
    const api: AdminAccessTokenApiContract = {
      listAccessTokens: vi.fn(async () => ({
        items: revoked ? [{ ...accessToken, revokedAt: "2026-11-22T00:00:00Z" }] : [accessToken],
        nextCursor: null,
      })),
      inspectCliLogin: vi.fn(),
      approveCliLogin: vi.fn(),
      createAccessToken: vi.fn(async () => ({ token, accessToken })),
      revokeAccessToken: vi.fn(async () => {
        revoked = true;
        return { revoked: true };
      }),
    };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const root = render(
      <MemoryRouter>
        <AdminAccessTokensPage api={api} />
      </MemoryRouter>,
    );
    await settle();
    expect(root.textContent).toContain("连续 30 天未用自动过期，使用即续期");
    const headers = [...root.querySelectorAll("thead th")].map((th) => th.textContent?.trim());
    expect(headers).toEqual(["名称", "权限范围", "最近使用", "有效期至", "操作"]);
    expect(root.textContent).not.toContain(accessToken.id);
    expect(root.textContent).not.toContain(accessToken.createdBy);
    enter(field<HTMLInputElement>(root, "名称"), "CI 配置同步");
    await act(async () => {
      root
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    });
    expect(api.createAccessToken).toHaveBeenCalledWith({
      name: "CI 配置同步",
      scopes: ["agent-config:read"],
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(token);
    await act(async () => {
      button(document, "我已保存，关闭").click();
    });
    expect(document.body.textContent).not.toContain(token);
    await act(async () => {
      button(root, "撤销").click();
      await settle();
    });
    expect(api.revokeAccessToken).toHaveBeenCalledWith(accessToken.id);
    expect(root.textContent).toContain("撤销时间：");
  });

  it.each([
    ["expired", { expiresAt: "2026-11-30T12:00:00.000Z" }, "已过期"],
    [
      "revoked",
      { expiresAt: "2026-11-30T12:00:00.000Z", revokedAt: "2026-11-22T12:00:00.000Z" },
      "撤销时间：2026/11/22",
    ],
  ] as const)("%s 凭据的有效期列仍显示有效期", async (status, patch, note) => {
    const api = {
      listAccessTokens: vi.fn(async () => ({
        items: [
          {
            ...accessToken,
            ...patch,
            delegatedScopes: ["skill:publish", "user-app:write"] as const,
          },
        ],
        nextCursor: null,
      })),
    } as unknown as AdminAccessTokenApiContract;
    const root = render(
      <MemoryRouter initialEntries={[`/access-tokens?status=${status}`]}>
        <AdminAccessTokensPage api={api} />
      </MemoryRouter>,
    );
    await settle();
    const cell = root.querySelector("tbody tr.ant-table-row td:nth-child(4)");
    expect(cell?.textContent).toContain("2026/11/30");
    expect(cell?.textContent).toContain(note);
    // 折叠的权限能用键盘聚焦查看。
    const more = root.querySelector<HTMLElement>('tbody [tabindex="0"]');
    expect(more?.textContent).toBe("+1 项");
    await act(async () => {
      more?.focus();
      await settle();
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("修改用户端设置");
  });

  it("明确确认后才授权 CLI，并提示真实对话内容及到期时间", async () => {
    const api: AdminAccessTokenApiContract = {
      listAccessTokens: vi.fn(async () => ({ items: [], nextCursor: null })),
      createAccessToken: vi.fn(),
      revokeAccessToken: vi.fn(),
      inspectCliLogin: vi.fn(async () => ({
        name: "开发者电脑",
        expiresAt: "2027-01-01T00:00:00Z",
        workspaceId: "tenant_personal",
        delegatedScopes: [
          "external-tools:write",
          "skill:publish",
          "validation-artifacts:read",
        ] as const,
      })),
      approveCliLogin: vi.fn(async () => ({ authorized: true as const })),
    };
    render(
      <MemoryRouter initialEntries={["/access-tokens?cli-code=ABCDEFGH"]}>
        <AdminAccessTokensPage api={api} />
      </MemoryRouter>,
    );
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error("缺少命令行授权对话框");
    expect(dialog.textContent).toContain("ABCDEFGH");
    expect(dialog.textContent).toContain("终端用户的真实对话");
    expect(dialog.textContent).toContain("连续 30 天未用自动过期");
    expect(api.approveCliLogin).not.toHaveBeenCalled();
    const skill = field<HTMLInputElement>(dialog, "发布平台 Skill");
    const tool = field<HTMLInputElement>(dialog, "注册、探测并发布平台 MCP 工具");
    const validationFiles = field<HTMLInputElement>(
      dialog,
      "下载本人个人空间里试跑和评测交付的文件（不含真实用户对话里的文件）",
    );
    expect(skill.checked).toBe(false);
    expect(tool.checked).toBe(false);
    expect(validationFiles.checked).toBe(false);
    await act(async () => skill.click());
    await act(async () => validationFiles.click());
    await act(async () => {
      button(dialog, "授权 hoox 命令行").click();
      await settle();
    });
    expect(api.approveCliLogin).toHaveBeenCalledWith("ABCDEFGH", true, "tenant_personal", [
      "skill:publish",
      "validation-artifacts:read",
    ]);
    expect(dialog.textContent).toContain("授权完成");
  });

  it("显示 CLI 参考，并在同一标签中显示作用域勾选框及其文字", async () => {
    const api: AdminAccessTokenApiContract = {
      listAccessTokens: vi.fn(async () => ({ items: [], nextCursor: null })),
      inspectCliLogin: vi.fn(),
      approveCliLogin: vi.fn(),
      createAccessToken: vi.fn(),
      revokeAccessToken: vi.fn(),
    };
    const root = render(
      <MemoryRouter>
        <AdminAccessTokensPage api={api} />
      </MemoryRouter>,
    );
    await settle();
    expect(root.querySelector('a[href$="/docs/reference/cli.md"]')?.textContent).toBe("CLI 参考");
    const read = field<HTMLInputElement>(root, "Agent 配置读取");
    const write = field<HTMLInputElement>(root, "Agent 配置写入");
    expect(write.closest(".ant-checkbox-wrapper")?.textContent).toBe("Agent 配置写入（包含读取）");
    act(() => read.click());
    act(() => write.click());
    expect(read.checked).toBe(true);
    expect(read.disabled).toBe(true);
    act(() => write.click());
    expect(read.checked).toBe(false);
  });

  it("页面停留时令牌到期后更新状态", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-24T00:00:00.000Z") });
    const api: AdminAccessTokenApiContract = {
      listAccessTokens: vi.fn(async () => ({
        items: [{ ...accessToken, expiresAt: new Date(Date.now() + 1_000).toISOString() }],
        nextCursor: null,
      })),
      inspectCliLogin: vi.fn(),
      approveCliLogin: vi.fn(),
      createAccessToken: vi.fn(),
      revokeAccessToken: vi.fn(),
    };
    try {
      const root = render(
        <MemoryRouter>
          <AdminAccessTokensPage api={api} />
        </MemoryRouter>,
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(root.textContent).toContain("有效");
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(root.textContent).toContain("已过期");
    } finally {
      vi.useRealTimers();
    }
  });

  it("按状态筛选并使用游标前后翻页", async () => {
    const nextToken = { ...accessToken, id: "second-page-token", name: "第二页令牌" };
    const api: AdminAccessTokenApiContract = {
      listAccessTokens: vi.fn(async ({ status, cursor }) =>
        status === "revoked"
          ? { items: [{ ...accessToken, revokedAt: "2026-11-22T00:00:00Z" }], nextCursor: null }
          : cursor === undefined
            ? { items: [accessToken], nextCursor: "opaque-next-cursor" }
            : { items: [nextToken], nextCursor: null },
      ),
      inspectCliLogin: vi.fn(),
      approveCliLogin: vi.fn(),
      createAccessToken: vi.fn(),
      revokeAccessToken: vi.fn(),
    };
    const root = render(
      <MemoryRouter>
        <AdminAccessTokensPage api={api} />
      </MemoryRouter>,
    );
    await settle();
    await act(async () => {
      button(root, "下一页").click();
      await settle();
    });
    expect(root.textContent).toContain("第二页令牌");
    expect(api.listAccessTokens).toHaveBeenLastCalledWith({
      status: "active",
      cursor: "opaque-next-cursor",
    });
    await act(async () => {
      button(root, "上一页").click();
      await settle();
    });
    const statusFilter = root.querySelector('[aria-label="凭据状态筛选"]');
    expect(statusFilter).not.toBeNull();
    act(() => statusFilter?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find(
      (item) => item.textContent === "已撤销",
    );
    expect(option).toBeDefined();
    act(() => option?.click());
    await settle();
    expect(api.listAccessTokens).toHaveBeenLastCalledWith({ status: "revoked" });
    expect(root.textContent).toContain("已撤销");
  });
});
