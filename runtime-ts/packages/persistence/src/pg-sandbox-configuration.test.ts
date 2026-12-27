import { SandboxConfigurationValidationError } from "@hoox/admin-control";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ModelProviderCredentialCipher } from "./model-provider-credential.js";
import { PgSandboxControlRepository } from "./pg-sandbox-configuration.js";

describe("PgSandboxControlRepository 阿里云凭据复用与地域约束", () => {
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

  function mockDb(
    storedProfiles: Array<{
      provider_key: string;
      revision: number;
      endpoint: string;
      apiKey: string;
    }>,
  ) {
    const inserted: Array<{ providerKey: string; endpoint: string; credential: unknown }> = [];
    let generation = 1;
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes("SELECT role FROM platform_control_operators")) {
          return { rows: [{ role: "admin" }], rowCount: 1 };
        }
        if (sql.includes("SELECT generation::text FROM sandbox_control_head")) {
          return { rows: [{ generation: String(generation) }], rowCount: 1 };
        }
        if (sql.includes("UPDATE sandbox_control_head SET generation")) {
          generation += 1;
          return { rows: [], rowCount: 1 };
        }
        if (
          sql.includes(
            "SELECT * FROM sandbox_provider_profiles WHERE provider_key=$1 AND revision=$2",
          )
        ) {
          const [providerKey, revision] = params as [string, number];
          const match = storedProfiles.find(
            (row) => row.provider_key === providerKey && row.revision === revision,
          );
          if (!match) return { rows: [], rowCount: 0 };
          return {
            rows: [
              {
                provider_key: match.provider_key,
                revision: String(match.revision),
                configuration: {
                  ...baseConfiguration,
                  providerKey: match.provider_key,
                  endpoint: match.endpoint,
                  credentialConfigured: true,
                },
                credential: cipher.encrypt(`sandbox:${match.provider_key}`, match.apiKey),
                created_at: new Date("2026-12-26T00:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO sandbox_provider_profiles")) {
          const [providerKey, configuration, credential] = params as [
            string,
            typeof baseConfiguration & { credentialConfigured: boolean },
            unknown,
          ];
          const nextRevision =
            storedProfiles
              .filter((row) => row.provider_key === providerKey)
              .reduce((max, row) => Math.max(max, row.revision), 0) + 1;
          inserted.push({ providerKey, endpoint: configuration.endpoint, credential });
          return {
            rows: [
              {
                provider_key: providerKey,
                revision: String(nextRevision),
                configuration,
                credential,
                created_at: new Date("2026-12-27T00:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    return { repository: new PgSandboxControlRepository(pool, cipher), pool, client, inserted };
  }

  it("同地域修改模板或策略时允许沿用上一版密文，换地域沿用被同一事务拒绝", async () => {
    const { repository, inserted } = mockDb([
      {
        provider_key: "aliyun",
        revision: 1,
        endpoint: "cn-beijing.sandbox.aliyuncs.com",
        apiKey: "beijing-key-placeholder",
      },
    ]);

    const sameRegion = await repository.saveProfile("admin", {
      expectedGeneration: 1,
      configuration: {
        ...baseConfiguration,
        policy: { ...baseConfiguration.policy, templateId: "template-updated" },
      },
      reuseCredentialFromRevision: 1,
    });
    expect(sameRegion.revision).toBe(2);
    expect(sameRegion.configuration.credentialConfigured).toBe(true);
    expect(inserted).toHaveLength(1);

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 2,
        configuration: {
          ...baseConfiguration,
          endpoint: "cn-shanghai.sandbox.aliyuncs.com",
        },
        reuseCredentialFromRevision: 1,
      }),
    ).rejects.toThrow("更换地域或账号时，请重新填写 API Key");
    expect(inserted).toHaveLength(1);
  });

  it("拒绝从其他供应商版本沿用凭据，也拒绝低于 300 秒 TTL 和非极速版域名", async () => {
    const { repository, inserted } = mockDb([
      {
        provider_key: "e2b",
        revision: 1,
        endpoint: "e2b.app",
        apiKey: "e2b-key-placeholder",
      },
    ]);

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: baseConfiguration,
        reuseCredentialFromRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(inserted).toHaveLength(0);

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: {
          ...baseConfiguration,
          policy: { ...baseConfiguration.policy, sessionTtlSeconds: 299 },
        },
        apiKey: "placeholder-key",
      }),
    ).rejects.toBeInstanceOf(SandboxConfigurationValidationError);

    await expect(
      repository.saveProfile("admin", {
        expectedGeneration: 1,
        configuration: {
          ...baseConfiguration,
          endpoint: "custom.example.invalid",
        },
        apiKey: "placeholder-key",
      }),
    ).rejects.toBeInstanceOf(SandboxConfigurationValidationError);
  });

  it("probeProfile 透出受控全局环境变量冲突码，不污染浏览器探活字段", async () => {
    const { repository } = mockDb([
      {
        provider_key: "aliyun",
        revision: 1,
        endpoint: "cn-beijing.sandbox.aliyuncs.com",
        apiKey: "beijing-key-placeholder",
      },
    ]);
    const result = await repository.probeProfile("admin", "aliyun", 1, async () => ({
      healthy: false,
      probeFailureCode: "ALIYUN_CONFLICTING_E2B_ENV",
    }));
    expect(result).toMatchObject({
      healthy: false,
      failureCode: "ALIYUN_CONFLICTING_E2B_ENV",
    });
    expect(result.browserProbe).toBeUndefined();
  });
});
