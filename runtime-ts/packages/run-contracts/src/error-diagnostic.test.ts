import { describe, expect, it } from "vitest";
import { describeErrorForLog } from "./error-diagnostic.js";

describe("异常日志摘要", () => {
  it("保留类型、稳定错误码和调用位置", () => {
    const error = Object.assign(new Error("THREAD_CONTEXT_UNAVAILABLE"), { code: "23503" });
    const summary = describeErrorForLog(error);
    expect(summary).toMatchObject({
      errorType: "Error",
      errorCode: "23503",
      reason: "THREAD_CONTEXT_UNAVAILABLE",
    });
    expect(summary.frames?.[0]).toMatch(/^at .*error-diagnostic\.test\.ts:\d+:\d+\)?$/u);
  });

  it("不带出异常正文里的用户内容和密钥，包括伪装成调用帧的行", () => {
    const error = new Error("用户稿件 sk-secret-value\n    at sk-secret-value:1:1");
    error.name = "bad name: sk-secret-value";
    Object.assign(error, { code: "sk-secret-value" });
    const summary = describeErrorForLog(error);
    expect(summary.errorType).toBe("Error");
    expect(JSON.stringify(summary)).not.toContain("sk-secret-value");
    expect(JSON.stringify(summary)).not.toContain("用户稿件");
    expect(describeErrorForLog("sk-secret-value")).toEqual({ errorType: "Unknown" });
  });
});
