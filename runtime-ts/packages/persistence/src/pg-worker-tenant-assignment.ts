import type { Notification, Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError } from "./errors.js";
import { reconcileInterruptedRunHeads } from "./pg-interrupted-run.js";
import { RUN_CANCEL_WAKE_CHANNEL } from "./pg-run-event-wake.js";
import { withTenantTransaction } from "./postgres.js";

const maximumLeaseMilliseconds = 300_000;
export const WORKER_DISPATCH_POLL_INTERVAL_BOUNDS = Object.freeze({
  minimum: 100,
  maximum: 60_000,
});
export const WORKER_DISPATCH_WAKE_CHANNEL = "hoox_worker_dispatch";

function workerIdentity(value: string): string {
  const normalized = value.trim();
  if (normalized.length === 0 || Buffer.byteLength(normalized, "utf8") > 200) {
    throw new TypeError("workerId 的 UTF-8 字节长度必须在 1 到 200 之间");
  }
  return normalized;
}

function leaseDuration(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1_000 || value > maximumLeaseMilliseconds) {
    throw new TypeError("Worker Tenant assignment lease 无效");
  }
  return value;
}

/**
 * 必须在已经设置 app.tenant_id 的业务事务内调用。唤醒与 durable dispatch 同事务提交，
 * 避免任务已经可见但全局控制面没有候选的丢唤醒窗口。
 */
export async function scheduleWorkerTenantAt(
  client: PoolClient,
  tenantId: string,
  nextAttemptAt: Date,
): Promise<void> {
  if (!Number.isFinite(nextAttemptAt.getTime())) throw new TypeError("Worker Tenant 调度时间无效");
  await client.query(
    `INSERT INTO worker_tenant_assignments(tenant_id,state,next_attempt_at)
     VALUES ($1,'ready',GREATEST($2::timestamptz,clock_timestamp()))
     ON CONFLICT (tenant_id) DO UPDATE
       SET state=CASE
             WHEN worker_tenant_assignments.state='claimed' THEN 'claimed'
             ELSE 'ready'
           END,
           next_attempt_at=LEAST(
             worker_tenant_assignments.next_attempt_at,
             EXCLUDED.next_attempt_at
           ),
           updated_at=clock_timestamp()`,
    [tenantId, nextAttemptAt],
  );
  // pg_notify 与业务事务同提交：回滚时不发信号；丢通知或监听断线仍由定时轮询兜底。
  await client.query("SELECT pg_notify($1, '')", [WORKER_DISPATCH_WAKE_CHANNEL]);
}

export async function scheduleWorkerTenant(
  client: PoolClient,
  tenantId: string,
  delayMilliseconds = 0,
): Promise<void> {
  if (
    !Number.isSafeInteger(delayMilliseconds) ||
    delayMilliseconds < 0 ||
    delayMilliseconds > 86_400_000
  ) {
    throw new TypeError("Worker Tenant 调度延迟无效");
  }
  await scheduleWorkerTenantAt(client, tenantId, new Date(Date.now() + delayMilliseconds));
}

export async function wakeWorkerTenant(client: PoolClient, tenantId: string): Promise<void> {
  await scheduleWorkerTenant(client, tenantId, 0);
}

export interface PgClaimedWorkerTenantAssignment {
  readonly tenantId: string;
  readonly generation: number;
  readonly claimToken: string;
  readonly workerId: string;
  /** 本次领取来自已过期的旧租约，供调度器优先安排故障恢复。 */
  readonly recovered?: boolean;
}

/**
 * 全局表只保存 Tenant ID 和短租约栅栏。领取成功后，具体 dispatch、Run 与 Workspace
 * 仍由各 Repository 在 withTenantTransaction 中读取，控制面不能读取任何用户业务载荷。
 */
export class PgWorkerTenantAssignments {
  constructor(
    private readonly pools: Readonly<{
      /** 受 Tenant RLS 约束，只能 wake/settle 当前 Tenant。 */
      readonly runtime: Pool;
      /** 仅有 assignment 全局 SELECT 与 claim 栅栏 UPDATE 权限。 */
      readonly coordinator: Pool;
    }>,
  ) {}

  async wake(tenantId: string): Promise<void> {
    try {
      await withTenantTransaction(this.pools.runtime, { tenantId }, async (client) => {
        // 空安装尚无兼容 Tenant；真实 dispatch 仍在提交事务内动态唤醒所属 Tenant。
        const tenant = await client.query("SELECT 1 FROM tenants WHERE id=$1", [tenantId]);
        if (tenant.rowCount !== 0) await wakeWorkerTenant(client, tenantId);
      });
    } catch (error) {
      throw mapPersistenceError(error, "唤醒 Worker Tenant 调度");
    }
  }

  async reconcileInterruptedRuns(): Promise<void> {
    // 控制面只读租户标识；所有执行事实仍由 Runtime 在单租户 RLS 事务中读取。
    let cursor = "";
    for (;;) {
      const page = await this.pools.coordinator.query<{ tenant_id: string }>(
        "SELECT tenant_id FROM worker_tenant_assignments WHERE tenant_id>$1 ORDER BY tenant_id LIMIT 128",
        [cursor],
      );
      for (const { tenant_id: tenantId } of page.rows) {
        try {
          await this.reconcileInterruptedTenant(tenantId);
        } catch {
          console.warn("租户中断任务巡检失败，下一轮重试");
        }
        cursor = tenantId;
      }
      if (page.rows.length < 128) return;
    }
  }

  async reconcileInterruptedTenant(tenantId: string): Promise<void> {
    await withTenantTransaction(this.pools.runtime, { tenantId }, async (client) => {
      const locked = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired",
        [`${tenantId}\u001frun-dispatch-scheduling`],
      );
      if (locked.rows[0]?.acquired && (await reconcileInterruptedRunHeads(client, tenantId, 32)))
        await wakeWorkerTenant(client, tenantId);
    });
  }

  async claim(input: {
    readonly workerId: string;
    readonly leaseMilliseconds: number;
  }): Promise<PgClaimedWorkerTenantAssignment | undefined> {
    return (await this.claimBatch({ ...input, limit: 1 }))[0];
  }

  async claimBatch(input: {
    readonly workerId: string;
    readonly leaseMilliseconds: number;
    readonly limit: number;
  }): Promise<readonly PgClaimedWorkerTenantAssignment[]> {
    const workerId = workerIdentity(input.workerId);
    const leaseMilliseconds = leaseDuration(input.leaseMilliseconds);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new TypeError("Worker Tenant assignment limit 无效");
    }
    try {
      // RETURNING 不保证候选顺序，使用更新前的排序键显式排列返回结果。
      const claimed = await this.pools.coordinator.query<QueryResultRow>(
        `WITH selected AS (
           SELECT tenant_id,
                  state='claimed' AS was_expired,
                  CASE WHEN state='ready' THEN next_attempt_at ELSE lease_expires_at END AS eligible_at,
                  updated_at
             FROM worker_tenant_assignments
            WHERE (state='ready' AND next_attempt_at<=clock_timestamp())
               OR (state='claimed' AND lease_expires_at<clock_timestamp())
            ORDER BY was_expired DESC,eligible_at,updated_at,tenant_id
            LIMIT $3 FOR UPDATE SKIP LOCKED
         ), claimed AS (
           UPDATE worker_tenant_assignments assignment
              SET state='claimed',generation=assignment.generation+1,
                  claim_token=gen_random_uuid()::text,claimed_by=$1,
                  lease_expires_at=clock_timestamp()+($2::bigint * interval '1 millisecond'),
                  updated_at=clock_timestamp()
             FROM selected
            WHERE assignment.tenant_id=selected.tenant_id
            RETURNING assignment.tenant_id,assignment.generation,assignment.claim_token,
                      selected.was_expired,selected.eligible_at,selected.updated_at
         )
         SELECT tenant_id,generation,claim_token,was_expired
           FROM claimed
          ORDER BY was_expired DESC,eligible_at,updated_at,tenant_id`,
        [workerId, leaseMilliseconds, input.limit],
      );
      return Object.freeze(
        claimed.rows.map((row) => {
          const generation = Number(row.generation);
          if (!Number.isSafeInteger(generation)) {
            throw new TypeError("Worker Tenant assignment generation 无效");
          }
          return Object.freeze({
            tenantId: String(row.tenant_id),
            generation,
            claimToken: String(row.claim_token),
            workerId,
            ...(row.was_expired === true ? { recovered: true } : {}),
          });
        }),
      );
    } catch (error) {
      throw mapPersistenceError(error, "动态领取 Worker Tenant");
    }
  }

  async settle(assignment: PgClaimedWorkerTenantAssignment): Promise<boolean> {
    try {
      return await withTenantTransaction(
        this.pools.runtime,
        { tenantId: assignment.tenantId },
        async (client) => {
          const locked = await client.query(
            `SELECT 1 FROM worker_tenant_assignments
              WHERE tenant_id=$1 AND state='claimed' AND generation=$2
                AND claim_token=$3 AND claimed_by=$4
                AND lease_expires_at>=clock_timestamp()
              FOR UPDATE`,
            [
              assignment.tenantId,
              assignment.generation,
              assignment.claimToken,
              assignment.workerId,
            ],
          );
          // 租约过期后可能已被新 Worker 接管；迟到 settle 不能覆盖新 generation。
          if (locked.rowCount !== 1) return false;
          const pending = await client.query<{ readonly next_attempt_at: Date | string | null }>(
            `SELECT CASE WHEN (SELECT tenant.kind='team' AND NOT feature.teams
                                   FROM tenants tenant CROSS JOIN public_user_app_features feature
                                  WHERE tenant.id=$1)
                     AND count(candidate.next_attempt_at)>0
                     THEN greatest(min(candidate.next_attempt_at),statement_timestamp()+interval '1 minute')
                     ELSE min(candidate.next_attempt_at) END AS next_attempt_at
               FROM (
                 SELECT CASE
                          WHEN outbox.state='ready' THEN greatest(
                            outbox.next_attempt_at,statement_timestamp()
                          )
                          ELSE greatest(
                            outbox.lease_expires_at + interval '1 millisecond',
                            statement_timestamp()
                          )
                        END
                          + CASE WHEN NOT feature.scheduled_tasks AND EXISTS (
                              SELECT 1 FROM scheduled_task_occurrences occurrence
                               WHERE occurrence.tenant_id=outbox.tenant_id AND occurrence.run_id=outbox.run_id
                            ) THEN interval '1 minute' ELSE interval '0' END AS next_attempt_at
                   FROM run_dispatch_outbox outbox CROSS JOIN public_user_app_features feature
                   LEFT JOIN thread_follow_up_queue queue
                     ON queue.tenant_id=outbox.tenant_id AND queue.thread_id=outbox.thread_id
                    AND queue.run_id=outbox.run_id
                   LEFT JOIN thread_execution_heads head
                     ON head.tenant_id=outbox.tenant_id AND head.thread_id=outbox.thread_id
                  WHERE outbox.tenant_id=$1
                    AND (queue.run_id IS NULL OR (
                      queue.state='active' AND head.active_run_id=outbox.run_id
                    ))
                    AND outbox.state IN ('ready','claimed')
                 UNION ALL
                 SELECT statement_timestamp() + CASE WHEN feature.scheduled_tasks
                          THEN interval '0' ELSE interval '1 minute' END AS next_attempt_at
                   FROM thread_execution_heads head CROSS JOIN public_user_app_features feature
                  WHERE head.tenant_id=$1 AND head.active_run_id IS NULL AND EXISTS (
                    SELECT 1 FROM thread_follow_up_queue queue
                    JOIN runs run ON run.tenant_id=queue.tenant_id AND run.id=queue.run_id AND run.status='queued'
                    WHERE queue.tenant_id=head.tenant_id AND queue.thread_id=head.thread_id AND queue.state='queued'
                  )
                 UNION ALL
                 SELECT CASE
                          WHEN memory.state IN ('pending','submitted') THEN greatest(
                            memory.next_attempt_at,statement_timestamp()
                          )
                          ELSE greatest(
                            memory.claim_expires_at + interval '1 millisecond',
                            statement_timestamp()
                          )
                        END AS next_attempt_at
                   FROM memory_ingestion_outbox memory
                   JOIN runs memory_run
                     ON memory_run.tenant_id=memory.tenant_id AND memory_run.id=memory.run_id
                  WHERE memory.tenant_id=$1 AND memory_run.origin<>'playground'
                    AND memory.state IN ('pending','claimed','submitted')
                 UNION ALL
                 SELECT CASE WHEN title.state='pending'
                        THEN greatest(title.next_attempt_at,statement_timestamp())
                        ELSE greatest(title.claim_expires_at+interval '1 millisecond',statement_timestamp()) END
                   FROM thread_title_generation_outbox title
                   JOIN tenants title_tenant ON title_tenant.id=title.tenant_id AND title_tenant.kind='personal'
                  WHERE title.tenant_id=$1 AND title.state IN ('pending','claimed')
                 UNION ALL
                 SELECT greatest(task.next_run_at,statement_timestamp())
                          + CASE WHEN feature.scheduled_tasks THEN interval '0' ELSE interval '1 minute' END
                          AS next_attempt_at
                   FROM scheduled_tasks task CROSS JOIN public_user_app_features feature
                  WHERE task.tenant_id=$1 AND task.status='active' AND task.next_run_at IS NOT NULL
                 UNION ALL
                 SELECT CASE
                          WHEN NOT feature.scheduled_tasks THEN statement_timestamp()+interval '1 minute'
                          WHEN occurrence.state='failed' THEN greatest(
                            occurrence.next_attempt_at,statement_timestamp()
                          )
                          ELSE greatest(
                            occurrence.updated_at+interval '5 minutes',statement_timestamp()
                          )
                        END AS next_attempt_at
                   FROM scheduled_task_occurrences occurrence
                   JOIN scheduled_tasks task ON task.tenant_id=occurrence.tenant_id AND task.id=occurrence.task_id
                   CROSS JOIN public_user_app_features feature
                  WHERE occurrence.tenant_id=$1 AND occurrence.state IN ('dispatching','failed')
                    AND task.status IN ('active','completed') AND task.current_revision=occurrence.task_revision
               ) candidate`,
            [assignment.tenantId],
          );
          const nextAttemptAt = pending.rows[0]?.next_attempt_at ?? null;
          const settled = await client.query(
            `UPDATE worker_tenant_assignments
                SET state=$5,claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
                    next_attempt_at=COALESCE($6::timestamptz,clock_timestamp()),
                    updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND state='claimed' AND generation=$2
                AND claim_token=$3 AND claimed_by=$4`,
            [
              assignment.tenantId,
              assignment.generation,
              assignment.claimToken,
              assignment.workerId,
              nextAttemptAt === null ? "idle" : "ready",
              nextAttemptAt,
            ],
          );
          return settled.rowCount === 1;
        },
      );
    } catch (error) {
      throw mapPersistenceError(error, "收敛 Worker Tenant 调度租约");
    }
  }

  async retry(assignment: PgClaimedWorkerTenantAssignment): Promise<void> {
    await withTenantTransaction(this.pools.runtime, { tenantId: assignment.tenantId }, (client) =>
      client.query(
        `UPDATE worker_tenant_assignments
            SET state='ready',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
                next_attempt_at=statement_timestamp()+interval '250 milliseconds',
                updated_at=statement_timestamp()
          WHERE tenant_id=$1 AND state='claimed' AND generation=$2
            AND claim_token=$3 AND claimed_by=$4 AND lease_expires_at>=clock_timestamp()`,
        [assignment.tenantId, assignment.generation, assignment.claimToken, assignment.workerId],
      ),
    );
  }
}

interface ActiveWakeListener {
  readonly client: PoolClient;
  readonly onNotification: (notification: Notification) => void;
  readonly onError: () => void;
}

export interface WorkerWakeListenerOptions {
  /** 收到取消唤醒通知时触发（payload 为不可逆路由键）；调用方必须向 PG 复核真实取消状态。 */
  readonly onCancelWake?: (wakeKey: string) => void;
  /** 监听建连或断线重连完成后回调，便于补查断线期间可能遗漏的通知。 */
  readonly onReconnect?: () => void;
}

/**
 * 使用独占 PostgreSQL 连接监听唤醒信号（dispatch 唤醒与可选的取消唤醒共用同一连接）。
 * 通知只提示“可能有变化”，具体 Tenant、Run、取消状态与 Workspace 仍必须通过既有租约与
 * RLS 事务读取；监听失败时定时轮询继续保证正确性。
 */
export class PgWorkerDispatchWakeListener {
  private closed = true;
  private connecting = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private active: ActiveWakeListener | undefined;
  private wake: (() => void) | undefined;
  private onCancelWake: ((wakeKey: string) => void) | undefined;
  private onReconnect: (() => void) | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly retryIntervalMs = 1_000,
  ) {
    if (
      !Number.isSafeInteger(retryIntervalMs) ||
      retryIntervalMs < WORKER_DISPATCH_POLL_INTERVAL_BOUNDS.minimum ||
      retryIntervalMs > WORKER_DISPATCH_POLL_INTERVAL_BOUNDS.maximum
    ) {
      throw new TypeError("Worker dispatch 监听重连间隔无效");
    }
  }

  start(wake: () => void, options: WorkerWakeListenerOptions = {}): void {
    if (!this.closed || this.connecting || this.active !== undefined) {
      throw new Error("Worker dispatch 监听器状态无效");
    }
    this.closed = false;
    this.wake = wake;
    this.onCancelWake = options.onCancelWake;
    this.onReconnect = options.onReconnect;
    void this.connect();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.wake = undefined;
    const cancelListening = this.onCancelWake !== undefined;
    this.onCancelWake = undefined;
    this.onReconnect = undefined;
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const active = this.active;
    this.active = undefined;
    if (active === undefined) return;
    active.client.off("notification", active.onNotification);
    active.client.off("error", active.onError);
    await active.client.query(`UNLISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`).catch(() => undefined);
    if (cancelListening) {
      await active.client.query(`UNLISTEN ${RUN_CANCEL_WAKE_CHANNEL}`).catch(() => undefined);
    }
    active.client.release();
  }

  private async connect(): Promise<void> {
    if (this.closed || this.connecting || this.active !== undefined) return;
    this.connecting = true;
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      if (this.closed) {
        client.release();
        return;
      }
      const activeClient = client;
      const onNotification = (notification: Notification) => {
        if (notification.channel === WORKER_DISPATCH_WAKE_CHANNEL) {
          this.wake?.();
        } else if (
          notification.channel === RUN_CANCEL_WAKE_CHANNEL &&
          notification.payload !== undefined &&
          notification.payload !== ""
        ) {
          this.onCancelWake?.(notification.payload);
        }
      };
      const onError = () => {
        this.dropAndReconnect(activeClient);
      };
      activeClient.on("notification", onNotification);
      activeClient.on("error", onError);
      await activeClient.query(`LISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`);
      if (this.onCancelWake !== undefined) {
        await activeClient.query(`LISTEN ${RUN_CANCEL_WAKE_CHANNEL}`);
      }
      if (this.closed) {
        activeClient.off("notification", onNotification);
        activeClient.off("error", onError);
        await activeClient.query(`UNLISTEN ${WORKER_DISPATCH_WAKE_CHANNEL}`).catch(() => undefined);
        if (this.onCancelWake !== undefined) {
          await activeClient.query(`UNLISTEN ${RUN_CANCEL_WAKE_CHANNEL}`).catch(() => undefined);
        }
        activeClient.release();
        return;
      }
      this.active = { client: activeClient, onNotification, onError };
      this.onReconnect?.();
    } catch {
      client?.release(true);
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private dropAndReconnect(client: PoolClient): void {
    const active = this.active;
    if (active === undefined || active.client !== client) return;
    this.active = undefined;
    active.client.off("notification", active.onNotification);
    active.client.off("error", active.onError);
    active.client.release(true);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.connect();
    }, this.retryIntervalMs);
    this.retryTimer.unref();
  }
}
