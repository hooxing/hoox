import { createHash } from "node:crypto";
import { type Pool, withTransaction } from "./postgres.js";

const HEARTBEAT_MAX_AGE_MS = 5 * 60_000;
export const SCHEDULER_RETENTION_IO_TIMEOUT_MS = 10_000;
export type SchedulerRetentionJob = "tombstone" | "wire";

// 仅有同一数据库 Schema 和同一对象存储命名空间的 Scheduler 可以放行采集。
export function schedulerRetentionStorageScope(
  storage: {
    readonly endpoint: string;
    readonly bucket: string;
    readonly region: string;
  },
  prefix: string,
): string {
  const endpoint = new URL(storage.endpoint);
  return createHash("sha256")
    .update(
      JSON.stringify([
        endpoint.origin,
        endpoint.pathname.replace(/\/+$/u, ""),
        storage.bucket,
        storage.region,
        prefix,
      ]),
    )
    .digest("hex");
}

export class PgSchedulerRetentionHealth {
  constructor(
    private readonly pool: Pool,
    private readonly scope: string,
  ) {}

  async recordSuccess(job: SchedulerRetentionJob): Promise<void> {
    await withTransaction(
      this.pool,
      (client) =>
        client.query(
          `INSERT INTO scheduler_retention_heartbeats(storage_scope,job,succeeded_at)
         VALUES ($1,$2,clock_timestamp())
         ON CONFLICT (storage_scope,job) DO UPDATE SET succeeded_at=clock_timestamp()`,
          [this.scope, job],
        ),
      { deadlineMs: SCHEDULER_RETENTION_IO_TIMEOUT_MS },
    );
  }

  async freshForMs(): Promise<number> {
    const result = await withTransaction(
      this.pool,
      (client) =>
        client.query<{ remaining_ms: number }>(
          `SELECT CASE WHEN count(*)=2 AND max(succeeded_at)<=statement_timestamp()
                     THEN GREATEST(0,$2::int - ceil(extract(epoch FROM
                                            statement_timestamp()-min(succeeded_at))*1000))::int
                     ELSE 0 END AS remaining_ms
           FROM scheduler_retention_heartbeats WHERE storage_scope=$1`,
          [this.scope, HEARTBEAT_MAX_AGE_MS],
        ),
      { readOnly: true, deadlineMs: SCHEDULER_RETENTION_IO_TIMEOUT_MS },
    );
    return result.rows[0]?.remaining_ms ?? 0;
  }
}
