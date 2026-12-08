import { type AgentRevisionContent, digestCanonical } from "@hoox/domain";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ModelProviderCredentialCipher } from "./model-provider-credential.js";
import {
  AgentDefinitionValidationError,
  PgAgentDefinitionRepository,
} from "./pg-agent-definition.js";

const cipher = new ModelProviderCredentialCipher("unit-encryption-root-at-least-32-bytes");

function storedProviderConfiguration(
  providerKey: string,
  models: readonly { readonly id: string; readonly enabled: boolean }[],
) {
  return {
    providerKey,
    displayName: providerKey,
    protocol: "openai-completions",
    baseUrl: `https://${providerKey}.example.invalid/v1`,
    defaultModelId: models.find((model) => model.enabled)?.id ?? models[0]?.id ?? "model-a",
    credential: cipher.encrypt(providerKey, `${providerKey}-secret`),
    models: models.map((model) => ({
      id: model.id,
      name: model.id,
      enabled: model.enabled,
      reasoning: false,
      input: ["text"],
      contextWindow: 128_000,
      maxTokens: 8_192,
    })),
  };
}

const agentContent = {
  displayName: "测试助手",
  description: "用于验证跨供应商固定模型发布",
  operatorInstructions: "请简洁回答。",
  suggestedQuestions: [],
  model: {
    mode: "pinned",
    providerKey: "openrouter",
    providerRevision: 2,
    modelId: "model-b",
  },
  sandboxIdleAction: "pause",
  memory: { mode: "platform_default" },
  tools: { mode: "platform_default" },
  skillVersions: [],
  includeTenantSkills: false,
} satisfies AgentRevisionContent;

describe("PgAgentDefinitionRepository 固定模型选项与发布校验", () => {
  it("listPinnedModelOptions 按供应商去重只查最新修订，并保留同供应商全部启用模型", async () => {
    const statements: string[] = [];
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => {
        statements.push(sql);
        if (sql.includes("FROM platform_control_operators")) {
          return { rows: [{ role: "admin" }], rowCount: 1 };
        }
        if (sql.includes("FROM admin_control_config_revisions")) {
          return {
            rows: [
              {
                object_key: "deepseek",
                revision: "3",
                configuration: storedProviderConfiguration("deepseek", [
                  { id: "deepseek-v4-flash", enabled: true },
                  { id: "deepseek-v4-pro", enabled: true },
                  { id: "deepseek-disabled", enabled: false },
                ]),
              },
              {
                object_key: "openrouter",
                revision: "2",
                configuration: storedProviderConfiguration("openrouter", [
                  { id: "model-b", enabled: true },
                ]),
              },
            ],
            rowCount: 2,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const repository = new PgAgentDefinitionRepository({
      connect: async () => client,
    } as unknown as Pool);

    const listed = await repository.listDefinitions("user_admin");
    expect(
      statements.some(
        (sql) =>
          sql.includes("SELECT DISTINCT ON (object_key)") &&
          sql.includes("FROM admin_control_config_revisions"),
      ),
    ).toBe(true);
    expect(listed.pinnedModelOptions).toEqual([
      {
        mode: "pinned",
        providerKey: "deepseek",
        providerRevision: 3,
        modelId: "deepseek-v4-flash",
      },
      { mode: "pinned", providerKey: "deepseek", providerRevision: 3, modelId: "deepseek-v4-pro" },
      { mode: "pinned", providerKey: "openrouter", providerRevision: 2, modelId: "model-b" },
    ]);
  });

  it("publish 允许引用任意已保存、已启用且有凭据的供应商模型，不再检查全局唯一 active 供应商", async () => {
    const statements: string[] = [];
    const revisionRow = {
      id: "rev_1",
      definition_id: "agent_1",
      revision: "1",
      status: "draft",
      content: agentContent,
      version_notes: null,
      content_digest: digestCanonical(agentContent),
      created_by: "user_admin",
      created_at: "2026-12-07T00:00:00.000Z",
      created_by_display_name: "管理员",
    };
    let updated = false;
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => {
        statements.push(sql);
        if (sql.includes("FROM platform_control_operators")) {
          return { rows: [{ role: "admin" }], rowCount: 1 };
        }
        if (sql.includes("FROM agent_definitions WHERE id=$1")) {
          return {
            rows: [
              {
                id: "agent_1",
                status: updated ? "published" : "draft",
                generation: updated ? "1" : "0",
                current_revision_id: updated ? "rev_1" : null,
                created_at: "2026-12-07T00:00:00.000Z",
                updated_at: "2026-12-07T00:01:00.000Z",
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM agent_revisions WHERE id=$1")) {
          return { rows: [revisionRow], rowCount: 1 };
        }
        if (sql.includes("FROM admin_control_config_revisions")) {
          return {
            rows: [
              {
                configuration: storedProviderConfiguration("openrouter", [
                  { id: "model-a", enabled: true },
                  { id: "model-b", enabled: true },
                ]),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.startsWith("UPDATE agent_definitions")) {
          updated = true;
          return { rows: [], rowCount: 1 };
        }
        if (sql.startsWith("UPDATE agent_revisions")) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const repository = new PgAgentDefinitionRepository({
      connect: async () => client,
    } as unknown as Pool);

    const published = await repository.publish({
      actorUserId: "user_admin",
      definitionId: "agent_1",
      revisionId: "rev_1",
      expectedGeneration: 0,
      idempotencyKey: "publish-non-active-provider",
    });

    expect(published).toMatchObject({
      id: "agent_1",
      status: "published",
      generation: 1,
      currentRevisionId: "rev_1",
    });
    expect(
      statements.some(
        (sql) => sql.includes("admin_control_active_configs") && sql.includes("model_provider"),
      ),
    ).toBe(false);
  });

  it("publish 仍拒绝引用未启用或不存在的模型", async () => {
    const revisionRow = {
      id: "rev_1",
      definition_id: "agent_1",
      revision: "1",
      status: "draft",
      content: agentContent,
      version_notes: null,
      content_digest: digestCanonical(agentContent),
      created_by: "user_admin",
      created_at: "2026-12-07T00:00:00.000Z",
      created_by_display_name: "管理员",
    };
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM platform_control_operators")) {
          return { rows: [{ role: "admin" }], rowCount: 1 };
        }
        if (sql.includes("FROM agent_definitions WHERE id=$1")) {
          return {
            rows: [
              {
                id: "agent_1",
                status: "draft",
                generation: "0",
                current_revision_id: null,
                created_at: "2026-12-07T00:00:00.000Z",
                updated_at: "2026-12-07T00:01:00.000Z",
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM agent_revisions WHERE id=$1")) {
          return { rows: [revisionRow], rowCount: 1 };
        }
        if (sql.includes("FROM admin_control_config_revisions")) {
          return {
            rows: [
              {
                configuration: storedProviderConfiguration("openrouter", [
                  { id: "model-a", enabled: true },
                  { id: "model-b", enabled: false },
                ]),
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const repository = new PgAgentDefinitionRepository({
      connect: async () => client,
    } as unknown as Pool);

    await expect(
      repository.publish({
        actorUserId: "user_admin",
        definitionId: "agent_1",
        revisionId: "rev_1",
        expectedGeneration: 0,
        idempotencyKey: "publish-disabled-model",
      }),
    ).rejects.toThrow(AgentDefinitionValidationError);
  });

  it("启用浏览器的 Agent 在托管沙箱缺少浏览器模板时拒绝发布，在全部就绪时允许发布", async () => {
    const browserContent: AgentRevisionContent = {
      ...agentContent,
      model: { mode: "platform_default" },
      browserEnabled: true,
    };
    const revisionRow = {
      id: "rev_browser",
      definition_id: "agent_browser",
      revision: "1",
      status: "draft" as const,
      content: browserContent,
      version_notes: null,
      content_digest: digestCanonical(browserContent),
      created_by: "user_admin",
      created_at: "2026-12-07T00:00:00.000Z",
      created_by_display_name: "管理员",
    };

    let sandboxTargets = [
      {
        provider_key: "e2b",
        browser_template_id: null as string | null,
        healthy: true,
        browser_ready: false,
        failure_code: null as string | null,
      },
    ];
    let published = false;
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM platform_control_operators")) {
          return { rows: [{ role: "admin" }], rowCount: 1 };
        }
        if (sql.includes("FROM sandbox_control_head")) {
          return { rows: [{ routing_revision: "2" }], rowCount: 1 };
        }
        if (sql.includes("FROM sandbox_routing_targets target")) {
          return { rows: sandboxTargets, rowCount: sandboxTargets.length };
        }
        if (sql.includes("FROM agent_definitions WHERE id=$1")) {
          return {
            rows: [
              {
                id: "agent_browser",
                status: published ? "published" : "draft",
                generation: published ? "1" : "0",
                current_revision_id: published ? "rev_browser" : null,
                created_at: "2026-12-07T00:00:00.000Z",
                updated_at: "2026-12-07T00:01:00.000Z",
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM agent_revisions WHERE id=$1")) {
          return { rows: [revisionRow], rowCount: 1 };
        }
        if (sql.includes("UPDATE agent_definitions SET status='published'")) {
          published = true;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("UPDATE agent_revisions SET status='published'")) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const repository = new PgAgentDefinitionRepository({
      connect: async () => client,
    } as unknown as Pool);

    const listedMissing = await repository.listDefinitions("user_admin");
    expect(listedMissing.sandboxBrowserStatus).toMatchObject({
      status: "missing_template",
      missingProviders: ["e2b"],
      minMemoryMb: 2048,
    });

    await expect(
      repository.publish({
        actorUserId: "user_admin",
        definitionId: "agent_browser",
        revisionId: "rev_browser",
        expectedGeneration: 0,
        idempotencyKey: "publish-browser-missing",
      }),
    ).rejects.toThrow("未配置浏览器版模板");

    sandboxTargets = [
      {
        provider_key: "e2b",
        browser_template_id: "hoox-browser-2g",
        healthy: true,
        browser_ready: true,
        failure_code: null,
      },
    ];
    const listedReady = await repository.listDefinitions("user_admin");
    expect(listedReady.sandboxBrowserStatus).toMatchObject({
      status: "ready",
      configuredProviders: ["e2b"],
      missingProviders: [],
      minMemoryMb: 2048,
    });

    const result = await repository.publish({
      actorUserId: "user_admin",
      definitionId: "agent_browser",
      revisionId: "rev_browser",
      expectedGeneration: 0,
      idempotencyKey: "publish-browser-ready",
    });
    expect(result.status).toBe("published");
    expect(result.currentRevisionId).toBe("rev_browser");
  });
});
