import { createHash } from "node:crypto";
import {
  createEmbeddedBetterAuth,
  customIdentityProviderId,
  emptyIdentityConfiguration,
  type EmbeddedBetterAuth,
  type IdentityConfiguration,
} from "@hoox/identity";
import type { AccountSessionDto } from "@hoox/protocol";
import type { IdentityConfigurationRepository } from "@hoox/persistence/admin";
import type { Pool } from "@hoox/persistence/postgres";
import type { LocalAccountAuthService } from "./local-account-auth.js";
import { ApiFailure } from "./service.js";

const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 60_000;
const OIDC_DISCOVERY_RETRY_MS = 30_000;

function requestsCustomProvider(path: string, body: string | undefined): boolean {
  if (path === `/api/auth/callback/${customIdentityProviderId}`) return true;
  if (path !== "/api/auth/sign-in/social" || body === undefined) return false;
  try {
    const value: unknown = JSON.parse(body);
    return (
      typeof value === "object" &&
      value !== null &&
      "provider" in value &&
      value.provider === customIdentityProviderId
    );
  } catch {
    return false;
  }
}

async function consumeEmailVerificationResendCooldown(
  database: Pool,
  email: string,
): Promise<boolean> {
  const now = Date.now();
  const recipientDigest = createHash("sha256")
    .update(email.trim().toLocaleLowerCase("en-US"))
    .digest("base64url");
  const result = await database.query(
    `INSERT INTO better_auth_rate_limits(id,key,count,last_request)
       VALUES(gen_random_uuid()::text,$1,1,$2)
     ON CONFLICT(key) DO UPDATE
       SET count=1,last_request=EXCLUDED.last_request
       WHERE better_auth_rate_limits.last_request <= $3
     RETURNING key`,
    [
      `hoox:email-verification-recipient:${recipientDigest}`,
      now,
      now - EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
    ],
  );
  return result.rowCount === 1;
}

export interface EmbeddedIdentityAuthService {
  handle(input: {
    readonly method: string;
    readonly path: string;
    readonly headers: Headers;
    readonly body?: string;
  }): Promise<Response>;
  publicConfiguration(): Promise<IdentityConfiguration>;
  exchange(headers: Headers): Promise<AccountSessionDto>;
}

export function createEmbeddedIdentityAuthService(input: {
  readonly database: Pool;
  readonly configurations: IdentityConfigurationRepository;
  readonly localAccounts: LocalAccountAuthService;
  readonly baseURL: string;
  readonly secret: string;
  readonly trustedOrigins?: readonly string[];
  readonly useTrustedHost?: boolean;
}): EmbeddedIdentityAuthService {
  const originsByHost = new Map(
    input.useTrustedHost
      ? input.trustedOrigins?.map((origin) => [new URL(origin).host, origin] as const)
      : undefined,
  );
  const originFor = (headers: Headers) =>
    originsByHost.get(headers.get("host") ?? "") ?? input.baseURL;
  const cache = new Map<
    string,
    Readonly<{
      readonly versionToken: number;
      readonly auth: EmbeddedBetterAuth;
      readonly configuration: IdentityConfiguration;
      readonly retryDiscoveryAt: Promise<number> | undefined;
    }>
  >();

  const resolve = async (retryCustomDiscovery = false, origin = input.baseURL) => {
    const persisted = await input.configurations.read(input.secret);
    const configuration =
      persisted?.configuration ??
      emptyIdentityConfiguration(await input.configurations.registrationEnabledByDefault());
    const cached = cache.get(origin);
    // 并发读取可能逆序完成；旧快照不能触发发现或替换已生效的认证实例。
    if (cached !== undefined && cached.versionToken > configuration.versionToken) return cached;
    if (cached?.versionToken === configuration.versionToken) {
      const current = cached;
      if (!retryCustomDiscovery || current.retryDiscoveryAt === undefined) return current;
      const retryAt = await current.retryDiscoveryAt;
      const latest = cache.get(origin);
      if (Date.now() < retryAt || latest !== current) return latest ?? current;
    }
    const auth = createEmbeddedBetterAuth({
      database: input.database,
      baseURL: origin,
      secret: input.secret,
      configuration,
      secrets: persisted?.secrets ?? { providerSecrets: {} },
      ...(input.trustedOrigins === undefined ? {} : { trustedOrigins: input.trustedOrigins }),
    });
    // Better Auth 对失败的发现不注册 provider；同一版本只在自定义登录流量到来时限频重试。
    const retryDiscoveryAt =
      configuration.customOidc?.enabled && configuration.customOidc.protocol === "oidc"
        ? auth.$context.then(
            ({ socialProviders }) =>
              socialProviders.some((provider) => provider.id === customIdentityProviderId)
                ? Infinity
                : Date.now() + OIDC_DISCOVERY_RETRY_MS,
            () => Date.now() + OIDC_DISCOVERY_RETRY_MS,
          )
        : undefined;
    const resolved = Object.freeze({
      versionToken: configuration.versionToken,
      auth,
      configuration,
      retryDiscoveryAt,
    });
    cache.set(origin, resolved);
    return resolved;
  };

  return Object.freeze({
    async handle(request: {
      readonly method: string;
      readonly path: string;
      readonly headers: Headers;
      readonly body?: string;
    }) {
      const method = request.method.toUpperCase();
      const origin = originFor(request.headers);
      const url = new URL(request.path, origin);
      if (url.origin !== new URL(origin).origin) {
        return Response.json(
          { code: "BAD_REQUEST", message: "Invalid request URL" },
          { status: 400 },
        );
      }
      const path = url.pathname;
      const restrictedEmailOtpRoute =
        path === "/api/auth/sign-in/email-otp" ||
        path === "/api/auth/forget-password/email-otp" ||
        path === "/api/auth/send-verification-email" ||
        path === "/api/auth/verify-email" ||
        (path.startsWith("/api/auth/email-otp/") &&
          path !== "/api/auth/email-otp/verify-email" &&
          path !== "/api/auth/email-otp/send-verification-otp");
      if (restrictedEmailOtpRoute) {
        return Response.json({ code: "NOT_FOUND", message: "Not Found" }, { status: 404 });
      }
      if (path === "/api/auth/email-otp/send-verification-otp") {
        let body: unknown;
        try {
          body = request.body === undefined ? undefined : JSON.parse(request.body);
        } catch {
          return Response.json({ code: "BAD_REQUEST", message: "Invalid body" }, { status: 400 });
        }
        if (
          typeof body !== "object" ||
          body === null ||
          !("type" in body) ||
          body.type !== "email-verification" ||
          !("email" in body) ||
          typeof body.email !== "string"
        ) {
          return Response.json(
            { code: "BAD_REQUEST", message: "Invalid email verification request" },
            { status: 400 },
          );
        }
        if (!(await consumeEmailVerificationResendCooldown(input.database, body.email))) {
          return Response.json(
            { code: "TOO_MANY_REQUESTS", message: "Too many verification requests" },
            {
              status: 429,
              headers: { "retry-after": "60", "x-retry-after": "60" },
            },
          );
        }
      }
      return (await resolve(requestsCustomProvider(path, request.body), origin)).auth.handler(
        new Request(url, {
          method,
          headers: request.headers,
          ...(method === "GET" || method === "HEAD" || request.body === undefined
            ? {}
            : { body: request.body }),
        }),
      );
    },
    async publicConfiguration() {
      return (await resolve()).configuration;
    },
    async exchange(headers: Headers) {
      const current = await resolve(false, originFor(headers));
      const session = await current.auth.api.getSession({ headers });
      if (session === null) throw new ApiFailure("unauthorized");
      if (current.configuration.emailVerificationEnabled && !session.user.emailVerified) {
        const credential = await input.database.query(
          "SELECT 1 FROM better_auth_accounts WHERE user_id=$1 AND provider_id='credential' LIMIT 1",
          [session.user.id],
        );
        if (credential.rowCount === 1) throw new ApiFailure("unauthorized");
      }
      return input.localAccounts.exchangeBetterAuthIdentity({
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
      });
    },
  });
}
