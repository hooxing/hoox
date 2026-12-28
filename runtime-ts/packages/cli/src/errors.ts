import { messages } from "./i18n/index.js";

export type ErrorKind =
  | "usage"
  | "validation"
  | "authentication"
  | "service"
  | "file"
  | "wait_timeout"
  | "grader_failed";
export type FieldError = { path: string; code: string; message: string };

export const exitCodes: Record<ErrorKind, number> = {
  usage: 1,
  validation: 2,
  authentication: 3,
  service: 4,
  file: 5,
  wait_timeout: 6,
  grader_failed: 7,
};

export class CliError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly code: string,
    message: string,
    readonly errors: readonly FieldError[] = [],
    readonly details?: Readonly<{
      retryable: boolean;
      requestId?: string;
      nextOperation?: string;
      idempotencyKey?: string;
    }>,
  ) {
    super(message);
  }
}

/** 只在服务端 5xx、无效响应或内部错误时提示；用法、权限和网络问题不提示。 */
export function platformIssueHint(error: CliError): string | undefined {
  if (
    error.kind !== "service" ||
    error.code === "NETWORK_ERROR" ||
    // 退出登录没能确认撤销，原因多在网络或入口；处理办法已写在消息里。
    error.code === "REVOKE_UNCONFIRMED" ||
    /^HTTP_4/u.test(error.code)
  )
    return undefined;
  return messages().platformIssueHint;
}
