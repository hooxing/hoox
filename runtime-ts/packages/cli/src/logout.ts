import { CliError } from "./errors.js";
import { ResilientAdminClient } from "./gateway.js";
import { messages } from "./i18n/index.js";

type LogoutOptions = {
  readonly origin: URL;
  readonly fetcher: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly load: () => Promise<string | undefined>;
  readonly remove: () => Promise<void>;
  readonly inform: (message: string) => void;
};

/**
 * 撤销 login 保存的凭据并删除本机副本。只有服务端确认撤销或确认早已失效才算退出成功；
 * 其他结果同样删除本机副本，再以错误说明服务端授权可能仍在。
 */
export async function logout(
  options: LogoutOptions,
): Promise<"revoked" | "inactive" | "not_logged_in"> {
  const token = (await options.load())?.trim();
  if (token === undefined) return "not_logged_in";
  let status: "revoked" | "inactive" | undefined;
  let reason = "INVALID_CREDENTIAL";
  if (/^hoox_at_[A-Za-z0-9_-]{43}$/u.test(token)) {
    try {
      const client = new ResilientAdminClient(
        { baseUrl: options.origin.origin, token, fetch: options.fetcher },
        options.sleep,
        options.inform,
      );
      const { data } = await client.request("revokeCliLogin", {
        signal: AbortSignal.timeout(15_000),
      });
      if (data.status === "revoked" || data.status === "inactive") status = data.status;
      else reason = "INVALID_RESPONSE";
    } catch (error) {
      reason = String((error as { code?: unknown }).code ?? "NETWORK_ERROR");
    }
  }
  try {
    await options.remove();
  } catch {
    throw new CliError(
      "file",
      "CREDENTIAL_DELETE_FAILED",
      messages().credentialDeleteFailed(status !== undefined),
    );
  }
  if (status === undefined)
    throw new CliError("service", "REVOKE_UNCONFIRMED", messages().revokeUnconfirmed(reason));
  return status;
}
