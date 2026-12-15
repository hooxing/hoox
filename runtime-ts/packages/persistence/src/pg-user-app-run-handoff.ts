import type { PoolClient } from "pg";
import { notifyRunCancelled } from "./pg-run-event-wake.js";
import { cancelThreadQueuedRun } from "./pg-thread-run-queue.js";
import { enqueueRunStatusWebhook } from "./pg-webhooks.js";

type ThreadScope = { readonly tenantId: string; readonly threadId: string };
type RunScope = ThreadScope & { readonly runId: string };

// 旧版本的用户端 Run 没有快照来源标记。API Key 与自动化有各自的持久来源事实。
const userAppSource = `(snapshot.user_app OR (run.origin='normal' AND NOT EXISTS (
  SELECT 1 FROM scheduled_task_occurrences occurrence
   WHERE occurrence.tenant_id=run.tenant_id AND occurrence.run_id=run.id
)))`;

const bindingChanged = `EXISTS (
  SELECT 1 FROM public_user_app_settings binding
   WHERE binding.agent_definition_id<>snapshot.definition_id
)`;

// 用已受理的候选快照判定交接；即使管理员随后又改绑，已在队列的输入仍按自己的快照执行。
const queuedHandoff = `EXISTS (
  SELECT 1 FROM thread_follow_up_queue queue JOIN run_agent_snapshots successor
    ON successor.tenant_id=queue.tenant_id AND successor.thread_id=queue.thread_id
   AND successor.run_id=queue.run_id
  WHERE queue.tenant_id=run.tenant_id AND queue.thread_id=run.thread_id AND queue.state='queued'
    AND successor.user_app AND successor.definition_id<>snapshot.definition_id
)`;

export async function isSupersededUserAppRun(
  client: PoolClient,
  scope: RunScope,
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM runs run JOIN run_agent_snapshots snapshot
       ON snapshot.tenant_id=run.tenant_id AND snapshot.thread_id=run.thread_id AND snapshot.run_id=run.id
      WHERE run.tenant_id=$1 AND run.thread_id=$2 AND run.id=$3 AND ${userAppSource}
        AND (${bindingChanged} OR ${queuedHandoff})`,
    [scope.tenantId, scope.threadId, scope.runId],
  );
  return result.rowCount === 1;
}

/** 结束无法安全续行的旧 Run，保留 Attempt 和工具审计，但清除续行输入。 */
export async function abandonSupersededUserAppRuns(
  client: PoolClient,
  scope: ThreadScope & { readonly runId?: string },
  target?: { readonly acceptedRunId: string } | "queued_input" | "fenced_wait",
): Promise<boolean> {
  const fencedWait = target === "fenced_wait";
  if (fencedWait && scope.runId === undefined) throw new TypeError("作废等待缺少 Run ID");
  // 写入等待的事务已在 Fence 内观察到改绑，不得再次读取易变的绑定位。
  const newInput = fencedWait
    ? "TRUE"
    : target === "queued_input"
      ? queuedHandoff
      : target === undefined
        ? `(${bindingChanged} OR ${queuedHandoff})`
        : `EXISTS (
            SELECT 1 FROM run_agent_snapshots successor
             WHERE successor.tenant_id=run.tenant_id AND successor.thread_id=run.thread_id
               AND successor.run_id=$4 AND successor.user_app
               AND successor.definition_id<>snapshot.definition_id
          )`;
  const parked = await client.query<{ id: string; version: string; updated_at: Date }>(
    `UPDATE runs run SET status='cancelled',version=run.version+1,updated_at=clock_timestamp()
       FROM run_agent_snapshots snapshot
      WHERE run.tenant_id=$1 AND run.thread_id=$2
        AND ($3::text IS NULL OR run.id=$3)
        AND snapshot.tenant_id=run.tenant_id AND snapshot.thread_id=run.thread_id AND snapshot.run_id=run.id
        AND ${newInput} AND ${userAppSource}
        AND ${
          fencedWait
            ? `run.status='running'`
            : `(run.status='waiting' OR (run.status='running' AND (
          SELECT attempt.status FROM execution_attempts attempt
           WHERE attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
           ORDER BY attempt.created_at DESC LIMIT 1
        )='abandoned'))`
        }
      RETURNING run.id,run.version,run.updated_at`,
    [
      scope.tenantId,
      scope.threadId,
      scope.runId ?? null,
      ...(typeof target === "object" ? [target.acceptedRunId] : []),
    ],
  );
  for (const run of parked.rows) {
    await notifyRunCancelled(client, scope.tenantId, run.id);
    await client.query(
      `UPDATE run_execution_inputs SET answer_text=NULL,updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND thread_id=$2 AND run_id=$3 AND answer_text IS NOT NULL`,
      [scope.tenantId, scope.threadId, run.id],
    );
    await client.query(
      `UPDATE run_dispatch_outbox
          SET state='cancelled',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
              last_error_code='terminal',updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND thread_id=$2 AND run_id=$3 AND state IN ('ready','claimed')`,
      [scope.tenantId, scope.threadId, run.id],
    );
    await enqueueRunStatusWebhook(client, {
      ...scope,
      runId: run.id,
      status: "cancelled",
      runVersion: run.version,
      occurredAt: run.updated_at.toISOString(),
    });
    await cancelThreadQueuedRun(client, { ...scope, runId: run.id });
  }
  return parked.rows.length > 0;
}

export async function targetsForeignAgent(client: PoolClient, scope: RunScope): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM public_user_app_settings binding
      WHERE binding.enabled AND NOT EXISTS (
        SELECT 1 FROM run_agent_snapshots snapshot
         WHERE snapshot.tenant_id=$1 AND snapshot.thread_id=$2 AND snapshot.run_id=$3
           AND snapshot.definition_id=binding.agent_definition_id
      )`,
    [scope.tenantId, scope.threadId, scope.runId],
  );
  return result.rowCount === 1;
}
