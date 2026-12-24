import { adminOperations } from "@hoox/protocol";
import { HooxAdminClient } from "@hoox/sdk/admin";

// 部署重启约需一分钟；退避合计 61 秒，用尽后如实报错，持续故障不会被一直等待掩盖。
export const gatewayRetryDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;
export const gatewayStatuses: ReadonlySet<number> = new Set([502, 503, 504]);

type Operation = Parameters<HooxAdminClient["request"]>[0];

// 重复执行不会多写数据的 POST 操作。
const repeatablePosts: ReadonlySet<string> = new Set([
  "listRuns",
  "listUserAppRuns",
  "previewScreening",
  "previewUserAppScreening",
  "previewEvaluationBatch",
  "previewUserAppBinding",
  "draftEvaluationImportCases",
  // 会写入，但按来源运行去重，重复执行不会多加用例。
  "importEvaluationRunCases",
]);

/** read 可直接重试；keyed 由服务端按幂等键回放；write 重试可能重复写入。 */
export type ReplaySafety = "read" | "keyed" | "write";

export type GatewayFailure = Error & {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;
  replaySafety?: ReplaySafety;
};

export function isTransientGatewayError(error: unknown): error is GatewayFailure {
  if (!(error instanceof Error) || error.name !== "HooxError") return false;
  const { status, code, retryable } = error as GatewayFailure;
  // 没有错误信封时 code 退化为 HTTP_<状态>；后台信封明确声明不可重试时照办。
  return (
    status !== undefined && gatewayStatuses.has(status) && (retryable || code === `HTTP_${status}`)
  );
}

export function retryNotice(status: number | undefined, attempt: number): string {
  const seconds = (gatewayRetryDelays[attempt] ?? 0) / 1_000;
  return `后台暂时不可用（HTTP ${status}），${seconds} 秒后重试（第 ${attempt + 1}/${gatewayRetryDelays.length} 次）。`;
}

export class ResilientAdminClient extends HooxAdminClient {
  /** --wait 的总截止时间；重试不越过它。 */
  deadline: number | undefined;

  constructor(
    options: ConstructorParameters<typeof HooxAdminClient>[0],
    private readonly sleep: (milliseconds: number) => Promise<void>,
    private readonly notify: (message: string) => void,
  ) {
    super(options);
  }

  override async request<Key extends Operation>(
    ...[operation, input]: Parameters<typeof HooxAdminClient.prototype.request<Key>>
  ): ReturnType<typeof HooxAdminClient.prototype.request<Key>> {
    const headers = input.headers as Record<string, string> | undefined;
    const safety: ReplaySafety =
      adminOperations[operation as keyof typeof adminOperations]?.method === "GET" ||
      repeatablePosts.has(operation)
        ? "read"
        : headers?.["idempotency-key"]
          ? "keyed"
          : "write";
    for (let attempt = 0; ; attempt += 1) {
      try {
        // 首次沿用调用方的超时；重试必须换新信号，原信号的计时包含了退避等待。
        return await super.request(
          operation,
          (attempt ? { ...input, signal: AbortSignal.timeout(60_000) } : input) as never,
        );
      } catch (error) {
        if (!isTransientGatewayError(error)) throw error;
        error.replaySafety = safety;
        const delay = gatewayRetryDelays[attempt];
        if (
          safety === "write" ||
          delay === undefined ||
          (this.deadline !== undefined && Date.now() + delay >= this.deadline)
        )
          throw error;
        this.notify(retryNotice(error.status, attempt));
        await this.sleep(delay);
      }
    }
  }
}

export type EntryVerdict = "not_exposed" | "credential" | "unknown";

/**
 * 入口直接返回的 401 没有错误信封，无法区分凭据失效与接口未放行。
 * 用同一凭据读一次命令行必然放行的 agent-access 来判定。
 */
export async function diagnoseEntryRejection(
  origin: URL,
  token: string,
  fetcher: typeof fetch,
): Promise<EntryVerdict> {
  try {
    const response = await fetcher(new URL(adminOperations.getAgentAccess.path, origin), {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    void response.body?.cancel().catch(() => {});
    if (response.ok) return "not_exposed";
    return response.status === 401 ? "credential" : "unknown";
  } catch {
    return "unknown";
  }
}

export const entryRejection = {
  not_exposed: {
    kind: "service",
    code: "ENDPOINT_NOT_EXPOSED",
    message:
      "凭据有效，但后台入口没有向命令行开放这个接口。重新登录无法解决，请让部署方检查入口放行规则。",
    nextOperation: "hoox guide issues",
  },
  credential: {
    kind: "authentication",
    code: "UNAUTHORIZED",
    message:
      "后台凭据无效、已过期或已撤销。请重新运行 hoox login，如果使用手动令牌，请提供新令牌。",
    nextOperation: "hoox login",
  },
  unknown: {
    kind: "service",
    code: "ENTRY_REJECTED",
    message: "后台入口返回了 401，且暂时无法确认是凭据失效还是接口未开放。请稍后重新执行原命令。",
    nextOperation: "稍后重新执行原命令",
  },
} as const;
