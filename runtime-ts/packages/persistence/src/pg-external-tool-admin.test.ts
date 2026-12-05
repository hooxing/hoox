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
function adminClient(statements: string[], params: unknown[][]) {
  const query = vi.fn(async (statement: string, values?: unknown[]) => {
    statements.push(statement);
    params.push(values ?? []);
    if (statement.includes("FROM platform_control_operators")) return { rows: [{ role: "admin" }] };
    if (statement.includes("FROM external_tool_publish_batches WHERE batch_id"))
      return { rows: [batchRow] };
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
