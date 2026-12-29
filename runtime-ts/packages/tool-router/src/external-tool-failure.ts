import type { ExternalToolVersion } from "@hoox/domain";
import { type ExternalToolFailureCode, ExternalToolTransportError } from "@hoox/run-contracts";
import type { ToolFailure } from "@hoox/run-contracts/runtime-agent-event";

// 写出后的中断仍是未知结果。仅在路由层核实版本为只读后才可降为普通失败。
export class ExternalDeliveryUnknown extends Error {
  constructor(readonly reason: ExternalToolFailureCode) {
    super("EXTERNAL_TOOL_RESULT_UNKNOWN");
  }
}

export function responseFailureCode(status?: number) {
  return status !== undefined && status >= 500 && status < 600
    ? "EXTERNAL_TOOL_SERVER_ERROR"
    : "EXTERNAL_TOOL_REJECTED";
}

export function respondedFailure(status?: number) {
  return new ExternalToolTransportError("responded_failure", responseFailureCode(status), status);
}

export function responseHeadFailure(status: number, readRejection?: boolean): Error | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (readRejection && status >= 400 && status < 500) return undefined;
  if (status >= 300 && status < 500) return respondedFailure(status);
  // MCP 探测不传正文策略。正式调用须收完整个 5xx 响应才结算失败。
  if (readRejection !== undefined && status >= 500 && status < 600) return undefined;
  return new Error("EXTERNAL_TOOL_RESULT_UNKNOWN");
}

// 已收到 4xx 就能确定拒绝，即使读取正文超时、断开或超限，也不再是未知写入。
export function responseReadFailure(error: Error, status?: number): Error {
  if (!status || status < 400 || status >= 500) return error;
  return new ExternalToolTransportError(
    "responded_failure",
    error instanceof ExternalDeliveryUnknown && error.reason === "EXTERNAL_TOOL_RESPONSE_LIMIT"
      ? "EXTERNAL_TOOL_RESPONSE_LIMIT"
      : "EXTERNAL_TOOL_REJECTED",
    status,
  );
}

export function knownExternalFailure(tool: ExternalToolVersion, error: unknown) {
  if (error instanceof ExternalToolTransportError) return error;
  if (error instanceof ExternalDeliveryUnknown && tool.sideEffect === "read_only") {
    return new ExternalToolTransportError("responded_failure", error.reason);
  }
  return undefined;
}

const messages = {
  EXTERNAL_TOOL_UNAVAILABLE: "无法连接外部工具或目标被出站规则拦截。",
  EXTERNAL_TOOL_REJECTED: "外部工具请求被拒绝。",
  EXTERNAL_TOOL_SERVER_ERROR: "对方服务出错，未取得结果。",
  EXTERNAL_TOOL_TIMEOUT: "等待外部工具响应超过设置的时限。",
  EXTERNAL_TOOL_RESPONSE_LIMIT: "外部工具响应超过大小限制。",
  EXTERNAL_TOOL_INVALID_ARGUMENTS: "工具参数不符合已发布的输入约束。",
  EXTERNAL_TOOL_CHECK_PREVIOUS_RESULT: "上次写入的结果未知，请先用只读工具核实。",
} satisfies Record<ExternalToolFailureCode | "EXTERNAL_TOOL_CHECK_PREVIOUS_RESULT", string>;

export function externalFailure(code: keyof typeof messages, status?: number) {
  const httpStatus =
    status !== undefined && Number.isInteger(status) && status >= 300 && status < 600
      ? status
      : undefined;
  return httpStatus === undefined
    ? { code, message: messages[code] }
    : { code, message: `HTTP ${httpStatus}`, httpStatus };
}

/** 公开事件只从受控代码重建原因，不转发工具的正文或任意诊断字段。 */
export function externalToolFailure(details: unknown): ToolFailure | undefined {
  if (
    !details ||
    typeof details !== "object" ||
    !("error" in details) ||
    typeof details.error !== "string" ||
    !Object.hasOwn(messages, details.error)
  )
    return undefined;
  return externalFailure(
    details.error as keyof typeof messages,
    "httpStatus" in details && typeof details.httpStatus === "number"
      ? details.httpStatus
      : undefined,
  );
}
