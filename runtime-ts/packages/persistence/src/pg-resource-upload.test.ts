import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PgResourceUploadRepository } from "./pg-resource-upload.js";

function fixture() {
  let commits = 0;
  const query = vi.fn(async (sql: string) => {
    if (sql === "COMMIT" && commits++ === 0) throw new Error("connection lost after COMMIT");
    if (sql.includes("SELECT kind FROM tenants"))
      return { rows: [{ kind: "personal" }], rowCount: 1 };
    if (sql.includes("FROM memberships")) return { rows: [{}], rowCount: 1 };
    if (sql.includes("FROM blob_references"))
      return { rows: [{ lifecycle_id: "lifecycle_1" }], rowCount: 1 };
    if (sql.startsWith("UPDATE resources")) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const client = { query, release: vi.fn() } as unknown as PoolClient;
  const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
  return { pool, query };
}

describe("PgResourceUploadRepository", () => {
  it("COMMIT 响应未知且独立读回为空时不返回可重试错误", async () => {
    const { pool } = fixture();
    const repository = new PgResourceUploadRepository(pool);
    const input = {
      context: { tenantId: "tenant_1", userId: "user_1" },
      idempotencyKey: "upload_key_1",
      requestDigest: "digest_1",
      resourceId: "resource_1",
      versionId: "version_1",
      name: "file.txt",
      mediaType: "text/plain",
      persisted: {
        referenceId: "reference_1",
        object: {
          sha256: "a".repeat(64),
          size: 1,
          mediaType: "text/plain",
          incarnationId: "00000000-0000-4000-8000-000000000001",
          physicalObjectKey: "object_1",
        },
      },
      now: "2026-12-05T00:00:00.000Z",
    } as Parameters<typeof repository.commit>[0];

    await expect(repository.commit(input)).rejects.toMatchObject({ code: "OUTCOME_UNKNOWN" });
  });
});
