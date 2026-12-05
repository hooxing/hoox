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

describe("三服务请求头兼容矩阵", () => {
  const services = [
    { name: "api", authorizationSpecialCase: true, strictJsonContentType: true },
    { name: "admin-control-api", authorizationSpecialCase: true, strictJsonContentType: false },
    { name: "skill-admin-api", authorizationSpecialCase: true, strictJsonContentType: false },
  ] as const;
  const invalid = { status: 400, code: "INVALID_REQUEST" } as const;
  const mediaType = { status: 415, code: "UNSUPPORTED_MEDIA_TYPE" } as const;
  const requestWith = (headers: string[], values: Record<string, unknown> = {}) => ({
    raw: { rawHeaders: headers },
    headers: values,
  });
  const result = (run: () => unknown) => {
    try {
      run();
      return { status: 204, code: "OK" };
    } catch (error) {
      return error instanceof Failure ? JSON.parse(error.kind) : "unexpected";
    }
  };

  it.each(services)(
    "$name 与旧实现保持请求头状态码/错误码矩阵",
    ({ authorizationSpecialCase, strictJsonContentType }) => {
      const guards = createRequestHeaderGuards({
        badRequest: () => {
          throw new Failure(JSON.stringify(invalid));
        },
        unsupportedMediaType: () => {
          throw new Failure(JSON.stringify(mediaType));
        },
        authorizationSpecialCase,
        strictJsonContentType,
      });
      const cases = [
        [
          "重复 Authorization",
          () =>
            guards.singleHeader(
              requestWith(["authorization", "Bearer a", "authorization", "Bearer b"]),
              "authorization",
            ),
          invalid,
        ],
        [
          "单个逗号 Authorization",
          () =>
            guards.singleHeader(
              requestWith(["authorization", "Bearer a,Bearer b"]),
              "authorization",
            ),
          invalid,
        ],
        [
          "畸形幂等键",
          () => guards.requireIdempotencyKey(requestWith(["idempotency-key", "bad"])),
          invalid,
        ],
        ["缺失幂等键", () => guards.requireIdempotencyKey(requestWith([])), invalid],
        [
          "错误 Content-Type",
          () => guards.requireJson(requestWith([], { "content-type": "text/plain" })),
          mediaType,
        ],
        ["缺失 Content-Type", () => guards.requireJson(requestWith([])), mediaType],
      ] as const;
      for (const [input, run, expected] of cases) {
        expect(result(run), input).toEqual(expected);
      }
    },
  );
});
