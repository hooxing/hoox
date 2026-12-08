export class WebToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
}

export function projectWebFailure(error: unknown, signal?: AbortSignal): WebToolError {
  if (error instanceof WebToolError) return error;
  if (signal?.reason instanceof DOMException && signal.reason.name === "TimeoutError") {
    return new WebToolError("UPSTREAM_TIMEOUT", "网页服务请求超时");
  }
  if (signal?.aborted) return new WebToolError("CANCELLED", "网页请求已取消");
  return new WebToolError("UPSTREAM_NETWORK", "无法连接网页服务（DNS、网络或 TLS 错误）");
}

export function targetNetworkFailure(error: unknown): WebToolError {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  const message = /^(?:ENOTFOUND|EAI_AGAIN|ENODATA)$/u.test(code)
    ? "无法访问该网址：域名解析失败"
    : "无法访问该网址：目标网页连接失败";
  return new WebToolError("TARGET_NETWORK", message);
}

export function targetHttpFailure(status: number): WebToolError {
  return new WebToolError("TARGET_HTTP", `目标网页不存在或不可用（HTTP ${status}）`, status);
}
