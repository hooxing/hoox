// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type TeamCapabilities, type TeamMember, type TeamSummary } from "./api.js";
import {
  activeInvitationsOf,
  CreateTeamDialog,
  readTeamSidebarExpandPreference,
  TeamManagementDialog,
  TeamSidebarSection,
  type TeamWorkspaceApi,
  writeTeamSidebarExpandPreference,
} from "./team-workspace.js";

const SAMPLE_TOKEN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA";

const primaryTeam: TeamSummary = {
  id: "team_east",
  displayName: "华东渠道运营部",
  role: "owner",
  joinedAt: "2026-10-12T08:00:00.000Z",
};

const secondaryTeam: TeamSummary = {
  id: "team_south",
  displayName: "华南零售拓展组",
  role: "admin",
  joinedAt: "2026-11-01T09:00:00.000Z",
};

const teams: readonly TeamSummary[] = [primaryTeam, secondaryTeam];

const ownerMember: TeamMember = {
  membershipId: "mem_lin",
  userId: "user_lin",
  role: "owner",
  joinedAt: "2026-10-12T08:00:00.000Z",
  displayName: "林知夏",
  email: "lin.zhixia@qinghe-ops.cn",
  avatarRef: null,
};

const normalMember: TeamMember = {
  membershipId: "mem_chen",
  userId: "user_chen",
  role: "member",
  joinedAt: "2026-10-18T08:00:00.000Z",
  displayName: "陈思语",
  email: "chen.siyu@qinghe-ops.cn",
  avatarRef: null,
};

const membersFixture: readonly TeamMember[] = [ownerMember, normalMember];

function setControlValue(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(control, value);
  control.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeApi(overrides: Partial<TeamWorkspaceApi> = {}): TeamWorkspaceApi {
  return {
    listTeams: vi.fn(async () => teams),
    createTeam: vi.fn(async (displayName: string) => ({
      id: "team_new",
      displayName,
      role: "owner" as const,
      joinedAt: "2026-12-03T08:00:00.000Z",
    })),
    renameTeam: vi.fn(async (teamId: string, displayName: string) => ({
      id: teamId,
      displayName,
      role: "owner" as const,
      joinedAt: "2026-10-12T08:00:00.000Z",
    })),
    leaveTeam: vi.fn(async () => undefined),
    listTeamMembers: vi.fn(async () => membersFixture),
    changeTeamMemberRole: vi.fn(async (_teamId, userId, role) => ({
      ...(membersFixture.find((m) => m.userId === userId) ?? normalMember),
      role,
    })),
    removeTeamMember: vi.fn(async () => undefined),
    dissolveTeam: vi.fn(async () => undefined),
    getTeamPersonalization: vi.fn(async (teamId: string) => ({
      teamId,
      content: "默认按华东六省一市口径拆解经营指标",
      version: 3,
      canEdit: true,
    })),
    updateTeamPersonalization: vi.fn(async (teamId: string, input) => ({
      teamId,
      content: input.content,
      version: input.expectedVersion + 1,
      canEdit: true,
    })),
    listTeamInvitations: vi.fn(async () => ({ items: [], nextCursor: null })),
    createTeamLinkInvitation: vi.fn(async (_teamId, role) => ({
      invitation: {
        id: "inv_link_1",
        kind: "link" as const,
        role,
        status: "active" as const,
        createdAt: "2026-12-03T08:00:00.000Z",
        expiresAt: "2026-12-10T08:00:00.000Z",
      },
      token: SAMPLE_TOKEN,
    })),
    revokeTeamInvitation: vi.fn(async () => undefined),
    createTeamEmailInvitation: vi.fn(async (_teamId, input) => ({
      id: "inv_email_1",
      kind: "email" as const,
      role: input.role,
      status: "active" as const,
      maskedEmail: "z***@qinghe-ops.cn",
      deliveryStatus: "sent" as const,
      createdAt: "2026-12-03T08:00:00.000Z",
      expiresAt: "2026-12-10T08:00:00.000Z",
    })),
    resendTeamEmailInvitation: vi.fn(async () => ({
      id: "inv_email_2",
      kind: "email" as const,
      role: "member" as const,
      status: "active" as const,
      maskedEmail: "z***@qinghe-ops.cn",
      deliveryStatus: "queued" as const,
      createdAt: "2026-12-03T09:00:00.000Z",
      expiresAt: "2026-12-10T09:00:00.000Z",
    })),
    ...overrides,
  };
}

describe("团队改版界面组件", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("侧栏团队区块支持折叠小条与展开态切换，小条直接新建对话且不展示角色标签", async () => {
    const onOpenSettings = vi.fn();
    const onNewTeamThread = vi.fn();
    const onToggleExpanded = vi.fn();
    await act(async () =>
      root.render(
        <TeamSidebarSection
          team={primaryTeam}
          taskCount={1}
          expanded={false}
          onToggleExpanded={onToggleExpanded}
          onOpenSettings={onOpenSettings}
          onNewTeamThread={onNewTeamThread}
        >
          <button type="button">华东 Q4 渠道返利复盘</button>
        </TeamSidebarSection>,
      ),
    );

    const toggle = container.querySelector<HTMLButtonElement>(".team-sidebar-toggle");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).toContain("华东渠道运营部");
    expect(container.querySelector(".team-sidebar-count")?.textContent).toBe("1");
    expect(container.textContent).not.toContain("华东 Q4 渠道返利复盘");
    // 对话界面侧栏不展示个人在团队里的角色标签
    expect(container.textContent).not.toContain("负责人");
    expect(container.textContent).not.toContain("管理员");
    expect(container.textContent).not.toContain("我的团队");
    expect(container.textContent).not.toContain("刷新");
    expect(container.querySelector("select")).toBeNull();

    // 折叠态即可直接点击 + 发起团队对话
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="在「华东渠道运营部」新建对话"]')
        ?.click();
    });
    expect(onNewTeamThread).toHaveBeenCalledOnce();

    // 点击小条触发展开
    await act(async () => {
      toggle?.click();
    });
    expect(onToggleExpanded).toHaveBeenCalledOnce();

    // 展开态展示团队对话与团队设置齿轮入口，仍不展示角色标签
    await act(async () =>
      root.render(
        <TeamSidebarSection
          team={primaryTeam}
          taskCount={1}
          expanded={true}
          onToggleExpanded={onToggleExpanded}
          onOpenSettings={onOpenSettings}
          onNewTeamThread={onNewTeamThread}
        >
          <button type="button">华东 Q4 渠道返利复盘</button>
        </TeamSidebarSection>,
      ),
    );

    expect(
      container
        .querySelector<HTMLButtonElement>(".team-sidebar-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(container.textContent).toContain("华东 Q4 渠道返利复盘");
    expect(container.textContent).not.toContain("负责人");
    expect(container.textContent).not.toContain("管理员");

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="打开「华东渠道运营部」团队设置"]')
        ?.click();
    });
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("侧栏团队展开偏好按用户与团队隔离读写，存储异常时安全回退", () => {
    window.localStorage.clear();
    expect(readTeamSidebarExpandPreference("user_lin", "team_east")).toBeUndefined();

    writeTeamSidebarExpandPreference("user_lin", "team_east", "expanded");
    writeTeamSidebarExpandPreference("user_lin", "team_south", "collapsed");
    expect(readTeamSidebarExpandPreference("user_lin", "team_east")).toBe("expanded");
    expect(readTeamSidebarExpandPreference("user_lin", "team_south")).toBe("collapsed");
    expect(readTeamSidebarExpandPreference("user_chen", "team_east")).toBeUndefined();

    const brokenStorage = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {
        throw new Error("storage blocked");
      },
    } as unknown as Storage;
    expect(() =>
      writeTeamSidebarExpandPreference("user_lin", "team_east", "collapsed", brokenStorage),
    ).not.toThrow();
    expect(readTeamSidebarExpandPreference("user_lin", "team_east", brokenStorage)).toBeUndefined();
  });

  it("两步创建团队：填名创建后直接进入邀请成员并生成 7 天邀请链接", async () => {
    const api = makeApi();
    const onCreated = vi.fn();
    const onFinish = vi.fn();
    const capabilities: TeamCapabilities = {
      creation: { canCreate: true },
      limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: 20 },
      emailInvitesAvailable: false,
    };

    await act(async () =>
      root.render(
        <CreateTeamDialog
          api={api}
          capabilities={capabilities}
          onCreated={onCreated}
          onFinish={onFinish}
          onClose={vi.fn()}
        />,
      ),
    );

    const input = container.querySelector<HTMLInputElement>("input");
    if (input === null) throw new Error("expected team name input");
    await act(async () => setControlValue(input, "华北重点客户运营组"));
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);

    expect(api.createTeam).toHaveBeenCalledWith("华北重点客户运营组");
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("「华北重点客户运营组」已创建");
    expect(api.createTeamLinkInvitation).toHaveBeenCalledWith("team_new", "member");
    expect(container.textContent).toContain(`/join#invite=${SAMPLE_TOKEN}`);

    // 切换到邮箱邀请页签：发信未配置时不可用并说明原因
    const emailTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.includes("邮箱邀请"),
    );
    await act(async () => emailTab?.click());
    expect(container.textContent).toContain("邮箱邀请当前不可用");
    expect(container.textContent).toContain("发信服务尚未配置");
    expect(container.querySelector<HTMLInputElement>("input")?.disabled).toBe(true);

    const finishBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("完成，进入"),
    );
    await act(async () => finishBtn?.click());
    expect(onFinish).toHaveBeenCalledWith(
      expect.objectContaining({ id: "team_new", displayName: "华北重点客户运营组" }),
    );
  });

  it("达到创建上限或无创建权限时阻止创建并清晰说明原因", async () => {
    const api = makeApi();
    await act(async () =>
      root.render(
        <CreateTeamDialog
          api={api}
          capabilities={{
            creation: { canCreate: false, reason: "TEAM_CREATION_LIMIT_REACHED" },
            limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
            emailInvitesAvailable: true,
          }}
          onCreated={vi.fn()}
          onFinish={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("最多只能创建 3 个团队");

    await act(async () =>
      root.render(
        <CreateTeamDialog
          api={api}
          capabilities={{
            creation: { canCreate: false, reason: "TEAM_CREATION_FORBIDDEN" },
            limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
            emailInvitesAvailable: true,
          }}
          onCreated={vi.fn()}
          onFinish={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(container.textContent).toContain("当前仅指定用户可创建团队");
  });

  it("团队设置三标签：成员展示姓名邮箱与中文角色且不暴露用户 ID，支持改名、团队偏好、邀请与危险操作", async () => {
    const api = makeApi();
    const onRenamed = vi.fn();
    const onDissolved = vi.fn();
    await act(async () =>
      root.render(
        <TeamManagementDialog
          api={api}
          team={primaryTeam}
          currentUserId="user_lin"
          capabilities={{
            creation: { canCreate: true },
            limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: 20 },
            emailInvitesAvailable: true,
          }}
          onRenamed={onRenamed}
          onDissolved={onDissolved}
          onClose={vi.fn()}
        />,
      ),
    );
    await act(async () => undefined);

    // 默认在「成员」标签：不显示内部 userId，显示姓名、邮箱与中文角色，无刷新按钮
    expect(container.textContent).toContain("林知夏");
    expect(container.textContent).toContain("lin.zhixia@qinghe-ops.cn");
    expect(container.textContent).toContain("陈思语");
    expect(container.textContent).toContain("负责人");
    expect(container.textContent).not.toContain("user_lin");
    expect(container.textContent).not.toContain("user_chen");
    expect(container.textContent).not.toContain("刷新");

    // 邀请成员弹窗：支持链接邀请和邮箱邀请
    const inviteBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("邀请成员"),
    );
    await act(async () => inviteBtn?.click());
    const emailTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.includes("邮箱邀请"),
    );
    await act(async () => emailTab?.click());
    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]');
    if (emailInput === null) throw new Error("expected email input");
    await act(async () => setControlValue(emailInput, "zhou.mingyuan@qinghe-ops.cn"));
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(api.createTeamEmailInvitation).toHaveBeenCalledWith("team_east", {
      email: "zhou.mingyuan@qinghe-ops.cn",
      role: "member",
    });
    expect(container.textContent).toContain("z***@qinghe-ops.cn");

    // 返回成员列表
    const backBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("返回成员列表"),
    );
    await act(async () => backBtn?.click());

    // 切换到「团队偏好」标签并保存
    const prefTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.includes("团队偏好"),
    );
    await act(async () => prefTab?.click());
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    if (textarea === null) throw new Error("expected team preference textarea");
    expect(textarea.value).toBe("默认按华东六省一市口径拆解经营指标");
    await act(async () => setControlValue(textarea, "按华东重点门店口径拆解经营指标与毛利率"));
    const savePref = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "保存团队偏好",
    );
    await act(async () => savePref?.click());
    expect(api.updateTeamPersonalization).toHaveBeenCalledWith("team_east", {
      content: "按华东重点门店口径拆解经营指标与毛利率",
      expectedVersion: 3,
    });

    // 别处已改过：保留输入，点「重新载入」后才换成服务端内容。
    const updatePreference = api.updateTeamPersonalization;
    if (updatePreference === undefined) throw new Error("expected team preference update");
    vi.mocked(updatePreference).mockRejectedValueOnce(
      new ApiError("资源状态已经变化", 409, true, "CONFLICT"),
    );
    await act(async () => setControlValue(textarea, "尚未保存的团队偏好"));
    await act(async () => savePref?.click());
    expect(textarea.value).toBe("尚未保存的团队偏好");
    expect(container.textContent).toContain("你的输入还在");
    const reload = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "重新载入",
    );
    await act(async () => reload?.click());
    expect(textarea.value).toBe("默认按华东六省一市口径拆解经营指标");
    expect(container.textContent).not.toContain("你的输入还在");

    // 切换到「设置」标签：改团队名 + 唯一负责人不可退出 + 可解散团队
    const generalTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((btn) => btn.textContent === "设置");
    await act(async () => generalTab?.click());

    const renameInput = container.querySelector<HTMLInputElement>("input");
    if (renameInput === null) throw new Error("expected rename input");
    await act(async () => setControlValue(renameInput, "华东大区渠道运营部"));
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => undefined);
    expect(api.renameTeam).toHaveBeenCalledWith("team_east", "华东大区渠道运营部");
    expect(onRenamed).toHaveBeenCalledTimes(1);

    const leaveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "退出团队",
    );
    expect(leaveBtn?.disabled).toBe(true);
    expect(container.textContent).toContain("你是当前唯一的负责人");

    const dissolveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "解散团队",
    );
    await act(async () => dissolveBtn?.click());
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click();
    });
    await act(async () => undefined);
    expect(api.dissolveTeam).toHaveBeenCalledWith("team_east");
    expect(onDissolved).toHaveBeenCalledTimes(1);
  });

  it("管理员只能邀请普通成员且在设置标签中允许主动退出团队、不展示解散团队", async () => {
    const api = makeApi();
    const onLeft = vi.fn();
    await act(async () =>
      root.render(
        <TeamManagementDialog
          api={api}
          team={secondaryTeam}
          currentUserId="user_chen"
          capabilities={{
            creation: { canCreate: true },
            limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
            emailInvitesAvailable: true,
          }}
          onLeft={onLeft}
          onDissolved={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    await act(async () => undefined);

    const inviteBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("邀请成员"),
    );
    await act(async () => inviteBtn?.click());
    const roleSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="邀请链接加入角色"]',
    );
    expect(Array.from(roleSelect?.options ?? []).map((opt) => opt.value)).toEqual(["member"]);

    const backBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("返回成员列表"),
    );
    await act(async () => backBtn?.click());

    const generalTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((btn) => btn.textContent === "设置");
    await act(async () => generalTab?.click());

    expect(container.textContent).not.toContain("解散团队");
    const leaveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "退出团队",
    );
    expect(leaveBtn?.disabled).toBe(false);
    await act(async () => leaveBtn?.click());
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click();
    });
    await act(async () => undefined);
    expect(api.leaveTeam).toHaveBeenCalledWith("team_south");
    expect(onLeft).toHaveBeenCalledOnce();
  });

  it("移除成员失败时按错误码给出清晰说明", async () => {
    const api = makeApi({
      removeTeamMember: vi.fn(async () => {
        throw new ApiError("last owner", 409, false, "TEAM_LAST_OWNER");
      }),
    });
    await act(async () =>
      root.render(
        <TeamManagementDialog
          api={api}
          team={primaryTeam}
          currentUserId="user_lin"
          onDissolved={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    await act(async () => undefined);
    const removeBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "移除",
    );
    await act(async () => removeBtn?.click());
    expect(document.querySelector(".action-dialog")?.textContent).toContain("陈思语");
    expect(document.querySelector(".action-dialog")?.textContent).not.toContain("user_chen");
    await act(async () => {
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click();
    });
    await act(async () => undefined);
    expect(container.textContent).toContain("你是当前唯一的负责人");
  });
});

describe("生效中邀请筛选", () => {
  it("只保留 status 为 active 的链接与邮箱邀请，撤销、过期和已接受的不计入", () => {
    const invitations = [
      { kind: "link", id: "link_active", role: "member", status: "active" },
      { kind: "link", id: "link_revoked", role: "member", status: "revoked" },
      { kind: "link", id: "link_expired", role: "admin", status: "expired" },
      {
        kind: "email",
        id: "mail_active",
        role: "member",
        status: "active",
        deliveryStatus: "sent",
      },
      {
        kind: "email",
        id: "mail_accepted",
        role: "member",
        status: "accepted",
        deliveryStatus: "sent",
      },
      {
        kind: "email",
        id: "mail_revoked",
        role: "admin",
        status: "revoked",
        deliveryStatus: "sent",
      },
    ] as unknown as Parameters<typeof activeInvitationsOf>[0];
    const { links, emails } = activeInvitationsOf(invitations);
    expect(links.map((item) => item.id)).toEqual(["link_active"]);
    expect(emails.map((item) => item.id)).toEqual(["mail_active"]);
  });
});
