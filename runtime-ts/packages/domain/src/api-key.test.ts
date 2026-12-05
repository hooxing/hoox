import { describe, expect, it } from "vitest";
import { apiKeyAttributes, apiKeyScope } from "./api-key.js";
import { isoTimestamp } from "./ids.js";

describe("Tenant API Key 元数据", () => {
  // 有效性（吊销、到期）由 persistence 的 SQL 判断，见 pg-api-keys.ts 与 postgres-core 集成测试。
  it("拒绝未知作用域", () => {
    expect(() => apiKeyScope("threads:admin")).toThrow();
  });

  it("校验名称、备注、作用域集合和到期时间", () => {
    const createdAt = isoTimestamp("2026-11-19T00:00:00.000Z");
    expect(() => apiKeyAttributes({ name: " ", scopes: ["threads:read"], createdAt })).toThrow();
    expect(() =>
      apiKeyAttributes({ name: "test", scopes: ["threads:read", "threads:read"], createdAt }),
    ).toThrow();
    expect(() =>
      apiKeyAttributes({
        name: "test",
        scopes: ["threads:read"],
        createdAt,
        expiresAt: createdAt,
      }),
    ).toThrow();
  });
});
