export type ErrorKind =
  | "usage"
  | "validation"
  | "authentication"
  | "service"
  | "file"
  | "wait_timeout";
export type FieldError = { path: string; code: string; message: string };

export const exitCodes: Record<ErrorKind, number> = {
  usage: 1,
  validation: 2,
  authentication: 3,
  service: 4,
  file: 5,
  wait_timeout: 6,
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
  if (error.kind !== "service" || error.code === "NETWORK_ERROR" || /^HTTP_4/u.test(error.code))
    return undefined;
  return "这可能是 hoox 平台问题。确认不是配置或用法问题后，可按 hoox guide issues 查重并提交 issue。";
}
