import { randomUUID } from "node:crypto";
import { digestCanonical } from "@hoox/domain";
import { type ExecutionScope, MODEL_FAILURE_REPLY } from "@hoox/run-contracts";
import type { PoolClient } from "pg";
import { RUN_EVENT_WAKE_CHANNEL, runEventWakeKey } from "./pg-run-event-wake.js";
import { settleActiveThreadRun } from "./pg-thread-run-queue.js";
import { enqueueRunStatusWebhook } from "./pg-webhooks.js";
import { appendThreadContext } from "./thread-context.js";

export async function failInterruptedRun(
  client: PoolClient,
  scope: ExecutionScope,
  databaseNow: string,
  code: string,
  attemptId?: string,
): Promise<void> {
  const value = { status: "failed", code, userFacingMessage: MODEL_FAILURE_REPLY };
  const key = `${scope.runId}/interruption/failed`;
  await appendThreadContext(
    client,
    { scope, ...(attemptId === undefined ? {} : { attemptId }) },
    {
      schemaVersion: 1,
      idempotencyKey: key,
      entries: [
        {
          entryId: key,
          kind: "run_terminal",
          body: {
            storage: "inline",
            value,
            sha256: digestCanonical(value),
            size: Buffer.byteLength(JSON.stringify(value), "utf8"),
          },
        },
      ],
    },
    databaseNow,
  );
  const changed = await client.query<{ version: string }>(
    `UPDATE runs SET status='failed',updated_at=$3,version=version+1
       WHERE tenant_id=$1 AND id=$2 AND status IN ('running','queued','waiting') RETURNING version`,
    [scope.tenantId, scope.runId, databaseNow],
  );
  const version = changed.rows[0]?.version;
  if (version === undefined) throw new Error("Run 收口时状态已变化");
  await client.query(
    `UPDATE run_dispatch_outbox SET state='dispatched',claim_token=NULL,claimed_by=NULL,
        lease_expires_at=NULL,last_error_code='terminal',updated_at=$3 WHERE tenant_id=$1 AND run_id=$2`,
    [scope.tenantId, scope.runId, databaseNow],
  );
  await enqueueRunStatusWebhook(client, {
    tenantId: scope.tenantId,
    runId: scope.runId,
    status: "failed",
    runVersion: version,
    occurredAt: databaseNow,
  });
  await settleActiveThreadRun(client, { ...scope, runStatus: "failed", databaseNow });
  await client.query("SELECT pg_notify($1,$2)", [
    RUN_EVENT_WAKE_CHANNEL,
    runEventWakeKey(scope.tenantId, scope.runId),
  ]);
}

export async function reconcileInterruptedRunHeads(
  client: PoolClient,
  tenantId: string,
  limit: number,
): Promise<boolean> {
  // 已释放的 Attempt 不能再写。锁住当前队首和 Run 后，取消、第二个扫描者与新领取只能串行提交。
  const heads = await client.query<
    ExecutionScope & {
      attempt_id: string;
      final_code: string | null;
      finishing_attempts: number;
      terminal_requested: boolean;
      can_resume: boolean;
      failures: number;
      crashes: number;
      first_failure: Date;
      total_attempts: number;
      code: string;
      database_now: Date;
    }
  >(
    `SELECT a.tenant_id AS "tenantId",a.thread_id AS "threadId",a.run_id AS "runId",
            a.workspace_id AS "workspaceId",a.root_run_id AS "rootRunId",
            a.attempt_id,clock_timestamp() AS database_now,
            COALESCE(e.payload->>'code','WORKER_LOST') AS code,
            EXISTS (SELECT 1 FROM run_skill_snapshots snap JOIN memberships m
                ON m.tenant_id=snap.tenant_id AND m.user_id=snap.user_id AND m.status='active'
                WHERE snap.tenant_id=a.tenant_id AND snap.run_id=a.run_id) AS can_resume,
            closing.body_inline->>'code' AS final_code,
            (SELECT count(*)::integer FROM execution_attempts newer WHERE newer.tenant_id=a.tenant_id AND newer.run_id=a.run_id AND newer.created_at>=closing.occurred_at) AS finishing_attempts,
            EXISTS (SELECT 1 FROM mutation_receipts receipt WHERE receipt.tenant_id=a.tenant_id AND receipt.attempt_id=a.attempt_id AND receipt.idempotency_key=a.attempt_id||'/request-final-reply') AS terminal_requested,
            streak.failures,streak.crashes,COALESCE(streak.first_failure,a.finished_at) AS first_failure,streak.total_attempts
       FROM execution_attempts a JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id
       JOIN run_claims c ON c.tenant_id=a.tenant_id AND c.attempt_id=a.attempt_id
       JOIN thread_execution_heads h ON h.tenant_id=a.tenant_id AND h.thread_id=a.thread_id AND h.active_run_id=a.run_id
       LEFT JOIN thread_context_entries closing ON closing.tenant_id=a.tenant_id AND closing.thread_id=a.thread_id AND closing.run_id=a.run_id AND closing.entry_id=a.run_id||'/final-reply'
       LEFT JOIN LATERAL (SELECT payload FROM run_events WHERE tenant_id=a.tenant_id AND attempt_id=a.attempt_id
         AND kind='attempt_state_changed' AND payload->>'status' IN ('abandoned','recovery_required') ORDER BY sequence DESC LIMIT 1) e ON true
       LEFT JOIN LATERAL (
         SELECT last_turn.attempt_id,last_turn.occurred_at
           FROM thread_context_entries last_turn WHERE last_turn.tenant_id=a.tenant_id
             AND last_turn.run_id=a.run_id AND last_turn.kind='assistant_message'
           ORDER BY last_turn.sequence DESC LIMIT 1) progress ON true
       CROSS JOIN LATERAL (
         WITH failures AS (
           SELECT previous.finished_at, COALESCE((
             SELECT payload->>'code' FROM run_events
             WHERE tenant_id=previous.tenant_id AND attempt_id=previous.attempt_id
               AND kind='attempt_state_changed' AND payload->>'status' IN ('abandoned','recovery_required')
             ORDER BY sequence DESC LIMIT 1),'WORKER_LOST') AS code
           FROM execution_attempts previous
           WHERE previous.tenant_id=a.tenant_id AND previous.run_id=a.run_id
             AND previous.status IN ('abandoned','recovery_required') AND previous.feature_pause_reason IS NULL
         ), boundary AS (
           SELECT greatest(COALESCE(progress.occurred_at,'-infinity'),
             COALESCE(max(finished_at) FILTER (WHERE code<>COALESCE(e.payload->>'code','WORKER_LOST')),'-infinity')) AS cutoff
           FROM failures
         )
         SELECT count(*)::integer AS total_attempts,
           count(*) FILTER (WHERE finished_at>=COALESCE(progress.occurred_at,'-infinity') AND code='WORKER_LOST')::integer AS crashes,
           count(*) FILTER (WHERE finished_at>=boundary.cutoff AND code=COALESCE(e.payload->>'code','WORKER_LOST'))::integer AS failures,
           min(finished_at) FILTER (WHERE finished_at>=boundary.cutoff AND code=COALESCE(e.payload->>'code','WORKER_LOST')) AS first_failure
         FROM failures CROSS JOIN boundary) streak
      WHERE a.tenant_id=$1 AND a.status IN ('abandoned','recovery_required') AND a.feature_pause_reason IS NULL AND r.status='running'
        AND c.released_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM execution_attempts newer WHERE newer.tenant_id=a.tenant_id AND newer.run_id=a.run_id
            AND (newer.created_at,newer.attempt_id)>(a.created_at,a.attempt_id))
      ORDER BY a.updated_at,a.attempt_id LIMIT $2 FOR UPDATE OF h,r,a SKIP LOCKED`,
    [tenantId, limit],
  );
  for (const row of heads.rows) {
    const now = row.database_now.toISOString();
    await client.query(
      `UPDATE runtime_agent_turns SET status='interrupted',completed_at=$3,error_code='WORKER_SHUTDOWN'
      WHERE tenant_id=$1 AND attempt_id=$2 AND status IN ('queued','running')`,
      [tenantId, row.attempt_id, now],
    );
    const elapsedMs = row.database_now.getTime() - row.first_failure.getTime();
    const provider = row.code === "PROVIDER";
    const lost = row.code === "WORKER_LOST";
    const retry = lost
      ? row.crashes < 8
      : provider
        ? elapsedMs < 45 * 60_000
        : row.code === "WORKER_SHUTDOWN" || row.failures < 3;
    const permitted =
      row.can_resume &&
      ![
        "EXTERNAL_TOOL_REVOKED",
        "EXTERNAL_TOOL_SNAPSHOT_INVALID",
        "AGENT_REVISION_REVOKED",
        "FEATURE_POLICY_CHANGED",
        "CANCELLED",
      ].includes(row.code);
    const normalRetry =
      !row.final_code &&
      !row.terminal_requested &&
      retry &&
      row.total_attempts < 128 &&
      row.code !== "TIMEOUT";
    const terminalCode = row.final_code ?? (lost ? "WORKER_SHUTDOWN" : row.code);
    const closingRetry = permitted && !normalRetry && !provider && row.finishing_attempts < 2;
    if (permitted && (normalRetry || closingRetry)) {
      if (closingRetry && !row.final_code) {
        const key = `${row.runId}/final-reply`;
        const value = { code: terminalCode };
        await appendThreadContext(
          client,
          { scope: row, attemptId: row.attempt_id },
          {
            schemaVersion: 1,
            idempotencyKey: key,
            entries: [
              {
                entryId: key,
                kind: "run_started",
                body: {
                  storage: "inline",
                  value,
                  sha256: digestCanonical(value),
                  size: Buffer.byteLength(JSON.stringify(value)),
                },
              },
            ],
          },
          now,
        );
      }
      const delayMs =
        !closingRetry && lost && row.crashes >= 3
          ? Math.min(180_000, 10_000 * 2 ** (row.crashes - 3))
          : provider
            ? Math.min(
                180_000,
                10_000 * 2 ** Math.min(row.failures - 1, 5),
                45 * 60_000 - elapsedMs,
              )
            : row.code === "INTERNAL"
              ? // 内部错误分不清偶发与确定性；退避让瞬时故障有时间恢复，避免几秒内耗尽次数。
                Math.min(30_000, 2_000 * 4 ** Math.max(0, row.failures - 1))
              : 0;
      await prepareExpiredThreadSandboxTermination(client, {
        scope: row,
        attemptId: row.attempt_id,
        databaseNow: now,
      });
      await client.query(
        `UPDATE thread_execution_heads SET writer_owner=NULL,writer_token=NULL,writer_expires_at=NULL,version=version+1,updated_at=$3 WHERE tenant_id=$1 AND active_run_id=$2`,
        [tenantId, row.runId, now],
      );
      await client.query(
        `UPDATE thread_follow_up_queue SET claim_owner=NULL,claim_token=NULL,claim_expires_at=NULL WHERE tenant_id=$1 AND run_id=$2 AND state='active'`,
        [tenantId, row.runId],
      );
      await client.query(
        `UPDATE runs SET status='queued',version=version+1,updated_at=$3 WHERE tenant_id=$1 AND id=$2`,
        [tenantId, row.runId, now],
      );
      await client.query(
        `UPDATE run_dispatch_outbox SET state='ready',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,next_attempt_at=$3::timestamptz+($4::integer*interval '1 millisecond'),updated_at=$3 WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, row.runId, now, delayMs],
      );
      continue;
    }

    await client.query(
      `WITH stopped AS (
         UPDATE execution_attempts SET status='failed', stage='finished',version=version+1,
           next_event_sequence=next_event_sequence+1,updated_at=$3
          WHERE tenant_id=$1 AND attempt_id=$2 RETURNING next_event_sequence-1 AS sequence)
       INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at)
       SELECT $1,$2,sequence,1,'attempt_state_changed',
         jsonb_build_object('status','failed','stage','finished','code',$4::text),$3 FROM stopped`,
      [tenantId, row.attempt_id, now, terminalCode],
    );
    await prepareExpiredThreadSandboxTermination(client, {
      scope: row,
      attemptId: row.attempt_id,
      databaseNow: now,
    });
    await failInterruptedRun(client, row, now, terminalCode, row.attempt_id);
  }
  // 旧版可在 Run 仍活动时确认 dispatched。只有没有有效执行者的队首才能重新武装。
  const repaired = await client.query(
    `WITH stale AS (
           SELECT box.outbox_id FROM run_dispatch_outbox box
           JOIN runs r ON r.tenant_id=box.tenant_id AND r.id=box.run_id
           JOIN thread_execution_heads h ON h.tenant_id=r.tenant_id AND h.thread_id=r.thread_id AND h.active_run_id=r.id
           WHERE box.tenant_id=$1 AND r.status IN ('queued','running')
             AND ((box.state='dispatched' AND box.updated_at<=clock_timestamp()-interval '15 seconds') OR
               (box.state='claimed' AND box.updated_at<clock_timestamp()-interval '45 seconds'))
             AND NOT EXISTS (SELECT 1 FROM run_claims c WHERE c.tenant_id=box.tenant_id
                 AND c.run_id=r.id AND c.released_at IS NULL AND c.expires_at>=clock_timestamp())
           ORDER BY box.updated_at,box.outbox_id LIMIT $2 FOR UPDATE OF box SKIP LOCKED)
         UPDATE run_dispatch_outbox box SET state='ready',claim_token=NULL,claimed_by=NULL,
           lease_expires_at=NULL,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
          FROM stale WHERE box.tenant_id=$1 AND box.outbox_id=stale.outbox_id`,
    [tenantId, limit],
  );
  if (heads.rows.length > 0 || (repaired.rowCount ?? 0) > 0) return true;
  // 一次历史丢唤醒可能只留下 idle assignment 与已到期的 ready 投递，根本没有 Attempt。
  const lostWake = await client.query(
    `SELECT 1 FROM worker_tenant_assignments assignment
      WHERE assignment.tenant_id=$1 AND assignment.state='idle' AND EXISTS (
        SELECT 1 FROM thread_execution_heads head
        JOIN thread_follow_up_queue q ON q.tenant_id=head.tenant_id AND q.thread_id=head.thread_id
        JOIN runs r ON r.tenant_id=q.tenant_id AND r.id=q.run_id
        LEFT JOIN run_dispatch_outbox d ON d.tenant_id=q.tenant_id AND d.run_id=q.run_id
        WHERE head.tenant_id=$1 AND r.status IN ('queued','running') AND (
          (head.active_run_id IS NULL AND q.state='queued') OR
          (head.active_run_id=q.run_id AND q.state='active' AND d.state='ready' AND d.next_attempt_at<=clock_timestamp())
        ))`,
    [tenantId],
  );
  return lostWake.rowCount === 1;
}

/**
 * 过期 Attempt 已经失去调用 Provider 的资格；恢复事务只登记一次 terminate effect，立即隔离
 * 可变 Session 并释放旧 lease。真正的远端关闭仍由 Scheduler 的 durable consumer 执行。
 */
export async function prepareExpiredThreadSandboxTermination(
  client: PoolClient,
  input: {
    readonly scope: ExecutionScope;
    readonly attemptId: string;
    readonly databaseNow: string;
  },
): Promise<void> {
  const active = await client.query<{
    readonly session_id: string;
    readonly generation: string;
    readonly provider_sandbox_id: string;
    readonly state: string;
  }>(
    `SELECT session.session_id,session.generation::text,session.provider_sandbox_id,session.state
       FROM thread_sandbox_leases sandbox_lease
       JOIN thread_sandbox_sessions session
         ON session.tenant_id=sandbox_lease.tenant_id AND session.session_id=sandbox_lease.session_id
      WHERE sandbox_lease.tenant_id=$1 AND sandbox_lease.run_id=$2
        AND sandbox_lease.attempt_id=$3 AND sandbox_lease.released_at IS NULL
      ORDER BY sandbox_lease.lease_epoch DESC LIMIT 1
      FOR UPDATE OF sandbox_lease,session`,
    [input.scope.tenantId, input.scope.runId, input.attemptId],
  );
  const session = active.rows[0];
  if (session === undefined) return;
  if (session.state !== "terminated") {
    const effectId = `sandbox-effect-${randomUUID()}`;
    const operationId = `${input.attemptId}/sandbox/expired-recovery-terminate`;
    const effect = await client.query<{ readonly effect_id: string }>(
      `INSERT INTO sandbox_lifecycle_effects(
         tenant_id,effect_id,operation_id,request_digest,session_id,generation,effect_kind,state,
         run_id,attempt_id,provider_sandbox_id,expected_session_state,created_at,updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,'terminate','pending',$7,$8,$9,$10,$11,$11)
       ON CONFLICT (tenant_id,operation_id) DO UPDATE
         SET updated_at=sandbox_lifecycle_effects.updated_at
       RETURNING effect_id`,
      [
        input.scope.tenantId,
        effectId,
        operationId,
        digestCanonical({ operationId, reason: "expired_attempt_recovery" }),
        session.session_id,
        Number(session.generation),
        input.scope.runId,
        input.attemptId,
        session.provider_sandbox_id,
        session.state,
        input.databaseNow,
      ],
    );
    const durableEffectId = effect.rows[0]?.effect_id;
    if (durableEffectId === undefined) throw new Error("过期 Sandbox terminate effect 缺失");
    await client.query(
      `UPDATE thread_sandbox_sessions
          SET state='unknown',current_effect_id=$4,paused_at=NULL,retention_expires_at=NULL,
              updated_at=$5
        WHERE tenant_id=$1 AND session_id=$2 AND generation=$3 AND state<>'terminated'`,
      [
        input.scope.tenantId,
        session.session_id,
        Number(session.generation),
        durableEffectId,
        input.databaseNow,
      ],
    );
  }
  await client.query(
    `UPDATE thread_sandbox_leases SET released_at=$4,updated_at=$4
      WHERE tenant_id=$1 AND session_id=$2 AND run_id=$3 AND released_at IS NULL`,
    [input.scope.tenantId, session.session_id, input.scope.runId, input.databaseNow],
  );
}
