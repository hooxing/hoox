import type { ModelCallFailurePort } from "@hoox/run-contracts";
import type { Pool } from "pg";
import { withTenantTransaction } from "./postgres.js";

const WRITE_DEADLINE_MS = 5_000;

/** Runtime 角色只有 INSERT；每个 Attempt 至多一行，重放不改写已有原因。 */
export class PgModelCallFailures implements ModelCallFailurePort {
  readonly #writes = new Set<Promise<void>>();

  constructor(private readonly pool: Pool) {}

  async record(input: Parameters<ModelCallFailurePort["record"]>[0]): Promise<void> {
    const { failure } = input;
    const write = withTenantTransaction(
      this.pool,
      { tenantId: input.tenantId },
      async (client) => {
        await client.query(
          `INSERT INTO run_model_call_failures(
             tenant_id,run_id,attempt_id,category,http_status,provider_code,provider_message
           ) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT DO NOTHING`,
          [
            input.tenantId,
            input.runId,
            input.attemptId,
            failure.category,
            failure.httpStatus ?? null,
            failure.providerCode ?? null,
            failure.providerMessage ?? null,
          ],
        );
      },
      { deadlineMs: WRITE_DEADLINE_MS },
    );
    this.#writes.add(write);
    try {
      await write;
    } finally {
      this.#writes.delete(write);
    }
  }

  /** 停机时等待已开始的写入；每次写入自身有截止时间。 */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.#writes]);
  }
}
