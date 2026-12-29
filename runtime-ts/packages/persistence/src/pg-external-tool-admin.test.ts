import type { AdminCreateHttpDraft } from "@hoox/protocol";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
} from "./external-tool-credential.js";
import { EXTERNAL_TOOL_REVOCATION_LOCK } from "./external-tool-version-write.js";
import { PgExternalToolAdminRepository } from "./pg-external-tool-admin.js";

const batchRow = {
  batch_id: "etb_batch",
  draft_id: "draft_1",
  sequence: 1,
  draft_generation: "0",
  display_name: "测试工具",
  source: "mcp",
  server_name: "lookup",
  endpoint: "https://tools.example/mcp",
  created_by: "admin-user",
  created_at: "2026-01-01T00:00:00.000Z",
};

/** 按语句分派的最小事务客户端：管理员身份可见，批次存在且未撤销。 */
function adminClient(
  statements: string[],
  params: unknown[][],
  draft?: { endpoint: string; generation: string; credential_configured: boolean },
) {
  const query = vi.fn(async (statement: string, values?: unknown[]) => {
    statements.push(statement);
    params.push(values ?? []);
    if (statement.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
    if (statement.includes("FROM external_tool_publish_batches WHERE batch_id"))
      return { rows: [batchRow] };
    if (statement.includes("FROM external_tool_registration_drafts d WHERE"))
      return { rows: draft === undefined ? [] : [draft] };
    return { rows: [] };
  });
  return { query, release: vi.fn() } as unknown as PoolClient;
}

function poolFor(client: PoolClient): Pool {
  return { connect: vi.fn(async () => client) } as unknown as Pool;
}

function repositoryFor(client: PoolClient): PgExternalToolAdminRepository {
  const root = "m".repeat(48);
  return new PgExternalToolAdminRepository(
    poolFor(client),
    new ExternalToolCredentialCipher(root),
    new ExternalToolDraftCredentialCipher(root),
  );
}

it("草稿已保存凭据时锁定记录并拒绝修改请求地址", async () => {
  const statements: string[] = [];
  const repository = repositoryFor(
    adminClient(statements, [], {
      endpoint: "https://tools.example.invalid/original",
      generation: "3",
      credential_configured: true,
    }),
  );

  await expect(
    repository.updateMcpDraft({
      actorUserId: "admin-user",
      idempotencyKey: "update-draft-1",
      draftId: "draft_one",
      expectedGeneration: 3,
      settings: {
        displayName: "市政目录",
        serverName: "municipal-directory",
        endpoint: "https://tools.example.invalid/replacement",
        timeoutMs: 1000,
        maxResponseBytes: 4096,
        sideEffect: "read_only",
        idempotent: true,
      },
    }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    message: "请先清除草稿凭据，再修改 MCP Server 地址",
  });

  expect(statements).toContain(
    "SELECT draft_id FROM external_tool_registration_drafts WHERE draft_id=$1 AND source='mcp' FOR UPDATE",
  );
  expect(statements).toContain("ROLLBACK");
  expect(
    statements.some((sql) => sql.includes("UPDATE external_tool_registration_drafts SET")),
  ).toBe(false);
});

const httpSettings: AdminCreateHttpDraft["settings"] = {
  displayName: "查工单",
  serverName: "tickets",
  endpoint: "https://tools.example.invalid",
  timeoutMs: 1000,
  maxResponseBytes: 4096,
  sideEffect: "read_only",
  httpSpec: {
    format: 1,
    method: "GET",
    description: "查询区域内的工单",
    pathTemplate: "/{region}/{queue}/tickets",
    parameters: [
      { name: "region", location: "path", source: "fixed", type: "string", value: "east" },
      { name: "queue", location: "path", source: "fixed", type: "integer", value: 3 },
    ],
    auth: { kind: "bearer" },
    resultPaths: [],
  },
};

it("把固定路径参数视为地址，拒绝沿用旧凭据并允许清除凭据后更新", async () => {
  let row = {
    draft_id: "draft_http",
    display_name: httpSettings.displayName,
    server_name: httpSettings.serverName,
    endpoint: httpSettings.endpoint,
    timeout_ms: httpSettings.timeoutMs,
    max_response_bytes: httpSettings.maxResponseBytes,
    side_effect: httpSettings.sideEffect,
    http_spec: httpSettings.httpSpec,
    generation: "3",
    credential_configured: true,
  };
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    if (sql.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
    if (sql.includes("WHERE source='http' AND draft_id=$1 FOR UPDATE")) return { rows: [row] };
    if (sql.startsWith("UPDATE external_tool_registration_drafts SET")) {
      row = {
        ...row,
        generation: String(Number(row.generation) + 1),
        ...(sql.includes("SET credential_configured")
          ? { credential_configured: Boolean(values?.[1]) }
          : { http_spec: values?.[8] as typeof row.http_spec }),
      };
      return { rows: [row] };
    }
    return { rows: [] };
  });
  const repository = repositoryFor({ query, release: vi.fn() } as unknown as PoolClient);
  const context = { actorUserId: "admin-user", draftId: row.draft_id };
  const update = {
    ...context,
    idempotencyKey: "change-address",
    expectedGeneration: 3,
    settings: {
      ...httpSettings,
      httpSpec: {
        ...httpSettings.httpSpec,
        parameters: httpSettings.httpSpec.parameters.map((parameter) =>
          parameter.name === "region" ? { ...parameter, value: "west" } : parameter,
        ),
      },
    },
  };

  await expect(repository.saveHttpDraft(update, false)).rejects.toMatchObject({
    code: "CONFLICT",
    message: "请先清除草稿密钥，再修改地址、方法或鉴权",
  });
  expect(query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
  await expect(
    repository.saveHttpDraft(
      {
        ...update,
        idempotencyKey: "reorder-parameters",
        settings: {
          ...httpSettings,
          httpSpec: {
            ...httpSettings.httpSpec,
            parameters: [...httpSettings.httpSpec.parameters].reverse(),
          },
        },
      },
      false,
    ),
  ).resolves.toMatchObject({ generation: 4, credentialConfigured: true });
  await expect(
    repository.setHttpCredential({
      ...context,
      idempotencyKey: "clear-credential",
      expectedGeneration: 4,
      credential: null,
    }),
  ).resolves.toMatchObject({ generation: 5, credentialConfigured: false });
  await expect(
    repository.saveHttpDraft({ ...update, expectedGeneration: 5 }, false),
  ).resolves.toMatchObject({
    generation: 6,
    credentialConfigured: false,
    httpSpec: update.settings.httpSpec,
  });
});

it("CLI 外部工具目录只读取 HTTP 草稿摘要", async () => {
  const row = {
    draft_id: "draft_http",
    display_name: httpSettings.displayName,
    generation: "5",
    credential_configured: true,
    http_spec: httpSettings.httpSpec,
  };
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
    if (sql.includes("WHERE source='http'")) return { rows: [row] };
    return { rows: [] };
  });
  const repository = repositoryFor({ query, release: vi.fn() } as unknown as PoolClient);
  await expect(repository.overview("admin-user")).resolves.toEqual({ drafts: [], batches: [] });
  expect(query.mock.calls.some(([sql]) => sql.includes("WHERE source='http'"))).toBe(false);
  await expect(repository.overview("admin-user", true)).resolves.toEqual({
    drafts: [],
    batches: [],
    httpDrafts: [
      {
        draftId: row.draft_id,
        displayName: row.display_name,
        generation: 5,
        credentialConfigured: true,
      },
    ],
  });
  expect(query.mock.calls.find(([sql]) => sql.includes("WHERE source='http'"))?.[0]).toContain(
    "SELECT draft_id,display_name,generation::text,credential_configured FROM",
  );
});

describe("外部工具管理仓储撤销路径", () => {
  it("撤销在写入撤销事实前持有外部工具撤销锁，并绑定管理身份与原因", async () => {
    const statements: string[] = [];
    const params: unknown[][] = [];
    const repository = repositoryFor(adminClient(statements, params));

    await repository.revokeBatch({
      actorUserId: "admin-user",
      idempotencyKey: "revoke-batch-1",
      batchId: "etb_batch",
      reason: "停止使用",
    });

    const lockIndex = statements.findIndex((statement) =>
      statement.includes("pg_advisory_xact_lock"),
    );
    const revocationIndex = statements.findIndex((statement) =>
      statement.includes("INSERT INTO external_tool_revocations"),
    );
    expect(revocationIndex).toBeGreaterThan(-1);
    // 第二个 advisory 锁即撤销锁：第一个是幂等命令锁。
    const revocationLockIndex = statements.findIndex(
      (statement, index) =>
        index < revocationIndex &&
        statement.includes("pg_advisory_xact_lock") &&
        params[index]?.[0] === EXTERNAL_TOOL_REVOCATION_LOCK,
    );
    expect(lockIndex).toBeGreaterThan(-1);
    expect(revocationLockIndex).toBeGreaterThan(lockIndex);
    expect(params[revocationIndex]).toEqual(["etb_batch", "停止使用", "admin-user"]);
  });
});
