import type { TodoSnapshot } from "@hoox/domain";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { PoolClient } from "pg";
import { isRunAgentRevoked } from "./pg-run-agent-snapshot.js";
import { isSupersededUserAppRun } from "./pg-user-app-run-handoff.js";

interface Checkpoint {
  attempt_id: string;
  last_sequence: string;
  prefix: string;
  snapshot: TodoSnapshot;
}

/** 调用方已按队首、Run、Workspace 顺序加锁；换代和新 claim 必须在同一事务提交。 */
export async function findConfirmedTodo(
  client: PoolClient,
  scope: ExecutionScope,
  gate: { readonly generation: string; readonly personalization: boolean },
): Promise<Checkpoint | undefined> {
  const res = await client.query<Checkpoint>(
    `
    SELECT a.attempt_id, checkpoint.last_sequence::text,
           right(checkpoint.idempotency_key,64) AS prefix, event.payload->'snapshot' AS snapshot
      FROM execution_attempts a
      JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id
      JOIN run_claims c ON c.tenant_id=a.tenant_id AND c.attempt_id=a.attempt_id
      JOIN workspace_write_leases lease ON lease.tenant_id=a.tenant_id AND lease.workspace_id=a.workspace_id
        AND lease.epoch=c.workspace_lease_epoch AND lease.root_run_id=a.root_run_id
      JOIN run_skill_snapshots actor ON actor.tenant_id=a.tenant_id AND actor.run_id=a.run_id
      JOIN memberships member ON member.tenant_id=actor.tenant_id AND member.user_id=actor.user_id
        AND member.status='active'
      JOIN run_agent_snapshots snap ON snap.tenant_id=a.tenant_id AND snap.run_id=a.run_id
      JOIN agent_definitions def ON def.id=snap.definition_id AND def.status='published'
        AND def.current_revision_id=snap.revision_id
      JOIN thread_context_streams stream ON stream.tenant_id=a.tenant_id AND stream.thread_id=a.thread_id
      JOIN thread_context_append_commands checkpoint ON checkpoint.tenant_id=a.tenant_id
        AND checkpoint.thread_id=a.thread_id AND checkpoint.last_sequence=stream.next_sequence-1
        AND checkpoint.idempotency_key ~ ('^'||a.attempt_id||'/todo-turn-v1/[0-9]+/[0-9a-f]{64}$')
      JOIN thread_context_entries last ON last.tenant_id=a.tenant_id AND last.thread_id=a.thread_id
        AND last.sequence=checkpoint.last_sequence AND last.attempt_id=a.attempt_id
        AND last.kind='tool_result' AND last.tool_name='todo_write'
      JOIN mutation_receipts receipt ON receipt.tenant_id=a.tenant_id AND receipt.attempt_id=a.attempt_id
        AND receipt.idempotency_key=a.attempt_id||'/todo/'||last.tool_call_id
      JOIN run_events event ON event.tenant_id=a.tenant_id AND event.attempt_id=a.attempt_id
        AND event.sequence=(receipt.receipt->>'eventSequenceStart')::bigint AND event.payload->>'type'='todo.updated'
      LEFT JOIN run_runtime_config_snapshots cfg ON cfg.tenant_id=a.tenant_id AND cfg.run_id=a.run_id
      JOIN admin_control_generation generation ON generation.singleton='global'
      LEFT JOIN admin_control_active_configs active ON active.object_kind='runtime_settings'
      LEFT JOIN admin_control_config_revisions settings ON settings.object_kind=active.object_kind
        AND settings.object_key=active.object_key AND settings.revision=active.revision
     WHERE a.tenant_id=$1 AND a.run_id=$2 AND a.thread_id=$3 AND a.workspace_id=$4
       AND a.feature_resource_generation=$5::bigint AND a.feature_personalization=$6
       AND a.stage='model_execution_started' AND a.status='running' AND r.status='running'
       AND r.origin='normal'
       AND NOT EXISTS (SELECT FROM thread_sandbox_leases b WHERE b.tenant_id=a.tenant_id AND b.run_id=a.run_id)
       AND NOT EXISTS (SELECT FROM runtime_ptc_dispatches b WHERE b.tenant_id=a.tenant_id AND b.attempt_id=a.attempt_id)
       AND NOT EXISTS (SELECT FROM thread_context_compaction_checkpoints b WHERE b.tenant_id=a.tenant_id AND b.thread_id=a.thread_id AND b.checkpoint_fact_sequence>=checkpoint.first_sequence)
       AND a.current_revision_id IS NOT DISTINCT FROM (SELECT w.current_revision_id FROM workspaces w WHERE w.tenant_id=a.tenant_id AND w.id=a.workspace_id)
       AND EXISTS (SELECT FROM thread_execution_heads h JOIN thread_follow_up_queue q ON q.tenant_id=h.tenant_id AND q.thread_id=h.thread_id AND q.run_id=h.active_run_id
         WHERE h.tenant_id=a.tenant_id AND h.active_run_id=a.run_id AND h.writer_epoch=c.claim_epoch
           AND h.writer_token=c.claim_token AND q.claim_token=c.claim_token AND q.claim_epoch=c.claim_epoch)
       AND c.released_at IS NULL AND greatest(c.expires_at,lease.expires_at)<=clock_timestamp()
       AND COALESCE(cfg.generation,0)=generation.generation
       AND cfg.runtime_settings_revision IS NOT DISTINCT FROM active.revision
       AND (NOT (settings.configuration ? 'enabledTools') OR settings.configuration->'enabledTools' ? 'todo_write'
            OR active.revision IS NULL)
       AND (snap.content->'tools'->>'mode'='platform_default' OR snap.content->'tools'->'builtinTools' ? 'todo_write')
       AND NOT EXISTS (SELECT FROM thread_context_entries item
         WHERE item.tenant_id=a.tenant_id AND item.thread_id=a.thread_id
           AND item.sequence BETWEEN checkpoint.first_sequence AND checkpoint.last_sequence
           AND (item.attempt_id IS DISTINCT FROM a.attempt_id OR
             item.kind NOT IN ('assistant_message','tool_call','tool_result') OR
             (item.kind IN ('tool_call','tool_result') AND item.tool_name <> 'todo_write') OR
             (item.kind='tool_call' AND item.body_inline IS NOT NULL AND
               jsonb_typeof(item.body_inline->'arguments'->'todos') IS DISTINCT FROM 'array')))
       AND NOT EXISTS (SELECT FROM thread_context_entries call
         WHERE call.tenant_id=a.tenant_id AND call.thread_id=a.thread_id AND call.kind='tool_call'
           AND call.sequence BETWEEN checkpoint.first_sequence AND checkpoint.last_sequence
           AND NOT EXISTS (SELECT FROM mutation_receipts m JOIN run_events e
             ON e.tenant_id=m.tenant_id AND e.attempt_id=m.attempt_id
             AND e.sequence=(m.receipt->>'eventSequenceStart')::bigint AND e.payload->>'type'='todo.updated'
             WHERE m.tenant_id=call.tenant_id AND m.attempt_id=a.attempt_id
               AND m.idempotency_key=a.attempt_id||'/todo/'||call.tool_call_id))
       AND NOT EXISTS (SELECT FROM external_effect_permits p WHERE p.tenant_id=a.tenant_id AND p.attempt_id=a.attempt_id
          AND (p.effect NOT IN ('model_start','model_continue') OR p.call_id=a.attempt_id||'/after-todo/'||checkpoint.last_sequence::text))
       AND NOT EXISTS (SELECT FROM client_tool_calls b WHERE b.tenant_id=a.tenant_id AND b.run_id=a.run_id)
       AND NOT EXISTS (SELECT FROM runtime_agent_threads b WHERE b.tenant_id=a.tenant_id AND b.attempt_id=a.attempt_id AND b.parent_agent_thread_id IS NOT NULL)
       AND NOT EXISTS (SELECT FROM sandbox_registry b WHERE b.tenant_id=a.tenant_id AND b.attempt_id=a.attempt_id)
       AND NOT EXISTS (SELECT FROM effect_invocations b WHERE b.tenant_id=a.tenant_id AND b.attempt_id=a.attempt_id AND b.tool_name<>'todo_write')
       AND NOT EXISTS (SELECT FROM runtime_rollout_entries b WHERE b.tenant_id=a.tenant_id AND b.attempt_id=a.attempt_id
          AND b.kind='tool_call' AND NOT EXISTS (SELECT FROM runtime_rollout_entries v WHERE v.tenant_id=b.tenant_id
            AND v.attempt_id=b.attempt_id AND v.kind='tool_result' AND v.tool_call_id=b.tool_call_id))
     FOR UPDATE OF a,c,lease FOR SHARE OF member`,
    [
      scope.tenantId,
      scope.runId,
      scope.threadId,
      scope.workspaceId,
      gate.generation,
      gate.personalization,
    ],
  );
  const checkpoint = res.rows[0];
  if (
    !checkpoint ||
    (await isRunAgentRevoked(client, scope)) ||
    (await isSupersededUserAppRun(client, scope))
  )
    return undefined;
  return checkpoint;
}

export async function releaseConfirmedTodo(
  client: PoolClient,
  scope: ExecutionScope,
  checkpoint: Checkpoint,
  databaseNow: string,
) {
  const args = [scope.tenantId, checkpoint.attempt_id, databaseNow];
  await client.query(
    "UPDATE execution_attempts SET status='abandoned',version=version+1,finished_at=$3,updated_at=$3 WHERE tenant_id=$1 AND attempt_id=$2",
    args,
  );
  await client.query(
    "UPDATE run_claims SET released_at=$3,updated_at=$3 WHERE tenant_id=$1 AND attempt_id=$2",
    args,
  );
  await client.query("DELETE FROM workspace_write_leases WHERE tenant_id=$1 AND workspace_id=$2", [
    scope.tenantId,
    scope.workspaceId,
  ]);
  await client.query(
    "UPDATE thread_execution_heads SET writer_owner=NULL,writer_token=NULL,writer_expires_at=NULL WHERE tenant_id=$1 AND thread_id=$2 AND active_run_id=$3",
    [scope.tenantId, scope.threadId, scope.runId],
  );
  await client.query(
    "UPDATE thread_follow_up_queue SET claim_owner=NULL,claim_token=NULL,claim_expires_at=NULL WHERE tenant_id=$1 AND thread_id=$2 AND run_id=$3",
    [scope.tenantId, scope.threadId, scope.runId],
  );
}
