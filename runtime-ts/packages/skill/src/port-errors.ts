import { SkillServiceError } from "./errors.js";

/** 识别跨端口传递的提交未知错误，不依赖持久层实现。 */
export function isSkillPortOutcomeUnknown(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TransactionCommitUnknownError" ||
      (error.name === "PersistenceError" && "code" in error && error.code === "OUTCOME_UNKNOWN"))
  );
}

export function isSkillPortBoundaryError(error: unknown): boolean {
  return (
    error instanceof SkillServiceError ||
    (error instanceof Error && error.name === "UserAppFeatureDisabledError") ||
    isSkillPortOutcomeUnknown(error)
  );
}
