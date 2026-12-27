import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { CliRunAccess } from "@hoox/admin-control";
import type { TraceBlobPersistencePort } from "@hoox/context-policy";
import { digestCanonical } from "@hoox/domain";
import type { Pool } from "pg";
import { MAX_IN_MEMORY_BLOB_SIZE_BYTES } from "./blob-storage-contract.js";
import type { BlobStore, StableBlobGcPort } from "./blob-store.js";
import { cliRunAccessPredicate, setCliRunAccess } from "./cli-user-app-run-scope.js";
import { isRetryablePgRollback, mapPersistenceError, PersistenceError } from "./errors.js";
import { withTenantTransaction } from "./postgres.js";
import { MAX_INLINE_TRAJECTORY_BYTES, type RunTrajectoryCipher } from "./run-trajectory-cipher.js";
import { traceBlobOperationId } from "./trace-blob-persistence-adapter.js";

export const RUN_TRAJECTORY_PAGE_BYTE_BUDGET = 2 * 1024 * 1024;
const RUN_TRAJECTORY_READ_CONCURRENCY = 4;
const retryDelays = [25, 100, 400] as const;

function contentIdentity(
  tenantId: string,
  runId: string,
  attemptId: string,
  agentThreadId: string,
  agentTurnId: string,
  sequence: number,
  sha256: string,
) {
  return Buffer.from(
    JSON.stringify([tenantId, runId, attemptId, agentThreadId, agentTurnId, sequence, sha256]),
  );
}

export interface RunTrajectoryEventInput {
  readonly context: {
    readonly tenantId: string;
    readonly threadId: string;
    readonly runId: string;
    readonly attemptId: string;
    readonly agentThreadId?: string;
    readonly agentTurnId?: string;
  };
  readonly event: {
    readonly schemaVersion: 1;
    readonly sequence: number;
    readonly occurredAt: string;
    readonly monotonicOffsetMs: number;
    readonly source: "pi" | "runtime";
    readonly type: string;
    readonly event: unknown;
  };
}

export interface RunTrajectoryPageInput {
  readonly actorUserId: string;
  readonly cliRunAccess?: CliRunAccess;
  readonly auditId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly attemptId: string;
  readonly limit: number;
  readonly eventTypes?: readonly string[];
  readonly afterCursor?: Readonly<{
    occurredAt: string;
    agentThreadId: string;
    agentTurnId: string;
    sequence: number;
  }>;
}

export interface CancellableTraceBlobPersistencePort extends TraceBlobPersistencePort {
  persistTraceCancellable?(
    input: Parameters<TraceBlobPersistencePort["persistTrace"]>[0] & {
      readonly signal?: AbortSignal;
    },
  ): ReturnType<TraceBlobPersistencePort["persistTrace"]>;
}

export interface RunTrajectoryRetentionRecoveryPort {
  recoverForRetention(input: {
    readonly tenantId: string;
    readonly operationId: string;
    readonly sha256: string;
    readonly size: number;
  }): Promise<"completed" | "abandoned" | "deferred" | "retry" | "conflict">;
}

export async function listRunTrajectoryCleanupTenants(
  cleanupDirectoryPool: Pool,
): Promise<readonly string[]> {
  const result = await cleanupDirectoryPool.query<{ readonly tenant_id: string }>(
    "SELECT tenant_id FROM run_trajectory_cleanup_tenants ORDER BY tenant_id",
  );
  return Object.freeze(result.rows.map((row) => row.tenant_id));
}

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
interface StoredTrajectoryEvent {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly occurredAt: string;
  readonly monotonicOffsetMs: number;
  readonly source: "pi" | "runtime";
  readonly type: string;
  readonly event: JsonValue;
}

function isTrajectoryValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isTrajectoryValue);
  if (typeof value !== "object") return false;
  return Object.values(value).every(isTrajectoryValue);
}

function parseTrajectoryEvent(value: unknown): StoredTrajectoryEvent {
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value && value.schemaVersion === 1) ||
    !("sequence" in value && Number.isSafeInteger(value.sequence) && Number(value.sequence) >= 0) ||
    !("occurredAt" in value && typeof value.occurredAt === "string") ||
    !(
      "monotonicOffsetMs" in value &&
      typeof value.monotonicOffsetMs === "number" &&
      Number.isFinite(value.monotonicOffsetMs)
    ) ||
    !("source" in value && (value.source === "pi" || value.source === "runtime")) ||
    !("type" in value && typeof value.type === "string") ||
    !("event" in value && isTrajectoryValue(value.event))
  )
    throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹对象格式无效");
  return value as StoredTrajectoryEvent;
}

interface ExpiredTrajectoryRow {
  readonly tenant_id: string;
  readonly attempt_id: string;
  readonly agent_thread_id: string;
  readonly agent_turn_id: string;
  readonly sequence: string;
  readonly blob_reference_id: string | null;
  readonly persistence_status: "pending" | "stored" | "unavailable";
  readonly blob_operation_id: string;
  readonly sha256: string;
  readonly size: string;
  readonly blob_media_type: string | null;
  readonly incarnation_id: string | null;
  readonly physical_object_key: string | null;
}

export class PgRunTrajectoryStore {
  private readonly retentionDays: number;
  constructor(
    private readonly pool: Pool,
    private readonly blobs: BlobStore,
    private readonly traceBlobs: CancellableTraceBlobPersistencePort | undefined,
    private readonly options: {
      readonly retentionDays?: number;
      readonly cipher?: RunTrajectoryCipher;
      readonly gc?: StableBlobGcPort;
      readonly retentionRecovery?: RunTrajectoryRetentionRecoveryPort;
    } = {},
  ) {
    const { retentionDays = 30 } = options;
    this.retentionDays = retentionDays;
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
      throw new TypeError("运行轨迹保留天数无效");
    }
  }

  private get cipher() {
    if (!this.options.cipher)
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文密钥未装配");
    return this.options.cipher;
  }

  async persist(
    input: RunTrajectoryEventInput,
    options?: { readonly signal?: AbortSignal },
  ): Promise<void> {
    if (options?.signal?.aborted) return;
    let body: Buffer;
    try {
      body = Buffer.from(JSON.stringify(input.event), "utf8");
    } catch {
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文无法序列化");
    }
    if (
      body.byteLength > MAX_INLINE_TRAJECTORY_BYTES &&
      body.byteLength > (this.blobs.maxBlobSizeBytes ?? MAX_IN_MEMORY_BLOB_SIZE_BYTES)
    )
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文超过对象大小上限");
    const sha256 = createHash("sha256").update(body).digest("hex");
    // 只有这条路径用唯一键和摘要核验已提交结果，允许在 COMMIT 回包丢失后再试。
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.persistOnce(input, body, sha256, options?.signal);
      } catch (error) {
        const mapped = mapPersistenceError(error, "运行轨迹写入");
        const delay = retryDelays[attempt];
        if (
          delay === undefined ||
          options?.signal?.aborted ||
          (mapped.code !== "UNAVAILABLE" &&
            mapped.code !== "OUTCOME_UNKNOWN" &&
            !isRetryablePgRollback(error))
        )
          throw mapped;
        await sleep(delay, undefined, { signal: options?.signal }).catch(() => undefined);
        if (options?.signal?.aborted) throw mapped;
      }
    }
  }

  private async persistOnce(
    input: RunTrajectoryEventInput,
    body: Buffer,
    sha256: string,
    signal?: AbortSignal,
  ) {
    const { context, event } = input;

    if ((context.agentThreadId === undefined) !== (context.agentTurnId === undefined)) {
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹子 Agent Session 身份不完整");
    }
    const agentThreadId = context.agentThreadId ?? "";
    const agentTurnId = context.agentTurnId ?? "";
    const sessionEventDigest = digestCanonical([
      context.attemptId,
      agentThreadId,
      agentTurnId,
      event.sequence,
    ]);
    const idempotencyKey = `run-trajectory:${sessionEventDigest}`;
    const blobOperationId = traceBlobOperationId(idempotencyKey);
    // 在借连接前完成压缩和加密，避免在持有 Attempt 外键锁时执行同步编码。
    const ciphertext =
      body.length <= MAX_INLINE_TRAJECTORY_BYTES
        ? this.cipher.encrypt(
            body,
            contentIdentity(
              context.tenantId,
              context.runId,
              context.attemptId,
              agentThreadId,
              agentTurnId,
              event.sequence,
              sha256,
            ),
          )
        : undefined;
    const needsBlob = await withTenantTransaction(
      this.pool,
      { tenantId: context.tenantId },
      async (client) => {
        const inserted = await client.query(
          `INSERT INTO run_trajectory_entries(
           tenant_id,thread_id,run_id,attempt_id,agent_thread_id,agent_turn_id,sequence,source,event_type,occurred_at,
           monotonic_offset_ms,sha256,size,persistence_status,blob_operation_id,expires_at
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
           clock_timestamp()+make_interval(days=>$16::integer))
         ON CONFLICT(tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence) DO NOTHING`,
          [
            context.tenantId,
            context.threadId,
            context.runId,
            context.attemptId,
            agentThreadId,
            agentTurnId,
            event.sequence,
            event.source,
            event.type,
            event.occurredAt,
            event.monotonicOffsetMs,
            sha256,
            body.byteLength,
            ciphertext === undefined ? "pending" : "stored",
            blobOperationId,
            this.retentionDays,
          ],
        );
        if (inserted.rowCount !== 1) {
          // COMMIT 响应丢失时按原键查证；旧版本登记的 pending 仍须沿原对象协议收敛。
          const existing = await client.query<{
            readonly sha256: string;
            readonly persistence_status: string;
          }>(
            `SELECT sha256,persistence_status FROM run_trajectory_entries
            WHERE tenant_id=$1 AND attempt_id=$2 AND agent_thread_id=$3 AND agent_turn_id=$4 AND sequence=$5
              AND run_id=$6 AND thread_id=$7`,
            [
              context.tenantId,
              context.attemptId,
              agentThreadId,
              agentTurnId,
              event.sequence,
              context.runId,
              context.threadId,
            ],
          );
          if (existing.rows[0]?.sha256 !== sha256) {
            throw new PersistenceError("CONFLICT", "运行轨迹事件幂等键冲突");
          }
          return existing.rows[0].persistence_status !== "stored";
        }
        if (ciphertext === undefined) return true;
        await client.query(
          `INSERT INTO run_trajectory_inline_bodies(tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence,ciphertext)
          VALUES($1,$2,$3,$4,$5,$6)`,
          [
            context.tenantId,
            context.attemptId,
            agentThreadId,
            agentTurnId,
            event.sequence,
            ciphertext,
          ],
        );
        return false;
      },
    );
    if (!needsBlob) return;

    if (this.traceBlobs === undefined)
      throw new PersistenceError("CONSTRAINT_VIOLATION", "轨迹写入端口未装配");
    const traceInput = {
      tenantId: context.tenantId,
      idempotencyKey,
      body,
      sha256,
      ...(signal === undefined ? {} : { signal }),
    };
    const result =
      this.traceBlobs.persistTraceCancellable === undefined
        ? await this.traceBlobs.persistTrace(traceInput)
        : await this.traceBlobs.persistTraceCancellable(traceInput);
    if (result.outcome !== "persisted" && result.outcome !== "replayed") {
      if (result.outcome === "conflict")
        throw new PersistenceError("CONFLICT", "运行轨迹对象身份冲突");
      if ("retryable" in result && result.retryable === false)
        throw new PersistenceError("UNEXPECTED", "运行轨迹对象写入被拒绝");
      // 端口失败（含取消）并不证明 Blob 已终结；只有恢复端能决定是否可以删除锚点。
      throw new PersistenceError("UNAVAILABLE", "运行轨迹对象写入失败");
    }
    if (result.blob.size !== body.byteLength || result.blob.sha256 !== sha256) {
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹对象身份不匹配");
    }
    await withTenantTransaction(this.pool, { tenantId: context.tenantId }, async (client) => {
      const updated = await client.query(
        `UPDATE run_trajectory_entries entry
            SET persistence_status='stored',blob_reference_id=$7,updated_at=clock_timestamp()
           FROM blob_references reference
          WHERE entry.tenant_id=$1 AND entry.attempt_id=$2 AND entry.agent_thread_id=$3 AND entry.agent_turn_id=$4 AND entry.sequence=$5
            AND entry.sha256=$6 AND reference.tenant_id=$1
            AND reference.reference_id=$7 AND reference.state='stable'
            AND reference.purpose='trace' AND reference.operation_id=$8`,
        [
          context.tenantId,
          context.attemptId,
          agentThreadId,
          agentTurnId,
          event.sequence,
          sha256,
          result.referenceId,
          blobOperationId,
        ],
      );
      if (updated.rowCount !== 1) throw new PersistenceError("CONFLICT", "运行轨迹索引提交冲突");
    });
  }

  async readPage(input: RunTrajectoryPageInput) {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new TypeError("运行轨迹分页大小无效");
    }
    // 审计授权绑定当前事务；视图中的 Blob 元数据仍受目标 Tenant 的 RLS 约束。
    const page = await withTenantTransaction(
      this.pool,
      { tenantId: input.tenantId, userId: input.actorUserId },
      async (client) => {
        await setCliRunAccess(client, input.cliRunAccess);
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
           VALUES($1,$2,$3,$4,$5,'{"type":"run_trajectory_page"}'::jsonb)`,
          [input.auditId, input.actorUserId, input.tenantId, input.runId, input.attemptId],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
          input.auditId,
        ]);
        const result = await client.query(
          `SELECT sequence,agent_thread_id,agent_turn_id,source,event_type,occurred_at,monotonic_offset_ms,sha256,size,blob_media_type,
                  blob_reference_id,blob_purpose,blob_state,lifecycle_id,incarnation_id,physical_object_key,ciphertext
             FROM admin_run_trajectory_content
            WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3
              ${cliRunAccessPredicate(input.cliRunAccess, "$1", "$2")}
              AND ($9::text[] IS NULL OR event_type=ANY($9))
              AND ($4::timestamptz IS NULL OR
                (occurred_at,agent_thread_id,agent_turn_id,sequence)>($4::timestamptz,$5::text,$6::text,$7::bigint))
            ORDER BY occurred_at,agent_thread_id,agent_turn_id,sequence LIMIT $8`,
          [
            input.tenantId,
            input.runId,
            input.attemptId,
            input.afterCursor?.occurredAt ?? null,
            input.afterCursor?.agentThreadId ?? "",
            input.afterCursor?.agentTurnId ?? "",
            input.afterCursor?.sequence ?? 0,
            input.limit + 1,
            input.eventTypes ?? null,
          ],
        );
        return result.rows;
      },
    );
    let selectedBytes = 0;
    let byteLimited = false;
    const selected = [] as typeof page;
    for (const row of page.slice(0, input.limit)) {
      const rowBytes = Number(row.size);
      if (selected.length > 0 && selectedBytes + rowBytes > RUN_TRAJECTORY_PAGE_BYTE_BUDGET) {
        byteLimited = true;
        break;
      }
      selected.push(row);
      selectedBytes += rowBytes;
      if (rowBytes > RUN_TRAJECTORY_PAGE_BYTE_BUDGET) {
        byteLimited = true;
        break;
      }
    }
    const hasMore = byteLimited || page.length > selected.length;
    const records: (StoredTrajectoryEvent & {
      readonly agentThreadId: string;
      readonly agentTurnId: string;
      readonly storedAt: string;
      readonly truncated?: boolean;
    })[] = [];
    for (let offset = 0; offset < selected.length; offset += RUN_TRAJECTORY_READ_CONCURRENCY) {
      const batch = selected.slice(offset, offset + RUN_TRAJECTORY_READ_CONCURRENCY);
      const loaded = await Promise.all(
        batch.map(async (row) => {
          if (Number(row.size) > RUN_TRAJECTORY_PAGE_BYTE_BUDGET) {
            return Object.freeze({
              schemaVersion: 1 as const,
              sequence: Number(row.sequence),
              occurredAt: new Date(row.occurred_at as Date).toISOString(),
              monotonicOffsetMs: Number(row.monotonic_offset_ms),
              source: row.source as "pi" | "runtime",
              type: String(row.event_type),
              event: { $cubeInternalType: "truncated", originalSize: Number(row.size) },
              agentThreadId: String(row.agent_thread_id),
              agentTurnId: String(row.agent_turn_id),
              storedAt: new Date(row.occurred_at as Date).toISOString(),
              truncated: true,
            });
          }
          const body =
            row.ciphertext == null
              ? await this.blobs.getBytes(
                  { tenantId: input.tenantId },
                  {
                    kind: "stable",
                    tenantId: input.tenantId,
                    purpose: "trace",
                    sha256: String(row.sha256),
                    size: Number(row.size),
                    mediaType: String(row.blob_media_type),
                    incarnationId: String(row.incarnation_id),
                    physicalObjectKey: String(row.physical_object_key),
                  },
                )
              : this.cipher.decrypt(
                  row.ciphertext,
                  contentIdentity(
                    input.tenantId,
                    input.runId,
                    input.attemptId,
                    row.agent_thread_id,
                    row.agent_turn_id,
                    Number(row.sequence),
                    row.sha256,
                  ),
                  Number(row.size),
                );
          if (
            body.byteLength !== Number(row.size) ||
            createHash("sha256").update(body).digest("hex") !== row.sha256
          )
            throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文摘要不匹配");
          let event: StoredTrajectoryEvent;
          try {
            event = parseTrajectoryEvent(JSON.parse(Buffer.from(body).toString("utf8")) as unknown);
          } catch {
            throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文格式无效");
          }
          return Object.freeze({
            ...event,
            agentThreadId: String(row.agent_thread_id),
            agentTurnId: String(row.agent_turn_id),
            storedAt: new Date(row.occurred_at as Date).toISOString(),
          });
        }),
      );
      records.push(...loaded);
    }
    const last = selected.at(-1);
    return Object.freeze({
      records: Object.freeze(records),
      bytes: selected.reduce(
        (total, row) =>
          total + (Number(row.size) > RUN_TRAJECTORY_PAGE_BYTE_BUDGET ? 0 : Number(row.size)),
        0,
      ),
      hasMore,
      ...(hasMore && last !== undefined
        ? {
            nextCursor: Buffer.from(
              JSON.stringify({
                occurredAt: new Date(last.occurred_at as Date).toISOString(),
                agentThreadId: String(last.agent_thread_id),
                agentTurnId: String(last.agent_turn_id),
                sequence: Number(last.sequence),
              }),
            ).toString("base64url"),
          }
        : {}),
    });
  }

  async cleanupExpired(tenantId: string, limit = 100): Promise<number> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError("运行轨迹清理批次大小无效");
    }
    const expired = await withTenantTransaction(this.pool, { tenantId }, async (client) => {
      const result = await client.query<ExpiredTrajectoryRow>(
        `SELECT entry.tenant_id,entry.attempt_id,entry.agent_thread_id,entry.agent_turn_id,entry.sequence::text,
                entry.blob_reference_id,
                entry.persistence_status,entry.blob_operation_id,entry.sha256,entry.size::text,
                reference.media_type AS blob_media_type,reference.incarnation_id::text,
                reference.physical_object_key
           FROM run_trajectory_entries entry
           LEFT JOIN blob_references reference
             ON reference.tenant_id=entry.tenant_id
            AND reference.reference_id=entry.blob_reference_id
          WHERE entry.tenant_id=$1 AND GREATEST(entry.expires_at,entry.updated_at)<=statement_timestamp()
          ORDER BY GREATEST(entry.expires_at,entry.updated_at),entry.attempt_id,entry.agent_thread_id,entry.agent_turn_id,entry.sequence
          LIMIT $2 FOR UPDATE OF entry SKIP LOCKED`,
        [tenantId, limit],
      );
      return result.rows;
    });
    let removed = 0;
    for (const row of expired) {
      const entryKey = [
        tenantId,
        row.attempt_id,
        row.agent_thread_id,
        row.agent_turn_id,
        row.sequence,
      ];
      let count = 0;
      try {
        count = await this.cleanupExpiredRow(tenantId, row, entryKey);
        removed += count;
      } finally {
        if (count === 0) {
          // 永久在途或暂时失败的提交仍保留锚点，但不能一直占据下一批的队首。
          await withTenantTransaction(this.pool, { tenantId }, async (client) => {
            await client.query(
              `UPDATE run_trajectory_entries SET updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND attempt_id=$2 AND agent_thread_id=$3 AND agent_turn_id=$4 AND sequence=$5`,
              entryKey,
            );
          });
        }
      }
    }
    return removed;
  }

  private async cleanupExpiredRow(
    tenantId: string,
    row: ExpiredTrajectoryRow,
    entryKey: string[],
  ): Promise<number> {
    type Reference = Pick<
      typeof row,
      "blob_reference_id" | "blob_media_type" | "incarnation_id" | "physical_object_key"
    >;
    let reference: Reference = row;
    if (row.persistence_status !== "stored") {
      if (this.options.retentionRecovery === undefined) return 0;
      const recovered = await this.options.retentionRecovery.recoverForRetention({
        tenantId,
        operationId: row.blob_operation_id,
        sha256: row.sha256,
        size: Number(row.size),
      });
      if (recovered === "deferred" || recovered === "retry" || recovered === "conflict") return 0;
      if (recovered === "completed") {
        const bound = await withTenantTransaction(this.pool, { tenantId }, async (client) => {
          const result = await client.query<Reference>(
            `UPDATE run_trajectory_entries entry
                  SET persistence_status='stored',blob_reference_id=reference.reference_id,
                      updated_at=clock_timestamp()
                 FROM blob_references reference
                WHERE entry.tenant_id=$1 AND entry.attempt_id=$2 AND entry.agent_thread_id=$3 AND entry.agent_turn_id=$4
                  AND entry.sequence=$5 AND entry.persistence_status<>'stored'
                  AND reference.tenant_id=entry.tenant_id
                  AND reference.operation_id=entry.blob_operation_id
                  AND reference.state='stable' AND reference.purpose='trace'
              RETURNING reference.reference_id AS blob_reference_id, reference.media_type AS blob_media_type,
                        reference.incarnation_id::text, reference.physical_object_key`,
            entryKey,
          );
          return result.rows[0];
        });
        if (bound === undefined) return 0;
        reference = bound;
      }
    }
    if (reference.blob_reference_id !== null) {
      if (
        this.options.gc === undefined ||
        reference.blob_media_type === null ||
        reference.incarnation_id === null ||
        reference.physical_object_key === null
      ) {
        throw new PersistenceError("UNAVAILABLE", "运行轨迹对象清理未装配");
      }
      await withTenantTransaction(this.pool, { tenantId }, async (client) => {
        await client.query(
          `UPDATE blob_references SET state='released',updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND reference_id=$2 AND state='stable'`,
          [tenantId, reference.blob_reference_id],
        );
      });
      const outcome = await this.options.gc.collectIfUnreachable(
        { tenantId },
        {
          kind: "stable",
          tenantId,
          purpose: "trace",
          sha256: row.sha256,
          size: Number(row.size),
          mediaType: reference.blob_media_type,
          incarnationId: reference.incarnation_id,
          physicalObjectKey: reference.physical_object_key,
        },
      );
      if (outcome === "in_progress") return 0;
    }
    return await withTenantTransaction(this.pool, { tenantId }, async (client) => {
      const result = await client.query(
        `DELETE FROM run_trajectory_entries
            WHERE tenant_id=$1 AND attempt_id=$2 AND agent_thread_id=$3 AND agent_turn_id=$4 AND sequence=$5
              AND expires_at<=clock_timestamp() AND blob_reference_id IS NOT DISTINCT FROM $6`,
        [...entryKey, reference.blob_reference_id],
      );
      return result.rowCount ?? 0;
    });
  }
}
