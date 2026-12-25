import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  handler: vi.fn(async (_request: Request) => Response.json({ ok: true })),
  getSession: vi.fn(),
  getProviders: vi.fn<() => Promise<{ id: string }[]>>(),
}));

vi.mock("@hoox/identity", () => ({
  customIdentityProviderId: "custom",
  createEmbeddedBetterAuth: vi.fn(() => ({
    handler: authState.handler,
    api: { getSession: authState.getSession },
    $context: authState.getProviders().then((socialProviders) => ({ socialProviders })),
  })),
  emptyIdentityConfiguration: (registrationEnabled: boolean) => ({
    versionToken: 0,
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    smtpPort: 465,
    smtpSecure: true,
    smtpPasswordConfigured: false,
    registrationEnabled,
    phoneEnabled: false,
    smsWebhookSecretConfigured: false,
    providers: {
      google: { enabled: false, clientId: "", secretConfigured: false },
      github: { enabled: false, clientId: "", secretConfigured: false },
      wechat: { enabled: false, clientId: "", secretConfigured: false },
      qq: { enabled: false, clientId: "", secretConfigured: false },
    },
  }),
}));

import { createEmbeddedBetterAuth, type IdentityConfiguration } from "@hoox/identity";
import { createEmbeddedIdentityAuthService } from "./embedded-identity-auth.js";

const configuration = {
  versionToken: 2,
  emailPasswordEnabled: true,
  emailVerificationEnabled: true,
  emailFromAddress: "no-reply@example.com",
  emailFromName: "Hoox",
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpSecure: true,
  smtpUsername: "mailer@example.com",
  smtpPasswordConfigured: true,
  registrationEnabled: true,
  phoneEnabled: false,
  smsWebhookSecretConfigured: false,
  providers: {
    google: { enabled: false, clientId: "", secretConfigured: false },
    github: { enabled: false, clientId: "", secretConfigured: false },
    wechat: { enabled: false, clientId: "", secretConfigured: false },
    qq: { enabled: false, clientId: "", secretConfigured: false },
  },
} as const;

function fixture(
  identityConfiguration: IdentityConfiguration = configuration,
  options?: { useTrustedHost: boolean; trustedOrigins: readonly string[] },
) {
  const database = {
    query: vi.fn(async (_text: string, _values?: readonly unknown[]) => ({
      rows: [{ present: 1 }],
      rowCount: 1,
    })),
  };
  const localAccounts = {
    exchangeBetterAuthIdentity: vi.fn(async () => ({
      profile: { id: "user_1", displayName: "测试用户", email: "user@example.com" },
      accessToken: "hoox_session_test-token-with-more-than-thirty-two-characters",
      expiresAt: "2099-12-31T23:59:59.000Z",
    })),
  };
  const service = createEmbeddedIdentityAuthService({
    database: database as never,
    configurations: {
      read: vi.fn(async () => ({
        configuration: identityConfiguration,
        secrets: { providerSecrets: {}, smtpPassword: "smtp-password" },
      })),
      save: vi.fn(),
      registrationEnabledByDefault: vi.fn(async () => true),
    },
    localAccounts: localAccounts as never,
    baseURL: "https://hoox.example.com",
    secret: "test-better-auth-secret-at-least-thirty-two-bytes",
    ...options,
  });
  return { service, database, localAccounts };
}

beforeEach(() => {
  authState.handler.mockClear();
  authState.getSession.mockReset();
  authState.getProviders.mockReset().mockResolvedValue([]);
  vi.mocked(createEmbeddedBetterAuth)
    .mockReset()
    .mockImplementation(
      () =>
        ({
          handler: authState.handler,
          api: { getSession: authState.getSession },
          $context: authState.getProviders().then((socialProviders) => ({ socialProviders })),
        }) as never,
    );
});

it("Demo 根据可信 Host 生成认证地址且隔离未知 Host 和转发头", async () => {
  const primary = "https://hoox.example.com";
  const alias = "https://app.example.com";
  const { service } = fixture(configuration, {
    useTrustedHost: true,
    trustedOrigins: [primary, alias],
  });
  for (const [host, origin] of [
    ["app.example.com", alias],
    ["unknown.example.com", primary],
    ["app.example.com", alias],
  ]) {
    const response = await service.handle({
      method: "GET",
      path: "/api/auth/callback/custom",
      headers: new Headers({ host, "x-forwarded-host": "www.example.com" }),
    });
    expect(response.status).toBe(200);
    expect(authState.handler.mock.lastCall?.[0].url).toBe(`${origin}/api/auth/callback/custom`);
  }
  expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
  expect(createEmbeddedBetterAuth).toHaveBeenCalledWith(
    expect.objectContaining({ baseURL: alias, trustedOrigins: [primary, alias] }),
  );
});

describe("内嵌邮箱验证码边界", () => {
  it("只开放邮箱验证 OTP 路由并拒绝借插件启用密码外登录", async () => {
    const { service } = fixture();
    const passwordless = await service.handle({
      method: "POST",
      path: "/api/auth/sign-in/email-otp",
      headers: new Headers(),
      body: JSON.stringify({ email: "user@example.com", otp: "123456" }),
    });
    expect(passwordless.status).toBe(404);
    expect(authState.handler).not.toHaveBeenCalled();

    const defaultVerification = await service.handle({
      method: "POST",
      path: "/api/auth/send-verification-email",
      headers: new Headers(),
      body: JSON.stringify({ email: "user@example.com" }),
    });
    expect(defaultVerification.status).toBe(404);
    expect(authState.handler).not.toHaveBeenCalled();

    const wrongPurpose = await service.handle({
      method: "POST",
      path: "/api/auth/email-otp/send-verification-otp",
      headers: new Headers(),
      body: JSON.stringify({ email: "user@example.com", type: "sign-in" }),
    });
    expect(wrongPurpose.status).toBe(400);
    expect(authState.handler).not.toHaveBeenCalled();

    const verification = await service.handle({
      method: "POST",
      path: "/api/auth/email-otp/send-verification-otp",
      headers: new Headers({ "content-type": "application/json" }),
      body: JSON.stringify({ email: "user@example.com", type: "email-verification" }),
    });
    expect(verification.status).toBe(200);
    expect(authState.handler).toHaveBeenCalledOnce();
  });

  it("按收件邮箱限制验证码重发频率且限流键不保存明文邮箱", async () => {
    const { service, database } = fixture();
    database.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const response = await service.handle({
      method: "POST",
      path: "/api/auth/email-otp/send-verification-otp",
      headers: new Headers({ "content-type": "application/json" }),
      body: JSON.stringify({ email: "user@example.com", type: "email-verification" }),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(authState.handler).not.toHaveBeenCalled();
    const rateLimitCall = database.query.mock.calls[0];
    expect(String(rateLimitCall?.[0])).toContain("better_auth_rate_limits");
    expect(rateLimitCall?.[1]?.[0]).not.toContain("user@example.com");
  });

  it.each([false, true])("没有保存过设置时按部署默认值决定开放注册：%s", async (open) => {
    const service = createEmbeddedIdentityAuthService({
      database: {} as never,
      configurations: {
        read: vi.fn(async () => undefined),
        save: vi.fn(),
        registrationEnabledByDefault: vi.fn(async () => open),
      },
      localAccounts: {} as never,
      baseURL: "https://hoox.example.com",
      secret: "test-better-auth-secret-at-least-thirty-two-bytes",
    });
    await expect(service.publicConfiguration()).resolves.toMatchObject({
      registrationEnabled: open,
    });
  });

  it("拒绝为未验证的邮箱密码身份交换 Hoox 会话", async () => {
    const { service, database, localAccounts } = fixture();
    authState.getSession.mockResolvedValue({
      user: {
        id: "better_user_1",
        name: "测试用户",
        email: "user@example.com",
        emailVerified: false,
      },
    });

    await expect(service.exchange(new Headers())).rejects.toMatchObject({ kind: "unauthorized" });
    expect(database.query).toHaveBeenCalledWith(
      "SELECT 1 FROM better_auth_accounts WHERE user_id=$1 AND provider_id='credential' LIMIT 1",
      ["better_user_1"],
    );
    expect(localAccounts.exchangeBetterAuthIdentity).not.toHaveBeenCalled();
  });

  it("允许已验证身份和不使用密码凭据的第三方身份完成交换", async () => {
    const { service, database, localAccounts } = fixture();
    authState.getSession.mockResolvedValue({
      user: {
        id: "better_user_2",
        name: "第三方用户",
        email: "social@example.com",
        emailVerified: false,
      },
    });
    database.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    await expect(service.exchange(new Headers())).resolves.toMatchObject({
      profile: { email: "user@example.com" },
    });
    expect(localAccounts.exchangeBetterAuthIdentity).toHaveBeenCalledWith({
      id: "better_user_2",
      name: "第三方用户",
      email: "social@example.com",
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function oidcConfiguration(
  versionToken: number,
  overrides: Partial<NonNullable<IdentityConfiguration["customOidc"]>> = {},
): IdentityConfiguration {
  return {
    ...configuration,
    versionToken,
    customOidc: {
      enabled: true,
      disableBuiltinLogin: true,
      protocol: "oidc",
      issuerUrl: `https://idp-v${versionToken}.example.invalid`,
      displayName: `身份源 v${versionToken}`,
      clientId: `client-v${versionToken}`,
      scopes: ["openid"],
      secretConfigured: true,
      ...overrides,
    },
  };
}

function customSignIn(service: ReturnType<typeof createEmbeddedIdentityAuthService>) {
  return service.handle({
    method: "POST",
    path: "/api/auth/sign-in/social",
    headers: new Headers({ "content-type": "application/json" }),
    body: JSON.stringify({ provider: "custom" }),
  });
}

function customCallback(service: ReturnType<typeof createEmbeddedIdentityAuthService>) {
  return service.handle({
    method: "GET",
    path: "/api/auth/callback/custom?code=auth-code&state=state-1",
    headers: new Headers(),
  });
}

describe("自定义 OIDC 发现重试与配置版本并发", () => {
  it("自定义 OIDC 发现失败后仅对自定义登录流量限频重试，同一版本恢复后继续复用", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    authState.getProviders.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "custom" }]);
    const { service } = fixture({
      ...configuration,
      customOidc: {
        enabled: true,
        disableBuiltinLogin: true,
        protocol: "oidc",
        issuerUrl: "https://idp.example.invalid",
        displayName: "测试身份源",
        clientId: "client-fixture",
        scopes: ["openid"],
        secretConfigured: true,
      },
    });
    const signIn = (provider: string) =>
      service.handle({
        method: "POST",
        path: "/api/auth/sign-in/social",
        headers: new Headers({ "content-type": "application/json" }),
        body: JSON.stringify({ provider }),
      });
    await signIn("custom");
    await signIn("custom");
    expect(createEmbeddedBetterAuth).toHaveBeenCalledOnce();

    clock.mockReturnValue(31_000);
    await service.publicConfiguration();
    await signIn("github");
    expect(createEmbeddedBetterAuth).toHaveBeenCalledOnce();

    await Promise.all([signIn("custom"), signIn("custom")]);
    expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
    expect(vi.mocked(createEmbeddedBetterAuth).mock.calls[1]?.[0]).toEqual(
      vi.mocked(createEmbeddedBetterAuth).mock.calls[0]?.[0],
    );
    clock.mockReturnValue(300_000);
    await signIn("custom");
    expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
  });

  it("重试窗口打开时并发登录与回调只触发一次同版本发现，且均由恢复后的新实例处理", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);

    const v2 = oidcConfiguration(2);
    const firstContext = createDeferred<{ socialProviders: { id: string }[] }>();
    const secondContext = createDeferred<{ socialProviders: { id: string }[] }>();
    let instanceCounter = 0;

    vi.mocked(createEmbeddedBetterAuth).mockImplementation((options) => {
      instanceCounter += 1;
      const instanceId = instanceCounter;
      const $context = instanceId === 1 ? firstContext.promise : secondContext.promise;
      return {
        handler: async (request: Request) => {
          const path = new URL(request.url).pathname;
          return Response.json({
            instanceId,
            versionToken: options.configuration.versionToken,
            issuerUrl: options.configuration.customOidc?.issuerUrl ?? null,
            path,
          });
        },
        api: { getSession: authState.getSession },
        $context,
      } as never;
    });

    const read = vi.fn(async () => ({
      configuration: v2,
      secrets: { providerSecrets: {} },
    }));
    const service = createEmbeddedIdentityAuthService({
      database: { query: vi.fn() } as never,
      configurations: { read, save: vi.fn(), registrationEnabledByDefault: vi.fn() },
      localAccounts: { exchangeBetterAuthIdentity: vi.fn() } as never,
      baseURL: "https://hoox.example.com",
      secret: "test-better-auth-secret-at-least-thirty-two-bytes",
    });

    // 首次请求触发 v2 实例 #1，其 OIDC 发现随后以异常失败（进入 30s 退避窗口）。
    const initial = await (await customSignIn(service)).json();
    expect(initial).toEqual({
      instanceId: 1,
      versionToken: 2,
      issuerUrl: "https://idp-v2.example.invalid",
      path: "/api/auth/sign-in/social",
    });
    firstContext.reject(new Error("discovery unreachable"));
    await Promise.resolve();
    await Promise.resolve();

    // 退避窗口未到：并发登录与回调都继续复用实例 #1。
    vi.setSystemTime(30_999);
    const [earlyLogin, earlyCallback] = await Promise.all([
      customSignIn(service).then((response) => response.json() as Promise<{ instanceId: number }>),
      customCallback(service).then(
        (response) => response.json() as Promise<{ instanceId: number }>,
      ),
    ]);
    expect(earlyLogin.instanceId).toBe(1);
    expect(earlyCallback.instanceId).toBe(1);
    expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(1);

    // 退避窗口打开：两个并发自定义流量只重建一次（实例 #2），且两条请求都落在实例 #2 上。
    vi.setSystemTime(31_000);
    const gateA = createDeferred<{
      configuration: IdentityConfiguration;
      secrets: { providerSecrets: Record<string, string> };
    }>();
    const gateB = createDeferred<{
      configuration: IdentityConfiguration;
      secrets: { providerSecrets: Record<string, string> };
    }>();
    read.mockReturnValueOnce(gateA.promise).mockReturnValueOnce(gateB.promise);
    const retryLoginPromise = customSignIn(service);
    const retryCallbackPromise = customCallback(service);
    gateA.resolve({ configuration: v2, secrets: { providerSecrets: {} } });
    gateB.resolve({ configuration: v2, secrets: { providerSecrets: {} } });

    const [retryLogin, retryCallback] = await Promise.all([
      retryLoginPromise.then((response) => response.json()),
      retryCallbackPromise.then((response) => response.json()),
    ]);
    expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
    expect(retryLogin).toEqual({
      instanceId: 2,
      versionToken: 2,
      issuerUrl: "https://idp-v2.example.invalid",
      path: "/api/auth/sign-in/social",
    });
    expect(retryCallback).toEqual({
      instanceId: 2,
      versionToken: 2,
      issuerUrl: "https://idp-v2.example.invalid",
      path: "/api/auth/callback/custom",
    });

    // 实例 #2 发现成功后，后续即使远超 30s 也不再重建。
    secondContext.resolve({ socialProviders: [{ id: "custom" }] });
    await Promise.resolve();
    vi.setSystemTime(600_000);
    const afterRecovery = (await (await customCallback(service)).json()) as { instanceId: number };
    expect(afterRecovery.instanceId).toBe(2);
    expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      label: "关闭自定义 OIDC",
      nextConfig: oidcConfiguration(3, { enabled: false }),
      expectedEnabled: false,
      expectedIssuer: "https://idp-v3.example.invalid",
    },
    {
      label: "替换为新 OIDC 身份源",
      nextConfig: oidcConfiguration(3, {
        enabled: true,
        issuerUrl: "https://idp-replaced.example.invalid",
        clientId: "client-replaced",
      }),
      expectedEnabled: true,
      expectedIssuer: "https://idp-replaced.example.invalid",
    },
  ])(
    "挂起的旧版本发现等待与$label交错后，挂起请求与后续登录回调均绑定新版本",
    async ({ nextConfig, expectedEnabled, expectedIssuer }) => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000);

      const v2 = oidcConfiguration(2);
      const staleDiscovery = createDeferred<{ socialProviders: { id: string }[] }>();
      let currentConfig: IdentityConfiguration = v2;
      let instanceCounter = 0;

      vi.mocked(createEmbeddedBetterAuth).mockImplementation((options) => {
        instanceCounter += 1;
        const instanceId = instanceCounter;
        const cfg = options.configuration;
        return {
          handler: async (request: Request) =>
            Response.json(
              {
                instanceId,
                versionToken: cfg.versionToken,
                enabled: cfg.customOidc?.enabled ?? false,
                issuerUrl: cfg.customOidc?.issuerUrl ?? null,
                path: new URL(request.url).pathname,
              },
              { status: cfg.customOidc?.enabled ? 200 : 404 },
            ),
          api: { getSession: authState.getSession },
          $context:
            cfg.versionToken === 2
              ? staleDiscovery.promise
              : Promise.resolve({
                  socialProviders: cfg.customOidc?.enabled ? [{ id: "custom" }] : [],
                }),
        } as never;
      });

      const service = createEmbeddedIdentityAuthService({
        database: { query: vi.fn() } as never,
        configurations: {
          read: vi.fn(async () => ({
            configuration: currentConfig,
            secrets: { providerSecrets: {} },
          })),
          save: vi.fn(),
          registrationEnabledByDefault: vi.fn(async () => true),
        },
        localAccounts: { exchangeBetterAuthIdentity: vi.fn() } as never,
        baseURL: "https://hoox.example.com",
        secret: "test-better-auth-secret-at-least-thirty-two-bytes",
      });

      // 预热 v2，此时 staleDiscovery 仍处于 pending。
      const warmup = await customSignIn(service);
      expect(await warmup.json()).toMatchObject({ instanceId: 1, versionToken: 2, enabled: true });

      // 请求 A 读到 v2 后挂起在 await current.retryDiscoveryAt。
      const inFlightRetry = customSignIn(service);
      await Promise.resolve();

      // 期间管理员切换到 v3，请求 B 率先加载并缓存 v3。
      currentConfig = nextConfig;
      const switched = await customSignIn(service);
      expect(switched.status).toBe(expectedEnabled ? 200 : 404);
      expect(await switched.json()).toMatchObject({
        instanceId: 2,
        versionToken: 3,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });

      // 即使时钟越过旧重试窗口后 staleDiscovery 才失败，请求 A 也不得重建 v2，必须落到 v3。
      vi.setSystemTime(60_000);
      staleDiscovery.resolve({ socialProviders: [] });
      const inFlightResponse = await inFlightRetry;
      expect(inFlightResponse.status).toBe(expectedEnabled ? 200 : 404);
      expect(await inFlightResponse.json()).toMatchObject({
        instanceId: 2,
        versionToken: 3,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });
      expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);

      // 后续登录与回调都保持绑定 v3，不回退到 v2。
      const nextLogin = await customSignIn(service);
      const nextCallback = await customCallback(service);
      expect(await nextLogin.json()).toMatchObject({
        instanceId: 2,
        versionToken: 3,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });
      expect(await nextCallback.json()).toMatchObject({
        instanceId: 2,
        versionToken: 3,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });
      expect((await service.publicConfiguration()).versionToken).toBe(3);
      expect(createEmbeddedBetterAuth).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    {
      label: "关闭自定义 OIDC",
      v2: oidcConfiguration(2, {
        enabled: false,
        issuerUrl: "https://idp-v2-disabled.example.invalid",
      }),
      expectedStatus: 404,
      expectedEnabled: false,
      expectedIssuer: "https://idp-v2-disabled.example.invalid",
    },
    {
      label: "替换为新 OIDC 身份源",
      v2: oidcConfiguration(2, {
        enabled: true,
        issuerUrl: "https://idp-v2-replaced.example.invalid",
        clientId: "client-v2-replaced",
      }),
      expectedStatus: 200,
      expectedEnabled: true,
      expectedIssuer: "https://idp-v2-replaced.example.invalid",
    },
  ])(
    "挂起的旧版本配置读取晚于$label完成后，只构建最新版本的认证实例",
    async ({ v2, expectedStatus, expectedEnabled, expectedIssuer }) => {
      const v1 = oidcConfiguration(1);
      const staleRead = createDeferred<{
        configuration: IdentityConfiguration;
        secrets: { providerSecrets: Record<string, string> };
      }>();
      const createdVersions: number[] = [];

      vi.mocked(createEmbeddedBetterAuth).mockImplementation((options) => {
        const cfg = options.configuration;
        createdVersions.push(cfg.versionToken);
        return {
          handler: async (request: Request) =>
            Response.json(
              {
                versionToken: cfg.versionToken,
                enabled: cfg.customOidc?.enabled ?? false,
                issuerUrl: cfg.customOidc?.issuerUrl ?? null,
                path: new URL(request.url).pathname,
              },
              { status: cfg.customOidc?.enabled ? 200 : 404 },
            ),
          api: { getSession: authState.getSession },
          $context: Promise.resolve({
            socialProviders: cfg.customOidc?.enabled ? [{ id: "custom" }] : [],
          }),
        } as never;
      });

      const read = vi
        .fn<
          () => Promise<{
            configuration: IdentityConfiguration;
            secrets: { providerSecrets: Record<string, string> };
          }>
        >()
        .mockReturnValueOnce(staleRead.promise)
        .mockResolvedValue({ configuration: v2, secrets: { providerSecrets: {} } });

      const service = createEmbeddedIdentityAuthService({
        database: { query: vi.fn() } as never,
        configurations: { read, save: vi.fn(), registrationEnabledByDefault: vi.fn() },
        localAccounts: { exchangeBetterAuthIdentity: vi.fn() } as never,
        baseURL: "https://hoox.example.com",
        secret: "test-better-auth-secret-at-least-thirty-two-bytes",
      });

      // 请求 A 发起读取但挂起，尚未拿到快照。
      const slowRequest = customSignIn(service);
      // 期间配置已切换为 v2，请求 B 先完成并生效。
      const freshResponse = await customSignIn(service);
      expect(freshResponse.status).toBe(expectedStatus);
      expect(await freshResponse.json()).toMatchObject({
        versionToken: 2,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });

      // 放行迟到的 v1 读取。
      staleRead.resolve({ configuration: v1, secrets: { providerSecrets: {} } });
      const slowResponse = await slowRequest;
      expect(slowResponse.status).toBe(expectedStatus);
      expect(await slowResponse.json()).toMatchObject({
        versionToken: 2,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
      });

      // 后续登录、回调与公开配置不得继续停留在旧版本 v1。
      const afterLogin = await customSignIn(service);
      const afterCallback = await customCallback(service);
      expect(afterLogin.status).toBe(expectedStatus);
      expect(await afterLogin.json()).toEqual({
        versionToken: 2,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
        path: "/api/auth/sign-in/social",
      });
      expect(afterCallback.status).toBe(expectedStatus);
      expect(await afterCallback.json()).toEqual({
        versionToken: 2,
        enabled: expectedEnabled,
        issuerUrl: expectedIssuer,
        path: "/api/auth/callback/custom",
      });
      expect((await service.publicConfiguration()).versionToken).toBe(2);
      expect(createdVersions).toEqual([2]);
    },
  );
});
