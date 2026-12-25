import { AsyncLocalStorage } from "node:async_hooks";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { digestCanonical } from "@hoox/domain";
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from "better-auth";
import { emailOTP, genericOAuth, type GenericOAuthConfig, phoneNumber } from "better-auth/plugins";
import { isIP } from "node:net";
import type { OAuth2Tokens } from "better-auth/oauth2";
import type { Pool } from "pg";
import { createIdentitySmtpSender, normalizeTeamInvitationEmail } from "./mail-delivery.js";

export const identityProviderKeys = ["google", "github", "wechat", "qq"] as const;
export type IdentityProviderKey = (typeof identityProviderKeys)[number];

export interface IdentityProviderConfiguration {
  readonly enabled: boolean;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly secretConfigured: boolean;
}

export const customIdentityProviderId = "custom";
const customOidcCallback = `/api/auth/callback/${customIdentityProviderId}`;
const oidcMailboxProof = new AsyncLocalStorage<{
  evidence?: { readonly accountId: string; readonly email: string };
}>();
export interface CustomIdentityProvider {
  readonly enabled: boolean;
  readonly displayName: string;
  readonly protocol: "oidc" | "oauth2";
  readonly issuerUrl?: string;
  readonly authorizationUrl?: string;
  readonly tokenUrl?: string;
  readonly userInfoUrl?: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly tokenEndpointAuth?: "client_secret_post" | "client_secret_basic";
  readonly disableBuiltinLogin: boolean;
}

export function builtinLoginDisabled(configuration: IdentityConfiguration): boolean {
  return configuration.customOidc?.enabled === true && configuration.customOidc.disableBuiltinLogin;
}

export interface IdentityConfiguration {
  readonly versionToken: number;
  readonly emailPasswordEnabled: boolean;
  readonly emailVerificationEnabled: boolean;
  readonly emailFromAddress?: string;
  readonly emailFromName?: string;
  readonly smtpHost?: string;
  readonly smtpPort: number;
  readonly smtpSecure: boolean;
  readonly smtpUsername?: string;
  readonly smtpPasswordConfigured: boolean;
  readonly registrationEnabled: boolean;
  readonly phoneEnabled: boolean;
  readonly smsWebhookUrl?: string;
  readonly smsWebhookSecretConfigured: boolean;
  readonly providers: Readonly<Record<IdentityProviderKey, IdentityProviderConfiguration>>;
  readonly customOidc?: CustomIdentityProvider & { readonly secretConfigured: boolean };
  readonly updatedAt?: string;
  readonly updatedBy?: string;
}

export interface IdentityConfigurationSecrets {
  readonly customOidcSecret?: string;
  readonly providerSecrets: Partial<Record<IdentityProviderKey, string>>;
  readonly smtpPassword?: string;
  readonly smsWebhookSecret?: string;
}

export interface EditableIdentityConfiguration {
  readonly customOidc?: CustomIdentityProvider & { readonly clientSecret?: string };
  readonly expectedVersionToken: number;
  readonly emailPasswordEnabled: boolean;
  readonly emailVerificationEnabled: boolean;
  readonly emailFromAddress?: string;
  readonly emailFromName?: string;
  readonly smtpHost?: string;
  readonly smtpPort: number;
  readonly smtpSecure: boolean;
  readonly smtpUsername?: string;
  readonly smtpPassword?: string;
  readonly registrationEnabled: boolean;
  readonly phoneEnabled: boolean;
  readonly smsWebhookUrl?: string;
  readonly smsWebhookSecret?: string;
  readonly providers: Readonly<
    Record<
      IdentityProviderKey,
      Readonly<{
        readonly enabled: boolean;
        readonly clientId: string;
        readonly clientSecret?: string;
      }>
    >
  >;
}

export interface EncryptedIdentitySecrets {
  readonly ciphertext: Uint8Array;
  readonly nonce: Uint8Array;
  readonly tag: Uint8Array;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const phonePattern = /^\+[1-9][0-9]{7,14}$/u;
const encryptionSalt = Buffer.from("hoox-identity-config-v1", "utf8");
const encryptionInfo = Buffer.from("provider-secrets", "utf8");

/**
 * 没有保存过身份设置时使用的配置。
 * @param registrationEnabled 由部署决定：全新安装关闭，升级前已在使用的部署保持开放。
 */
export function emptyIdentityConfiguration(registrationEnabled: boolean): IdentityConfiguration {
  return Object.freeze({
    versionToken: 0,
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    smtpPort: 465,
    smtpSecure: true,
    smtpPasswordConfigured: false,
    registrationEnabled,
    phoneEnabled: false,
    smsWebhookSecretConfigured: false,
    providers: Object.freeze({
      google: Object.freeze({ enabled: false, clientId: "", secretConfigured: false }),
      github: Object.freeze({ enabled: false, clientId: "", secretConfigured: false }),
      wechat: Object.freeze({ enabled: false, clientId: "", secretConfigured: false }),
      qq: Object.freeze({ enabled: false, clientId: "", secretConfigured: false }),
    }),
  });
}

export function hydrateIdentityConfiguration(
  stored: Partial<Omit<IdentityConfiguration, "updatedAt" | "updatedBy">>,
): Omit<IdentityConfiguration, "updatedAt" | "updatedBy"> {
  // 已保存的设置总带该字段；缺省只来自早期记录，沿用当时的开放默认。
  const defaults = emptyIdentityConfiguration(true);
  return Object.freeze({
    ...defaults,
    ...stored,
    providers: Object.freeze({
      google: Object.freeze({ ...defaults.providers.google, ...stored.providers?.google }),
      github: Object.freeze({ ...defaults.providers.github, ...stored.providers?.github }),
      wechat: Object.freeze({ ...defaults.providers.wechat, ...stored.providers?.wechat }),
      qq: Object.freeze({ ...defaults.providers.qq, ...stored.providers?.qq }),
    }),
  });
}

function normalizedText(value: string | undefined, maximum: number): string | undefined {
  const normalized = value?.trim();
  if (normalized === undefined || normalized === "") return undefined;
  if (Buffer.byteLength(normalized, "utf8") > maximum) throw new TypeError("IDENTITY_TEXT_INVALID");
  return normalized;
}

function normalizeWebhookUrl(value: string | undefined): string | undefined {
  const normalized = normalizedText(value, 2_048);
  if (normalized === undefined) return undefined;
  const url = new URL(normalized);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/u.test(url.hostname)
  ) {
    throw new TypeError("IDENTITY_SMS_WEBHOOK_URL_INVALID");
  }
  return url.href;
}

function normalizeSmtpHost(value: string | undefined): string | undefined {
  const normalized = normalizedText(value, 253);
  if (normalized === undefined) return undefined;
  const url = new URL(`smtp://${normalized}`);
  if (
    url.hostname === "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.pathname !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new TypeError("IDENTITY_SMTP_HOST_INVALID");
  }
  return url.hostname;
}

function normalizeEmailAddress(value: string | undefined): string | undefined {
  const normalized = normalizedText(value, 320)?.toLocaleLowerCase("en-US");
  if (normalized === undefined) return undefined;
  if (!emailPattern.test(normalized)) throw new TypeError("IDENTITY_EMAIL_FROM_INVALID");
  return normalized;
}

function normalizeIdentityProviderUrl(value: string | undefined): string | undefined {
  const normalized = normalizedText(value, 2048);
  if (!normalized) return undefined;
  const url = new URL(normalized);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) ||
    !url.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal)$/u.test(url.hostname.replace(/\.$/u, ""))
  ) {
    throw new TypeError("IDENTITY_CUSTOM_URL_INVALID");
  }
  return normalized;
}

function customIdentityNamespace(provider: CustomIdentityProvider) {
  return JSON.stringify([
    provider.protocol,
    provider.clientId,
    provider.protocol === "oidc"
      ? provider.issuerUrl
      : [provider.authorizationUrl, provider.tokenUrl, provider.userInfoUrl],
  ]);
}

function normalizeCustomIdentityProvider(
  input: NonNullable<EditableIdentityConfiguration["customOidc"]>,
  current: IdentityConfiguration["customOidc"],
  previousSecret: string | undefined,
) {
  const displayName = normalizedText(input.displayName, 128) ?? "";
  const clientId = normalizedText(input.clientId, 512) ?? "";
  const issuerUrl = normalizeIdentityProviderUrl(input.issuerUrl);
  const authorizationUrl = normalizeIdentityProviderUrl(input.authorizationUrl);
  const tokenUrl = normalizeIdentityProviderUrl(input.tokenUrl);
  const userInfoUrl = normalizeIdentityProviderUrl(input.userInfoUrl);
  if (issuerUrl && new URL(issuerUrl).search) throw new TypeError("IDENTITY_CUSTOM_ISSUER_INVALID");
  const scopes = [...new Set(input.scopes)];
  if (scopes.length > 32 || scopes.some((scope) => !/^[!#-\[\]-~]{1,128}$/u.test(scope)))
    throw new TypeError("IDENTITY_CUSTOM_SCOPES_INVALID");
  if (input.protocol === "oidc" && !scopes.includes("openid")) scopes.unshift("openid");
  if (scopes.length > 32) throw new TypeError("IDENTITY_CUSTOM_SCOPES_INVALID");
  const provider: CustomIdentityProvider = {
    enabled: input.enabled,
    displayName,
    protocol: input.protocol,
    clientId,
    scopes,
    disableBuiltinLogin: input.disableBuiltinLogin,
    ...(input.tokenEndpointAuth === undefined
      ? {}
      : { tokenEndpointAuth: input.tokenEndpointAuth }),
    ...(input.protocol === "oidc"
      ? issuerUrl === undefined
        ? {}
        : { issuerUrl }
      : {
          ...(authorizationUrl === undefined ? {} : { authorizationUrl }),
          ...(tokenUrl === undefined ? {} : { tokenUrl }),
          ...(userInfoUrl === undefined ? {} : { userInfoUrl }),
        }),
  };
  if (input.protocol === "oidc" ? authorizationUrl || tokenUrl || userInfoUrl : issuerUrl)
    throw new TypeError("IDENTITY_CUSTOM_PROTOCOL_FIELDS_INVALID");
  const secret =
    normalizedText(input.clientSecret, 4096) ??
    (current && customIdentityNamespace(current) === customIdentityNamespace(provider)
      ? previousSecret
      : undefined);
  if (
    provider.enabled &&
    (!displayName ||
      !clientId ||
      !secret ||
      (provider.protocol === "oidc" ? !issuerUrl : !authorizationUrl || !tokenUrl || !userInfoUrl))
  )
    throw new TypeError("IDENTITY_CUSTOM_PROVIDER_INCOMPLETE");
  return { provider: { ...provider, secretConfigured: secret !== undefined }, secret };
}

export function normalizeEditableIdentityConfiguration(
  input: EditableIdentityConfiguration,
  currentSecrets: IdentityConfigurationSecrets,
  currentCustomOidc?: IdentityConfiguration["customOidc"],
): Readonly<{
  configuration: Omit<IdentityConfiguration, "updatedAt" | "updatedBy">;
  secrets: IdentityConfigurationSecrets;
}> {
  if (!Number.isSafeInteger(input.expectedVersionToken) || input.expectedVersionToken < 0) {
    throw new TypeError("IDENTITY_VERSION_INVALID");
  }
  const providerSecrets = { ...currentSecrets.providerSecrets };
  const providers = Object.fromEntries(
    identityProviderKeys.map((key) => {
      const candidate = input.providers[key];
      const clientId = normalizedText(candidate.clientId, 512) ?? "";
      const replacementSecret = normalizedText(candidate.clientSecret, 4_096);
      if (replacementSecret !== undefined) providerSecrets[key] = replacementSecret;
      const secretConfigured = normalizedText(providerSecrets[key], 4_096) !== undefined;
      if (candidate.enabled && (clientId === "" || !secretConfigured)) {
        throw new TypeError(`IDENTITY_PROVIDER_INCOMPLETE:${key}`);
      }
      return [key, Object.freeze({ enabled: candidate.enabled, clientId, secretConfigured })];
    }),
  ) as unknown as Record<IdentityProviderKey, IdentityProviderConfiguration>;
  const emailFromAddress = normalizeEmailAddress(input.emailFromAddress);
  const emailFromName = normalizedText(input.emailFromName, 128);
  const smtpHost = normalizeSmtpHost(input.smtpHost);
  if (!Number.isSafeInteger(input.smtpPort) || input.smtpPort < 1 || input.smtpPort > 65_535) {
    throw new TypeError("IDENTITY_SMTP_PORT_INVALID");
  }
  const smtpUsername = normalizedText(input.smtpUsername, 512);
  const replacementSmtpPassword = normalizedText(input.smtpPassword, 4_096);
  const smtpPassword = replacementSmtpPassword ?? currentSecrets.smtpPassword;
  if (input.emailVerificationEnabled && !input.emailPasswordEnabled) {
    throw new TypeError("IDENTITY_EMAIL_VERIFICATION_REQUIRES_PASSWORD_AUTH");
  }
  if (
    input.emailVerificationEnabled &&
    (emailFromAddress === undefined ||
      smtpHost === undefined ||
      smtpUsername === undefined ||
      smtpPassword === undefined)
  ) {
    throw new TypeError("IDENTITY_EMAIL_DELIVERY_INCOMPLETE");
  }
  const smsWebhookUrl = normalizeWebhookUrl(input.smsWebhookUrl);
  const replacementSmsSecret = normalizedText(input.smsWebhookSecret, 4_096);
  const smsWebhookSecret = replacementSmsSecret ?? currentSecrets.smsWebhookSecret;
  if (input.phoneEnabled && smsWebhookUrl === undefined) {
    throw new TypeError("IDENTITY_SMS_WEBHOOK_REQUIRED");
  }
  const custom =
    input.customOidc === undefined
      ? { provider: currentCustomOidc, secret: currentSecrets.customOidcSecret }
      : normalizeCustomIdentityProvider(
          input.customOidc,
          currentCustomOidc,
          currentSecrets.customOidcSecret,
        );
  return Object.freeze({
    configuration: Object.freeze({
      versionToken: input.expectedVersionToken + 1,
      ...(custom.provider === undefined ? {} : { customOidc: custom.provider }),
      emailPasswordEnabled: input.emailPasswordEnabled,
      emailVerificationEnabled: input.emailVerificationEnabled,
      ...(emailFromAddress === undefined ? {} : { emailFromAddress }),
      ...(emailFromName === undefined ? {} : { emailFromName }),
      ...(smtpHost === undefined ? {} : { smtpHost }),
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      ...(smtpUsername === undefined ? {} : { smtpUsername }),
      smtpPasswordConfigured: smtpPassword !== undefined,
      registrationEnabled: input.registrationEnabled,
      phoneEnabled: input.phoneEnabled,
      ...(smsWebhookUrl === undefined ? {} : { smsWebhookUrl }),
      smsWebhookSecretConfigured: smsWebhookSecret !== undefined,
      providers: Object.freeze(providers),
    }),
    secrets: Object.freeze({
      providerSecrets: Object.freeze(providerSecrets),
      ...(custom.secret === undefined ? {} : { customOidcSecret: custom.secret }),
      ...(smtpPassword === undefined ? {} : { smtpPassword }),
      ...(smsWebhookSecret === undefined ? {} : { smsWebhookSecret }),
    }),
  });
}

function encryptionKey(secret: string): Buffer {
  if (Buffer.byteLength(secret, "utf8") < 32) throw new TypeError("BETTER_AUTH_SECRET_TOO_SHORT");
  return Buffer.from(
    hkdfSync("sha256", Buffer.from(secret, "utf8"), encryptionSalt, encryptionInfo, 32),
  );
}

export function encryptIdentitySecrets(
  secret: string,
  secrets: IdentityConfigurationSecrets,
): EncryptedIdentitySecrets {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), nonce);
  cipher.setAAD(encryptionSalt);
  const plaintext = Buffer.from(JSON.stringify(secrets), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Object.freeze({ ciphertext, nonce, tag: cipher.getAuthTag() });
}

export function decryptIdentitySecrets(
  secret: string,
  encrypted: EncryptedIdentitySecrets | undefined,
): IdentityConfigurationSecrets {
  if (encrypted === undefined) return Object.freeze({ providerSecrets: Object.freeze({}) });
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret), encrypted.nonce);
  decipher.setAAD(encryptionSalt);
  decipher.setAuthTag(Buffer.from(encrypted.tag));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext)),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as {
    readonly customOidcSecret?: unknown;
    readonly providerSecrets?: Partial<Record<IdentityProviderKey, unknown>>;
    readonly smtpPassword?: unknown;
    readonly smsWebhookSecret?: unknown;
  };
  const providerSecrets: Partial<Record<IdentityProviderKey, string>> = {};
  for (const key of identityProviderKeys) {
    const value = parsed.providerSecrets?.[key];
    if (typeof value === "string" && value.length > 0) providerSecrets[key] = value;
  }
  return Object.freeze({
    providerSecrets: Object.freeze(providerSecrets),
    ...(typeof parsed.customOidcSecret === "string" && parsed.customOidcSecret.length > 0
      ? { customOidcSecret: parsed.customOidcSecret }
      : {}),
    ...(typeof parsed.smtpPassword === "string" && parsed.smtpPassword.length > 0
      ? { smtpPassword: parsed.smtpPassword }
      : {}),
    ...(typeof parsed.smsWebhookSecret === "string" && parsed.smsWebhookSecret.length > 0
      ? { smsWebhookSecret: parsed.smsWebhookSecret }
      : {}),
  });
}

function requireSecret(
  configuration: IdentityConfiguration,
  secrets: IdentityConfigurationSecrets,
  key: IdentityProviderKey,
): string | undefined {
  if (!configuration.providers[key].enabled) return undefined;
  const value = secrets.providerSecrets[key];
  if (value === undefined) throw new TypeError(`IDENTITY_PROVIDER_SECRET_MISSING:${key}`);
  return value;
}

function parseQqPayload(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("callback")) {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("QQ_OAUTH_RESPONSE_INVALID");
    return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  }
  return Object.fromEntries(new URLSearchParams(trimmed).entries());
}

async function qqToken(input: {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly code: string;
  readonly redirectURI: string;
}): Promise<OAuth2Tokens> {
  const response = await fetch("https://graph.qq.com/oauth2.0/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "text/plain" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectURI,
      fmt: "json",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("QQ_OAUTH_TOKEN_FAILED");
  const payload = parseQqPayload(await response.text());
  const accessToken = payload.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new Error("QQ_OAUTH_TOKEN_INVALID");
  }
  const expiresIn = Number(payload.expires_in);
  return {
    accessToken,
    tokenType: "Bearer",
    ...(typeof payload.refresh_token === "string" ? { refreshToken: payload.refresh_token } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0
      ? { accessTokenExpiresAt: new Date(Date.now() + expiresIn * 1_000) }
      : {}),
  };
}

async function qqUserInfo(clientId: string, tokens: OAuth2Tokens) {
  if (tokens.accessToken === undefined) return null;
  const openIdResponse = await fetch(
    `https://graph.qq.com/oauth2.0/me?${new URLSearchParams({ access_token: tokens.accessToken, fmt: "json" })}`,
    { headers: { accept: "application/json,text/plain" }, signal: AbortSignal.timeout(15_000) },
  );
  if (!openIdResponse.ok) return null;
  const identity = parseQqPayload(await openIdResponse.text());
  const openid = identity.openid;
  if (typeof openid !== "string" || openid.length === 0) return null;
  const profileResponse = await fetch(
    `https://graph.qq.com/user/get_user_info?${new URLSearchParams({ access_token: tokens.accessToken, oauth_consumer_key: clientId, openid, fmt: "json" })}`,
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
  );
  if (!profileResponse.ok) return null;
  const profile = (await profileResponse.json()) as Record<string, unknown>;
  if (Number(profile.ret) !== 0) return null;
  const image =
    typeof profile.figureurl_qq_2 === "string"
      ? profile.figureurl_qq_2
      : typeof profile.figureurl_qq_1 === "string"
        ? profile.figureurl_qq_1
        : undefined;
  return {
    id: openid,
    name: typeof profile.nickname === "string" ? profile.nickname : "QQ 用户",
    email: `${openid}@qq.invalid`,
    emailVerified: false,
    ...(image === undefined ? {} : { image }),
  };
}

async function sendSmsWebhook(input: {
  readonly url: string;
  readonly secret?: string;
  readonly phoneNumber: string;
  readonly code: string;
}): Promise<void> {
  if (!phonePattern.test(input.phoneNumber)) throw new TypeError("PHONE_NUMBER_INVALID");
  const response = await fetch(input.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(input.secret === undefined ? {} : { authorization: `Bearer ${input.secret}` }),
    },
    body: JSON.stringify({ phoneNumber: input.phoneNumber, code: input.code, purpose: "login" }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("SMS_WEBHOOK_FAILED");
}

function createEmailOtpSender(
  configuration: IdentityConfiguration,
  secrets: IdentityConfigurationSecrets,
) {
  if (!configuration.emailVerificationEnabled) return undefined;
  const send = createIdentitySmtpSender(configuration, secrets);
  if (send === undefined) throw new TypeError("IDENTITY_EMAIL_DELIVERY_SECRET_MISSING");
  return async (input: {
    readonly email: string;
    readonly otp: string;
    readonly type: "sign-in" | "email-verification" | "forget-password" | "change-email";
  }): Promise<void> => {
    if (input.type !== "email-verification") {
      throw new Error("EMAIL_OTP_PURPOSE_UNSUPPORTED");
    }
    const result = await send({
      to: input.email,
      subject: "Hoox 邮箱验证码",
      text: `你的 Hoox 邮箱验证码是 ${input.otp}，10 分钟内有效。若非本人操作，请忽略此邮件。`,
      html: `<p>你的 Hoox 邮箱验证码是：</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${input.otp}</p><p>验证码 10 分钟内有效。若非本人操作，请忽略此邮件。</p>`,
    });
    if (result !== "sent") throw new Error("IDENTITY_EMAIL_DELIVERY_FAILED");
  };
}

function customGenericOAuth(
  configuration: IdentityConfiguration,
  secrets: IdentityConfigurationSecrets,
): GenericOAuthConfig | undefined {
  const provider = configuration.customOidc;
  if (!provider?.enabled) return undefined;
  if (!secrets.customOidcSecret) throw new TypeError("IDENTITY_CUSTOM_SECRET_MISSING");
  const isOidc = provider.protocol === "oidc";
  const issuer = provider.issuerUrl;
  const userInfoUrl = provider.userInfoUrl;
  const subject = (profile: {
    sub?: string | number | null | undefined;
    id?: string | number | null | undefined;
  }) => {
    const id = isOidc ? profile.sub : profile.id;
    return (typeof id === "string" && id.length > 0 && Buffer.byteLength(id) <= 2048) ||
      (typeof id === "number" && Number.isSafeInteger(id))
      ? digestCanonical([customIdentityNamespace(provider), id])
      : "";
  };
  return {
    providerId: customIdentityProviderId,
    name: provider.displayName,
    clientId: provider.clientId,
    clientSecret: secrets.customOidcSecret,
    scopes: [...provider.scopes],
    pkce: true,
    disableSignUp: !configuration.registrationEnabled,
    ...(provider.tokenEndpointAuth === undefined
      ? {}
      : { tokenEndpointAuth: { method: provider.tokenEndpointAuth } }),
    ...(isOidc && issuer
      ? {
          discoveryUrl: `${issuer.replace(/\/$/u, "")}/.well-known/openid-configuration`,
          requireIdTokenVerification: true,
        }
      : { authorizationUrl: provider.authorizationUrl, tokenUrl: provider.tokenUrl }),
    accountSubject: ({ profile }) => subject(profile),
    async getUserInfo(tokens) {
      // genericOAuth 在调用映射前校验 OIDC 的签名、受众和 nonce；没有 id_token 不降级。
      let data: unknown;
      if (isOidc) {
        const payload = tokens.idToken?.split(".")[1];
        if (!payload) return null;
        try {
          data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        } catch {
          return null;
        }
      } else {
        if (!userInfoUrl || !tokens.accessToken) return null;
        const response = await fetch(userInfoUrl, {
          headers: { Authorization: `Bearer ${tokens.accessToken}` },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) return null;
        data = await response.json();
      }
      if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
      const raw = data as Record<string, unknown>;
      if (isOidc && raw.iss !== issuer) return null;
      const id = isOidc ? raw.sub : raw.id;
      if (typeof id !== "string" && typeof id !== "number") return null;
      const key = subject(isOidc ? { sub: id } : { id });
      if (!key) return null;
      const verifiedEmail =
        isOidc &&
        raw.email_verified === true &&
        typeof raw.email === "string" &&
        emailPattern.test(raw.email)
          ? raw.email
          : undefined;
      const attempt = oidcMailboxProof.getStore();
      const normalized = verifiedEmail && normalizeTeamInvitationEmail(verifiedEmail);
      if (attempt && normalized) attempt.evidence = { accountId: key, email: normalized };
      return {
        ...(isOidc ? { sub: id } : { id }),
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name : provider.displayName,
        email: verifiedEmail ?? `${key}@identity.hoox.invalid`,
        emailVerified: verifiedEmail !== undefined,
      };
    },
  };
}

export function createEmbeddedBetterAuthOptions(input: {
  readonly database: Pool;
  readonly baseURL: string;
  readonly secret: string;
  readonly configuration: IdentityConfiguration;
  readonly secrets: IdentityConfigurationSecrets;
  readonly trustedOrigins?: readonly string[];
}) {
  const { configuration, secrets } = input;
  const builtinDisabled = builtinLoginDisabled(configuration);
  const googleSecret = builtinDisabled
    ? undefined
    : requireSecret(configuration, secrets, "google");
  const githubSecret = builtinDisabled
    ? undefined
    : requireSecret(configuration, secrets, "github");
  const wechatSecret = builtinDisabled
    ? undefined
    : requireSecret(configuration, secrets, "wechat");
  const qqSecret = builtinDisabled ? undefined : requireSecret(configuration, secrets, "qq");
  const socialProviders: NonNullable<BetterAuthOptions["socialProviders"]> = {};
  if (googleSecret !== undefined) {
    socialProviders.google = {
      clientId: configuration.providers.google.clientId,
      clientSecret: googleSecret,
      disableSignUp: !configuration.registrationEnabled,
    };
  }
  if (githubSecret !== undefined) {
    socialProviders.github = {
      clientId: configuration.providers.github.clientId,
      clientSecret: githubSecret,
      disableSignUp: !configuration.registrationEnabled,
    };
  }
  if (wechatSecret !== undefined) {
    socialProviders.wechat = {
      clientId: configuration.providers.wechat.clientId,
      clientSecret: wechatSecret,
      platformType: "WebsiteApp",
      lang: "cn",
      disableSignUp: !configuration.registrationEnabled,
    };
  }
  const plugins: BetterAuthPlugin[] = [];
  const sendVerificationOTP = builtinDisabled
    ? undefined
    : createEmailOtpSender(configuration, secrets);
  const oauthProviders: GenericOAuthConfig[] = [];
  const custom = customGenericOAuth(configuration, secrets);
  if (custom) oauthProviders.push(custom);
  if (sendVerificationOTP !== undefined) {
    plugins.push(
      emailOTP({
        sendVerificationOTP,
        disableSignUp: !configuration.registrationEnabled,
        overrideDefaultEmailVerification: true,
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        storeOTP: "hashed",
        rateLimit: { window: 60, max: 1 },
      }),
    );
  }
  if (qqSecret !== undefined) {
    const clientId = configuration.providers.qq.clientId;
    oauthProviders.push({
      providerId: "qq",
      name: "QQ",
      clientId,
      clientSecret: qqSecret,
      authorizationUrl: "https://graph.qq.com/oauth2.0/authorize",
      tokenUrl: "https://graph.qq.com/oauth2.0/token",
      scopes: ["get_user_info"],
      pkce: false,
      disableSignUp: !configuration.registrationEnabled,
      getToken: ({ code, redirectURI }) =>
        qqToken({ clientId, clientSecret: qqSecret, code, redirectURI }),
      getUserInfo: (tokens) => qqUserInfo(clientId, tokens),
      mapProfileToUser: (profile) => ({
        name: typeof profile.name === "string" ? profile.name : "QQ 用户",
        email:
          typeof profile.email === "string" && emailPattern.test(profile.email)
            ? profile.email
            : `${String(profile.id)}@qq.invalid`,
        emailVerified: false,
        ...(typeof profile.image === "string" ? { image: profile.image } : {}),
      }),
    });
  }
  if (oauthProviders.length > 0) plugins.push(genericOAuth({ config: oauthProviders }));
  if (!builtinDisabled && configuration.phoneEnabled && configuration.smsWebhookUrl !== undefined) {
    plugins.push(
      phoneNumber({
        requireVerification: true,
        phoneNumberValidator: (value) => phonePattern.test(value),
        sendOTP: async ({ phoneNumber: number, code }) => {
          if (!configuration.registrationEnabled) {
            const existing = await input.database.query(
              "SELECT 1 FROM better_auth_users WHERE phone_number=$1 LIMIT 1",
              [number],
            );
            if (existing.rowCount !== 1) throw new Error("PHONE_REGISTRATION_DISABLED");
          }
          await sendSmsWebhook({
            url: configuration.smsWebhookUrl as string,
            ...(secrets.smsWebhookSecret === undefined ? {} : { secret: secrets.smsWebhookSecret }),
            phoneNumber: number,
            code,
          });
        },
        ...(configuration.registrationEnabled
          ? {
              signUpOnVerification: {
                getTempEmail: (number: string) =>
                  `${createHash("sha256").update(number).digest("hex")}@phone.invalid`,
                getTempName: (number: string) => `手机用户 ${number.slice(-4)}`,
              },
            }
          : {}),
        schema: {
          user: {
            fields: {
              phoneNumber: "phone_number",
              phoneNumberVerified: "phone_number_verified",
            },
          },
        },
      }),
    );
  }
  return {
    appName: "Hoox",
    baseURL: input.baseURL,
    basePath: "/api/auth",
    secret: input.secret,
    database: input.database,
    trustedOrigins: [...(input.trustedOrigins ?? [])],
    emailAndPassword: {
      enabled: !builtinDisabled && configuration.emailPasswordEnabled,
      disableSignUp: !configuration.registrationEnabled,
      requireEmailVerification: configuration.emailVerificationEnabled,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    emailVerification: {
      autoSignInAfterVerification: true,
      sendOnSignIn: false,
      async afterEmailVerification(user, request) {
        if (
          sendVerificationOTP === undefined ||
          user.emailVerified !== true ||
          request?.method !== "POST" ||
          new URL(request.url).pathname !== "/api/auth/email-otp/verify-email"
        )
          return;
        const email = normalizeTeamInvitationEmail(user.email);
        if (!email) return;
        await input.database.query(
          `INSERT INTO better_auth_mailbox_proofs(better_auth_user_id,verified_email)
            SELECT id,email FROM better_auth_users
             WHERE id=$1 AND lower(email)=$2 AND email_verified AND updated_at=$3 FOR SHARE
           ON CONFLICT(better_auth_user_id) DO UPDATE
             SET verified_email=EXCLUDED.verified_email,verified_at=EXCLUDED.verified_at`,
          [user.id, email, user.updatedAt],
        );
      },
    },
    databaseHooks: {
      session: {
        create: {
          async after(session) {
            const proof = oidcMailboxProof.getStore()?.evidence;
            if (proof === undefined) return;
            // 只消费本次已验签的邮箱声明；登录主体还必须绑定同一提供者账号及当前邮箱。
            await input.database.query(
              `INSERT INTO better_auth_mailbox_proofs(better_auth_user_id,verified_email)
                SELECT identity.id,identity.email FROM better_auth_users identity
                 JOIN better_auth_accounts account ON account.user_id=identity.id
                  AND account.provider_id=$3 AND account.account_id=$4
                 WHERE identity.id=$1 AND lower(identity.email)=$2 AND identity.email_verified
                 FOR SHARE OF identity,account
               ON CONFLICT(better_auth_user_id) DO UPDATE
                 SET verified_email=EXCLUDED.verified_email,verified_at=EXCLUDED.verified_at`,
              [session.userId, proof.email, customIdentityProviderId, proof.accountId],
            );
          },
        },
      },
      user: {
        create: {
          before: async (user) =>
            configuration.emailVerificationEnabled
              ? undefined
              : { data: { ...user, emailVerified: true } },
        },
      },
    },
    socialProviders,
    plugins,
    account: {
      modelName: "better_auth_accounts",
      encryptOAuthTokens: true,
      ...(custom === undefined ? {} : { accountLinking: { disableImplicitLinking: true } }),
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    user: {
      modelName: "better_auth_users",
      fields: {
        emailVerified: "email_verified",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    session: {
      modelName: "better_auth_sessions",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        userId: "user_id",
      },
    },
    verification: {
      modelName: "better_auth_verifications",
      storeIdentifier: "hashed",
      fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
    },
    advanced: {
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: ["x-hoox-client-ip"] },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      modelName: "better_auth_rate_limits",
      fields: { lastRequest: "last_request" },
    },
  } satisfies BetterAuthOptions;
}

export function createEmbeddedBetterAuth(
  input: Parameters<typeof createEmbeddedBetterAuthOptions>[0],
) {
  const auth = betterAuth(createEmbeddedBetterAuthOptions(input));
  const handle = auth.handler;
  auth.handler = auth.fetch = (request) => {
    if (
      request.method !== "GET" ||
      new URL(request.url).pathname !== customOidcCallback ||
      !input.configuration.customOidc?.enabled ||
      input.configuration.customOidc.protocol !== "oidc"
    )
      return handle(request);
    return oidcMailboxProof.run({}, () => handle(request));
  };
  return auth;
}

export type EmbeddedBetterAuth = ReturnType<typeof createEmbeddedBetterAuth>;

export * from "./installation.js";
export * from "./api-key.js";

export {
  createTeamInvitationMailSender,
  type IdentityMailDelivery,
  normalizeTeamInvitationEmail,
  readTeamInvitationPublicOrigin,
  type TeamInvitationMailSender,
} from "./mail-delivery.js";
