import { describe, expect, it } from "vitest";
import { describeProviderFailure } from "./provider-failure.js";

const body = (status: number, error: Record<string, unknown>) =>
  `${status}: ${JSON.stringify(error)}`;

describe("模型供应商失败归类", () => {
  it.each([
    [
      "智谱英文欠费",
      body(429, {
        code: "1113",
        message: "Insufficient balance or no resource package. Please recharge.",
      }),
      "quota_exhausted",
    ],
    ["中文余额不足", body(429, { message: "余额不足或无可用资源包,请充值。" }), "quota_exhausted"],
    ["中文欠费", body(429, { message: "您的账户已欠费，请充值后重试" }), "quota_exhausted"],
    ["额度用完", body(429, { message: "本月额度已用完" }), "quota_exhausted"],
    ["用量上限", body(429, { message: "Monthly usage limit reached" }), "quota_exhausted"],
    [
      "OpenAI 额度",
      body(429, {
        code: "insufficient_quota",
        message: "You exceeded your current quota, please check your plan and billing details.",
      }),
      "quota_exhausted",
    ],
    [
      "Anthropic 余额",
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      "quota_exhausted",
    ],
    ["402", "402 status code (no body)", "quota_exhausted"],
    ["密钥无效", body(401, { code: "invalid_api_key", message: "Bad key" }), "invalid_credentials"],
    [
      "Gemini 密钥无效",
      '{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}',
      "invalid_credentials",
    ],
    ["413", "413 status code (no body)", "request_rejected"],
    ["422", body(422, { message: "bad field" }), "request_rejected"],
    [
      "Responses 协议前缀",
      `OpenAI API error (404): ${JSON.stringify({ code: "model_not_found", message: "x" })}`,
      "request_rejected",
    ],
    ["内容过滤", "Provider finish_reason: content_filter", "request_rejected"],
    ["403 审核", body(403, { message: "Your input was flagged" }), "request_rejected"],
    [
      "503 包装的密钥无效",
      body(503, { code: "invalid_api_key", message: "Invalid API key" }),
      "invalid_credentials",
    ],
    ["500 包装的余额不足", body(500, { message: "Insufficient balance" }), "quota_exhausted"],
    ["502 包装的内容过滤", body(502, { code: "content_filter", message: "x" }), "request_rejected"],
  ])("%s 不重试", (_name, message, category) => {
    expect(describeProviderFailure(message)).toMatchObject({ category, retryable: false });
  });

  it.each([
    ["普通限流", body(429, { message: "Rate limit reached for requests" }), "rate_limited"],
    [
      "限流说明里的数字不是状态码",
      body(429, { message: "Limit 400 requests, used 401" }),
      "rate_limited",
    ],
    [
      "按分钟配额会自行恢复",
      '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota. Please retry in 23.4s."}}',
      "rate_limited",
    ],
    ["每分钟额度", body(429, { message: "每分钟额度已用完，请稍后再试" }), "rate_limited"],
    ["过载", '{"type":"error","error":{"type":"overloaded_error"}}', "provider_unavailable"],
    ["5xx 正文含 401", body(500, { message: "upstream returned 401" }), "provider_unavailable"],
    [
      "503 服务不可用",
      body(503, { code: "service_unavailable", message: "Temporarily unavailable" }),
      "provider_unavailable",
    ],
    ["未知 4xx", "418 status code (no body)", "provider_unavailable"],
    ["连接错误", "Connection error.", "provider_unavailable"],
    ["流中断", "Stream ended without finish_reason", "provider_unavailable"],
    ["空错误", "", "provider_unavailable"],
    ["网关超时", "504 status code (no body)", "timeout"],
    ["客户端超时", "Request timed out.", "timeout"],
  ])("%s 仍可重试", (_name, message, category) => {
    expect(describeProviderFailure(message)).toMatchObject({ category, retryable: true });
  });

  it("保留可读说明、状态码与错误码", () => {
    expect(
      describeProviderFailure(
        body(429, { code: "1113", message: "Insufficient balance or no resource package." }),
      ),
    ).toEqual({
      category: "quota_exhausted",
      retryable: false,
      httpStatus: 429,
      providerCode: "1113",
      providerMessage: "Insufficient balance or no resource package.",
    });
  });

  it("去掉密钥、打码密钥、网址、内网地址、邮箱和控制字符，并限长", () => {
    const key = "0123456789abcdef.SecretPart99";
    const leaked = [
      key,
      "SecretPart99",
      "abcd****wxyz",
      "https://gateway.internal/v1?token=1",
      "10.2.3.4:8080",
      "[fd00::1]:443",
      "model-gateway:9000",
      "gateway.corp.internal",
      "/srv/app/config.yaml",
      "ops@example.invalid",
    ];
    for (const value of leaked) {
      const failure = describeProviderFailure(
        body(401, { message: `认证失败\u0000 ${value} 结束` }),
        key,
      );
      expect(failure.providerMessage, value).toContain("[已隐藏]");
      expect(failure.providerMessage, value).not.toContain(value);
      expect(failure.providerMessage, value).toContain("结束");
    }
    const long = describeProviderFailure(body(429, { message: "限".repeat(500) }));
    expect(Array.from(long.providerMessage ?? "")).toHaveLength(160);
    // 错误码字段同样不可信。
    expect(describeProviderFailure(body(401, { code: key, message: "x" }), key)).not.toHaveProperty(
      "providerCode",
    );
  });

  it.each([400, 403, 404, 413, 422, 500, 503])("HTTP %i 可能回显请求内容时只留错误码", (status) => {
    const failure = describeProviderFailure(
      body(status, {
        code: "content_filter",
        message: "input flagged: 用户的私密请求",
      }),
    );
    expect(failure).toMatchObject({ httpStatus: status, providerCode: "content_filter" });
    expect(JSON.stringify(failure)).not.toContain("私密");
  });

  it("被截断的错误体与 HTML 不当作说明", () => {
    expect(describeProviderFailure('429: {"message":"abc... [truncated 9 chars]')).toEqual({
      category: "rate_limited",
      retryable: true,
      httpStatus: 429,
    });
    expect(describeProviderFailure("401 <html>proxy</html>")).not.toHaveProperty("providerMessage");
  });
});
