import type { EvaluationGateRule } from "@hoox/protocol";
import type { PoolClient } from "./postgres.js";

const policyColumns = `g.suite_id AS "suiteId",g.minimum_pass_rate_bps AS "minimumPassRateBps",g.mode`;

export async function hasEvaluationGateWriteAccess(client: PoolClient) {
  const {
    rows: [row],
  } = await client.query<{ writable: boolean }>(
    "SELECT has_table_privilege(current_user,'agent_evaluation_gates','INSERT') AS writable",
  );
  return row?.writable === true;
}

export async function readEvaluationGates(client: PoolClient, definitionId: string) {
  const result = await client.query<EvaluationGateRule>(
    `SELECT ${policyColumns} FROM agent_evaluation_gates g WHERE g.definition_id=$1 ORDER BY g.suite_id`,
    [definitionId],
  );
  return result.rows;
}

// 旧规则替换先锁 Agent，再按 ID 锁套件；发布不参与该锁序。
export async function lockEvaluationGateSuites(client: PoolClient, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, Date | null>();
  const { rows } = await client.query<{ id: string; archived_at: Date | null }>(
    "SELECT id,archived_at FROM agent_evaluation_suites WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE",
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row.archived_at]));
}
