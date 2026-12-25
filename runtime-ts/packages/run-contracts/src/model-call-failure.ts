/** 开发者可见的模型调用失败类别；拿不准的一律归为可重试的 provider_unavailable。 */
export const MODEL_CALL_FAILURE_CATEGORIES = [
  "quota_exhausted",
  "invalid_credentials",
  "rate_limited",
  "provider_unavailable",
  "timeout",
  "request_rejected",
] as const;
export type ModelCallFailureCategory = (typeof MODEL_CALL_FAILURE_CATEGORIES)[number];

/**
 * 已脱敏、限长的模型调用失败事实。只供后台展示与重试判断，不得写入 Run 事件、
 * Thread Context 或任何终端用户可读的接口。
 */
export interface ModelCallFailure {
  readonly category: ModelCallFailureCategory;
  /** false 表示原样重试不会恢复，Run 应直接失败。 */
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly providerCode?: string;
  readonly providerMessage?: string;
}

/** 主对话之外的模型调用（如压缩历史）用它把失败原因带回 Run 收尾；正文保持固定。 */
export class ModelCallFailedError extends Error {
  readonly failure: ModelCallFailure;

  constructor(failure: ModelCallFailure) {
    super("MODEL_CALL_FAILED");
    this.failure = failure;
    this.name = "ModelCallFailedError";
  }
}

/** 沿 cause 链取出模型调用失败；链长有界，避免循环引用。 */
export function modelCallFailureOf(error: unknown): ModelCallFailure | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof ModelCallFailedError) return current.failure;
    current = current.cause;
  }
  return undefined;
}

/** 写入失败由调用方吞没；该记录只用于诊断，不影响 Run 终态。 */
export interface ModelCallFailurePort {
  record(input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly attemptId: string;
    readonly failure: ModelCallFailure;
  }): Promise<void>;
}
