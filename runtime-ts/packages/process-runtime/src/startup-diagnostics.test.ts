import { describe, expect, it } from "vitest";
import { EnvironmentConfigurationError } from "./environment.js";
import {
  describeRedactedStartupError,
  describeServiceStartupFailure,
} from "./startup-diagnostics.js";

describe("启动失败诊断", () => {
  it("配置错误保留脱敏的 CODE:KEY 诊断", () => {
    expect(
      describeServiceStartupFailure(
        "API 开发进程",
        new EnvironmentConfigurationError([{ code: "MISSING", key: "API_JWT_ISSUER" }]),
      ),
    ).toBe("API 开发进程启动失败：环境配置无效：MISSING:API_JWT_ISSUER");
  });

  it("其他异常只输出稳定文案", () => {
    expect(describeServiceStartupFailure("Scheduler 生产进程", new Error("token=canary"))).toBe(
      "Scheduler 生产进程启动失败",
    );
    expect(describeServiceStartupFailure("Scheduler 生产进程", "raw-canary")).toBe(
      "Scheduler 生产进程启动失败",
    );
  });

  it("诊断模式按原值与 URL 编码形式替换环境秘密", () => {
    const secret = "p@ss w0rd!";
    const diagnostic = describeRedactedStartupError(
      new Error(`login failed for ${secret} and ${encodeURIComponent(secret)}`),
      { DB_PASSWORD: secret },
    );
    expect(diagnostic).not.toContain("w0rd");
    expect(diagnostic).not.toContain(encodeURIComponent(secret).slice(0, 8));
    expect(diagnostic).toContain("[REDACTED]");
  });

  it("诊断模式替换环境秘密、连接串与凭据字段，并截断长度", () => {
    // 环境中的完整连接串会先按秘密值替换，这里刻意不放入环境以覆盖连接串规则本身。
    const diagnostic = describeRedactedStartupError(
      new Error(
        "connect postgres://user:pw@db/hoox failed; env-secret-value password=hunter2 " +
          "padding ".repeat(80),
      ),
      { API_KEY: "env-secret-value", SHORT: "abc" },
    );
    expect(diagnostic).not.toContain("env-secret-value");
    expect(diagnostic).not.toContain("hunter2");
    expect(diagnostic).not.toContain("postgres://");
    expect(diagnostic).toContain("[REDACTED_DATABASE_URL]");
    expect(diagnostic).toContain("[REDACTED]");
    expect(diagnostic.length).toBeLessThanOrEqual(520);
  });

  it("非 Error 异常不展开内容", () => {
    expect(describeRedactedStartupError("canary", {})).toBe("启动诊断：非 Error 异常，已隐藏");
  });
});
