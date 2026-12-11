// @vitest-environment jsdom

import { BrandingProvider } from "@hoox/ui-theme/branding";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import {
  clearPendingInviteToken,
  consumeInviteTokenFromWindow,
  persistPendingInviteToken,
  readPendingInviteToken,
} from "./site-route.js";
import { message } from "./i18n/copy.js";
import { teamErrorMessage } from "./team-display.js";
import { TeamInvitePage, type TeamInvitePageApi } from "./team-invite-page.js";

const SAMPLE_TOKEN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA";

function makeBaseApi(overrides: Partial<TeamInvitePageApi> = {}): TeamInvitePageApi {
  return {
    registerAccount: vi.fn(),
    loginAccount: vi.fn(),
    getPublicUserAppFeatures: vi.fn(async () => ({
      status: "ready" as const,
      features: {
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
    })),
    previewTeamInvitation: vi.fn(async () => ({
      teamDisplayName: "华东渠道运营部",
      inviterDisplayName: "林知夏",
      role: "member" as const,
      expiresAt: "2026-12-10T08:00:00.000Z",
      status: "can_accept" as const,
    })),
    acceptTeamInvitation: vi.fn(async () => ({
      team: {
        id: "team_east",
        displayName: "华东渠道运营部",
        role: "member" as const,
        joinedAt: "2026-12-03T08:00:00.000Z",
      },
      membership: {
        membershipId: "mem_chen",
        userId: "user_chen",
        role: "member" as const,
        joinedAt: "2026-12-03T08:00:00.000Z",
        displayName: "陈思语",
        email: "chen.siyu@qinghe-ops.cn",
      },
    })),
    ...overrides,
  };
}

describe("邀请确认页与链接令牌清理", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.sessionStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("从 /join#invite=<token> 提取令牌后立即清理地址栏片段，仅在需要登录时写入 sessionStorage 且不写入 localStorage", () => {
    window.localStorage.clear();
    window.history.replaceState(null, "", `/join#invite=${SAMPLE_TOKEN}`);
    const loggedInToken = consumeInviteTokenFromWindow(window, { persist: false });
    expect(loggedInToken).toBe(SAMPLE_TOKEN);
    expect(window.location.pathname).toBe("/join");
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("");
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
    expect(window.localStorage.length).toBe(0);

    window.history.replaceState(null, "", `/join#invite=${SAMPLE_TOKEN}`);
    const guestToken = consumeInviteTokenFromWindow(window, { persist: true });
    expect(guestToken).toBe(SAMPLE_TOKEN);
    expect(window.location.pathname).toBe("/join");
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("");
    expect(readPendingInviteToken(window.sessionStorage)).toBe(SAMPLE_TOKEN);
    expect(window.localStorage.length).toBe(0);
    clearPendingInviteToken(window.sessionStorage);
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
  });

  it("未登录时展示登录表单，不提前调用受鉴权预览接口", async () => {
    const api = makeBaseApi();
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={undefined}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={vi.fn()}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);

    expect(container.textContent).toContain("登录后确认加入团队");
    expect(api.previewTeamInvitation).not.toHaveBeenCalled();
    expect(readPendingInviteToken(window.sessionStorage)).toBe(SAMPLE_TOKEN);
  });

  it("已登录正常状态支持确认加入并跳转团队空间", async () => {
    const api = makeBaseApi();
    const onNavigateWorkspace = vi.fn();
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={{
              id: "user_chen",
              displayName: "陈思语",
              email: "chen.siyu@qinghe-ops.cn",
            }}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={onNavigateWorkspace}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);

    expect(container.textContent).toContain("林知夏");
    expect(container.textContent).toContain("华东渠道运营部");
    expect(container.textContent).toContain("陈思语");
    expect(container.textContent).not.toContain("user_chen");

    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "确认加入团队",
    );
    await act(async () => confirmBtn?.click());
    await act(async () => undefined);

    expect(api.acceptTeamInvitation).toHaveBeenCalledWith({ token: SAMPLE_TOKEN });
    expect(container.textContent).toContain("已加入「华东渠道运营部」");

    const enterBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("进入团队空间"),
    );
    await act(async () => enterBtn?.click());
    expect(onNavigateWorkspace).toHaveBeenCalledWith("team_east");
  });

  it.each([
    ["TEAM_INVITATION_EXPIRED", 410, "邀请链接已过期"],
    ["TEAM_INVITATION_REVOKED", 410, "邀请链接已作废"],
    ["TEAM_MEMBER_LIMIT_REACHED", 409, "团队成员数量已达上限"],
    ["FEATURE_DISABLED", 403, "团队功能当前未开启"],
    ["NOT_FOUND", 404, "邀请链接无效"],
  ] as const)(
    "按稳定错误码 %s 展示对应落地页状态并清理暂存令牌",
    async (code, status, expectedTitle) => {
      persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
      const api = makeBaseApi({
        previewTeamInvitation: vi.fn(async () => {
          throw new ApiError("error", status, false, code);
        }),
      });
      await act(async () =>
        root.render(
          <BrandingProvider load={false}>
            <TeamInvitePage
              api={api}
              token={SAMPLE_TOKEN}
              accountProfile={{
                id: "user_chen",
                displayName: "陈思语",
                email: "chen.siyu@qinghe-ops.cn",
              }}
              onAuthenticated={vi.fn()}
              onSwitchAccount={vi.fn()}
              onNavigateWorkspace={vi.fn()}
            />
          </BrandingProvider>,
        ),
      );
      await act(async () => undefined);
      expect(container.textContent).toContain(expectedTitle);
      expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
    },
  );

  it("接受邀请阶段返回 TEAM_INVITATION_EXPIRED 时切到已过期状态并清理暂存令牌", async () => {
    persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
    const api = makeBaseApi({
      acceptTeamInvitation: vi.fn(async () => {
        throw new ApiError("invitation expired", 410, false, "TEAM_INVITATION_EXPIRED");
      }),
    });
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={{
              id: "user_chen",
              displayName: "陈思语",
              email: "chen.siyu@qinghe-ops.cn",
            }}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={vi.fn()}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);

    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "确认加入团队",
    );
    await act(async () => confirmBtn?.click());
    await act(async () => undefined);

    expect(container.textContent).toContain("邀请链接已过期");
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
  });

  it("未知服务端错误统一使用本地文案，不暴露服务端内部错误信息", async () => {
    const internalError = new ApiError(
      "postgres connection pool exhausted",
      503,
      true,
      "DEPENDENCY_UNAVAILABLE",
    );
    expect(teamErrorMessage(internalError, message("createTeamError")).chinese).toBe(
      "创建团队失败，请稍后重试。",
    );

    const api = makeBaseApi({
      previewTeamInvitation: vi.fn(async () => {
        throw internalError;
      }),
    });
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={{
              id: "user_chen",
              displayName: "陈思语",
              email: "chen.siyu@qinghe-ops.cn",
            }}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={vi.fn()}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);
    expect(container.textContent).toContain("加载邀请信息失败，请稍后重试。");
    expect(container.textContent).not.toContain("postgres connection pool exhausted");
  });

  it.each([
    [{ status: "unavailable" } as const, "暂时无法确认邀请"],
    [
      {
        status: "ready",
        features: {
          teams: false,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        },
      } as const,
      "团队功能当前未开启",
    ],
  ])("在没有策略和显式停用时均不预览邀请，但提示不同：%j", async (result, title) => {
    const api = makeBaseApi({
      getPublicUserAppFeatures: vi.fn(async () => result),
    });
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={{
              id: "user_chen",
              displayName: "陈思语",
              email: "chen.siyu@qinghe-ops.cn",
            }}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={vi.fn()}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);
    expect(container.textContent).toContain(title);
    expect(api.previewTeamInvitation).not.toHaveBeenCalled();
  });

  // 行为基线：预览与接受阶段的失败码映射在统一函数中收口后，状态与令牌清理须保持不变。
  const renderLoggedIn = async (api: TeamInvitePageApi) => {
    await act(async () =>
      root.render(
        <BrandingProvider load={false}>
          <TeamInvitePage
            api={api}
            token={SAMPLE_TOKEN}
            accountProfile={{
              id: "user_chen",
              displayName: "陈思语",
              email: "chen.siyu@qinghe-ops.cn",
            }}
            onAuthenticated={vi.fn()}
            onSwitchAccount={vi.fn()}
            onNavigateWorkspace={vi.fn()}
          />
        </BrandingProvider>,
      ),
    );
    await act(async () => undefined);
  };
  const clickConfirm = async () => {
    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "确认加入团队",
    );
    await act(async () => confirmBtn?.click());
    await act(async () => undefined);
  };

  it("预览返回 400 与 404 一样显示链接无效并清理暂存令牌", async () => {
    persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
    await renderLoggedIn(
      makeBaseApi({
        previewTeamInvitation: vi.fn(async () => {
          throw new ApiError("bad token", 400, false, "VALIDATION_FAILED");
        }),
      }),
    );
    expect(container.textContent).toContain("邀请链接无效");
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
  });

  it("预览返回成员上限时展示已满状态，不带团队名", async () => {
    persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
    await renderLoggedIn(
      makeBaseApi({
        previewTeamInvitation: vi.fn(async () => {
          throw new ApiError("full", 409, false, "TEAM_MEMBER_LIMIT_REACHED");
        }),
      }),
    );
    expect(container.textContent).toContain("团队成员数量已达上限");
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
  });

  it("接受阶段返回成员上限时展示已满状态", async () => {
    persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
    await renderLoggedIn(
      makeBaseApi({
        acceptTeamInvitation: vi.fn(async () => {
          throw new ApiError("full", 409, false, "TEAM_MEMBER_LIMIT_REACHED");
        }),
      }),
    );
    await clickConfirm();
    expect(container.textContent).toContain("「华东渠道运营部」");
    expect(container.textContent).toContain("团队成员数量已达上限");
    expect(readPendingInviteToken(window.sessionStorage)).toBeUndefined();
  });

  it("接受阶段返回 400 不切换为无效状态，仅显示接受失败的通用文案", async () => {
    persistPendingInviteToken(SAMPLE_TOKEN, window.sessionStorage);
    await renderLoggedIn(
      makeBaseApi({
        acceptTeamInvitation: vi.fn(async () => {
          throw new ApiError("bad request", 400, false, "VALIDATION_FAILED");
        }),
      }),
    );
    await clickConfirm();
    expect(container.textContent).not.toContain("邀请链接无效");
    expect(container.textContent).toContain("加入团队失败，请稍后重试。");
  });
});
