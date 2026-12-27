import { createHash } from "node:crypto";

/**
 * 固定受控 Tool 回执的持久化端口。实现必须在返回 persisted 前完成 stable/trace Blob 的
 * 校验和引用提交；不能把“已发起上传”误报为“已保存”。
 */
export interface TraceBlobPersistencePort {
  persistTrace(input: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly body: Uint8Array;
    readonly sha256: string;
  }): Promise<TraceBlobPersistenceResult>;
}

export type TraceBlobPersistenceResult =
  | {
      readonly outcome: "persisted" | "replayed";
      readonly referenceId: string;
      readonly blob: StableTraceBlobIdentity;
    }
  | { readonly outcome: "conflict" | "unavailable" | "unknown"; readonly retryable?: false };

/** 不可伪造的 stable identity 必须同时绑定租户、用途、incarnation 与物理键。 */
export interface StableTraceBlobIdentity {
  readonly kind: "stable";
  readonly tenantId: string;
  readonly purpose: "trace";
  readonly sha256: string;
  readonly size: number;
  readonly incarnationId: string;
  readonly physicalObjectKey: string;
}

export interface ToolObservationRolloutPort {
  appendToolCall(input: {
    readonly binding: ToolObservationBinding;
    readonly idempotencyKey: string;
    readonly toolCallId: string;
    readonly parentToolCallId?: string;
    readonly toolName: string;
  }): Promise<{
    readonly outcome: "created" | "replayed" | "conflict" | "unavailable" | "unknown";
  }>;
  appendToolResult(input: {
    readonly binding: ToolObservationBinding;
    readonly idempotencyKey: string;
    readonly toolCallId: string;
    readonly parentToolCallId?: string;
    readonly body: Readonly<Record<string, unknown>>;
    readonly isTruncated: boolean;
    /** 只有截断的观察需要 stable trace Blob 保存完整回执；未截断时回执已完整内联在 body。 */
    readonly blob?: {
      readonly referenceId: string;
      readonly sha256: string;
      readonly size: number;
    };
  }): Promise<{
    readonly outcome: "created" | "replayed" | "conflict" | "unavailable" | "unknown";
  }>;
}

export interface ToolObservationBinding {
  readonly tenantId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly rootRunId: string;
  readonly workspaceId: string;
  readonly baseRevisionId?: string;
  readonly attemptId: string;
  readonly agentThreadId: string;
  readonly runClaimToken: string;
  readonly runClaimEpoch: number;
  readonly workspaceLeaseRootRunId: string;
  readonly workspaceLeaseEpoch: number;
}

export interface ToolObservationInput {
  readonly binding: ToolObservationBinding;
  readonly idempotencyKey: string;
  readonly toolCallId: string;
  readonly parentToolCallId?: string;
  readonly toolName: string;
}

export type ControlledToolOutcome = "succeeded" | "failed";

export interface ControlledToolReceipt {
  readonly schemaVersion: 1;
  readonly trust: "sandbox_untrusted";
  readonly toolName: string;
  readonly outcome: ControlledToolOutcome;
  readonly executionMode?: "playground_mock";
  readonly message: string;
}

/** 该端口保存 durable 配对回执；模型可见的有界命令结果由工具适配器独立返回。 */
export interface ControlledToolReceiptSource {
  readControlledReceipt(input: {
    readonly toolCallId: string;
    readonly toolName: string;
  }): Promise<string | undefined>;
}

export function encodeControlledToolReceipt(
  toolName: string,
  outcome: ControlledToolOutcome,
  executionMode?: "playground_mock",
): string {
  if (!SAFE_ID.test(toolName)) throw new TypeError("Tool 名称格式无效");
  return JSON.stringify({
    schemaVersion: 1,
    trust: "sandbox_untrusted",
    toolName,
    outcome,
    ...(executionMode === undefined ? {} : { executionMode }),
    message:
      executionMode === "playground_mock"
        ? "工具调用由 Playground Mock 完成。"
        : outcome === "succeeded"
          ? "工具调用已完成。"
          : "工具调用未完成。",
  } satisfies ControlledToolReceipt);
}

export function parseControlledToolReceipt(value: string): ControlledToolReceipt {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError("Tool 执行回执不是有效 JSON");
  }
  if (parsed === null || typeof parsed !== "object") throw new TypeError("Tool 执行回执无效");
  const candidate = parsed as Partial<ControlledToolReceipt>;
  if (
    candidate.schemaVersion !== 1 ||
    candidate.trust !== "sandbox_untrusted" ||
    !SAFE_ID.test(candidate.toolName ?? "") ||
    (candidate.outcome !== "succeeded" && candidate.outcome !== "failed") ||
    (candidate.executionMode !== undefined && candidate.executionMode !== "playground_mock") ||
    value !==
      encodeControlledToolReceipt(
        candidate.toolName ?? "",
        candidate.outcome as ControlledToolOutcome,
        candidate.executionMode,
      )
  ) {
    throw new TypeError("Tool 执行回执不符合固定受控 schema");
  }
  return Object.freeze(candidate as ControlledToolReceipt);
}

export interface ToolObservationPolicy {
  /** durable 回执恢复投影的 UTF-8 总字节上限。 */
  readonly maxModelObservationBytes: number;
  /** Rollout body 独立硬上限；不得借模型预算放大持久事实。 */
  readonly maxRolloutBodyBytes?: number;
}

export type ToolObservationResult =
  | {
      readonly outcome: "recorded" | "replayed";
      readonly observation: string;
      readonly isTruncated: boolean;
    }
  | { readonly outcome: "conflict" | "unavailable" | "unknown" };

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u;
// OpenAI Responses 工具调用 ID 采用 `${call_id}|${item_id}` 复合格式，允许 `|` 与 `:`。
const TOOL_CALL_ID = /^[A-Za-z0-9][A-Za-z0-9._|:-]{0,199}$/u;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._|:-]{0,511}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const PHYSICAL_KEY = /^[\x21-\x7e]{1,1024}$/u;
const TRUNCATED_PREFIX = "[执行回执已保存，以下为截断内容]\n";

export function assertControlledToolObservation(input: {
  readonly receipt: ControlledToolReceipt;
  readonly observation: string;
  readonly isTruncated: boolean;
  readonly modelVisibleBytes: number;
  readonly reason?: string;
}): void {
  const encoded = encodeControlledToolReceipt(
    input.receipt.toolName,
    input.receipt.outcome,
    input.receipt.executionMode,
  );
  const encodedBytes = Buffer.byteLength(encoded, "utf8");
  if (
    Buffer.byteLength(input.observation, "utf8") !== input.modelVisibleBytes ||
    !Number.isSafeInteger(input.modelVisibleBytes) ||
    input.modelVisibleBytes < 0
  )
    throw new TypeError("Tool Observation 可见字节数无效");
  if (!input.isTruncated) {
    if (input.reason !== undefined || input.observation !== encoded)
      throw new TypeError("未截断 Tool Observation 与固定回执不一致");
    return;
  }
  if (input.modelVisibleBytes >= encodedBytes || input.observation === encoded) {
    throw new TypeError("截断 Tool Observation 必须严格短于完整固定回执");
  }
  if (input.reason !== "model_utf8_budget_or_rollout_body_budget")
    throw new TypeError("Tool Observation 截断原因无效");
  if (input.observation === "") return;
  if (!input.observation.startsWith(TRUNCATED_PREFIX)) {
    if (input.observation !== truncateUtf8(encoded, input.modelVisibleBytes))
      throw new TypeError("Tool Observation 不是固定回执的安全前缀");
    return;
  }
  const content = input.observation.slice(TRUNCATED_PREFIX.length);
  if (content !== truncateUtf8(encoded, Buffer.byteLength(content, "utf8")))
    throw new TypeError("Tool Observation 不是固定回执的安全前缀");
}

/**
 * 把“保存完整事实”和“投影给模型”拆成不能倒置的两个阶段。固定受控回执未截断时，
 * 完整回执已逐字内联在 Rollout body（schemaVersion 3），恢复直接从 body 重建；只有
 * 截断观察才先提交 stable trace Blob 保存完整回执（schemaVersion 2）。
 */
export class ToolObservationPipeline {
  readonly #maxModelObservationBytes: number;
  readonly #maxRolloutBodyBytes: number;

  constructor(
    private readonly traces: TraceBlobPersistencePort,
    private readonly rollout: ToolObservationRolloutPort,
    private readonly outputs: ControlledToolReceiptSource,
    policy: ToolObservationPolicy,
  ) {
    if (
      !Number.isSafeInteger(policy.maxModelObservationBytes) ||
      policy.maxModelObservationBytes < 1
    ) {
      throw new TypeError("模型 Observation UTF-8 预算必须是正整数");
    }
    this.#maxModelObservationBytes = policy.maxModelObservationBytes;
    this.#maxRolloutBodyBytes = boundedRolloutBudget(policy.maxRolloutBodyBytes ?? 16 * 1024);
  }

  async record(input: ToolObservationInput): Promise<ToolObservationResult> {
    assertInput(input);
    const controlledReceipt = await this.outputs.readControlledReceipt({
      toolCallId: input.toolCallId,
      toolName: input.toolName,
    });
    if (controlledReceipt === undefined) return { outcome: "conflict" };
    const receipt = parseControlledToolReceipt(controlledReceipt);
    if (receipt.toolName !== input.toolName) return { outcome: "conflict" };
    // 回执由 Runtime 按 toolName+outcome 固定编码，未截断时 body 已包含全部事实；
    // 再为同样的几十字节走一遍 Blob 提交协议（约 15 次往返）没有任何恢复价值。
    const buildInlineBody = (rendered: {
      readonly observation: string;
      readonly isTruncated: boolean;
    }) =>
      Object.freeze({
        schemaVersion: 3,
        toolName: input.toolName,
        receipt,
        truncation: Object.freeze({
          isTruncated: rendered.isTruncated,
          modelVisibleBytes: Buffer.byteLength(rendered.observation, "utf8"),
        }),
        observation: rendered.observation,
      });
    const inline = fitObservationToBothBudgets(
      controlledReceipt,
      this.#maxModelObservationBytes,
      this.#maxRolloutBodyBytes,
      buildInlineBody,
    );
    if (!inline.isTruncated) {
      const appended = await this.rollout.appendToolResult({
        binding: input.binding,
        idempotencyKey: `${input.idempotencyKey}.rollout`,
        toolCallId: input.toolCallId,
        ...(input.parentToolCallId === undefined
          ? {}
          : { parentToolCallId: input.parentToolCallId }),
        body: buildInlineBody(inline),
        isTruncated: false,
      });
      if (appended.outcome !== "created" && appended.outcome !== "replayed") {
        return { outcome: appended.outcome as "conflict" | "unavailable" | "unknown" };
      }
      return { outcome: appended.outcome === "created" ? "recorded" : "replayed", ...inline };
    }
    const bytes = Buffer.from(controlledReceipt, "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const persisted = await this.traces.persistTrace({
      tenantId: input.binding.tenantId,
      idempotencyKey: `${input.idempotencyKey}.trace`,
      body: bytes,
      sha256,
    });
    if (!isPersistedTrace(persisted)) {
      // 失败/未知时绝不将原始输出放进 Rollout，也不向模型宣称受控回执已经保存。
      return persisted;
    }
    assertPersistedTrace(input.binding.tenantId, sha256, bytes.byteLength, persisted);

    const buildBody = (rendered: { readonly observation: string; readonly isTruncated: boolean }) =>
      Object.freeze({
        schemaVersion: 2,
        toolName: input.toolName,
        receiptSha256: sha256,
        receiptBytes: bytes.byteLength,
        receipt,
        traceBlob: Object.freeze({ referenceId: persisted.referenceId }),
        truncation: Object.freeze({
          isTruncated: rendered.isTruncated,
          ...(rendered.isTruncated ? { reason: "model_utf8_budget_or_rollout_body_budget" } : {}),
          modelVisibleBytes: Buffer.byteLength(rendered.observation, "utf8"),
        }),
        observation: rendered.observation,
      });
    const rendered = fitObservationToBothBudgets(
      controlledReceipt,
      this.#maxModelObservationBytes,
      this.#maxRolloutBodyBytes,
      buildBody,
    );
    const body = buildBody(rendered);
    const appended = await this.rollout.appendToolResult({
      binding: input.binding,
      idempotencyKey: `${input.idempotencyKey}.rollout`,
      toolCallId: input.toolCallId,
      ...(input.parentToolCallId === undefined ? {} : { parentToolCallId: input.parentToolCallId }),
      body,
      isTruncated: rendered.isTruncated,
      blob: { referenceId: persisted.referenceId, sha256, size: bytes.byteLength },
    });
    if (appended.outcome !== "created" && appended.outcome !== "replayed") {
      return { outcome: appended.outcome as "conflict" | "unavailable" | "unknown" };
    }
    return { outcome: appended.outcome === "created" ? "recorded" : "replayed", ...rendered };
  }
}

function isPersistedTrace(
  result: TraceBlobPersistenceResult,
): result is Extract<TraceBlobPersistenceResult, { readonly outcome: "persisted" | "replayed" }> {
  return result.outcome === "persisted" || result.outcome === "replayed";
}

function assertInput(input: ToolObservationInput): void {
  if (
    input.parentToolCallId !== undefined &&
    (!TOOL_CALL_ID.test(input.parentToolCallId) || input.parentToolCallId === input.toolCallId)
  ) {
    throw new TypeError("PTC 父 Tool call ID 格式无效");
  }
  if (!IDEMPOTENCY_KEY.test(input.idempotencyKey)) {
    throw new TypeError("幂等键格式无效");
  }
  if (!TOOL_CALL_ID.test(input.toolCallId)) {
    throw new TypeError("Tool call ID格式无效");
  }
  for (const [label, value] of [
    ["Tenant ID", input.binding.tenantId],
    ["Thread ID", input.binding.threadId],
    ["Run ID", input.binding.runId],
    ["Attempt ID", input.binding.attemptId],
    ["Agent Thread ID", input.binding.agentThreadId],
    ["Tool 名称", input.toolName],
  ] as const) {
    if (!SAFE_ID.test(value)) throw new TypeError(`${label}格式无效`);
  }
}

function assertPersistedTrace(
  tenantId: string,
  sha256: string,
  size: number,
  result: Extract<TraceBlobPersistenceResult, { readonly outcome: "persisted" | "replayed" }>,
): void {
  const { blob } = result;
  if (
    !SAFE_ID.test(result.referenceId) ||
    blob.kind !== "stable" ||
    blob.tenantId !== tenantId ||
    blob.purpose !== "trace" ||
    blob.sha256 !== sha256 ||
    blob.size !== size ||
    !SAFE_ID.test(blob.incarnationId) ||
    !PHYSICAL_KEY.test(blob.physicalObjectKey) ||
    !SHA256.test(blob.sha256)
  ) {
    throw new Error("Trace Blob 持久化端口返回了无效 stable 身份");
  }
}

function renderObservation(
  output: string,
  budget: number,
): { readonly observation: string; readonly isTruncated: boolean } {
  const outputBytes = Buffer.byteLength(output, "utf8");
  if (outputBytes <= budget) return { observation: output, isTruncated: false };
  // 标记只有完整装得下才出现；返回半个“[”会误导模型且不构成有效协议。
  const prefix = Buffer.byteLength(TRUNCATED_PREFIX, "utf8") <= budget ? TRUNCATED_PREFIX : "";
  const remainder = Math.max(0, budget - Buffer.byteLength(prefix, "utf8"));
  const content = truncateUtf8(output, remainder);
  const observation = `${prefix}${content}`;
  // 这是阻止未来重构把 metadata/占位符计入错误预算的最终防线。
  if (Buffer.byteLength(observation, "utf8") > budget)
    throw new Error("Observation 超出 UTF-8 预算");
  return { observation, isTruncated: true };
}

function boundedRolloutBudget(value: number): number {
  if (!Number.isSafeInteger(value) || value < 512 || value > 16 * 1024) {
    throw new TypeError("Rollout body UTF-8 预算必须在 512 到 16384 字节之间");
  }
  return value;
}

function fitObservationToBothBudgets(
  output: string,
  modelBudget: number,
  rolloutBudget: number,
  bodyFor: (rendered: {
    readonly observation: string;
    readonly isTruncated: boolean;
  }) => Readonly<Record<string, unknown>>,
): { readonly observation: string; readonly isTruncated: boolean } {
  const full = { observation: output, isTruncated: false } as const;
  if (
    Buffer.byteLength(output, "utf8") <= modelBudget &&
    postgresJsonbTextUpperBound(bodyFor(full)) <= rolloutBudget
  ) {
    return full;
  }
  let low = 0;
  let high = modelBudget;
  let best = renderObservation(output, 0);
  while (low <= high) {
    const candidateBudget = Math.floor((low + high) / 2);
    const candidate = renderObservation(output, candidateBudget);
    const size = postgresJsonbTextUpperBound(bodyFor(candidate));
    if (size <= rolloutBudget) {
      best = candidate;
      low = candidateBudget + 1;
    } else {
      high = candidateBudget - 1;
    }
  }
  if (postgresJsonbTextUpperBound(bodyFor(best)) > rolloutBudget) {
    throw new Error("Tool result metadata 无法装入 Rollout body 硬上限");
  }
  return best;
}

/** PostgreSQL jsonb::text 在结构分隔符后加入空格；这里按同等或更大的字节数保守估算。 */
function postgresJsonbTextUpperBound(body: Readonly<Record<string, unknown>>): number {
  const compact = JSON.stringify(body);
  let structuralSeparators = 0;
  let inString = false;
  let escaped = false;
  for (const character of compact) {
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') inString = true;
    else if (character === ":" || character === ",") structuralSeparators += 1;
  }
  return Buffer.byteLength(compact, "utf8") + structuralSeparators;
}

/** 按 Unicode code point 逐个加入，绝不切开 emoji 或其他 UTF-8 多字节字符。 */
function truncateUtf8(value: string, budget: number): string {
  let used = 0;
  let result = "";
  for (const point of value) {
    const bytes = Buffer.byteLength(point, "utf8");
    if (used + bytes > budget) break;
    result += point;
    used += bytes;
  }
  return result;
}
