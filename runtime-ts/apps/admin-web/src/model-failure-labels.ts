/** 模型调用失败类别的文案键，运行详情与运营概览共用。 */
export const MODEL_FAILURE_LABELS = {
  quota_exhausted: "modelFailureQuota",
  invalid_credentials: "modelFailureCredentials",
  rate_limited: "modelFailureRateLimited",
  provider_unavailable: "modelFailureProvider",
  timeout: "modelFailureTimeout",
  request_rejected: "modelFailureRejected",
} as const;
