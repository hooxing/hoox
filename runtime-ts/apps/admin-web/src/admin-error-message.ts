import { AdminApiError } from "./api.js";

// 管理端通用操作失败文案的唯一来源。非 AdminApiError（网络或未知异常）不暴露内部信息。
export const ADMIN_OPERATION_FAILED_MESSAGE = "操作未完成，请刷新后重试。";

export function adminErrorMessage(reason: unknown): string {
  return reason instanceof AdminApiError ? reason.message : ADMIN_OPERATION_FAILED_MESSAGE;
}
