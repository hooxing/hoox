import { getSchema } from "better-auth/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mailer = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(async () => ({ accepted: ["user@example.com"] })),
}));

vi.mock("nodemailer", () => ({
  createTransport: (options: unknown) => {
    mailer.createTransport(options);
    return { sendMail: mailer.sendMail };
  },
}));

import {
  createEmbeddedBetterAuthOptions,
  decryptIdentitySecrets,
  emptyIdentityConfiguration,
  encryptIdentitySecrets,
  hydrateIdentityConfiguration,
  normalizeEditableIdentityConfiguration,
} from "./index.js";

const secret = "test-better-auth-secret-at-least-thirty-two-bytes";

beforeEach(() => {
  mailer.createTransport.mockClear();
  mailer.sendMail.mockClear();
});

describe("身份配置", () => {
  it("默认仅启用邮箱密码且不启用外部身份源", () => {
    expect(emptyIdentityConfiguration()).toMatchObject({
      versionToken: 0,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      registrationEnabled: true,
      phoneEnabled: false,
      providers: {
        google: { enabled: false, secretConfigured: false },
        github: { enabled: false, secretConfigured: false },
        wechat: { enabled: false, secretConfigured: false },
        qq: { enabled: false, secretConfigured: false },
      },
    });
  });

  it("读取旧身份配置时补齐关闭邮箱验证的兼容默认值", () => {
    expect(
      hydrateIdentityConfiguration({
        versionToken: 3,
        emailPasswordEnabled: true,
        registrationEnabled: true,
        phoneEnabled: false,
        smsWebhookSecretConfigured: false,
        providers: emptyIdentityConfiguration().providers,
      }),
    ).toMatchObject({
      versionToken: 3,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordConfigured: false,
    });
  });

  it("保留未替换的秘密并拒绝启用不完整 Provider", () => {
    const current = { providerSecrets: { github: "old-secret" } } as const;
    const result = normalizeEditableIdentityConfiguration(
      {
        expectedVersionToken: 3,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        registrationEnabled: false,
        phoneEnabled: false,
        providers: {
          google: { enabled: false, clientId: "" },
          github: { enabled: true, clientId: "github-client" },
          wechat: { enabled: false, clientId: "" },
          qq: { enabled: false, clientId: "" },
        },
      },
      current,
    );
    expect(result.configuration.versionToken).toBe(4);
    expect(result.configuration.providers.github.secretConfigured).toBe(true);
    expect(result.secrets.providerSecrets.github).toBe("old-secret");
    expect(() =>
      normalizeEditableIdentityConfiguration(
        {
          expectedVersionToken: 0,
          emailPasswordEnabled: true,
          emailVerificationEnabled: false,
          smtpPort: 465,
          smtpSecure: true,
          registrationEnabled: true,
          phoneEnabled: false,
          providers: {
            google: { enabled: true, clientId: "google-client" },
            github: { enabled: false, clientId: "" },
            wechat: { enabled: false, clientId: "" },
            qq: { enabled: false, clientId: "" },
          },
        },
        { providerSecrets: {} },
      ),
    ).toThrow("IDENTITY_PROVIDER_INCOMPLETE:google");
  });

  it("使用部署秘密加密 Provider 凭据且密文不包含明文", () => {
    const values = {
      providerSecrets: { google: "google-client-secret" },
      smtpPassword: "smtp-secret",
      smsWebhookSecret: "sms-secret",
    } as const;
    const encrypted = encryptIdentitySecrets(secret, values);
    expect(Buffer.from(encrypted.ciphertext).toString("utf8")).not.toContain(
      "google-client-secret",
    );
    expect(decryptIdentitySecrets(secret, encrypted)).toEqual(values);
    expect(() => decryptIdentitySecrets(`${secret}-wrong`, encrypted)).toThrow();
  });

  it("邮箱验证码要求完整 SMTP 配置并保留未替换的密码", () => {
    const base = {
      expectedVersionToken: 0,
      emailPasswordEnabled: true,
      emailVerificationEnabled: true,
      emailFromAddress: "NO-REPLY@Example.com",
      emailFromName: "Hoox 通知",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpSecure: true,
      smtpUsername: "mailer@example.com",
      registrationEnabled: true,
      phoneEnabled: false,
      providers: {
        google: { enabled: false, clientId: "" },
        github: { enabled: false, clientId: "" },
        wechat: { enabled: false, clientId: "" },
        qq: { enabled: false, clientId: "" },
      },
    } as const;
    const normalized = normalizeEditableIdentityConfiguration(base, {
      providerSecrets: {},
      smtpPassword: "existing-password",
    });
    expect(normalized.configuration).toMatchObject({
      emailVerificationEnabled: true,
      emailFromAddress: "no-reply@example.com",
      smtpPasswordConfigured: true,
    });
    expect(normalized.secrets.smtpPassword).toBe("existing-password");
    const { smtpUsername: _smtpUsername, ...incomplete } = base;
    expect(() =>
      normalizeEditableIdentityConfiguration(incomplete, { providerSecrets: {} }),
    ).toThrow("IDENTITY_EMAIL_DELIVERY_INCOMPLETE");
  });

  it("邮箱验证码使用加密保存的 SMTP 密码发送且未启用时把邮箱标记为已验证", async () => {
    const enabled = normalizeEditableIdentityConfiguration(
      {
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: true,
        emailFromAddress: "no-reply@example.com",
        emailFromName: "Hoox",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "mailer@example.com",
        smtpPassword: "smtp-password",
        registrationEnabled: true,
        phoneEnabled: false,
        providers: {
          google: { enabled: false, clientId: "" },
          github: { enabled: false, clientId: "" },
          wechat: { enabled: false, clientId: "" },
          qq: { enabled: false, clientId: "" },
        },
      },
      { providerSecrets: {} },
    );
    const options = createEmbeddedBetterAuthOptions({
      database: {} as never,
      baseURL: "http://127.0.0.1:3001",
      secret,
      configuration: enabled.configuration,
      secrets: enabled.secrets,
    });
    expect(options.emailAndPassword?.requireEmailVerification).toBe(true);
    expect(mailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.example.com", port: 465, secure: true }),
    );
    const emailPlugin = (
      options.plugins as readonly {
        readonly id: string;
        readonly options?: {
          readonly rateLimit?: { readonly window: number; readonly max: number };
          readonly sendVerificationOTP?: (input: {
            readonly email: string;
            readonly otp: string;
            readonly type: "email-verification";
          }) => Promise<void>;
        };
      }[]
    ).find((plugin) => plugin.id === "email-otp");
    expect(emailPlugin?.options).toMatchObject({ rateLimit: { window: 60, max: 1 } });
    await emailPlugin?.options?.sendVerificationOTP?.({
      email: "user@example.com",
      otp: "123456",
      type: "email-verification",
    });
    expect(mailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { address: "no-reply@example.com", name: "Hoox" },
        to: "user@example.com",
        subject: "Hoox 邮箱验证码",
      }),
    );

    const disabledOptions = createEmbeddedBetterAuthOptions({
      database: {} as never,
      baseURL: "http://127.0.0.1:3001",
      secret,
      configuration: emptyIdentityConfiguration(),
      secrets: { providerSecrets: {} },
    });
    await expect(
      disabledOptions.databaseHooks?.user?.create?.before?.({ emailVerified: false } as never),
    ).resolves.toMatchObject({ data: { emailVerified: true } });
  });

  it("只有实际邮箱 OTP 验证回调才写邮箱证明，不信用兼容注册标志", async () => {
    const query = vi.fn(async () => ({ rowCount: 1 }));
    const built = createEmbeddedBetterAuthOptions({
      database: { query } as never,
      baseURL: "https://app.example.invalid",
      secret,
      configuration: {
        ...emptyIdentityConfiguration(),
        emailVerificationEnabled: true,
        emailFromAddress: "no-reply@example.invalid",
        smtpHost: "smtp.example.invalid",
        smtpUsername: "mailer@example.invalid",
      },
      secrets: { providerSecrets: {}, smtpPassword: "synthetic-smtp-password" },
    });
    const user = {
      id: "auth_subject",
      email: "buyer@example.invalid",
      emailVerified: true,
      name: "采购员",
      createdAt: new Date(0),
      updatedAt: new Date(1),
    };
    const callback = built.emailVerification.afterEmailVerification;
    await callback(user, undefined);
    await callback(user, new Request("https://app.example.invalid/api/auth/verify-email"));
    await callback(
      user,
      new Request("https://app.example.invalid/api/auth/email-otp/verify-email"),
    );
    expect(query).not.toHaveBeenCalled();
    const verify = new Request("https://app.example.invalid/api/auth/email-otp/verify-email", {
      method: "POST",
    });
    await callback({ ...user, emailVerified: false }, verify);
    expect(query).not.toHaveBeenCalled();
    await callback(user, verify);
    expect(query).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("better_auth_mailbox_proofs"),
      [user.id, user.email, user.updatedAt],
    );
  });

  it("手机号登录只接受公网 HTTPS 短信 Webhook", () => {
    const base = {
      expectedVersionToken: 0,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      registrationEnabled: true,
      phoneEnabled: true,
      providers: {
        google: { enabled: false, clientId: "" },
        github: { enabled: false, clientId: "" },
        wechat: { enabled: false, clientId: "" },
        qq: { enabled: false, clientId: "" },
      },
    } as const;
    expect(() =>
      normalizeEditableIdentityConfiguration(
        { ...base, smsWebhookUrl: "http://127.0.0.1/sms" },
        { providerSecrets: {} },
      ),
    ).toThrow("IDENTITY_SMS_WEBHOOK_URL_INVALID");
    expect(
      normalizeEditableIdentityConfiguration(
        { ...base, smsWebhookUrl: "https://sms.example.invalid/send" },
        { providerSecrets: {} },
      ).configuration.smsWebhookUrl,
    ).toBe("https://sms.example.invalid/send");
  });

  const customOidc = {
    enabled: true,
    displayName: "北岸物流账号",
    protocol: "oidc" as const,
    issuerUrl: "https://login.example.invalid/realms/warehouse",
    scopes: ["profile", "email"],
    clientId: "warehouse-portal",
    clientSecret: "oidc-client-placeholder",
    disableBuiltinLogin: true,
  };
  const editable = {
    expectedVersionToken: 0,
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    smtpPort: 465,
    smtpSecure: true,
    registrationEnabled: true,
    phoneEnabled: false,
    providers: emptyIdentityConfiguration().providers,
  };

  it("自定义 OIDC 使用发现文档、PKCE 和已验证 ID Token；密钥只进入加密配置", async () => {
    const normalized = normalizeEditableIdentityConfiguration(
      { ...editable, customOidc },
      { providerSecrets: {} },
    );
    expect(normalized.configuration.customOidc).toMatchObject({
      scopes: ["openid", "profile", "email"],
      secretConfigured: true,
    });
    expect(normalized.configuration.customOidc).not.toHaveProperty("clientSecret");
    const encrypted = encryptIdentitySecrets(secret, normalized.secrets);
    expect(Buffer.from(encrypted.ciphertext).includes(customOidc.clientSecret)).toBe(false);
    expect(decryptIdentitySecrets(secret, encrypted).customOidcSecret).toBe(
      customOidc.clientSecret,
    );
    const { clientSecret: _omitted, ...sameProvider } = customOidc;
    const update = (source: typeof sameProvider) =>
      normalizeEditableIdentityConfiguration(
        { ...editable, customOidc: source },
        normalized.secrets,
        normalized.configuration.customOidc,
      );
    expect(update({ ...sameProvider, displayName: "北岸企业登录" }).secrets.customOidcSecret).toBe(
      customOidc.clientSecret,
    );
    expect(() =>
      update({ ...sameProvider, issuerUrl: "https://accounts.example.invalid/realms/warehouse" }),
    ).toThrow("IDENTITY_CUSTOM_PROVIDER_INCOMPLETE");
    expect(() => update({ ...sameProvider, issuerUrl: "https://127.0.0.1/oidc" })).toThrow(
      "IDENTITY_CUSTOM_URL_INVALID",
    );
    const config = createEmbeddedBetterAuthOptions({
      baseURL: "https://portal.example.invalid",
      secret,
      database: {} as never,
      ...normalized,
    });
    expect(config.emailAndPassword.enabled).toBe(false);
    expect(config.account.accountLinking).toMatchObject({ disableImplicitLinking: true });
    const plugins = config.plugins as unknown as readonly {
      id: string;
      options?: {
        config?: Array<{
          getUserInfo(tokens: { idToken?: string }): Promise<unknown>;
        }>;
      };
    }[];
    const provider = plugins.find((plugin) => plugin.id === "generic-oauth")?.options?.config?.[0];
    expect(provider).toMatchObject({
      providerId: "custom",
      pkce: true,
      requireIdTokenVerification: true,
      discoveryUrl: `${customOidc.issuerUrl}/.well-known/openid-configuration`,
    });
    await expect(provider?.getUserInfo({})).resolves.toBeNull();
    const differentIssuer = Buffer.from(
      JSON.stringify({ iss: "https://accounts.example.invalid", sub: "warehouse-manager" }),
    ).toString("base64url");
    await expect(
      provider?.getUserInfo({ idToken: `header.${differentIssuer}.signature` }),
    ).resolves.toBeNull();
  });

  it("标准 OAuth 2.0 需要明确端点，不信任资料中的未验证邮箱", async () => {
    const provider = {
      enabled: true,
      displayName: "北岸合作伙伴",
      protocol: "oauth2" as const,
      authorizationUrl: "https://partners.example.invalid/authorize",
      tokenUrl: "https://partners.example.invalid/token",
      userInfoUrl: "https://partners.example.invalid/me",
      clientId: "partners-portal",
      clientSecret: "oauth-client-placeholder",
      scopes: ["profile"],
      disableBuiltinLogin: false,
    };
    const normalized = normalizeEditableIdentityConfiguration(
      { ...editable, customOidc: provider },
      { providerSecrets: {} },
    );
    const config = createEmbeddedBetterAuthOptions({
      baseURL: "https://portal.example.invalid",
      secret,
      database: {} as never,
      ...normalized,
    });
    expect(config.emailAndPassword.enabled).toBe(true);
    const plugins = config.plugins as unknown as readonly {
      id: string;
      options?: {
        config?: Array<{
          getUserInfo(tokens: { accessToken: string }): Promise<unknown>;
        }>;
      };
    }[];
    const runtime = plugins.find((plugin) => plugin.id === "generic-oauth")?.options?.config?.[0];
    expect(runtime).toMatchObject({
      providerId: "custom",
      authorizationUrl: provider.authorizationUrl,
      tokenUrl: provider.tokenUrl,
      pkce: true,
    });
    const fetch = vi.fn(async () =>
      Response.json({
        id: "partner-103",
        name: "华北渠道经理",
        email: "orders@example.invalid",
        email_verified: true,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(
        runtime?.getUserInfo({ accessToken: "oauth-token-placeholder" }),
      ).resolves.toMatchObject({
        name: "华北渠道经理",
        emailVerified: false,
        email: expect.stringMatching(/@identity\.hoox\.invalid$/u),
      });
      expect(fetch).toHaveBeenCalledWith(
        provider.userInfoUrl,
        expect.objectContaining({ redirect: "error" }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("关闭注册时禁止邮箱、OAuth 和手机号隐式创建用户", async () => {
    const database = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    };
    const { configuration, secrets } = normalizeEditableIdentityConfiguration(
      {
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        registrationEnabled: false,
        customOidc: { ...customOidc, disableBuiltinLogin: false },
        phoneEnabled: true,
        smsWebhookUrl: "https://sms.example.invalid/send",
        providers: {
          google: { enabled: true, clientId: "google-client" },
          github: { enabled: false, clientId: "" },
          wechat: { enabled: false, clientId: "" },
          qq: { enabled: true, clientId: "qq-client" },
        },
      },
      { providerSecrets: { google: "google-secret", qq: "qq-secret" } },
    );
    const options = createEmbeddedBetterAuthOptions({
      database: database as never,
      baseURL: "http://127.0.0.1:3001",
      secret,
      configuration,
      secrets,
    });
    expect(options.emailAndPassword?.disableSignUp).toBe(true);
    expect(options.socialProviders?.google).toMatchObject({ disableImplicitSignUp: true });
    const plugins = options.plugins as unknown as readonly {
      readonly id: string;
      readonly options?: {
        readonly config?: readonly { readonly disableImplicitSignUp?: boolean }[];
        readonly signUpOnVerification?: unknown;
        readonly sendOTP?: (input: {
          readonly phoneNumber: string;
          readonly code: string;
        }) => Promise<void>;
      };
    }[];
    expect(plugins.find((plugin) => plugin.id === "generic-oauth")?.options?.config).toEqual([
      expect.objectContaining({ providerId: "custom", disableSignUp: true }),
      expect.objectContaining({ providerId: "qq", disableImplicitSignUp: true }),
    ]);
    const phone = plugins.find((plugin) => plugin.id === "phone-number");
    expect(phone?.options?.signUpOnVerification).toBeUndefined();
    await expect(
      phone?.options?.sendOTP?.({ phoneNumber: "+8613800138000", code: "123456" }),
    ).rejects.toThrow("PHONE_REGISTRATION_DISABLED");
    expect(database.query).toHaveBeenCalledWith(
      "SELECT 1 FROM better_auth_users WHERE phone_number=$1 LIMIT 1",
      ["+8613800138000"],
    );
  });

  it("生成与固定 PostgreSQL 迁移一致的 Better Auth 表和字段", () => {
    const configuration = normalizeEditableIdentityConfiguration(
      {
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        registrationEnabled: true,
        phoneEnabled: true,
        smsWebhookUrl: "https://sms.example.invalid/send",
        providers: {
          google: { enabled: false, clientId: "" },
          github: { enabled: false, clientId: "" },
          wechat: { enabled: false, clientId: "" },
          qq: { enabled: false, clientId: "" },
        },
      },
      { providerSecrets: {} },
    ).configuration;
    const schema = getSchema(
      createEmbeddedBetterAuthOptions({
        database: {} as never,
        baseURL: "http://127.0.0.1:3001",
        secret,
        configuration,
        secrets: { providerSecrets: {} },
      }),
    );
    expect(Object.keys(schema)).toEqual([
      "better_auth_users",
      "better_auth_sessions",
      "better_auth_accounts",
      "better_auth_verifications",
      "better_auth_rate_limits",
    ]);
    expect(Object.keys(schema.better_auth_users?.fields ?? {})).toContain("phone_number");
    expect(Object.keys(schema.better_auth_accounts?.fields ?? {})).toContain("scope");
    expect(Object.keys(schema.better_auth_rate_limits?.fields ?? {})).toEqual([
      "key",
      "count",
      "last_request",
    ]);
  });
});
