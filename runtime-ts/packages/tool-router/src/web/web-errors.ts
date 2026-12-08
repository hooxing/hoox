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
