import type { ExternalToolVersion, HttpToolMethod } from "@hoox/domain";

import type { ExecutionFence } from "./ports.js";

export interface ValidatedExternalTarget {
  readonly url: URL;
  readonly hostname: string;
  readonly servername: string;
  readonly hostHeader: string;
  /** 唯一允许用于 TCP 连接的、已完成策略校验的地址。 */
  readonly address: string;
  readonly addresses: readonly string[];
}

export type ExternalToolFailureCode =
  | "EXTERNAL_TOOL_UNAVAILABLE"
  | "EXTERNAL_TOOL_REJECTED"
  | "EXTERNAL_TOOL_SERVER_ERROR"
  | "EXTERNAL_TOOL_TIMEOUT"
  | "EXTERNAL_TOOL_RESPONSE_LIMIT"
  | "EXTERNAL_TOOL_INVALID_ARGUMENTS";

export type ExternalToolFailureDisposition = "not_sent" | "responded_failure";

/** 可安全归一化的失败明确排除结果未知；其余传输异常由调用方按 UNKNOWN 处理。 */
export class ExternalToolTransportError extends Error {
  readonly disposition: ExternalToolFailureDisposition;
  readonly safeCode: ExternalToolFailureCode;
  readonly httpStatus?: number;

  override readonly name = "ExternalToolTransportError";
  constructor(
    disposition: ExternalToolFailureDisposition,
    safeCode: ExternalToolFailureCode,
    httpStatus?: number,
  ) {
    super(safeCode);
    this.disposition = disposition;
    this.safeCode = safeCode;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

export interface ExternalToolCallContext {
  readonly tenantId: string;
  readonly endUserId?: string;
  readonly threadId: string;
  readonly runId: string;
}

export interface ExternalToolEvidence {
  readonly tool: string;
  readonly idempotencyKey: string;
  readonly request:
    | { readonly method: string; readonly path: string; readonly body: string }
    | { readonly arguments: Readonly<Record<string, unknown>> };
  readonly response: { readonly status: number; readonly body: string } | null;
}

/** 由 MCP/HTTP 传输实现；不得重试，未分类异常交回恢复协议。 */
export interface ExternalToolTransport {
  invoke(input: {
    readonly tool: ExternalToolVersion;
    readonly target: ValidatedExternalTarget;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly callContext: ExternalToolCallContext;
    readonly credential?: string;
    readonly idempotencyKey: string;
    readonly captureEvidence?: (value: ExternalToolEvidence | "incomplete") => void;
    /** HTTP 工具版本绑定的方法；HTTP Transport 在缺失时必须以 `not_sent` 拒绝，不得默认 POST。 */
    readonly method?: HttpToolMethod;
    readonly timeoutMs: number;
    /** 整次调用（含 DNS 预检）共享的绝对截止时间（Unix 毫秒）；Transport 不得在其后继续等待。 */
    readonly deadlineAt: number;
    readonly maxResponseBytes: number;
    readonly redirect: "error";
    readonly signal?: AbortSignal;
  }): Promise<ExternalToolTransportResponse>;
}

export interface ExternalToolTransportResponse {
  /** 完整的 4xx 或 5xx 可携带受限正文，投影前不可直接写入轨迹、回执或事件。 */
  readonly rejectedStatus?: number;
  /** 成功响应的空正文表示接收端以合法的空响应（如 204）结束。 */
  readonly body: Uint8Array;
  readonly contentType: string;
  /** 本次请求携带的认证材料（签名、时间戳等）；调用方必须从模型可见结果中剔除，且不得写入日志。 */
  readonly authMaterial?: readonly string[];
  /** MCP 在选择工具内容前还须检查完整响应，包括未被选中的内容块。 */
  readonly credentialEcho?: boolean;
}

export interface ExternalToolRuntimeSnapshot {
  readonly tool: ExternalToolVersion;
  /** 只供传输适配器使用，禁止投影到日志、事件或模型结果。 */
  readonly credential?: string;
}

export class ExternalToolSnapshotError extends Error {
  readonly code:
    | "EXTERNAL_TOOL_REVOKED"
    | "EXTERNAL_TOOL_SNAPSHOT_INVALID"
    | "EXTERNAL_TOOL_SNAPSHOT_UNAVAILABLE";

  constructor(code: ExternalToolSnapshotError["code"]) {
    super(code);
    this.code = code;
  }
}

/** 仅为持有当前执行栅栏的 Worker 返回快照内版本；读取故障不构成撤销证据。 */
export interface ExternalToolSnapshotReader {
  read(input: {
    readonly fence: ExecutionFence;
    readonly toolVersionIds: readonly string[];
  }): Promise<readonly ExternalToolRuntimeSnapshot[]>;
}
