import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
} from "./external-tool-credential.js";
import { PgAgentDefinitionRepository } from "./pg-agent-definition.js";
import { PgExternalToolAdminRepository } from "./pg-external-tool-admin.js";

function poolWithQuery(
  query: (sql: string, params?: readonly unknown[]) => Promise<unknown>,
): Pool {
  return { connect: async () => ({ query, release: vi.fn() }) } as unknown as Pool;
}

const timestamp = "2026-01-01T00:00:00.000Z";

describe("外部工具管理命令 request_digest", () => {
  it("黄金摘要固定码元排序、对象省略 undefined、数组显式 undefined 留空", async () => {
    const context = { actorUserId: "admin", idempotencyKey: "create", draftId: "draft" };
    const settings = {
      displayName: "示例",
      serverName: "test",
      endpoint: "https://tools.example.invalid/mcp",
      timeoutMs: 1000,
      maxResponseBytes: 4096,
      sideEffect: "read_only" as const,
      idempotent: true,
      // 额外字段只从仓储入口探测摘要原语，不代表管理 API 接受它们。
      Å: null,
      z: [null, undefined, -0, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 1e21, NaN, Infinity],
      Z: { 2: "two", 10: "ten", missing: undefined },
      a: undefined,
    };
    const query = vi.fn(async (sql: string, _params?: readonly unknown[]) => {
      if (sql.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
      if (sql.includes("FROM external_tool_registration_drafts"))
        return {
          rows: [
            {
              draft_id: context.draftId,
              display_name: settings.displayName,
              server_name: settings.serverName,
              endpoint: settings.endpoint,
              timeout_ms: settings.timeoutMs,
              max_response_bytes: settings.maxResponseBytes,
              side_effect: settings.sideEffect,
              idempotent: true,
              credential_configured: false,
              generation: "0",
              batch_count: "0",
              created_at: timestamp,
              updated_at: timestamp,
            },
          ],
        };
      return { rows: [] };
    });
    const placeholder = "test-only-placeholder-".repeat(2);
    const repo = new PgExternalToolAdminRepository(
      poolWithQuery(query),
      new ExternalToolCredentialCipher(placeholder),
      new ExternalToolDraftCredentialCipher(placeholder),
    );
    await repo.createMcpDraft({ ...context, settings });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO external_tool_admin_commands"),
      [
        "admin",
        "create",
        "31fb004e55ad1f6cdd6efacddcffdc8611d419fab8a0c918d7f1c9453328f0e4",
        expect.any(String),
      ],
    );
  });
});

describe("Agent Definition 持久摘要", () => {
  it.each([
    ["en", "0eaf1e5c71138e8c204b656a34305ddfd796c529921647fed00899688ff9c8cc"],
    ["sv", "1bad8938c3709bfb60c2506e24fb87bb03ff872d7a148213ecba04f4ddaed2da"],
  ])("运行时 ICU 默认 locale=%s 决定是否匹配持久化命令摘要", async (locale, requestDigest) => {
    const response = { id: "agent", status: "published", generation: 1 };
    const pool = poolWithQuery(async (sql) => {
      if (sql.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
      if (sql.includes("FROM agent_definition_commands"))
        return { rows: [{ request_digest: requestDigest, response }] };
      return { rows: [] };
    });
    const repo = new PgAgentDefinitionRepository(pool);
    const input = {
      actorUserId: "admin",
      idempotencyKey: "publish",
      definitionId: "agent",
      revisionId: "revision",
      expectedGeneration: Number.MAX_SAFE_INTEGER,
      // 仓储直接摘要命令对象；这些探针不经过 HTTP Schema。
      Å: null,
      z: [null, undefined, -0, Number.MIN_VALUE, 1e21, NaN, Infinity],
      Z: { missing: undefined, 2: "two", 10: "ten" },
      a: undefined,
    };
    const compare = String.prototype.localeCompare;
    const spy = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (
      this: string,
      other,
      locales,
      options,
    ) {
      return compare.call(this, other, locales ?? locale, options);
    });
    try {
      await expect(repo.publish(input)).resolves.toEqual({
        ...response,
        evaluationGateWarnings: [],
      });
      const otherLocale = locale === "en" ? "sv" : "en";
      spy.mockImplementation(function (this: string, other, locales, options) {
        return compare.call(this, other, locales ?? otherLocale, options);
      });
      await expect(repo.publish(input)).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      spy.mockRestore();
    }
  });

  it("迁移 0004 已保存的默认 Revision 正文和摘要仍能被读取", async () => {
    const content = {
      tools: { mode: "platform_default" },
      longTermMemoryEnabled: false,
      sandboxIdleAction: "pause",
      includeTenantSkills: true,
      skillVersions: [],
      model: { mode: "platform_default" },
      replyLanguage: "zh-CN",
      operatorInstructions:
        "你是 Hoox，由 Hoox 平台托管的受控 Agent。\n使用中文进行回答，除非用户明确要求使用其他语言。",
      suggestedQuestions: [],
      description: "Hoox 默认 Agent",
      displayName: "Hoox 默认助手",
    };
    const digest = "2797a0554a1733f1c0f48634fd0908b5e2e13bc66e480e15c61b21732547f302";
    const pool = poolWithQuery(async (sql) =>
      sql.includes("FROM agent_revisions")
        ? {
            rows: [
              {
                id: "agent_default_revision_1",
                definition_id: "agent_default",
                revision: "1",
                status: "published",
                content,
                content_digest: digest,
                created_at: timestamp,
                created_by: "system",
              },
            ],
          }
        : { rows: [] },
    );
    const revision = await new PgAgentDefinitionRepository(pool).readRevisionById(
      "tenant",
      "agent_default_revision_1",
    );
    expect(revision).toMatchObject({
      digest,
      content: { memory: { mode: "configured", longTermEnabled: false } },
    });
  });
});
