import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT } from "@hoox/admin-control";
import type { Run } from "@hoox/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError } from "./errors.js";
import { expireClientToolCalls } from "./pg-client-tool-calls.js";
import {
  createRunConfigurationSnapshots,
  RunAgentUnavailableError,
} from "./pg-run-agent-snapshot.js";
import { SkillSnapshotUnavailableError } from "./pg-skill-runtime.js";
import { bindDirectAttachmentUploads, hasCurrentThreadInputFiles } from "./pg-thread-file-scope.js";
import {
  enqueueThreadFollowUp,
  lockThreadExecutionHead,
  reconcileScheduledThreadQueues,
  serializeThreadInputAttachments,
} from "./pg-thread-run-queue.js";
import {
  enqueueThreadTitleGeneration,
  isThreadTitleGenerationEnabled,
} from "./pg-thread-title-generation.js";
import { UserAppSettingsError } from "./pg-user-app.js";
import {
  readCloudDriveGate,
  requireTeamTenantRuntime,
  UserAppFeatureDisabledError,
} from "./pg-user-app-features.js";
import { abandonSupersededUserAppRuns } from "./pg-user-app-run-handoff.js";
import { scheduleWorkerTenant } from "./pg-worker-tenant-assignment.js";
import type { EnqueueOutboxPort, IdempotentRunEnqueueResult } from "./ports.js";
import {
  TransactionCommitUnknownError,
  withRetriedSerializableTenantTransaction,
  withTenantTransaction,
} from "./postgres.js";
import { mapRun } from "./row-mappers.js";

const maxInputBytes = 1_048_576;
const maxOutboxLeaseMilliseconds = 300_000;
const maxOutboxRetryMilliseconds = 86_400_000;
/**
 * 评测最多为同一用户的试跑让位这么久（从投递创建起算），超时后按自身就绪时间排序。
 * 批量评测正常排队可达约 9 分半钟，取更短的值会让积压的评测重新排到试跑前面；取更长则推迟防饿死保证。
 */
const evaluationYieldToTrialMilliseconds = 600_000;

export function inputDigest(value: string): string {
  if (
    value.trim().length === 0 ||
    Buffer.byteLength(value, "utf8") > maxInputBytes ||
    Buffer.byteLength(value, "utf8") < 1
  ) {
    throw new TypeError("Run 输入 UTF-8 字节数无效");
  }
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function dispatcherIdentity(value: string): string {
  const normalized = value.trim();
  if (normalized.length === 0 || Buffer.byteLength(normalized, "utf8") > 200) {
    throw new TypeError("dispatcherId 的 UTF-8 字节长度必须在 1 到 200 之间");
  }
  return normalized;
}

export interface PgRunDispatchCreationOptions {
  /** 故障测试可模拟 COMMIT 成功但客户端没有获得响应；实现会按幂等键读回。 */
  readonly afterCommit?: (operation: "create_run") => void | Promise<void>;
  readonly historyTitleGenerationEnabled?: boolean;
}

/**
 * API 的唯一生产 CreateRun capability。V2 的固定锁序是 Membership→Thread→execution
 * head→Workspace；Run、receipt、queue、可选的队首激活与幂等记录在同一事务提交。
 */
export class PgRunDispatchCreation implements EnqueueOutboxPort {
  constructor(
    private readonly pool: Pool,
    private readonly options: PgRunDispatchCreationOptions = {},
  ) {}

  async createQueuedRun(
    input: Parameters<EnqueueOutboxPort["createQueuedRun"]>[0],
  ): Promise<IdempotentRunEnqueueResult<Run>> {
    if (
      input.scope.tenantId !== input.run.tenantId ||
      input.thread.id !== input.run.threadId ||
      input.thread.tenantId !== input.scope.tenantId
    ) {
      return { outcome: "not_authorized" };
    }
    const digest = inputDigest(input.inputText);
    const attachmentScope = input.attachments?.length
      ? {
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          threadId: input.thread.id,
          attachmentsJson: serializeThreadInputAttachments(input.attachments),
        }
      : undefined;
    // 跨 Thread 争用同一直接上传时，失败方必须换快照重验首次归属。
    const transact = attachmentScope
      ? withRetriedSerializableTenantTransaction
      : withTenantTransaction;
    let committed = false;
    try {
      const result = await transact(this.pool, input.scope, async (client) => {
        await requireTeamTenantRuntime(client, input.scope.tenantId, false);
        const cloudDriveEnabled =
          attachmentScope !== undefined && (await readCloudDriveGate(client, true));
        const membership = await client.query<{ readonly status: string }>(
          `SELECT status FROM memberships
            WHERE tenant_id=$1 AND user_id=$2 FOR SHARE`,
          [input.scope.tenantId, input.scope.userId],
        );
        if (membership.rows[0]?.status !== "active") return { outcome: "not_authorized" } as const;
        // 已提交记录先读回，归档后的同键重试不应再触碰已失活的父 Thread。
        const replay = await this.readIdempotency(client, input);
        if (replay !== undefined) return replay;
        // 幂等记录没有 UPDATE 权限；用事务 advisory lock 串行化首个相同键请求，
        // 避免为了行锁而扩大 api_idempotency_records 的最小 ACL。
        await this.lockIdempotencyKey(client, input);
        const existing = await this.readIdempotency(client, input);
        if (existing !== undefined) return existing;

        // Worker 持有 execution head 时仍会校验 Thread 外键。允许其取得 KEY SHARE，
        // 同时继续串行化并发提交、归档和其他 Thread 更新。
        const thread = await client.query<{ readonly status: string }>(
          `SELECT status FROM threads WHERE tenant_id=$1 AND id=$2 FOR NO KEY UPDATE`,
          [input.scope.tenantId, input.run.threadId],
        );
        if (thread.rows[0]?.status !== "active") return { outcome: "parent_inactive" } as const;
        if (
          attachmentScope !== undefined &&
          !cloudDriveEnabled &&
          !(await hasCurrentThreadInputFiles(client, attachmentScope))
        ) {
          throw new UserAppFeatureDisabledError("cloudDrive");
        }

        const run = await client.query<QueryResultRow>(
          `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
           VALUES ($1,$2,$3,'queued',clock_timestamp(),clock_timestamp(),$4)
           RETURNING id AS run_id,tenant_id,thread_id,status AS run_status,
                     created_at AS run_created_at,updated_at AS run_updated_at`,
          [input.scope.tenantId, input.run.id, input.run.threadId, input.origin ?? "normal"],
        );
        const runRow = run.rows[0];
        if (runRow === undefined) throw new TypeError("创建 Run 未返回数据");
        await createRunConfigurationSnapshots(client, {
          tenantId: input.scope.tenantId,
          threadId: input.run.threadId,
          runId: input.run.id,
          ...(input.userApp ? { userApp: true as const } : {}),
          userId: input.scope.userId,
          ...(input.skillInvocation === undefined
            ? {}
            : { explicitInvocation: input.skillInvocation }),
        });
        if (input.userApp) {
          await lockThreadExecutionHead(client, input.scope.tenantId, input.run.threadId);
          await abandonSupersededUserAppRuns(
            client,
            { tenantId: input.scope.tenantId, threadId: input.run.threadId },
            { acceptedRunId: input.run.id },
          );
        }
        const receiptId = await enqueueThreadFollowUp(client, {
          tenantId: input.scope.tenantId,
          threadId: input.run.threadId,
          runId: input.run.id,
          clientRequestId: input.idempotency.key,
          requestDigest: input.idempotency.requestHash,
          inputText: input.inputText,
          inputDigest: digest,
          ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
        });
        if (attachmentScope !== undefined)
          await bindDirectAttachmentUploads(client, attachmentScope);
        if (
          await isThreadTitleGenerationEnabled(
            client,
            this.options.historyTitleGenerationEnabled ?? false,
          )
        ) {
          await enqueueThreadTitleGeneration(client, {
            tenantId: input.scope.tenantId,
            threadId: input.run.threadId,
            receiptId,
          });
        }
        await client.query(
          `INSERT INTO api_idempotency_records(tenant_id,user_id,operation,idempotency_key,request_hash,run_id)
           VALUES ($1,$2,'run.create',$3,$4,$5)`,
          [
            input.scope.tenantId,
            input.scope.userId,
            input.idempotency.key,
            input.idempotency.requestHash,
            input.run.id,
          ],
        );
        return { outcome: "created", entity: mapRun(runRow, input.thread) } as const;
      });
      committed = true;
      await this.options.afterCommit?.("create_run");
      return result;
    } catch (error) {
      if (error instanceof RunAgentUnavailableError)
        return { outcome: "agent_revision_unavailable" };
      if (error instanceof UserAppFeatureDisabledError) throw error;
      if (error instanceof SkillSnapshotUnavailableError) {
        return { outcome: "skill_not_available" };
      }
      // 已离开事务后连接断开与测试注入的响应丢失都不能重写；只按原键读回。
      if (error instanceof TransactionCommitUnknownError || committed) {
        const replay = await this.readReplay(input);
        if (replay !== undefined) return replay;
      }
      if (error instanceof UserAppSettingsError) throw error;
      throw mapPersistenceError(error, "原子创建 Run 与投递 Outbox");
    }
  }

  async replayQueuedRun(
    input: Parameters<EnqueueOutboxPort["replayQueuedRun"]>[0],
  ): Promise<IdempotentRunEnqueueResult<Run> | { readonly outcome: "not_found" }> {
    try {
      return await withTenantTransaction(this.pool, input.scope, async (client) => {
        await requireTeamTenantRuntime(client, input.scope.tenantId, false);
        const membership = await client.query<{ readonly status: string }>(
          `SELECT status FROM memberships
            WHERE tenant_id=$1 AND user_id=$2 FOR SHARE`,
          [input.scope.tenantId, input.scope.userId],
        );
        if (membership.rows[0]?.status !== "active") return { outcome: "not_authorized" } as const;
        const replay = await this.readIdempotency(client, input);
        return replay ?? { outcome: "not_found" };
      });
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "读取 Run 创建幂等记录");
    }
  }

  private async lockIdempotencyKey(
    client: PoolClient,
    input: Parameters<EnqueueOutboxPort["createQueuedRun"]>[0],
  ): Promise<void> {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
      `${input.scope.tenantId}\u001f${input.thread.id}\u001ffollow_up\u001f${input.idempotency.key}`,
    ]);
  }

  private async readIdempotency(
    client: PoolClient,
    input: Pick<
      Parameters<EnqueueOutboxPort["createQueuedRun"]>[0],
      "scope" | "thread" | "idempotency"
    >,
  ): Promise<IdempotentRunEnqueueResult<Run> | undefined> {
    const record = await client.query<QueryResultRow>(
      `SELECT request_hash,run_id FROM api_idempotency_records
        WHERE tenant_id=$1 AND user_id=$2 AND operation='run.create' AND idempotency_key=$3`,
      [input.scope.tenantId, input.scope.userId, input.idempotency.key],
    );
    const row = record.rows[0];
    if (row === undefined) {
      const receipt = await client.query<{
        readonly request_digest: string;
        readonly queued_run_id: string;
      }>(
        `SELECT request_digest,queued_run_id FROM thread_input_receipts
          WHERE tenant_id=$1 AND thread_id=$2 AND client_request_id=$3 AND NOT legacy_request_digest`,
        [input.scope.tenantId, input.thread.id, input.idempotency.key],
      );
      const receiptRow = receipt.rows[0];
      if (receiptRow === undefined) return undefined;
      if (receiptRow.request_digest !== input.idempotency.requestHash) {
        return { outcome: "key_conflict" };
      }
      const run = await client.query<QueryResultRow>(
        `SELECT id AS run_id,tenant_id,thread_id,status AS run_status,
                created_at AS run_created_at,updated_at AS run_updated_at
           FROM runs WHERE tenant_id=$1 AND id=$2`,
        [input.scope.tenantId, receiptRow.queued_run_id],
      );
      const runRow = run.rows[0];
      if (runRow === undefined) throw new TypeError("输入 receipt 缺少 Run");
      return { outcome: "replayed", entity: mapRun(runRow, input.thread) };
    }
    if (row.request_hash !== input.idempotency.requestHash) return { outcome: "key_conflict" };
    const run = await client.query<QueryResultRow>(
      `SELECT id AS run_id,tenant_id,thread_id,status AS run_status,
              created_at AS run_created_at,updated_at AS run_updated_at
         FROM runs WHERE tenant_id=$1 AND id=$2`,
      [input.scope.tenantId, row.run_id],
    );
    const runRow = run.rows[0];
    if (runRow === undefined) throw new TypeError("幂等记录缺少 Run");
    return { outcome: "replayed", entity: mapRun(runRow, input.thread) };
  }

  private async readReplay(
    input: Parameters<EnqueueOutboxPort["createQueuedRun"]>[0],
  ): Promise<IdempotentRunEnqueueResult<Run> | undefined> {
    return withTenantTransaction(this.pool, input.scope, (client) =>
      this.readIdempotency(client, input),
    );
  }
}

export interface PgClaimedRunDispatch {
  readonly outboxId: string;
  readonly generation: number;
  readonly claimToken: string;
  readonly scope: {
    readonly tenantId: string;
    readonly runId: string;
    readonly threadId: string;
    readonly workspaceId: string;
    readonly rootRunId: string;
    readonly baseRevisionId?: string;
  };
}

/** PostgreSQL Outbox 领取适配器；每次 claim/ack 都是独立短事务，绝不执行 Worker。 */
export class PgRunDispatchOutbox {
  constructor(private readonly pool: Pool) {}

  async claim(input: {
    readonly tenantId: string;
    readonly dispatcherId: string;
    readonly limit: number;
    readonly leaseMilliseconds: number;
    readonly userMaxConcurrentRunsPerTenant?: number;
  }): Promise<readonly PgClaimedRunDispatch[]> {
    const userMaxConcurrentRunsPerTenant =
      input.userMaxConcurrentRunsPerTenant ?? DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT;
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new TypeError("Outbox claim limit 无效");
    }
    if (
      !Number.isSafeInteger(userMaxConcurrentRunsPerTenant) ||
      userMaxConcurrentRunsPerTenant < 1 ||
      userMaxConcurrentRunsPerTenant > 100
    ) {
      throw new TypeError("单用户在 Tenant 内并行 Run 上限无效");
    }
    if (
      !Number.isSafeInteger(input.leaseMilliseconds) ||
      input.leaseMilliseconds < 1_000 ||
      input.leaseMilliseconds > maxOutboxLeaseMilliseconds
    ) {
      throw new TypeError("Outbox lease 无效");
    }
    const dispatcherId = dispatcherIdentity(input.dispatcherId);
    const candidateLimit = Math.min(500, Math.max(100, input.limit * 10));
    return withTenantTransaction(this.pool, { tenantId: input.tenantId }, async (client) => {
      // 同一 Tenant 的占槽事务必须串行复核 Thread 与 User 计数；只锁短事务，
      // 不包住模型执行，因此不会形成 Tenant 运行并发上限。
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `${input.tenantId}\u001frun-dispatch-scheduling`,
      ]);
      await expireClientToolCalls(client, input.tenantId, input.limit);
      await reconcileScheduledThreadQueues(client, input.tenantId, input.limit);
      const rows = await client.query<QueryResultRow>(
        `WITH active_user_runs AS (
           SELECT DISTINCT active.user_id,active.run_id
             FROM (
               SELECT COALESCE(snapshot.user_id,thread.created_by_user_id) AS user_id,
                      claimed.run_id
                 FROM run_dispatch_outbox claimed
                 JOIN threads thread
                   ON thread.tenant_id=claimed.tenant_id AND thread.id=claimed.thread_id
                 LEFT JOIN run_skill_snapshots snapshot
                   ON snapshot.tenant_id=claimed.tenant_id AND snapshot.run_id=claimed.run_id
                WHERE claimed.tenant_id=$1 AND claimed.state='claimed'
                  AND claimed.lease_expires_at>=clock_timestamp()
               UNION
               SELECT COALESCE(snapshot.user_id,thread.created_by_user_id) AS user_id,
                      attempt.run_id
                 FROM execution_attempts attempt
                 JOIN run_claims claim
                   ON claim.tenant_id=attempt.tenant_id AND claim.attempt_id=attempt.attempt_id
                 JOIN threads thread
                   ON thread.tenant_id=attempt.tenant_id AND thread.id=attempt.thread_id
                 LEFT JOIN run_skill_snapshots snapshot
                   ON snapshot.tenant_id=attempt.tenant_id AND snapshot.run_id=attempt.run_id
                WHERE attempt.tenant_id=$1
                  AND attempt.status IN ('claimed','running','finalizing')
                  AND claim.released_at IS NULL AND claim.expires_at>=clock_timestamp()
             ) active
         ), active_user_counts AS (
           SELECT user_id,count(*)::bigint AS active_run_count
             FROM active_user_runs GROUP BY user_id
         ), waiting_trials AS MATERIALIZED (
           -- 只用于排序，不过滤候选：试跑即使暂时领不到，也不会让空闲名额闲置。
           SELECT trial_thread.created_by_user_id AS user_id,
                  max(trial.next_attempt_at) AS latest_ready_at
             FROM run_dispatch_outbox trial
             JOIN threads trial_thread
               ON trial_thread.tenant_id=trial.tenant_id AND trial_thread.id=trial.thread_id
              AND trial_thread.is_playground
            WHERE trial.tenant_id=$1 AND trial.state='ready'
              AND trial.next_attempt_at<=clock_timestamp()
            GROUP BY trial_thread.created_by_user_id
         )
         SELECT outbox.outbox_id,outbox.run_id,outbox.thread_id,outbox.workspace_id,
                outbox.root_run_id,input.base_revision_id,outbox.generation,
                COALESCE(snapshot.user_id,thread.created_by_user_id) AS user_id,
                COALESCE(active.active_run_count,0)::text AS active_run_count
           FROM run_dispatch_outbox AS outbox
           JOIN run_execution_inputs AS input
             ON input.tenant_id=outbox.tenant_id AND input.run_id=outbox.run_id
           JOIN threads thread
             ON thread.tenant_id=outbox.tenant_id AND thread.id=outbox.thread_id
           JOIN tenants tenant ON tenant.id=outbox.tenant_id
           CROSS JOIN public_user_app_features feature
           LEFT JOIN run_skill_snapshots snapshot
             ON snapshot.tenant_id=outbox.tenant_id AND snapshot.run_id=outbox.run_id
           LEFT JOIN active_user_counts active
             ON active.user_id=COALESCE(snapshot.user_id,thread.created_by_user_id)
           JOIN thread_follow_up_queue queue
             ON queue.tenant_id=outbox.tenant_id AND queue.thread_id=outbox.thread_id
            AND queue.run_id=outbox.run_id
           JOIN thread_execution_heads head
             ON head.tenant_id=outbox.tenant_id AND head.thread_id=outbox.thread_id
          WHERE outbox.tenant_id=$1
            AND (tenant.kind <> 'team' OR feature.teams)
            AND (feature.scheduled_tasks
              OR NOT EXISTS (SELECT 1 FROM scheduled_task_occurrences occurrence
                 WHERE occurrence.tenant_id=outbox.tenant_id AND occurrence.run_id=outbox.run_id))
            AND NOT EXISTS (
              SELECT 1 FROM client_tool_calls call JOIN runs waiting
                ON waiting.tenant_id=call.tenant_id AND waiting.id=call.run_id AND waiting.status='waiting'
               WHERE call.tenant_id=outbox.tenant_id AND call.run_id=outbox.run_id AND call.outcome IS NULL
            )
            AND COALESCE(active.active_run_count,0)<$2
            AND queue.state='active' AND head.active_run_id=outbox.run_id
            AND NOT EXISTS (
              SELECT 1
                FROM run_dispatch_outbox active_dispatch
               WHERE active_dispatch.tenant_id=outbox.tenant_id
                 AND active_dispatch.thread_id=outbox.thread_id
                 AND active_dispatch.state='claimed'
                 AND active_dispatch.lease_expires_at>=clock_timestamp()
              UNION ALL
              SELECT 1
                FROM execution_attempts active_attempt
                JOIN run_claims active_claim
                  ON active_claim.tenant_id=active_attempt.tenant_id
                 AND active_claim.attempt_id=active_attempt.attempt_id
               WHERE active_attempt.tenant_id=outbox.tenant_id
                 AND active_attempt.thread_id=outbox.thread_id
                 AND active_attempt.status IN ('claimed','running','finalizing')
                 AND active_claim.released_at IS NULL
                 AND active_claim.expires_at>=clock_timestamp()
            )
            AND (
              (outbox.state='ready' AND outbox.next_attempt_at <= clock_timestamp())
              OR (outbox.state='claimed' AND outbox.lease_expires_at < clock_timestamp())
            )
          -- 过期租约或前 3 次中断重试优先恢复；超 3 次仍失败的任务回到普通排序，避免毒丸任务饿死新请求。
          ORDER BY CASE WHEN (outbox.state='claimed' AND outbox.lease_expires_at < clock_timestamp())
                             OR (outbox.dispatch_attempts > 0 AND outbox.dispatch_attempts <= 3)
                        THEN 0 ELSE 1 END,
                   COALESCE(active.active_run_count,0),
                   -- 让位的评测排到同一用户所有等待中试跑之后；其他来源和用户仍按原就绪时间排序。
                   -- 用排序子查询而非 JOIN：多一个连接项会让规划器改变整条领取查询的连接顺序。
                   GREATEST(outbox.next_attempt_at,
                     (SELECT trial.latest_ready_at + interval '1 microsecond' FROM waiting_trials trial
                       WHERE thread.is_evaluation
                         AND trial.user_id=COALESCE(snapshot.user_id,thread.created_by_user_id)
                         AND outbox.created_at>clock_timestamp()-($4::bigint * interval '1 millisecond'))),
                   outbox.created_at
          LIMIT $3 FOR UPDATE OF outbox SKIP LOCKED`,
        [
          input.tenantId,
          userMaxConcurrentRunsPerTenant,
          candidateLimit,
          evaluationYieldToTrialMilliseconds,
        ],
      );
      const claims: PgClaimedRunDispatch[] = [];
      for (const row of rows.rows) {
        if (claims.length >= input.limit) break;
        const requestedByUserId = String(row.user_id);
        const token = randomUUID();
        // 每条 UPDATE 都重新计数，纳入本批前面已领取的行以及已提交的 Attempt。
        const updated = await client.query<QueryResultRow>(
          `WITH active_runs AS (
             SELECT claimed.run_id,claimed.thread_id,
                    CASE WHEN thread.id IS NOT NULL
                         THEN COALESCE(snapshot.user_id,thread.created_by_user_id) END AS user_id
               FROM run_dispatch_outbox claimed
               LEFT JOIN threads thread
                 ON thread.tenant_id=claimed.tenant_id AND thread.id=claimed.thread_id
               LEFT JOIN run_skill_snapshots snapshot
                 ON snapshot.tenant_id=claimed.tenant_id AND snapshot.run_id=claimed.run_id
              WHERE claimed.tenant_id=$1 AND claimed.state='claimed'
                AND claimed.lease_expires_at>=clock_timestamp()
             UNION ALL
             SELECT attempt.run_id,attempt.thread_id,
                    CASE WHEN thread.id IS NOT NULL
                         THEN COALESCE(snapshot.user_id,thread.created_by_user_id) END AS user_id
               FROM execution_attempts attempt
               JOIN run_claims claim
                 ON claim.tenant_id=attempt.tenant_id AND claim.attempt_id=attempt.attempt_id
               LEFT JOIN threads thread
                 ON thread.tenant_id=attempt.tenant_id AND thread.id=attempt.thread_id
               LEFT JOIN run_skill_snapshots snapshot
                 ON snapshot.tenant_id=attempt.tenant_id AND snapshot.run_id=attempt.run_id
              WHERE attempt.tenant_id=$1 AND attempt.status IN ('claimed','running','finalizing')
                AND claim.released_at IS NULL AND claim.expires_at>=clock_timestamp()
           ), slots AS (
             SELECT count(*) FILTER (WHERE thread_id=$6) AS thread_count,
                    count(DISTINCT run_id) FILTER (WHERE user_id=$7) AS user_count
               FROM active_runs
           )
           UPDATE run_dispatch_outbox
              SET state='claimed',generation=generation+1,claim_token=$3,claimed_by=$4,
                  lease_expires_at=clock_timestamp()+($5::bigint * interval '1 millisecond'),
                  dispatch_attempts=dispatch_attempts+1,last_error_code=NULL,updated_at=clock_timestamp()
             FROM slots
            WHERE tenant_id=$1 AND outbox_id=$2 AND slots.thread_count=0 AND slots.user_count<$8
            RETURNING generation`,
          [
            input.tenantId,
            row.outbox_id,
            token,
            dispatcherId,
            input.leaseMilliseconds,
            row.thread_id,
            requestedByUserId,
            userMaxConcurrentRunsPerTenant,
          ],
        );
        if (updated.rowCount === 0) continue;
        const generation = Number(updated.rows[0]?.generation);
        if (!Number.isSafeInteger(generation)) throw new TypeError("Outbox claim generation 无效");
        claims.push(
          Object.freeze({
            outboxId: String(row.outbox_id),
            generation,
            claimToken: token,
            scope: Object.freeze({
              tenantId: input.tenantId,
              runId: String(row.run_id),
              threadId: String(row.thread_id),
              workspaceId: String(row.workspace_id),
              rootRunId: String(row.root_run_id),
              ...(row.base_revision_id === null
                ? {}
                : { baseRevisionId: String(row.base_revision_id) }),
            }),
          }),
        );
      }
      return Object.freeze(claims);
    });
  }

  async acknowledge(input: {
    readonly claim: PgClaimedRunDispatch;
    readonly outcome: "dispatched" | "terminal" | "waiting" | "defer";
    readonly retryAfterMilliseconds?: number;
  }): Promise<void> {
    const retryAfterMilliseconds = input.retryAfterMilliseconds;
    if (input.outcome === "defer") {
      if (
        retryAfterMilliseconds === undefined ||
        !Number.isSafeInteger(retryAfterMilliseconds) ||
        retryAfterMilliseconds < 1_000 ||
        retryAfterMilliseconds > maxOutboxRetryMilliseconds
      ) {
        throw new TypeError("Outbox defer 延迟无效");
      }
    }
    await withTenantTransaction(
      this.pool,
      { tenantId: input.claim.scope.tenantId },
      async (client) => {
        const locked = await client.query<{ readonly status: string }>(
          `SELECT runs.status FROM run_dispatch_outbox
          JOIN runs ON runs.tenant_id=run_dispatch_outbox.tenant_id
                   AND runs.id=run_dispatch_outbox.run_id
         WHERE run_dispatch_outbox.tenant_id=$1 AND run_dispatch_outbox.outbox_id=$2
           AND run_dispatch_outbox.state='claimed'
           AND run_dispatch_outbox.generation=$3 AND run_dispatch_outbox.claim_token=$4
           AND run_dispatch_outbox.lease_expires_at >= clock_timestamp()
         FOR UPDATE OF run_dispatch_outbox,runs`,
          [
            input.claim.scope.tenantId,
            input.claim.outboxId,
            input.claim.generation,
            input.claim.claimToken,
          ],
        );
        // 迟到 ack（租约已被新 generation 重领）与已删除视为安全 no-op。
        if (locked.rows[0] === undefined) return;
        const cancelled = locked.rows[0].status === "cancelled";
        const terminal = ["succeeded", "failed", "cancelled"].includes(locked.rows[0].status);
        if (
          (input.outcome === "waiting" && locked.rows[0].status !== "waiting") ||
          (input.outcome === "terminal" && !terminal) ||
          (input.outcome === "dispatched" && !["queued", "running"].includes(locked.rows[0].status))
        ) {
          throw new TypeError("Outbox ack 与 Run 状态不一致");
        }
        if (input.outcome === "defer" && !terminal) {
          await client.query(
            `UPDATE run_dispatch_outbox
              SET state='ready',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
                  next_attempt_at=clock_timestamp()+($3::bigint * interval '1 millisecond'),
                  last_error_code='retryable',updated_at=clock_timestamp()
            WHERE tenant_id=$1 AND outbox_id=$2`,
            // defer 分支已经完成严格验证；默认值仅帮助 TypeScript 穿过异步回调边界。
            [input.claim.scope.tenantId, input.claim.outboxId, retryAfterMilliseconds ?? 0],
          );
          await scheduleWorkerTenant(
            client,
            input.claim.scope.tenantId,
            retryAfterMilliseconds ?? 0,
          );
          return;
        }
        // success/terminal/waiting 或已取消的 defer 都终结本条投递；Worker 内部幂等地防止第二 Attempt。
        await client.query(
          `UPDATE run_dispatch_outbox
            SET state=$3,claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
                last_error_code=$4,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND outbox_id=$2`,
          [
            input.claim.scope.tenantId,
            input.claim.outboxId,
            cancelled ? "cancelled" : "dispatched",
            terminal ? "terminal" : input.outcome === "waiting" ? "waiting" : null,
          ],
        );
      },
    );
  }
}
