import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ModelProviderCredentialCipher } from "./model-provider-credential.js";
import { PgSandboxControlRepository } from "./pg-sandbox-configuration.js";

describe("PgSandboxControlRepository 阿里云凭据与地域约束", () => {
  const cipher = new ModelProviderCredentialCipher("unit-encryption-root-at-least-32-bytes");
  const baseConfiguration = {
    providerKey: "aliyun" as const,
    displayName: "阿里云 Agent Sandbox",
    endpoint: "cn-beijing.sandbox.aliyuncs.com",
    policy: {
      templateId: "template-example",
      sessionTtlSeconds: 300,
      operationTimeoutMs: 60000,
      lifecycleTimeoutMs: 90000,
      pausedRetentionSeconds: 86400,
      idleAction: "pause" as const,
    },
  };

  it("保存阿里云配置时拒绝复用旧版本密钥、低于 300 秒的 TTL 和非极速版域名，且不触达数据库", async () => {
    const connect = vi.fn();
    const repository = new PgSandboxControlRepository({ connect } as unknown as Pool, cipher);

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: {
          ...baseConfiguration,
          endpoint: "cn-shanghai.sandbox.aliyuncs.com",
        },
        reuseCredentialFromRevision: 1,
      }),
    ).rejects.toThrow("重新填写");

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: {
          ...baseConfiguration,
          policy: { ...baseConfiguration.policy, sessionTtlSeconds: 299 },
        },
        apiKey: "placeholder-key",
      }),
    ).rejects.toThrow("300");

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: {
          ...baseConfiguration,
          endpoint: "custom.example.invalid",
        },
        apiKey: "placeholder-key",
      }),
    ).rejects.toThrow("地域");

    expect(connect).not.toHaveBeenCalled();
  });
});
