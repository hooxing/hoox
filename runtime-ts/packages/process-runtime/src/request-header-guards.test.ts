import { describe, expect, it } from "vitest";
import { createRequestHeaderGuards } from "./request-header-guards.js";

class Failure extends Error {
  constructor(readonly kind: string) {
    super(kind);
  }
}
const guards = createRequestHeaderGuards({
  badRequest: () => {
    throw new Failure("INVALID_REQUEST");
  },
  unsupportedMediaType: () => {
    throw new Failure("UNSUPPORTED_MEDIA_TYPE");
  },
  authorizationSpecialCase: true,
});
const request = (rawHeaders: string[], headers: Record<string, unknown> = {}) => ({
  raw: { rawHeaders },
  headers,
});

describe("请求头守卫", () => {
  it("重复头、畸形幂等键与错误内容类型保留既有错误", () => {
    expect(() => guards.singleHeader(request(["x-test", "a", "x-test", "b"]), "x-test")).toThrow(
      Failure,
    );
    expect(() => guards.requireIdempotencyKey(request(["idempotency-key", "bad"]))).toThrow(
      Failure,
    );
    expect(() => guards.requireJson(request([], { "content-type": "text/plain" }))).toThrow(
      Failure,
    );
  });
  it("授权重复值或逗号连接值走特判", () => {
    for (const values of [
      ["authorization", "a", "authorization", "b"],
      ["authorization", "a,b"],
    ]) {
      expect(() => guards.singleHeader(request(values), "authorization")).toThrow(Failure);
    }
  });
});
