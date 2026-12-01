import type { EvaluationGateDecision, EvaluationGateRule } from "@hoox/protocol";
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

export async function readEvaluationGateDecisions(
  client: PoolClient,
  definitionId: string,
  revisionId: string,
): Promise<EvaluationGateDecision[]> {
  // 用同一查询快照验证作业与结果一一对应，不读取断言或评审正文。
  const { rows } = await client.query<
    EvaluationGateRule & {
      suite_version: string;
      batch_id: string | null;
      total_cases: number | null;
      passed: number | null;
      same_version: boolean;
      previous_version: boolean;
    }
  >(
    `SELECT ${policyColumns},s.content_version AS suite_version,e.id AS batch_id,e.total_cases,e.passed,
      EXISTS(SELECT 1 FROM agent_evaluation_runs b WHERE b.suite_id=s.id AND b.definition_id=$1
        AND b.revision_id=$2 AND b.suite_version=s.content_version) AS same_version,
      EXISTS(SELECT 1 FROM agent_evaluation_runs b WHERE b.suite_id=s.id AND b.definition_id=$1
        AND b.revision_id=$2 AND b.suite_version<s.content_version) AS previous_version
    FROM agent_evaluation_gates g JOIN agent_evaluation_suites s ON s.id=g.suite_id
    LEFT JOIN LATERAL (
      SELECT b.id,b.total_cases,counts.passed FROM agent_evaluation_runs b
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS population,count(*) FILTER (WHERE r.outcome='passed')::int AS passed,
          count(*) FILTER (WHERE j.suite_id=b.suite_id AND j.tenant_id=b.tenant_id
            AND r.tenant_id=j.tenant_id AND r.run_id=j.run_id AND j.run_id=j.planned_run_id
            AND r.run_origin=j.run_origin AND j.run_origin='evaluation'
            AND j.claim_token IS NULL AND j.lease_until IS NULL
            AND j.status=CASE r.outcome WHEN 'passed' THEN 'completed' WHEN 'failed' THEN 'failed' WHEN 'unknown' THEN 'unknown' END
          )::int AS settled
        FROM (SELECT suite_id,case_id,tenant_id,run_id,run_origin,planned_run_id,claim_token,lease_until,status
              FROM agent_evaluation_case_jobs WHERE evaluation_run_id=b.id) j
        FULL JOIN (SELECT suite_id,case_id,tenant_id,run_id,run_origin,outcome
                   FROM agent_evaluation_results WHERE evaluation_run_id=b.id) r USING (suite_id,case_id)
      ) counts
      WHERE b.suite_id=s.id AND b.definition_id=$1 AND b.revision_id=$2 AND b.suite_version=s.content_version
        AND s.archived_at IS NULL AND b.status='completed' AND b.total_cases>0 AND b.finished_at IS NOT NULL
        AND b.cancel_requested_at IS NULL AND b.cancelled_at IS NULL
        AND counts.population=b.total_cases AND counts.settled=b.total_cases
      ORDER BY b.finished_at DESC,b.id DESC LIMIT 1
    ) e ON true WHERE g.definition_id=$1 ORDER BY g.suite_id`,
    [definitionId, revisionId],
  );
  return rows.map(
    ({ suite_version, batch_id, total_cases, passed, same_version, previous_version, ...rule }) => {
      const suiteVersion = Number(suite_version);
      if (batch_id !== null && total_cases !== null && passed !== null) {
        return {
          ...rule,
          suiteVersion,
          batchId: batch_id,
          passRate: passed / total_cases,
          state:
            passed * 10000 >= total_cases * rule.minimumPassRateBps ? "met" : "below_threshold",
        };
      }
      return {
        ...rule,
        suiteVersion,
        state: same_version ? "incomplete" : previous_version ? "stale" : "missing",
      };
    },
  );
}

export function unmetEvaluationGateWarnings(rules: EvaluationGateDecision[]) {
  return rules.flatMap(({ mode, state, ...rule }) =>
    mode === "warn" && state !== "met" ? [{ ...rule, mode, state }] : [],
  );
}

export function evaluationGateBlocks(rules: EvaluationGateDecision[]) {
  return rules.some((rule) => rule.mode === "block" && rule.state !== "met");
}
