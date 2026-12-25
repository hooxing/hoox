import {
  redactNetworkLocations,
  redactProbeMessage,
  truncateCodePoints,
} from "@hoox/process-runtime";
import type { ModelCallFailure, ModelCallFailureCategory } from "@hoox/run-contracts";
import { extractUpstreamErrorMessage } from "./model-protocol.js";

const MAX_PROVIDER_MESSAGE_CODE_POINTS = 160;

const QUOTA_CODES = new Set([
  "insufficient_quota",
  "insufficient_balance",
  "insufficient_user_quota",
  "billing_error",
  "billing_hard_limit_reached",
  "payment_required",
  "arrearage",
  // 智谱账户欠费。
  "1113",
]);
const CREDENTIAL_CODES = new Set([
  "invalid_api_key",
  "api_key_invalid",
  "authentication_error",
  "permission_error",
  "permission_denied",
  "unauthenticated",
]);
const REJECTED_CODES = new Set([
  "invalid_request_error",
  "invalid_argument",
  "content_filter",
  "content_policy_violation",
  "context_length_exceeded",
  "model_not_found",
  "not_found_error",
  "request_too_large",
]);
const CONTENT_CODES = new Set(["content_filter", "content_policy_violation"]);
const REJECTED_STATUSES = new Set([400, 404, 405, 413, 415, 422]);

// 正文关键词只在 402/403/429 上补充判断：其余状态的正文可能回显请求内容。
const BALANCE_TEXT =
  /insufficient[ _-]?(?:balance|quota|credits?|funds)|credit balance is too low|out of (?:budget|credits)|余额不足|欠费|无可用资源包|请充值/iu;
const QUOTA_TEXT =
  /(?:quota|usage limit|spending limit)[^.]{0,40}(?:exceeded|reached|exhausted)|exceeded your current quota|(?:额度|限额|配额)(?:不足|已?用完|已?用尽|已?耗尽)|使用上限/iu;
// 按分钟计的配额也常写成 quota exceeded；带这些说明时仍是会自行恢复的限流。
const TRANSIENT_TEXT =
  /per[ -]?(?:second|minute)|\b[rt]pm\b|(?:retry|try again) (?:in|after)|每(?:秒|分钟)|并发|频率|速率|稍后/iu;
// 其余状态或没有状态码时，只认以固定账户说明开头的正文。
const ACCOUNT_TEMPLATE_TEXT =
  /^(?:Your credit balance is too low\b|Insufficient[ _](?:balance|quota)\b|余额不足|您的账户已欠费)/iu;
const MODERATION_TEXT = /content[ _]policy|moderation|flagged|敏感/iu;

interface ParsedProviderError {
  readonly status?: number;
  readonly codes: readonly string[];
  readonly text: string;
}

/**
 * 把 pi-ai 的错误文本归为少数类别。状态码只取自固定前缀或错误体字段，正文里的数字不参与判断；
 * 只有余额、密钥和限流附供应商原文，其他类别可能回显请求内容，仅附错误码。
 */
export function describeProviderFailure(errorMessage: string, apiKey?: string): ModelCallFailure {
  const parsed = parseProviderError(errorMessage);
  const category = categorize(parsed);
  const providerCode = parsed.codes
    .filter((code) => code !== String(parsed.status))
    .find((code) => /^[A-Za-z0-9_.-]{1,64}$/u.test(code) && sanitize(code, apiKey) === code);
  const showsMessage =
    category === "quota_exhausted" ||
    category === "invalid_credentials" ||
    category === "rate_limited";
  const providerMessage = showsMessage
    ? truncateCodePoints(sanitize(parsed.text, apiKey), MAX_PROVIDER_MESSAGE_CODE_POINTS)
    : "";
  return Object.freeze({
    category,
    retryable:
      category === "rate_limited" || category === "provider_unavailable" || category === "timeout",
    ...(parsed.status === undefined ? {} : { httpStatus: parsed.status }),
    ...(providerCode === undefined ? {} : { providerCode }),
    ...(providerMessage === "" ? {} : { providerMessage }),
  });
}

function categorize({ status, codes, text }: ParsedProviderError): ModelCallFailureCategory {
  const has = (known: ReadonlySet<string>) => codes.some((code) => known.has(code.toLowerCase()));
  // 网关可能用 5xx 或 429 包装上游的明确拒绝，这些错误码优先于状态码。
  if (has(QUOTA_CODES) || status === 402) return "quota_exhausted";
  if (has(CONTENT_CODES)) return "request_rejected";
  if (codes.some((code) => code.toLowerCase() === "invalid_api_key")) return "invalid_credentials";
  if (status === 401) return "invalid_credentials";
  if (status === 403) {
    if (BALANCE_TEXT.test(text)) return "quota_exhausted";
    return MODERATION_TEXT.test(text) ? "request_rejected" : "invalid_credentials";
  }
  if (status === 429) {
    return BALANCE_TEXT.test(text) || (QUOTA_TEXT.test(text) && !TRANSIENT_TEXT.test(text))
      ? "quota_exhausted"
      : "rate_limited";
  }
  if (ACCOUNT_TEMPLATE_TEXT.test(text)) return "quota_exhausted";
  if (status === 408 || status === 504 || status === 524) return "timeout";
  if (status !== undefined && REJECTED_STATUSES.has(status))
    return has(CREDENTIAL_CODES) ? "invalid_credentials" : "request_rejected";
  if (status !== undefined) return "provider_unavailable";
  if (has(CREDENTIAL_CODES)) return "invalid_credentials";
  if (has(REJECTED_CODES)) return "request_rejected";
  if (codes.some((code) => /^(?:rate_limit|too_many_requests|resource_exhausted)/iu.test(code)))
    return "rate_limited";
  return /^(?:request )?timed? ?out\b/iu.test(text) ? "timeout" : "provider_unavailable";
}

function parseProviderError(errorMessage: string): ParsedProviderError {
  const prefix = /^(?:OpenAI API error \(([45]\d{2})\): |([45]\d{2})(?:: | ))/u.exec(errorMessage);
  const rest = errorMessage.slice(prefix?.[0].length ?? 0).trim();
  const prefixStatus = Number(prefix?.[1] ?? prefix?.[2]);
  const status = Number.isInteger(prefixStatus) ? prefixStatus : undefined;
  // pi-ai 可能在错误体后另起一行追加网关原文；错误体本身是单行 JSON。
  const payload = parseJson(rest) ?? parseJson(rest.split("\n", 1)[0] ?? "");
  if (payload === undefined) {
    const finish = /^Provider finish_reason: ([a-z_]{1,64})$/u.exec(rest)?.[1];
    return {
      ...(status === undefined ? {} : { status }),
      codes: finish === undefined ? [] : [finish],
      // 被截断的 JSON 与 HTML 不是可读说明。
      text: /^[[{<]/u.test(rest) ? "" : rest.replace(/^[45]\d{2} /u, ""),
    };
  }
  const body = errorBody(payload);
  const details = Array.isArray(body.details) ? body.details : [];
  const codes = [
    ...details.map((detail) => (isRecord(detail) ? detail.reason : undefined)),
    body.code,
    body.type,
    body.status,
  ].flatMap((code) =>
    typeof code === "string" && code !== "" ? [code] : typeof code === "number" ? [`${code}`] : [],
  );
  const bodyStatus =
    typeof body.code === "number" && body.code >= 400 && body.code <= 599 ? body.code : undefined;
  const effectiveStatus = status ?? bodyStatus;
  return {
    ...(effectiveStatus === undefined ? {} : { status: effectiveStatus }),
    codes,
    text: extractUpstreamErrorMessage(payload)?.trim() ?? "",
  };
}

function errorBody(payload: unknown): Readonly<Record<string, unknown>> {
  const root = Array.isArray(payload) ? payload[0] : payload;
  if (!isRecord(root)) return {};
  return isRecord(root.error) ? root.error : root;
}

function parseJson(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

function sanitize(text: string, apiKey: string | undefined): string {
  let cleaned = redactProbeMessage(text, apiKey, Number.POSITIVE_INFINITY);
  // 部分供应商的密钥由多段组成，或只回显打码后的片段。
  for (const part of apiKey?.split(".") ?? [])
    if (part.length >= 8) cleaned = redactProbeMessage(cleaned, part, Number.POSITIVE_INFINITY);
  return redactNetworkLocations(cleaned.replace(/[\w.-]*\*{3,}[\w.*-]*/gu, "[已隐藏]"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
