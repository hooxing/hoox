import {
  ApiError,
  AuthenticationError,
  CubeSandboxError,
  FilesystemNotFoundError,
  SandboxNotFoundError,
  TemplateNotFoundError,
} from "@cubesandbox/sdk";

import type { UncertainLifecycleEvent } from "./lifecycle.js";

export type SandboxErrorCode =
  | "CANCELLED"
  | "TIMEOUT"
  | "NOT_FOUND"
  | "AUTHENTICATION"
  | "INVALID_ARGUMENT"
  | "UNKNOWN"
  | "PROTOCOL"
  | "RESOURCE_VOLUME_FAILED"
  | "CREATE_UNAVAILABLE"
  | "UPSTREAM";

/** 对外只暴露稳定错误码，禁止业务层依赖上游 SDK 的类名或英文消息。 */
export class SandboxRuntimeError extends Error {
  constructor(
    readonly code: SandboxErrorCode,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "SandboxRuntimeError";
  }
}

export class SandboxCreateUnknownError extends SandboxRuntimeError {
  constructor(
    message: string,
    cause: unknown,
    readonly event: UncertainLifecycleEvent,
  ) {
    super("UNKNOWN", message, cause);
  }
}

export function mapSandboxError(error: unknown, operation: string): SandboxRuntimeError {
  if (error instanceof SandboxRuntimeError) return error;
  if (
    error instanceof SandboxNotFoundError ||
    error instanceof TemplateNotFoundError ||
    error instanceof FilesystemNotFoundError
  ) {
    return new SandboxRuntimeError("NOT_FOUND", `${operation} 的目标不存在`, error);
  }
  if (error instanceof AuthenticationError) {
    return new SandboxRuntimeError("AUTHENTICATION", `${operation} 未通过 CubeSandbox 鉴权`, error);
  }
  if (
    error instanceof ApiError &&
    /plugin_volume[\s\S]*RESOURCEFS_VOLUME_PLUGIN_FAILED/iu.test(error.message)
  ) {
    return new SandboxRuntimeError(
      "RESOURCE_VOLUME_FAILED",
      `${operation} 的 Resource Volume 挂载失败`,
      error,
    );
  }

  if (
    error instanceof ApiError &&
    /template[\s\S]*(?:not ready on any healthy node|has no ready replica)|no healthy nodes available for template creation/iu.test(
      error.message,
    )
  ) {
    return new SandboxRuntimeError(
      "CREATE_UNAVAILABLE",
      `${operation} 当前没有可用的模板副本`,
      error,
    );
  }

  const message = error instanceof Error ? error.message : String(error);
  if (/abort|cancel/i.test(message)) {
    return new SandboxRuntimeError("CANCELLED", `${operation} 已取消`, error);
  }
  if (/timed?\s*out|timeout/i.test(message)) {
    return new SandboxRuntimeError("TIMEOUT", `${operation} 超时`, error);
  }
  if (/not[ -]?found|http\s*404/i.test(message)) {
    return new SandboxRuntimeError("NOT_FOUND", `${operation} 的目标不存在`, error);
  }
  if (error instanceof ApiError || error instanceof CubeSandboxError) {
    return new SandboxRuntimeError("UPSTREAM", `${operation} 的 CubeSandbox 请求失败`, error);
  }
  if (error instanceof SyntaxError || /invalid json|unexpected token/i.test(message)) {
    return new SandboxRuntimeError("PROTOCOL", `${operation} 收到无法解析的上游响应`, error);
  }
  return new SandboxRuntimeError("UPSTREAM", `${operation} 发生未知上游错误`, error);
}

/**
 * 不可远端取消操作的安全包装：AbortSignal 只记录取消请求，操作一旦开始就等待上游 settle。
 * 这样调用方不会在文件写入仍可能迟到时误以为操作已经停止。
 */
export async function settledOperation<T>(
  operation: string,
  action: () => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  assertPositiveInteger(options.timeoutMs, `${operation} timeoutMs`);
  if (options.signal?.aborted) {
    throw new SandboxRuntimeError(
      "CANCELLED",
      `${operation} 未开始：已请求取消`,
      options.signal.reason,
    );
  }

  let cancellationRequested = false;
  const onAbort = () => {
    cancellationRequested = true;
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const startedAt = Date.now();
  let result: T | undefined;
  let actionError: unknown;
  let actionFailed = false;
  try {
    result = await action();
  } catch (error) {
    actionFailed = true;
    actionError = error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }

  // 安全点采用固定优先级：CANCELLED > TIMEOUT > action 结果（含 UPSTREAM）。
  // 即使远端最终失败，也不能覆盖执行期间已经发生的本地取消或期限事实。
  if (cancellationRequested) {
    throw new SandboxRuntimeError(
      "CANCELLED",
      `${operation} 已安全结束，但执行期间收到取消请求`,
      options.signal?.reason,
    );
  }
  if (options.timeoutMs !== undefined && Date.now() - startedAt >= options.timeoutMs) {
    throw new SandboxRuntimeError("TIMEOUT", `${operation} 已安全结束，但超过调用方期限`);
  }
  if (actionFailed) throw mapSandboxError(actionError, operation);
  return result as T;
}

export function assertPositiveInteger(value: number | undefined, label: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
    throw new SandboxRuntimeError("INVALID_ARGUMENT", `${label} 必须是正整数`);
  }
}
