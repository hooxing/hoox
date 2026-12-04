import type { ExecutionScope } from "@hoox/run-contracts";
import type { PoolClient, QueryResultRow } from "pg";

interface RunFeatureScope {
  readonly origin: "normal" | "api" | "playground" | "evaluation";
  readonly kind: "personal" | "team";
  readonly scheduled: boolean;
}

interface RunFeatureGate {
  readonly blocked: false | "teams" | "scheduled_tasks";
  readonly generation: string;
  readonly personalization: boolean;
  readonly tenantSkills: boolean;
}

async function readRunFeatureScope(
  client: PoolClient,
  scope: ExecutionScope,
): Promise<RunFeatureScope | undefined> {
  const {
    rows: [row],
  } = await client.query<RunFeatureScope>(
    `SELECT run.origin,tenant.kind,EXISTS (
       SELECT 1 FROM scheduled_task_occurrences occurrence
        WHERE occurrence.tenant_id=run.tenant_id AND occurrence.run_id=run.id
     ) AS scheduled FROM tenants tenant JOIN runs run ON run.tenant_id=tenant.id
     WHERE tenant.id=$1 AND run.id=$2 AND run.thread_id=$3`,
    [scope.tenantId, scope.runId, scope.threadId],
  );
  return row;
}

export async function lockRunFeatureGate(
  client: PoolClient,
  executionScope: ExecutionScope,
): Promise<RunFeatureGate | undefined> {
  const scope = await readRunFeatureScope(client, executionScope);
  if (scope === undefined) return undefined;
  if (
    scope.kind === "personal" &&
    !scope.scheduled &&
    (scope.origin === "playground" || scope.origin === "evaluation")
  )
    return undefined;
  const {
    rows: [row],
  } = await client.query<{
    teams: boolean;
    personalization: boolean;
    scheduled_tasks: boolean;
    skill_center: boolean;
    generation: string;
  }>(`SELECT teams,personalization,scheduled_tasks,skill_center,sandbox_resource_generation::text AS generation
        FROM user_app_run_effect_gate`);
  if (row === undefined) throw new Error("Run 功能策略缺失");
  return {
    blocked:
      scope.kind === "team" && !row.teams
        ? "teams"
        : scope.scheduled && !row.scheduled_tasks
          ? "scheduled_tasks"
          : false,
    generation: row.generation,
    personalization: row.personalization,
    tenantSkills: row.skill_center,
  };
}

export function runFeatureGateRejects(
  gate: RunFeatureGate | undefined,
  attempt: QueryResultRow | undefined,
): boolean {
  if (gate === undefined) return false;
  return (
    gate.blocked !== false ||
    attempt?.feature_resource_generation !== gate.generation ||
    attempt.feature_personalization !== gate.personalization
  );
}
