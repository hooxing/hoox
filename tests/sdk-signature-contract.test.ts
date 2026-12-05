import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signWebhook } from "../runtime-ts/packages/persistence/src/webhook-crypto.js";
import {
  deriveHttpToolSigningKey,
  signHttpToolRequest,
} from "../runtime-ts/packages/tool-router/src/http-external-tool.js";
import {
  verifyHttpToolSignature,
  verifyWebhookSignature,
  type WebhookSignatureInput,
} from "../runtime-ts/packages/sdk/src/verify.js";

/**
 * 发送端（服务端签名函数）与接收方（`@hoox/sdk/verify`）的契约：两边只能用同一份算法。
 * 所有签名都由服务端真实函数生成，再交给 SDK 验证；任何一侧改动格式都会在这里失败。
 */

const SECRET = "whsec_contract_placeholder";
const CREDENTIAL = "credential-contract-placeholder";
const TOOL_VERSION_ID = "tool-version-contract";
const IDEMPOTENCY_KEY = "call-contract-1";
const TIMESTAMP_MS = 1_795_000_000_000;

describe("Webhook：服务端 signWebhook 与 SDK verifyWebhookSignature", () => {
  const body = Buffer.from('{"id":"evt_contract","type":"run.succeeded"}');
  const signature = signWebhook(SECRET, String(TIMESTAMP_MS), "evt_contract", body);
  const valid = {
    secret: SECRET,
    timestamp: String(TIMESTAMP_MS),
    eventId: "evt_contract",
    body,
    signature,
  };

  it("接受服务端签名，签名格式为 v1= 加小写十六进制", () => {
    expect(signature).toMatch(/^v1=[0-9a-f]{64}$/u);
    expect(verifyWebhookSignature(valid)).toBe(true);
  });

  it.each([
    ["密钥错误", { secret: "other-secret" }],
    ["事件 ID 被改写", { eventId: "evt_other" }],
    ["时间戳被改写", { timestamp: String(TIMESTAMP_MS + 1) }],
    ["正文被改写", { body: Buffer.from("{}") }],
    ["签名截断", { signature: signature.slice(0, -1) }],
    ["签名大写", { signature: signature.toUpperCase() }],
    ["缺少版本前缀", { signature: signature.slice(3) }],
    ["时间戳格式非法", { timestamp: "1795" }],
    ["事件 ID 含空白", { eventId: "evt contract" }],
    // 不可信请求头缺失或畸形时必须安全返回 false，不得抛出未捕获异常。
    ["签名头缺失（undefined）", { signature: undefined }],
    ["签名头为空串", { signature: "" }],
    ["签名头为非字符串", { signature: 42 }],
    ["签名头为数组", { signature: [signature] }],
    ["密钥缺失", { secret: undefined }],
    ["事件 ID 缺失", { eventId: undefined }],
    ["时间戳缺失", { timestamp: undefined }],
    ["正文缺失", { body: undefined }],
    ["正文为字符串而非字节", { body: "{}" }],
  ] as const)("%s 时拒绝", (_name, override) => {
    expect(
      verifyWebhookSignature({ ...valid, ...override } as unknown as WebhookSignatureInput),
    ).toBe(false);
  });

  it("正文按原始字节计算，不接受重新序列化后的等价 JSON", () => {
    const reserialized = Buffer.from(`${JSON.stringify(JSON.parse(body.toString("utf8")))} `);
    expect(verifyWebhookSignature({ ...valid, body: reserialized })).toBe(false);
  });
});

describe("HTTP 外部工具：服务端 signHttpToolRequest 与 SDK verifyHttpToolSignature", () => {
  const key = deriveHttpToolSigningKey(CREDENTIAL, TOOL_VERSION_ID);
  const identityNames = ["x-hoox-tenant", "x-hoox-end-user", "x-hoox-thread", "x-hoox-run"];
  const identities = identityNames.map((_name, index) =>
    String.fromCharCode(97 + index).repeat(64),
  );
  const path = "/v1/items?mode=full";
  const body = Buffer.from('{"id":1}');
  const timestamp = String(TIMESTAMP_MS);

  /** 按服务端真实发送格式组装请求头；签名只来自服务端函数。 */
  function signedHeaders(overrides: Record<string, string | string[] | undefined> = {}) {
    const mac = signHttpToolRequest({
      key,
      timestamp,
      method: "POST",
      path,
      body,
      idempotencyKey: IDEMPOTENCY_KEY,
      identities,
    });
    return {
      "x-hoox-signature": `v1=${mac}`,
      "x-hoox-timestamp": timestamp,
      "x-hoox-idempotency-key": IDEMPOTENCY_KEY,
      ...Object.fromEntries(identityNames.map((name, index) => [name, identities[index]])),
      ...overrides,
    };
  }
  const nowMs = TIMESTAMP_MS + 1_000;
  const check = (overrides: Partial<Parameters<typeof verifyHttpToolSignature>[0]> = {}) =>
    verifyHttpToolSignature({
      key,
      method: "post",
      path,
      body,
      headers: signedHeaders(),
      nowMs,
      ...overrides,
    });

  it("接受服务端签名，且方法大小写不影响结果", () => {
    expect(check()).toBe(true);
    expect(check({ method: "POST" })).toBe(true);
  });

  it.each([
    ["正文被改写", { body: Buffer.from("{}") }],
    ["路径查询被改写", { path: "/v1/items?mode=lite" }],
    ["路径含换行", { path: `${path}\nx-evil: 1` }],
    ["密钥错误", { key: deriveHttpToolSigningKey(CREDENTIAL, "tool-version-other") }],
    ["幂等键被改写", { headers: signedHeaders({ "x-hoox-idempotency-key": "call-other" }) }],
    ["租户身份头被改写", { headers: signedHeaders({ "x-hoox-tenant": "e".repeat(64) }) }],
    ["运行身份头被改写", { headers: signedHeaders({ "x-hoox-run": "f".repeat(64) }) }],
    ["签名截断", { headers: signedHeaders({ "x-hoox-signature": `v1=${"0".repeat(63)}` }) }],
    ["缺少版本前缀", { headers: signedHeaders({ "x-hoox-signature": "0".repeat(64) }) }],
    ["时间戳格式非法", { headers: signedHeaders({ "x-hoox-timestamp": "17950" }) }],
    ["同名身份头重复", { headers: { ...signedHeaders(), "X-Hoox-Run": identities[3] } }],
    ["身份头缺失", { headers: signedHeaders({ "x-hoox-thread": undefined }) }],
    ["同名签名头重复", { headers: { ...signedHeaders(), "X-Hoox-Signature": "v1=00" } }],
    // 不可信请求头缺失或畸形时必须安全返回 false，不得抛出未捕获异常。
    ["签名头缺失（undefined）", { headers: signedHeaders({ "x-hoox-signature": undefined }) }],
    ["签名头为空串", { headers: signedHeaders({ "x-hoox-signature": "" }) }],
    ["签名头为数组", { headers: signedHeaders({ "x-hoox-signature": [`v1=${"0".repeat(64)}`] }) }],
    ["时间戳头缺失", { headers: signedHeaders({ "x-hoox-timestamp": undefined }) }],
    ["幂等键头缺失", { headers: signedHeaders({ "x-hoox-idempotency-key": undefined }) }],
    ["请求头对象缺失", { headers: undefined }],
    ["请求头对象为 null", { headers: null }],
    ["方法缺失", { method: undefined }],
    ["方法为空串", { method: "" }],
    ["路径缺失", { path: undefined }],
    ["正文缺失", { body: undefined }],
    ["密钥缺失", { key: undefined }],
    ["密钥为空串", { key: "" }],
    ["时间偏差为非有限数", { nowMs: Number.NaN }],
    ["时间窗口为负数", { maxSkewMs: -1 }],
  ] as const)("%s 时拒绝", (_name, override) => {
    const malformed = override as unknown as Parameters<typeof check>[0];
    expect(() => check(malformed)).not.toThrow();
    expect(check(malformed)).toBe(false);
  });

  it("时间偏差以 ±5 分钟为界，超出即拒绝", () => {
    expect(check({ nowMs: TIMESTAMP_MS + 300_000 })).toBe(true);
    expect(check({ nowMs: TIMESTAMP_MS - 300_000 })).toBe(true);
    expect(check({ nowMs: TIMESTAMP_MS + 300_001 })).toBe(false);
    expect(check({ nowMs: TIMESTAMP_MS - 300_001 })).toBe(false);
  });

  it("maxSkewMs 可收紧时间窗口", () => {
    expect(check({ nowMs: TIMESTAMP_MS + 2_000, maxSkewMs: 1_000 })).toBe(false);
  });

  it("随机正文下服务端签名仍可被 SDK 验证，并与 IncomingMessage 风格的小写请求头配合", () => {
    const randomBody = randomBytes(64);
    const mac = signHttpToolRequest({
      key,
      timestamp,
      method: "POST",
      path,
      body: randomBody,
      idempotencyKey: IDEMPOTENCY_KEY,
      identities,
    });
    expect(
      verifyHttpToolSignature({
        key,
        method: "POST",
        path,
        body: randomBody,
        headers: signedHeaders({ "x-hoox-signature": `v1=${mac}` }),
        nowMs,
      }),
    ).toBe(true);
  });
});
