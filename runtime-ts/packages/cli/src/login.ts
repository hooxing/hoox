import { createHash, randomBytes } from "node:crypto";
import { adminCliLogin } from "@hoox/protocol";
import { controlOrigin, invalidResponse, record } from "./client.js";
import { CliError } from "./errors.js";
import { messages } from "./i18n/index.js";

type LoginOptions = {
  readonly origin: URL;
  readonly browser: boolean;
  readonly name: string;
  readonly manualToken?: string;
  readonly fetcher: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly openPage: (url: URL) => void;
  readonly save: (origin: string, token: string) => Promise<void>;
  readonly inform: (message: string) => void;
};

async function exchange(options: LoginOptions, action: string, input: object) {
  let response: Response;
  try {
    response = await options.fetcher(new URL(`${adminCliLogin.base}/${action}`, options.origin), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(input),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new CliError("service", "NETWORK_ERROR", messages().loginUnreachable);
  }
  if (response.status === 429) return { status: "slow_down" } as Record<string, unknown>;
  if (response.status === 409)
    throw new CliError(
      "service",
      "HTTP_409",
      action === "redeem" ? messages().loginTokenLimit : messages().loginPendingLimit,
    );
  if (!response.ok)
    throw new CliError("service", `HTTP_${response.status}`, messages().loginFailed);
  return record(record(await response.json().catch(() => undefined)).data);
}

export async function login(options: LoginOptions): Promise<{
  expiresAt?: string;
  autoRenew?: boolean;
}> {
  let token = options.manualToken;
  let lifetime: ReturnType<typeof credentialLifetime> | undefined;
  if (token === undefined) {
    token = `hoox_at_${randomBytes(32).toString("base64url")}`;
    // 浏览器只拿到短授权码。只有持有本地生成的高熵凭据的 CLI 才能领取。
    const proofHash = createHash("sha256").update(token, "utf8").digest("hex");
    const started = await exchange(options, "start", { name: options.name, proofHash });
    if (
      typeof started.code !== "string" ||
      !/^[A-HJ-NP-Z2-9]{8}$/u.test(started.code) ||
      typeof started.expiresAt !== "string" ||
      !Number.isFinite(Date.parse(started.expiresAt)) ||
      typeof started.intervalSeconds !== "number" ||
      started.intervalSeconds < 1 ||
      started.intervalSeconds > 10
    )
      return invalidResponse();
    const url = authorizationPage(started.authorizationUrl, started.code, options.origin);
    options.inform(messages().authorizationLink(url.href, started.code));
    if (options.browser) options.openPage(url);
    let interval = started.intervalSeconds * 1_000;
    while (Date.now() < Date.parse(started.expiresAt)) {
      await options.sleep(interval);
      if (Date.now() >= Date.parse(started.expiresAt)) break;
      let result: Record<string, unknown>;
      try {
        result = await exchange(options, "redeem", { token });
      } catch (error) {
        // 部署重启期间继续轮询；授权码到期时间限定了总等待时长。
        if (!(error instanceof CliError) || !/^(?:NETWORK_ERROR|HTTP_50[234])$/u.test(error.code))
          throw error;
        interval = Math.min(15_000, interval + 1_000);
        continue;
      }
      if (result.status === "pending") continue;
      if (result.status === "slow_down") {
        interval = Math.min(15_000, interval + 1_000);
        continue;
      }
      if (result.status === "expired") break;
      if (
        result.status !== "authorized" ||
        typeof result.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(result.expiresAt))
      )
        return invalidResponse();
      lifetime = credentialLifetime(result);
      break;
    }
    if (lifetime === undefined)
      throw new CliError(
        "authentication",
        "AUTHORIZATION_EXPIRED",
        messages().authorizationExpired,
      );
  } else {
    if (!/^hoox_at_[A-Za-z0-9_-]{43}$/u.test(token))
      throw new CliError("authentication", "INVALID_TOKEN", messages().enterValidToken);
    let response: Response;
    try {
      response = await options.fetcher(new URL("/v1/admin/control/agent-access", options.origin), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new CliError("service", "NETWORK_ERROR", messages().loginVerifyUnreachable);
    }
    const data = record(record(await response.json().catch(() => undefined)).data);
    if (!response.ok || data.canRead !== true)
      throw new CliError("authentication", "INVALID_TOKEN", messages().tokenRejected);
    lifetime = credentialLifetime(data);
  }
  try {
    await options.save(options.origin.origin, token);
  } catch {
    throw new CliError("file", "CREDENTIAL_WRITE_FAILED", messages().credentialWriteFailed);
  }
  return lifetime ?? {};
}

function credentialLifetime(data: Record<string, unknown>) {
  const { expiresAt, autoRenew } = data;
  return {
    ...(typeof expiresAt === "string" && Number.isFinite(Date.parse(expiresAt))
      ? { expiresAt }
      : {}),
    ...(typeof autoRenew === "boolean" ? { autoRenew } : {}),
  };
}

function authorizationPage(value: unknown, code: string, origin: URL): URL {
  // 旧服务端未提供授权地址，沿用原先的同源后台路径。
  const sameOriginPath = `/admin/access-tokens?cli-code=${code}`;
  if (value === undefined || value === sameOriginPath) return new URL(sameOriginPath, origin);
  try {
    if (typeof value !== "string" || value.length > 2_048) return invalidResponse();
    const url = new URL(value);
    controlOrigin(url.origin);
    if (
      url.username ||
      url.password ||
      url.hash ||
      !["/admin/access-tokens", "/access-tokens"].includes(url.pathname) ||
      url.search !== `?cli-code=${code}`
    )
      return invalidResponse();
    return url;
  } catch {
    return invalidResponse();
  }
}
