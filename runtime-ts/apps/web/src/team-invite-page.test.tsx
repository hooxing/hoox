// @vitest-environment jsdom

import { BrandingProvider } from "@hoox/ui-theme/branding";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import {
  clearPendingInviteToken,
  consumeInviteTokenFromWindow,
  readPendingInviteToken,
} from "./site-route.js";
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

  it("从 /join#invite=<token> 提取令牌后立即清理地址栏片段并暂存 sessionStorage", () => {
    window.history.replaceState(null, "", `/join#invite=${SAMPLE_TOKEN}`);
    const token = consumeInviteTokenFromWindow(window);
    expect(token).toBe(SAMPLE_TOKEN);
    expect(window.location.pathname).toBe("/join");
    expect(window.location.hash).toBe("");
    expect(readPendingInviteToken(window.sessionStorage)).toBe(SAMPLE_TOKEN);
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
  ] as const)("按稳定错误码 %s 展示对应落地页状态", async (code, status, expectedTitle) => {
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
  });

  it("团队功能关闭或功能路由 404 不可用时展示未开启状态，不误判为可用", async () => {
    const api = makeBaseApi({
      getPublicUserAppFeatures: vi.fn(async () => ({ status: "unavailable" as const })),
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
    expect(container.textContent).toContain("团队功能当前未开启");
    expect(api.previewTeamInvitation).not.toHaveBeenCalled();
  });
});
