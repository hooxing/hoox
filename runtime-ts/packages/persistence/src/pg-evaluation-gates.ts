import type { EvaluationGateDecision, EvaluationGateRule } from "@hoox/protocol";
import type { PoolClient } from "./postgres.js";

const policyColumns = `g.suite_id AS "suiteId",g.minimum_pass_rate_bps AS "minimumPassRateBps",g.mode`;

export async function readEvaluationGates(client: PoolClient, definitionId: string) {
  const result = await client.query<EvaluationGateRule>(
    `SELECT ${policyColumns} FROM agent_evaluation_gates g WHERE g.definition_id=$1 ORDER BY g.suite_id`,
    [definitionId],
  );
  return result.rows;
}

// 发布与规则替换都先锁 Agent，再按 ID 锁套件；批次终态不参与该锁序。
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
  // 证据与回退状态必须在同一数据库快照判定。只读取结果的结构列，不取断言或评审正文。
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
        SELECT count(*)::int AS total,count(*) FILTER (WHERE r.outcome='passed')::int AS passed,
          bool_or(r.outcome='cancelled') AS cancelled
        FROM agent_evaluation_results r WHERE r.evaluation_run_id=b.id AND r.suite_id=b.suite_id
      ) counts
      WHERE b.suite_id=s.id AND b.definition_id=$1 AND b.revision_id=$2 AND b.suite_version=s.content_version
        AND s.archived_at IS NULL AND b.status='completed' AND b.total_cases>0 AND b.finished_at IS NOT NULL
        AND b.cancel_requested_at IS NULL AND b.cancelled_at IS NULL AND counts.total=b.total_cases AND NOT counts.cancelled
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
