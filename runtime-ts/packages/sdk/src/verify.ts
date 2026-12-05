/// <reference types="node" />
import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * 接收方验签辅助。算法与 Hoox 服务端发送签名逐字节一致：服务端签名函数位于
 * `persistence`（`signWebhook`）与 `tool-router`（`signHttpToolRequest`），
 * 契约测试用服务端函数签名后再由本文件验证，任何一侧改动格式都会在测试中失败。
 *
 * 本入口依赖 `node:crypto`，因此只通过子路径 `@hoox/sdk/verify` 导出，不进入浏览器可用的根入口。
 * 所有比较均为常数时间；输入格式不合法时返回 false，而不是抛出，便于直接用于不可信请求头。
 */

const WEBHOOK_SIGNING_PREFIX = "hoox-webhook-v1";
const HTTP_SIGNING_PREFIX = "hoox-http-signature-v1";
const HTTP_SIGNATURE_HEADER = "x-hoox-signature";
const HTTP_TIMESTAMP_HEADER = "x-hoox-timestamp";
const HTTP_IDEMPOTENCY_HEADER = "x-hoox-idempotency-key";
/** 身份头顺序参与签名，不能随意调整。 */
const HTTP_IDENTITY_HEADERS = [
  "x-hoox-tenant",
  "x-hoox-end-user",
  "x-hoox-thread",
  "x-hoox-run",
] as const;
const SIGNATURE_VERSION_PREFIX = "v1=";
const HTTP_DEFAULT_MAX_SKEW_MS = 300_000;
const HTTP_IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,256}$/u;
const TIMESTAMP_MS = /^\d{13}$/u;
const EVENT_ID = /^[\x21-\x7e]{1,256}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;

export interface WebhookSignatureInput {
  /** 与发送端相同的 Webhook 签名密钥（UTF-8 字符串）。 */
  readonly secret: string;
  /** 请求头 `X-Hoox-Timestamp`，Unix 毫秒的十三位十进制字符串。 */
  readonly timestamp: string;
  /** 请求头 `X-Hoox-Event-Id`。 */
  readonly eventId: string;
  /** 未经解析的原始请求正文字节。 */
  readonly body: Uint8Array;
  /** 请求头 `X-Hoox-Signature` 的完整值，形如 `v1=<64 位小写十六进制>`。 */
  readonly signature: string;
}

/**
 * 校验 Webhook 请求签名。不检查时间戳窗口：接收端须自行限制时间戳新鲜度，
 * 并以事件 ID 做原子幂等去重。
 */
export function verifyWebhookSignature(input: WebhookSignatureInput): boolean {
  // 输入来自不可信请求头时，缺失（undefined）、非字符串或错误类型一律返回 false，不抛出。
  if (
    typeof input.secret !== "string" ||
    typeof input.signature !== "string" ||
    !(input.body instanceof Uint8Array) ||
    typeof input.timestamp !== "string" ||
    typeof input.eventId !== "string"
  )
    return false;
  if (!TIMESTAMP_MS.test(input.timestamp) || !EVENT_ID.test(input.eventId)) return false;
  const digest = sha256Hex(input.body);
  const mac = createHmac("sha256", input.secret)
    .update(`${WEBHOOK_SIGNING_PREFIX}\n${input.timestamp}\n${input.eventId}\n${digest}`)
    .digest("hex");
  return equalConstantTime(
    Buffer.from(`${SIGNATURE_VERSION_PREFIX}${mac}`, "utf8"),
    Buffer.from(input.signature, "utf8"),
  );
}

export interface HttpToolSignatureInput {
  /**
   * 工具版本的 HMAC 验签密钥。它由工具凭据经 HKDF-SHA256 派生（salt 为 `hoox-http-signature:<toolVersionId>`，
   * info 为 `hmac-sha256-v1`，长度 32 字节）；派生细节见 `docs/reference/sdk-typescript.md`。
   */
  readonly key: string | Uint8Array;
  readonly method: string;
  /** 请求目标的路径与查询串（不含域名），与实际发出的原始请求行一致。 */
  readonly path: string;
  readonly body: Uint8Array;
  /** 接收端 HTTP 请求头；可直接传 Node `IncomingMessage.headers`。 */
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** 当前时间（Unix 毫秒），默认 `Date.now()`；测试或重放检测时可注入。 */
  readonly nowMs?: number;
  /** 允许的时间偏差，默认 ±5 分钟。 */
  readonly maxSkewMs?: number;
}

/**
 * 校验 HTTP 外部工具请求的 `v1` 签名及时间偏差。签名覆盖时间戳、方法、路径与查询、正文摘要、
 * 幂等键和全部身份头。返回 true 只表示请求可信；接收端仍须按幂等键原子去重。
 */
export function verifyHttpToolSignature(input: HttpToolSignatureInput): boolean {
  // 与 Webhook 相同：任何类型不符的输入都返回 false，不抛出。
  if (
    typeof input.headers !== "object" ||
    input.headers === null ||
    typeof input.method !== "string" ||
    input.method === "" ||
    typeof input.path !== "string" ||
    !(input.body instanceof Uint8Array) ||
    !(
      (typeof input.key === "string" && input.key.length > 0) ||
      (input.key instanceof Uint8Array && input.key.byteLength > 0)
    ) ||
    (input.nowMs !== undefined && !Number.isFinite(input.nowMs)) ||
    (input.maxSkewMs !== undefined && (!Number.isFinite(input.maxSkewMs) || input.maxSkewMs < 0))
  )
    return false;
  const signature = singleHeader(input.headers, HTTP_SIGNATURE_HEADER);
  const timestamp = singleHeader(input.headers, HTTP_TIMESTAMP_HEADER);
  const idempotencyKey = singleHeader(input.headers, HTTP_IDEMPOTENCY_HEADER);
  const identities = HTTP_IDENTITY_HEADERS.map((name) => singleHeader(input.headers, name));
  if (
    signature === undefined ||
    !signature.startsWith(SIGNATURE_VERSION_PREFIX) ||
    !SHA256_HEX.test(signature.slice(SIGNATURE_VERSION_PREFIX.length)) ||
    timestamp === undefined ||
    !TIMESTAMP_MS.test(timestamp) ||
    idempotencyKey === undefined ||
    !HTTP_IDEMPOTENCY_KEY.test(idempotencyKey) ||
    identities.some((value) => value === undefined || !SHA256_HEX.test(value)) ||
    /[\r\n]/u.test(input.path)
  )
    return false;
  const now = input.nowMs ?? Date.now();
  if (Math.abs(now - Number(timestamp)) > (input.maxSkewMs ?? HTTP_DEFAULT_MAX_SKEW_MS))
    return false;
  const signed = [
    HTTP_SIGNING_PREFIX,
    timestamp,
    input.method.toUpperCase(),
    input.path,
    sha256Hex(input.body),
    idempotencyKey,
    ...(identities as string[]),
  ].join("\n");
  const expected = createHmac("sha256", input.key).update(signed).digest();
  const received = Buffer.from(signature.slice(SIGNATURE_VERSION_PREFIX.length), "hex");
  return equalConstantTime(received, expected);
}

function sha256Hex(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

// 与服务端 bytesEqualConstantTime 相同：长度不同直接为假，不隐藏长度差异。
function equalConstantTime(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

// 同名头重复出现时无法确定接收端业务读取哪一个，按缺失处理。
function singleHeader(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  name: string,
): string | undefined {
  let found: string | undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (found !== undefined || typeof value !== "string") return undefined;
    found = value;
  }
  return found;
}
