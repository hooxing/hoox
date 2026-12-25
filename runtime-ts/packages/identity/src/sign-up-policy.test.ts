import { memoryAdapter } from "better-auth/adapters/memory";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("nodemailer", () => ({
  createTransport: () => ({
    sendMail: async (message: { readonly text?: string; readonly html?: string }) => {
      sentMail.push(`${message.text ?? ""}${message.html ?? ""}`);
      return { accepted: ["someone@example.com"] };
    },
  }),
}));

const sentMail: string[] = [];

import {
  createEmbeddedBetterAuth,
  emptyIdentityConfiguration,
  type IdentityConfiguration,
  type IdentityConfigurationSecrets,
  type IdentityProviderKey,
  identityProviderKeys,
} from "./index.js";

const baseURL = "https://hoox.example.invalid";
const secret = "test-better-auth-secret-at-least-thirty-two-bytes";
const password = "correct-horse-battery-staple";
const phone = "+8613800000000";
let smsCodes: string[] = [];
let requests = 0;

interface Tables {
  [model: string]: Array<Record<string, unknown>>;
}

function tables(): Tables {
  return {
    better_auth_users: [],
    better_auth_sessions: [],
    better_auth_accounts: [],
    better_auth_verifications: [],
    better_auth_rate_limits: [],
  };
}

const secrets: IdentityConfigurationSecrets = {
  providerSecrets: { google: "s", github: "s", wechat: "s", qq: "s" },
  customOidcSecret: "s",
  smtpPassword: "s",
};

function configuration(input: {
  readonly registrationEnabled: boolean;
  readonly disableBuiltinLogin?: boolean;
}): IdentityConfiguration {
  return {
    ...emptyIdentityConfiguration(input.registrationEnabled),
    versionToken: 1,
    emailVerificationEnabled: true,
    emailFromAddress: "no-reply@example.com",
    smtpHost: "smtp.example.com",
    smtpUsername: "mailer",
    smtpPasswordConfigured: true,
    phoneEnabled: true,
    smsWebhookUrl: "https://sms.example.com/send",
    providers: Object.fromEntries(
      identityProviderKeys.map((key) => [
        key,
        { enabled: true, clientId: `${key}-client`, secretConfigured: true },
      ]),
    ) as IdentityConfiguration["providers"],
    customOidc: {
      enabled: true,
      displayName: "公司账号",
      protocol: "oauth2",
      authorizationUrl: "https://sso.example.com/authorize",
      tokenUrl: "https://sso.example.com/token",
      userInfoUrl: "https://sso.example.com/userinfo",
      clientId: "company-client",
      scopes: ["profile"],
      disableBuiltinLogin: input.disableBuiltinLogin ?? false,
      secretConfigured: true,
    },
  };
}

function authFor(config: IdentityConfiguration, db: Tables) {
  // 手机号注册关闭时会先查账号是否存在；其余读写都走内存适配器。
  const database = Object.assign(memoryAdapter(db), {
    query: async (_sql: string, values: readonly unknown[]) => ({
      rowCount: db.better_auth_users!.filter((user) => user.phone_number === values[0]).length,
    }),
  });
  return createEmbeddedBetterAuth({
    baseURL,
    secret,
    configuration: config,
    secrets,
    database: database as unknown as Pool,
  });
}

type Auth = ReturnType<typeof authFor>;

async function call(auth: Auth, path: string, body?: unknown, cookie?: string) {
  requests += 1;
  const response = await auth.handler(
    new Request(new URL(path, baseURL), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: baseURL,
        "x-hoox-client-ip": `10.0.${Math.floor(requests / 250)}.${requests % 250}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie === undefined ? {} : { cookie }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return {
    status: response.status,
    location: response.headers.get("location"),
    cookie: response.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; "),
    text: await response.text(),
  };
}

/** 走完一次 OAuth 授权码流程；第三方接口全部由下方 fetch 桩回答。 */
async function oauth(
  auth: Auth,
  provider: IdentityProviderKey | "custom",
  extra: Record<string, unknown> = {},
  cookie?: string,
  start = "/api/auth/sign-in/social",
) {
  const started = await call(
    auth,
    start,
    { provider, callbackURL: `${baseURL}/app`, ...extra },
    cookie,
  );
  expect(started.status, `${provider} ${started.text}`).toBe(200);
  const authorization = new URL((JSON.parse(started.text) as { url: string }).url);
  const callback = new URL(authorization.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", "code");
  callback.searchParams.set("state", authorization.searchParams.get("state") ?? "");
  return call(
    auth,
    `${callback.pathname}${callback.search}`,
    undefined,
    [cookie, started.cookie].filter(Boolean).join("; "),
  );
}

let externalId = "1001";
let externalEmail = "new-person@example.com";

function jwt(payload: object): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(payload)}.`;
}

beforeEach(() => {
  smsCodes = [];
  sentMail.length = 0;
  externalId = "1001";
  externalEmail = "new-person@example.com";
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const profile = { name: "新同事", email: externalEmail };
    const at = `${url.origin}${url.pathname}`;
    if (at === "https://sms.example.com/send") {
      smsCodes.push((JSON.parse(String(init?.body)) as { code: string }).code);
      return new Response(null, { status: 204 });
    }
    if (at === "https://oauth2.googleapis.com/token")
      return Response.json({
        access_token: "t",
        token_type: "Bearer",
        id_token: jwt({ sub: externalId, email_verified: true, ...profile }),
      });
    if (at === "https://github.com/login/oauth/access_token")
      return Response.json({ access_token: "t", token_type: "Bearer" });
    if (at === "https://api.github.com/user")
      return Response.json({ id: externalId, login: "colleague", ...profile });
    if (at === "https://api.github.com/user/emails")
      return Response.json([{ email: externalEmail, primary: true, verified: true }]);
    if (at === "https://api.weixin.qq.com/sns/oauth2/access_token")
      return Response.json({ access_token: "t", openid: externalId, scope: "snsapi_login" });
    if (at === "https://api.weixin.qq.com/sns/userinfo")
      return Response.json({ openid: externalId, nickname: "新同事" });
    if (at === "https://graph.qq.com/oauth2.0/token") return new Response("access_token=t");
    if (at === "https://graph.qq.com/oauth2.0/me") return new Response(`openid=${externalId}`);
    if (at === "https://graph.qq.com/user/get_user_info")
      return Response.json({ ret: 0, nickname: "新同事" });
    if (at === "https://sso.example.com/token")
      return Response.json({ access_token: "t", token_type: "Bearer" });
    if (at === "https://sso.example.com/userinfo")
      return Response.json({ id: externalId, ...profile });
    throw new Error(`unexpected request ${at}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const everyProvider = [...identityProviderKeys, "custom"] as const;

describe("关闭开放注册", () => {
  it.each(everyProvider)("经 %s 登录不能建新账号", async (provider) => {
    const db = tables();
    const callback = await oauth(
      authFor(configuration({ registrationEnabled: false }), db),
      provider,
      {
        requestSignUp: true,
      },
    );
    expect(db.better_auth_users).toEqual([]);
    expect(db.better_auth_sessions).toEqual([]);
    expect(callback.location).toContain("error=");
  });

  it("邮箱密码、邮箱验证码和手机验证码都不能建新账号", async () => {
    const db = tables();
    const auth = authFor(configuration({ registrationEnabled: false }), db);
    const email = "stranger@example.com";
    const signUp = await call(auth, "/api/auth/sign-up/email", { name: "陌生人", email, password });
    expect(signUp.status).toBe(400);
    await call(auth, "/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" });
    const code = sentMail.join(" ").match(/\b\d{6}\b/u)?.[0] ?? "000000";
    const signIn = await call(auth, "/api/auth/sign-in/email-otp", { email, otp: code });
    expect(signIn.status).not.toBe(200);
    await call(auth, "/api/auth/phone-number/send-otp", { phoneNumber: phone });
    const verified = await call(auth, "/api/auth/phone-number/verify", {
      phoneNumber: phone,
      code: smsCodes[0] ?? "000000",
    });
    expect(verified.text).not.toContain('"token":"');
    expect(smsCodes).toEqual([]);
    expect(db.better_auth_users).toEqual([]);
  });

  it("已有账号照常登录，并能关联第三方账号", async () => {
    const db = tables();
    const email = "member@example.com";
    const open = authFor(configuration({ registrationEnabled: true }), db);
    expect(
      (await call(open, "/api/auth/sign-up/email", { name: "成员", email, password })).status,
    ).toBe(200);
    db.better_auth_users![0]!.email_verified = true;
    const closed = authFor(configuration({ registrationEnabled: false }), db);
    const signedIn = await call(closed, "/api/auth/sign-in/email", { email, password });
    expect(signedIn.status).toBe(200);
    externalId = "2002";
    externalEmail = email;
    const linked = await oauth(closed, "github", {}, signedIn.cookie, "/api/auth/link-social");
    expect(linked.location).not.toContain("error=");
    expect(db.better_auth_users).toHaveLength(1);
    expect(db.better_auth_accounts!.map((account) => account.provider_id)).toContain("github");
    const again = await oauth(closed, "github");
    expect(again.location).not.toContain("error=");
  });
});

describe("停用内置登录时打开开放注册", () => {
  it("只有公司账号能建号，邮箱、手机和第三方注册仍不可用", async () => {
    const db = tables();
    const auth = authFor(
      configuration({ registrationEnabled: true, disableBuiltinLogin: true }),
      db,
    );
    const email = "stranger@example.com";
    expect(
      (await call(auth, "/api/auth/sign-up/email", { name: "陌生人", email, password })).status,
    ).toBe(400);
    for (const provider of identityProviderKeys) {
      const started = await call(auth, "/api/auth/sign-in/social", {
        provider,
        requestSignUp: true,
        callbackURL: `${baseURL}/app`,
      });
      expect(started.status, provider).toBe(404);
    }
    expect((await call(auth, "/api/auth/sign-in/email-otp", { email, otp: "000000" })).status).toBe(
      404,
    );
    expect(
      (await call(auth, "/api/auth/phone-number/send-otp", { phoneNumber: phone })).status,
    ).toBe(404);
    expect(db.better_auth_users).toEqual([]);
    const callback = await oauth(auth, "custom");
    expect(callback.location).not.toContain("error=");
    expect(db.better_auth_users).toHaveLength(1);
  });
});
