import { createHash, randomBytes } from "node:crypto";
import { adminCliLogin } from "@hoox/protocol";
import { controlOrigin, invalidResponse, record } from "./client.js";
import { CliError } from "./errors.js";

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
    throw new CliError("service", "NETWORK_ERROR", "无法连接后台，请检查地址和网络");
  }
  if (response.status === 429) return { status: "slow_down" } as Record<string, unknown>;
  if (response.status === 409)
    throw new CliError(
      "service",
      "HTTP_409",
      action === "redeem"
        ? "有效令牌已达创建者或平台上限，请在后台撤销不用的令牌后重新运行 hoox login"
        : "当前待授权请求过多，请稍后重新运行 hoox login",
    );
  if (!response.ok)
    throw new CliError("service", `HTTP_${response.status}`, "后台无法完成命令行授权");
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
    options.inform(`浏览器授权链接 ${url.href}\n请确认授权码 ${started.code}`);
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
        "授权链接已过期，请重新运行 hoox login",
      );
  } else {
    if (!/^hoox_at_[A-Za-z0-9_-]{43}$/u.test(token))
      throw new CliError("authentication", "INVALID_TOKEN", "请输入有效的后台访问令牌");
    let response: Response;
    try {
      response = await options.fetcher(new URL("/v1/admin/control/agent-access", options.origin), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new CliError("service", "NETWORK_ERROR", "无法验证后台凭据，请检查地址和网络");
    }
    const data = record(record(await response.json().catch(() => undefined)).data);
    if (!response.ok || data.canRead !== true)
      throw new CliError(
        "authentication",
        "INVALID_TOKEN",
        "后台访问令牌无效、已过期或已撤销，请在后台创建新令牌后重新运行 hoox login --token-stdin",
      );
    lifetime = credentialLifetime(data);
  }
  try {
    await options.save(options.origin.origin, token);
  } catch {
    throw new CliError(
      "file",
      "CREDENTIAL_WRITE_FAILED",
      "无法安全写入本地凭据，请检查帐号的凭据目录权限",
    );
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
