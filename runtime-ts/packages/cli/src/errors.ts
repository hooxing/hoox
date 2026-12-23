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
