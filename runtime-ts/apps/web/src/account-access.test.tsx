// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountAccess,
  AccountMenu,
  clearAccountSession,
  developmentAccount,
  developmentSession,
  persistAccountSession,
  readAccountSession,
  type AccountAccessApi,
  type AccountSession,
} from "./account-access.js";

const roots: Root[] = [];

function mount(element: React.ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

function change(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.clear();
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

describe("本地账号会话", () => {
  it("首次进入显示登录注册入口，并能持久化或清除会话", () => {
    expect(readAccountSession(window.localStorage)).toBeUndefined();

    clearAccountSession(window.localStorage);
    expect(readAccountSession(window.localStorage)).toBeUndefined();

    persistAccountSession(window.localStorage, developmentSession);
    expect(readAccountSession(window.localStorage)).toEqual(developmentSession);
  });

  it("注册和登录都使用后端账号接口并持久化返回的会话", async () => {
    const session: AccountSession = {
      profile: { id: "user-local", displayName: "林晓", email: "lin@example.com" },
      accessToken: "hoox_session_test-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-12-31T23:59:59.000Z",
    };
    const api: AccountAccessApi = {
      registerAccount: vi.fn(async () => session),
      loginAccount: vi.fn(async () => session),
    };
    const authenticated = vi.fn();
    const container = mount(
      <AccountAccess api={api} storage={window.localStorage} onAuthenticated={authenticated} />,
    );
    expect(
      container.querySelector<HTMLImageElement>(".account-access-brand")?.getAttribute("src"),
    ).toBe("/brand/hoox-app-icon.png");

    act(() => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === "注册")
        ?.click();
    });
    const inputs = container.querySelectorAll<HTMLInputElement>(".account-access-form input");
    change(inputs[0] as HTMLInputElement, "林晓");
    change(inputs[1] as HTMLInputElement, "lin@example.com");
    change(inputs[2] as HTMLInputElement, "secret12");
    change(inputs[3] as HTMLInputElement, "secret12");
    act(() => container.querySelector<HTMLFormElement>("form")?.requestSubmit());

    await vi.waitFor(() => expect(authenticated).toHaveBeenCalledWith(session));
    expect(api.registerAccount).toHaveBeenCalledWith({
      displayName: "林晓",
      email: "lin@example.com",
      password: "secret12",
    });
    expect(readAccountSession(window.localStorage)).toEqual(session);

    clearAccountSession(window.localStorage);
    act(() => {
      roots.pop()?.unmount();
      container.remove();
    });
    const login = vi.fn();
    const loginContainer = mount(
      <AccountAccess api={api} storage={window.localStorage} onAuthenticated={login} />,
    );
    const loginInputs = loginContainer.querySelectorAll<HTMLInputElement>(
      ".account-access-form input",
    );
    change(loginInputs[0] as HTMLInputElement, "lin@example.com");
    change(loginInputs[1] as HTMLInputElement, "secret12");
    act(() => loginContainer.querySelector<HTMLFormElement>("form")?.requestSubmit());

    await vi.waitFor(() => expect(login).toHaveBeenCalledWith(session));
    expect(api.loginAccount).toHaveBeenCalledWith({
      email: "lin@example.com",
      password: "secret12",
    });
  });
});

describe("内嵌身份登录方式", () => {
  it("关闭邮箱注册时隐藏注册页签", async () => {
    const api: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: false,
        emailVerificationEnabled: false,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [
          { key: "google" as const, enabled: false },
          { key: "github" as const, enabled: false },
          { key: "wechat" as const, enabled: false },
          { key: "qq" as const, enabled: false },
        ],
      })),
    };
    const container = mount(<AccountAccess api={api} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() =>
      expect(
        Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).map(
          (button) => button.textContent,
        ),
      ).toEqual(["登录"]),
    );
  });

  it("邮箱注册必须填写收到的验证码后才持久化会话", async () => {
    const session: AccountSession = {
      profile: { id: "user-email", displayName: "邮箱用户", email: "mail@example.com" },
      accessToken: "hoox_session_email-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-12-31T23:59:59.000Z",
    };
    const api: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: true,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [],
      })),
      signUpWithEmail: vi.fn(async () => ({
        emailVerificationRequired: true as const,
        emailVerificationCodeSent: true,
      })),
      resendEmailVerificationOtp: vi.fn(async () => undefined),
      verifyEmailOtp: vi.fn(async () => session),
    };
    const authenticated = vi.fn();
    const container = mount(<AccountAccess api={api} onAuthenticated={authenticated} />);
    await vi.waitFor(() => expect(container.textContent).toContain("注册"));
    act(() => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === "注册")
        ?.click();
    });
    const inputs = container.querySelectorAll<HTMLInputElement>(".account-access-form input");
    change(inputs[0] as HTMLInputElement, "邮箱用户");
    change(inputs[1] as HTMLInputElement, "mail@example.com");
    change(inputs[2] as HTMLInputElement, "secret12");
    change(inputs[3] as HTMLInputElement, "secret12");
    act(() => container.querySelector<HTMLFormElement>("form")?.requestSubmit());

    await vi.waitFor(() => expect(container.textContent).toContain("查收邮箱验证码"));
    expect(container.textContent).toContain("mail@example.com");
    const resendButton = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("秒后可重新发送"),
    );
    expect(resendButton?.disabled).toBe(true);
    expect(authenticated).not.toHaveBeenCalled();
    const otp = container.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]');
    if (otp === null) throw new Error("邮箱验证码输入框缺失");
    change(otp, "123456");
    act(() => container.querySelector<HTMLFormElement>("form")?.requestSubmit());

    await vi.waitFor(() => expect(authenticated).toHaveBeenCalledWith(session));
    expect(api.verifyEmailOtp).toHaveBeenCalledWith("mail@example.com", "123456");
  });

  it("注册部分成功时直接进入待验证状态并说明首次发信结果未确认", async () => {
    const api: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: true,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [],
      })),
      signUpWithEmail: vi.fn(async () => ({
        emailVerificationRequired: true as const,
        emailVerificationCodeSent: false,
      })),
      resendEmailVerificationOtp: vi.fn(async () => undefined),
      verifyEmailOtp: vi.fn(),
    };
    const container = mount(<AccountAccess api={api} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(container.textContent).toContain("注册"));
    act(() => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === "注册")
        ?.click();
    });
    const inputs = container.querySelectorAll<HTMLInputElement>(".account-access-form input");
    change(inputs[0] as HTMLInputElement, "邮箱用户");
    change(inputs[1] as HTMLInputElement, "mail@example.com");
    change(inputs[2] as HTMLInputElement, "secret12");
    change(inputs[3] as HTMLInputElement, "secret12");
    act(() => container.querySelector<HTMLFormElement>("form")?.requestSubmit());

    await vi.waitFor(() => expect(container.textContent).toContain("账号正在等待验证"));
    expect(container.textContent).toContain("首次发送状态未确认");
    expect(container.textContent).not.toContain("注册失败，请稍后重试");
  });

  it("只展示后台启用的手机号和第三方 Provider", async () => {
    const api: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: false,
        phoneEnabled: true,
        providers: [
          { key: "google" as const, enabled: true },
          { key: "github" as const, enabled: false },
          { key: "wechat" as const, enabled: true },
          { key: "qq" as const, enabled: false },
        ],
      })),
      sendPhoneOtp: vi.fn(async () => undefined),
      verifyPhoneOtp: vi.fn(),
      beginSocialSignIn: vi.fn(),
    };
    const container = mount(<AccountAccess api={api} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(container.textContent).toContain("手机号"));
    expect(container.textContent).toContain("Google");
    expect(container.textContent).toContain("微信");
    expect(container.textContent).not.toContain("GitHub");
    expect(container.textContent).not.toContain("QQ");
    expect(
      Array.from(container.querySelectorAll('[role="tab"]')).map((item) => item.textContent),
    ).toEqual(["登录"]);
  });

  it("未配置自定义身份源时登录页保持原样，不渲染额外入口", async () => {
    const plainApi: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [
          { key: "google" as const, enabled: false },
          { key: "github" as const, enabled: false },
          { key: "wechat" as const, enabled: false },
          { key: "qq" as const, enabled: false },
        ],
      })),
    };
    const plainContainer = mount(<AccountAccess api={plainApi} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(plainApi.getIdentityConfiguration).toHaveBeenCalledTimes(1));
    expect(plainContainer.querySelector(".account-social-providers")).toBeNull();
    expect(plainContainer.querySelectorAll(".account-access-submit")).toHaveLength(1);

    const qqOnlyApi: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: false,
        phoneEnabled: false,
        providers: [
          { key: "google" as const, enabled: false },
          { key: "github" as const, enabled: false },
          { key: "wechat" as const, enabled: false },
          { key: "qq" as const, enabled: true },
        ],
      })),
      beginSocialSignIn: vi.fn(),
    };
    const qqOnlyContainer = mount(<AccountAccess api={qqOnlyApi} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(qqOnlyContainer.textContent).toContain("QQ"));
    const providerGroups = qqOnlyContainer.querySelectorAll(".account-social-providers");
    expect(providerGroups).toHaveLength(1);
    const buttons = Array.from(providerGroups[0]?.querySelectorAll("button") ?? []);
    expect(buttons.map((button) => button.textContent)).toEqual(["QQ"]);
    expect(buttons[0]?.className).toBe("");
  });

  it("启用自定义身份源时与现有第三方登录按钮样式位置完全一致，并可发起 custom 登录", async () => {
    const beginSocialSignIn = vi.fn(async () => new Promise<string>(() => {}));
    const mixedApi: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [
          { key: "google" as const, enabled: false },
          { key: "github" as const, enabled: false },
          { key: "wechat" as const, enabled: false },
          { key: "qq" as const, enabled: true },
        ],
        customOidc: {
          providerId: "custom",
          displayName: "企业单点登录",
        },
      })),
      beginSocialSignIn,
    };
    const mixedContainer = mount(<AccountAccess api={mixedApi} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(mixedContainer.textContent).toContain("企业单点登录"));

    const providerGroups = mixedContainer.querySelectorAll(".account-social-providers");
    expect(providerGroups).toHaveLength(1);
    expect(providerGroups[0]?.querySelector("span")?.textContent).toBe("或使用第三方账号");
    const buttons = Array.from(providerGroups[0]?.querySelectorAll("button") ?? []);
    expect(buttons.map((button) => button.textContent)).toEqual(["QQ", "企业单点登录"]);
    expect(buttons[0]?.className).toBe("");
    expect(buttons[1]?.className).toBe(buttons[0]?.className);
    expect(mixedContainer.querySelectorAll(".account-access-submit")).toHaveLength(1);

    // 切换到注册页签时，与现有第三方按钮一样隐藏
    act(() => {
      Array.from(mixedContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === "注册")
        ?.click();
    });
    expect(mixedContainer.querySelector(".account-social-providers")).toBeNull();

    // 切回登录页签点击自定义身份源按钮，调用 provider="custom"
    act(() => {
      Array.from(mixedContainer.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        .find((button) => button.textContent === "登录")
        ?.click();
    });
    const customButton = Array.from(
      mixedContainer.querySelectorAll<HTMLButtonElement>(".account-social-providers button"),
    ).find((button) => button.textContent === "企业单点登录");
    expect(customButton).toBeDefined();
    act(() => customButton?.click());
    await vi.waitFor(() =>
      expect(beginSocialSignIn).toHaveBeenCalledWith("custom", expect.any(String)),
    );

    // 仅启用自定义身份源（关闭内置登录）时，仍沿用第三方按钮容器与样式并展示失败提示
    const failingSocial = vi.fn(async () => {
      throw new Error("身份服务暂不可用");
    });
    const customOnlyApi: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: false,
        emailVerificationEnabled: false,
        registrationEnabled: false,
        phoneEnabled: false,
        providers: [],
        customOidc: {
          providerId: "custom",
          displayName: "公司账号登录",
        },
      })),
      beginSocialSignIn: failingSocial,
    };
    const customOnlyContainer = mount(
      <AccountAccess api={customOnlyApi} onAuthenticated={vi.fn()} />,
    );
    await vi.waitFor(() => expect(customOnlyContainer.textContent).toContain("公司账号登录"));
    expect(customOnlyContainer.textContent).not.toContain("管理员尚未启用此登录方式。");
    const onlyButtons = Array.from(
      customOnlyContainer.querySelectorAll<HTMLButtonElement>(".account-social-providers button"),
    );
    expect(onlyButtons.map((button) => button.textContent)).toEqual(["公司账号登录"]);
    expect(onlyButtons[0]?.className).toBe("");
    act(() => onlyButtons[0]?.click());
    await vi.waitFor(() =>
      expect(customOnlyContainer.querySelector('[role="alert"]')?.textContent).toContain(
        "登录失败，请稍后重试",
      ),
    );
  });
});

describe("侧栏用户设置菜单", () => {
  it("展示用户信息，并从弹出菜单进入团队管理或退出登录", () => {
    const openTeamCenter = vi.fn();
    const openTeamManagement = vi.fn();
    const signOut = vi.fn();
    const container = mount(
      <AccountMenu
        profile={developmentAccount}
        activeTeamName="测试团队"
        canManageActiveTeam
        onOpenTeamCenter={openTeamCenter}
        onOpenTeamManagement={openTeamManagement}
        onSignOut={signOut}
      />,
    );

    expect(container.querySelector(".account-menu-trigger")?.textContent).toContain("Hoox");
    act(() => container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    expect(container.querySelector('[aria-label="用户设置菜单"]')?.textContent).toContain(
      "dev-user-a@local.hoox",
    );

    const actions = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".account-menu-section button"),
    );
    act(() => actions.find((button) => button.textContent?.includes("管理当前团队"))?.click());
    expect(openTeamManagement).toHaveBeenCalledTimes(1);

    act(() => container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    const reopenedActions = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".account-menu-section button"),
    );
    act(() => reopenedActions.find((button) => button.textContent?.includes("退出登录"))?.click());
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(openTeamCenter).not.toHaveBeenCalled();
  });

  it("仅当服务端明确授予 canAccessAdmin 时在用户菜单显示「进入管理后台」入口", () => {
    const commonProps = {
      profile: developmentAccount,
      activeTeamName: "研发空间",
      canManageActiveTeam: false,
      onOpenTeamCenter: vi.fn(),
      onOpenTeamManagement: vi.fn(),
      onSignOut: vi.fn(),
    };

    const regular = mount(<AccountMenu {...commonProps} />);
    act(() => regular.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    expect(regular.querySelector('a[href="/admin/start"]')).toBeNull();
    expect(regular.textContent).not.toContain("进入管理后台");

    const admin = mount(<AccountMenu {...commonProps} canAccessAdmin />);
    act(() => admin.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    const adminLink = admin.querySelector<HTMLAnchorElement>('a[href="/admin/start"]');
    expect(adminLink).not.toBeNull();
    expect(adminLink?.textContent).toContain("进入管理后台");
  });

  it("登录界面不再展示内部实现脚注", async () => {
    const api: AccountAccessApi = {
      registerAccount: vi.fn(),
      loginAccount: vi.fn(),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [],
      })),
    };
    const container = mount(<AccountAccess api={api} onAuthenticated={vi.fn()} />);
    await vi.waitFor(() => expect(container.textContent).toContain("登录"));
    expect(container.textContent).not.toContain("内嵌身份模块");
  });
});
