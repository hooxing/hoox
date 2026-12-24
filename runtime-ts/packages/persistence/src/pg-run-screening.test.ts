import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ModelProviderCredentialCipher } from "./model-provider-credential.js";
import { PgRunScreeningRepository } from "./pg-run-screening.js";

const cipher = new ModelProviderCredentialCipher("example-screening-test-encryption-key");

function createFakePool(
  handler: (sql: string, params: readonly unknown[] | undefined) => { rows: unknown[] },
) {
  const queries: Array<{ sql: string; params: readonly unknown[] | undefined }> = [];
  const client = {
    query: vi.fn(
      async (query: string | { text: string; values: unknown[] }, values?: unknown[]) => {
        // 命名语句以配置对象传入，断言仍按 SQL 文本匹配。
        const sql = typeof query === "string" ? query : query.text;
        const params = typeof query === "string" ? values : query.values;
        queries.push({ sql, params });
        if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
        if (sql.includes("set_config")) return { rows: [] };
        if (sql.includes("platform_control_operators")) return { rows: [{ allowed: true }] };
        if (sql.includes("admin_integration_tenant_directory"))
          return { rows: [{ "?column?": 1 }] };
        return handler(sql, params);
      },
    ),
    release: vi.fn(),
  } as unknown as PoolClient;
  const pool = {
    connect: vi.fn(async () => client),
  } as unknown as Pool;
  return { pool, queries };
}

const baseScope = {
  tenantId: "tenant_demo",
  createdFrom: "2026-12-16T00:00:00.000Z",
  createdTo: "2026-12-23T00:00:00.000Z",
} as const;

describe("PgRunScreeningRepository 排除来源说明与权限边界", () => {
  it("preview 指出当前凭据有权读取的试跑与评测运行，无权运行不泄露", async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes("count(*)::int AS matched")) {
        return { rows: [{ matched: 0, suspicious: 0 }] };
      }
      if (sql.includes("FROM run_screening_shared_settings")) {
        return { rows: [] };
      }
      if (sql.includes("FROM admin_run_directory directory")) {
        return {
          rows: [
            { run_id: "run_eval_1", origin: "evaluation" },
            { run_id: "run_pg_1", origin: "playground" },
          ],
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const repo = new PgRunScreeningRepository(pool, cipher);
    const estimate = await repo.preview(
      "user_admin",
      {
        ...baseScope,
        runIds: ["run_pg_1", "run_eval_1", "run_unauthorized_other"],
      },
      { kind: "workspace" },
    );
    expect(estimate.matchedRuns).toBe(0);
    expect(estimate.plannedRuns).toBe(0);
    expect(estimate.excludedRuns).toEqual([
      { runId: "run_eval_1", origin: "evaluation", reason: "unsupported_origin" },
      { runId: "run_pg_1", origin: "playground", reason: "unsupported_origin" },
    ]);
    const directoryQuery = queries.find((entry) =>
      entry.sql.includes("FROM admin_run_directory directory"),
    );
    expect(directoryQuery?.sql).toContain("admin_user_app_run_origins");
    expect(directoryQuery?.sql).toContain("directory.origin IN ('playground','evaluation')");
  });

  it("user-app 凭据 preview 受 admin_cli_user_app_runs 限制，无权试跑运行不出现在 excludedRuns", async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes("count(*)::int AS matched")) {
        return { rows: [{ matched: 0, suspicious: 0 }] };
      }
      if (sql.includes("FROM run_screening_shared_settings")) {
        return { rows: [] };
      }
      if (sql.includes("FROM admin_run_directory directory")) {
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const repo = new PgRunScreeningRepository(pool, cipher);
    const estimate = await repo.preview(
      "user_admin",
      { ...baseScope, runIds: ["run_pg_other"] },
      { kind: "user-app", tokenId: "00000000-0000-4000-8000-000000000001" },
    );
    expect(estimate.matchedRuns).toBe(0);
    expect(estimate).not.toHaveProperty("excludedRuns");
    const directoryQuery = queries.find((entry) =>
      entry.sql.includes("FROM admin_run_directory directory"),
    );
    expect(directoryQuery?.sql).toContain("admin_cli_user_app_runs");
  });

  it("launch 传入有权读取的试跑或评测运行 ID 时返回 INVALID_INPUT 及逐条字段错误", async () => {
    const { pool } = createFakePool((sql) => {
      if (sql.includes("INSERT INTO run_screening_batches")) {
        return { rows: [{ id: "batch_new" }] };
      }
      if (sql.includes("FROM run_screening_shared_settings")) {
        return { rows: [] };
      }
      if (sql.includes("WITH eligible AS")) {
        return { rows: [] };
      }
      if (sql.includes("FROM admin_run_directory directory")) {
        return {
          rows: [{ run_id: "run_pg_1", origin: "playground" }],
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const repo = new PgRunScreeningRepository(pool, cipher);
    await expect(
      repo.launch(
        "user_admin",
        { ...baseScope, runIds: ["run_pg_1", "run_unauthorized_or_missing"] },
        "key-unsupported-1",
        { kind: "workspace" },
      ),
    ).rejects.toMatchObject({
      code: "INVALID_INPUT",
      validationErrors: [
        {
          path: "/runIds/0",
          code: "UNSUPPORTED_RUN_ORIGIN",
          message: expect.stringContaining("run_pg_1"),
        },
      ],
    });
  });

  it("launch 传入无权读取或不存在的运行 ID 时统一返回 NOT_FOUND 不泄露存在性", async () => {
    const { pool } = createFakePool((sql) => {
      if (sql.includes("INSERT INTO run_screening_batches")) {
        return { rows: [{ id: "batch_new" }] };
      }
      if (sql.includes("FROM run_screening_shared_settings")) {
        return { rows: [] };
      }
      if (sql.includes("WITH eligible AS")) {
        return { rows: [] };
      }
      if (sql.includes("FROM admin_run_directory directory")) {
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const repo = new PgRunScreeningRepository(pool, cipher);
    await expect(
      repo.launch(
        "user_admin",
        { ...baseScope, runIds: ["run_secret_other_tenant"] },
        "key-missing-1",
        { kind: "user-app", tokenId: "00000000-0000-4000-8000-000000000001" },
      ),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      validationErrors: undefined,
    });
  });
});
