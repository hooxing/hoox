const STABLE_TOKEN = /^[A-Z][A-Z0-9_]{2,63}$/u;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
const SQL_STATE = /^[0-9A-Z]{5}$/u;
const STACK_FRAME = /^\s+at [^\n]*?[^\s/\\()]+:\d+:\d+\)?$/u;

/**
 * 开发者日志可记录的异常摘要。异常正文可能带用户内容、SQL 或凭据，因此只保留类型、
 * 稳定错误码和调用位置；正文仅在整体就是稳定错误码时保留。
 */
export function describeErrorForLog(error: unknown): {
  readonly errorType: string;
  readonly errorCode?: string;
  readonly reason?: string;
  readonly frames?: readonly string[];
} {
  if (!(error instanceof Error)) return { errorType: "Unknown" };
  const code = (error as { readonly code?: unknown }).code;
  // 正文可以多行并伪装成调用帧，先从 stack 中整体剔除再取帧。
  const stack = error.stack ?? "";
  const messageAt = stack.indexOf(error.message);
  const frames = (messageAt < 0 ? "" : stack.slice(messageAt + error.message.length))
    .split("\n")
    .filter((line) => STACK_FRAME.test(line))
    .slice(0, 6)
    .map((line) => line.trim());
  return {
    errorType: ERROR_NAME.test(error.name) ? error.name : "Error",
    ...(typeof code === "string" && (STABLE_TOKEN.test(code) || SQL_STATE.test(code))
      ? { errorCode: code }
      : {}),
    ...(STABLE_TOKEN.test(error.message) ? { reason: error.message } : {}),
    ...(frames.length === 0 ? {} : { frames }),
  };
}
