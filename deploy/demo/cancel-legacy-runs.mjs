import { readFileSync } from "node:fs";
import { cancelScopedRun } from "./runtime-ts/packages/persistence/dist/cancel-run.js";
import { PgRunRepository } from "./runtime-ts/packages/persistence/dist/pg-core-repositories.js";
import {
  createPostgresPool,
  probePostgres,
} from "./runtime-ts/packages/persistence/dist/postgres.js";

async function main() {
  const { database, schema, runs } = JSON.parse(readFileSync(0, "utf8"));
  if (
    !Array.isArray(runs) ||
    !schema ||
    schema !== process.env.DATABASE_SCHEMA ||
    !process.env.DATABASE_RUNTIME_ROLE
  ) {
    throw new Error("取消计划或 API 数据库配置不完整");
  }
  const pool = createPostgresPool({
    connectionString: process.env.DATABASE_URL ?? "",
    schema,
    expectedRuntimeRole: process.env.DATABASE_RUNTIME_ROLE,
    maxConnections: 1,
    applicationName: "hoox-demo-cancel-legacy-runs",
  });
  try {
    await probePostgres(pool, process.env.DATABASE_RUNTIME_ROLE);
    const identity = await pool.query("SELECT current_database() AS name");
    if (identity.rows[0]?.name !== database) throw new Error("取消计划与 API 数据库不一致");
    const repository = new PgRunRepository(pool);
    let skipped = 0;
    for (const { tenantId, userId, threadId, runId } of runs) {
      if (!userId) {
        skipped += 1;
        continue;
      }
      try {
        const result = await cancelScopedRun(
          repository,
          { tenantId, userId },
          threadId,
          runId,
          () => new Date().toISOString(),
        );
        if (typeof result === "string") skipped += 1;
      } catch {
        skipped += 1;
      }
    }
    if (skipped > 0) {
      console.error(`有 ${skipped} 个 Run 未确认取消（没有活动成员、状态已变化或命令失败）。`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch {
  console.error("Demo 取消命令未能完成；请检查 API 的数据库配置和连接。");
  process.exitCode = 1;
}
