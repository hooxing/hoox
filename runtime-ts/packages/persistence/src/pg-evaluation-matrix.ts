import type { EvaluationBatchSummary, EvaluationMatrix } from "@hoox/protocol";
import { evaluationPage } from "./pg-evaluation-suites.js";
import type { PoolClient } from "./postgres.js";

type Row = EvaluationMatrix["rows"][number];

// 行顺序与用例列表一致：按用例创建时间，并列时按标识。
export const evaluationMatrixRowsSql = `WITH snapshots AS MATERIALIZED (
  SELECT j.case_id,j.batch_id,j.case_name,j.is_imported,j.outcome,j.score,dialogue.turn_count,dialogue.stop_reason,
    (r.evidence_attempt_id<>'' AND r.assertion_results @> '[{"reasonCode":"local_grader_pending"}]'::jsonb) AS waiting_script,
    test_case.created_at AS position
  FROM unnest($1::text[]) AS selected(batch_id)
  JOIN admin_evaluation_matrix_cells j ON j.batch_id=selected.batch_id AND j.suite_id=$2
  LEFT JOIN admin_evaluation_turn_summary dialogue ON (dialogue.evaluation_run_id,dialogue.case_id)=(j.batch_id,j.case_id)
  JOIN agent_evaluation_cases test_case ON test_case.suite_id=$2 AND test_case.id=j.case_id
  LEFT JOIN agent_evaluation_results r ON r.evaluation_run_id=j.batch_id AND r.suite_id=j.suite_id AND r.case_id=j.case_id
  WHERE ($5::text IS NULL OR (test_case.created_at,test_case.id COLLATE "C")>(SELECT prior.created_at,prior.id COLLATE "C"
    FROM agent_evaluation_cases prior WHERE prior.suite_id=$2 AND prior.id=$5))
), compared AS (
  SELECT s.*,
  CASE
    WHEN s.batch_id=$3 THEN 'unchanged'
    WHEN b.outcome='passed' AND s.outcome='failed' THEN 'regressed'
    WHEN b.outcome='failed' AND s.outcome='passed' THEN 'improved'
    WHEN s.outcome IS DISTINCT FROM b.outcome THEN 'changed'
    ELSE 'unchanged'
  END AS change,
  CASE
    WHEN b.case_id IS NULL THEN 'coverage_change'
    WHEN b.outcome='passed' AND s.outcome='unknown' THEN 'passed_to_unknown'
    WHEN s.outcome IS DISTINCT FROM b.outcome THEN 'status_change'
  END AS reason
  FROM snapshots s LEFT JOIN snapshots b ON b.case_id=s.case_id AND b.batch_id=$3
), page AS (
  SELECT case_id,min(position) AS position,
    (array_agg(case_name ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS name,
    (array_agg(is_imported ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS imported,
    jsonb_object_agg(batch_id,jsonb_strip_nulls(jsonb_build_object('batchId',batch_id,'outcome',outcome,
      'turnCount',turn_count,'stopReason',stop_reason,'score',score,'waitingForScript',CASE WHEN waiting_script THEN true END,
      'change',change,'changeReason',reason,'canOpenDetail',true))) AS cells
  FROM compared GROUP BY case_id
  HAVING $6='all' OR ($6='regressed' AND bool_or(change='regressed'))
    OR ($6='changed' AND (count(*)<cardinality($1::text[]) OR bool_or(change<>'unchanged')))
  ORDER BY min(position),case_id COLLATE "C" LIMIT $7
)
SELECT * FROM page ORDER BY position,case_id COLLATE "C"`;

export async function readEvaluationMatrixRows(
  client: PoolClient,
  input: {
    suiteId: string;
    ids: string[];
    newestFirst: string[];
    baselineId: string;
    change: "all" | "changed" | "regressed";
    cursor?: string;
    limit: number;
  },
): Promise<Pick<EvaluationMatrix, "rows" | "nextCursor">> {
  const { suiteId, ids, newestFirst, baselineId, change, cursor, limit } = input;
  const page = evaluationPage(cursor, ["matrix", suiteId, ids, baselineId, change]);
  const { rows } = await client.query<{
    case_id: string;
    name: string;
    imported: boolean;
    cells: Record<string, Row["cells"][number]>;
  }>(evaluationMatrixRowsSql, [
    ids,
    suiteId,
    baselineId,
    newestFirst,
    page.after,
    change,
    limit + 1,
  ]);
  const nextCursor = rows.length > limit ? page.encode(rows[limit - 1]?.case_id ?? "") : undefined;
  return {
    rows: rows.slice(0, limit).map(({ case_id, name, imported, cells }) => ({
      caseId: case_id,
      ...(imported
        ? { imported: true as const, name: "[已脱敏导入用例]" as const }
        : { imported: false as const, name }),
      cells: ids.map((batchId): Row["cells"][number] => {
        const cell = Object.hasOwn(cells, batchId) ? cells[batchId] : undefined;
        if (cell) return cell;
        const lostCoverage = Object.hasOwn(cells, baselineId);
        return {
          batchId,
          outcome: "not_in_batch",
          change: lostCoverage ? "changed" : "unchanged",
          ...(lostCoverage ? { changeReason: "coverage_change" as const } : {}),
          canOpenDetail: false,
        };
      }),
    })),
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export async function readEvaluationMatrixComparisons(
  client: PoolClient,
  suiteId: string,
  ids: string[],
  baselineId: string,
) {
  const { rows } = await client.query<{
    batch_id: string;
    compared_cases: number;
    passed_difference: number;
    average_score_delta: number | null;
    passed_to_unknown_cases: number;
  }>(
    `SELECT candidate.batch_id,
       count(*) FILTER (WHERE baseline.outcome IN ('passed','failed')
         AND candidate.outcome IN ('passed','failed'))::int AS compared_cases,
       (count(*) FILTER (WHERE baseline.outcome='failed' AND candidate.outcome='passed')
        - count(*) FILTER (WHERE baseline.outcome='passed' AND candidate.outcome='failed'))::int AS passed_difference,
       avg(candidate.score-baseline.score) FILTER (
         WHERE NOT jsonb_path_exists(candidate_result.assertion_results,'$[*] ? (!exists(@.weight))')
         AND NOT jsonb_path_exists(baseline_result.assertion_results,'$[*] ? (!exists(@.weight))')
       )::float8 AS average_score_delta,
       count(*) FILTER (WHERE baseline.outcome='passed' AND candidate.outcome='unknown')::int AS passed_to_unknown_cases
     FROM admin_evaluation_matrix_cells candidate
     JOIN admin_evaluation_matrix_cells baseline ON baseline.suite_id=candidate.suite_id
       AND baseline.case_id=candidate.case_id AND baseline.batch_id=$3
     LEFT JOIN agent_evaluation_results candidate_result
       ON (candidate_result.evaluation_run_id,candidate_result.suite_id,candidate_result.case_id)=
          (candidate.batch_id,candidate.suite_id,candidate.case_id)
     LEFT JOIN agent_evaluation_results baseline_result
       ON (baseline_result.evaluation_run_id,baseline_result.suite_id,baseline_result.case_id)=
          (baseline.batch_id,baseline.suite_id,baseline.case_id)
     WHERE candidate.suite_id=$1 AND candidate.batch_id=ANY($2) AND candidate.batch_id<>$3
     GROUP BY candidate.batch_id`,
    [suiteId, ids, baselineId],
  );
  return new Map(rows.map((row) => [row.batch_id, row]));
}

export async function readEvaluationSampleGroups(
  client: PoolClient,
  batches: readonly { id: string; sample_group_id: string | null }[],
) {
  type Group = NonNullable<EvaluationBatchSummary["sampleGroup"]>;
  const ids = batches.filter((batch) => batch.sample_group_id !== null).map((batch) => batch.id);
  if (!ids.length) return new Map<string, Group>();
  const { rows } = await client.query<Group & { batchId: string }>(
    `WITH selected AS MATERIALIZED (
       SELECT id,suite_id,sample_group_id FROM agent_evaluation_runs WHERE id=ANY($1::text[])
     ), groups AS (
       SELECT b.suite_id,b.sample_group_id,count(*)::int AS repeats FROM agent_evaluation_runs b
       WHERE EXISTS(SELECT 1 FROM selected s WHERE (s.suite_id,s.sample_group_id)=(b.suite_id,b.sample_group_id))
       GROUP BY b.suite_id,b.sample_group_id
     ), cases AS (
       SELECT c.suite_id,c.sample_group_id,c.case_id,count(*) FILTER (WHERE c.outcome='passed') AS passes
       FROM admin_evaluation_sample_group_cases c JOIN groups g USING(suite_id,sample_group_id)
       GROUP BY c.suite_id,c.sample_group_id,c.case_id HAVING bool_or(c.required)
     ), counts AS (
       SELECT g.suite_id,g.sample_group_id,g.repeats,
         count(c.case_id)::int AS required_cases,count(*) FILTER (WHERE c.passes>0)::int AS at_least_once,
         count(*) FILTER (WHERE c.passes=g.repeats)::int AS every_time
       FROM groups g LEFT JOIN cases c USING(suite_id,sample_group_id)
       GROUP BY g.suite_id,g.sample_group_id,g.repeats
     ) SELECT s.id AS "batchId",repeats AS "repeatCount",required_cases AS "requiredCases",
         at_least_once AS "passedAtLeastOnceCases",every_time AS "passedEveryTimeCases"
       FROM selected s JOIN counts USING(suite_id,sample_group_id)`,
    [ids],
  );
  return new Map(rows.map(({ batchId, ...group }) => [batchId, group]));
}

export async function readEvaluationSampleRates(
  client: PoolClient,
  suiteId: string,
  caseIds: string[],
  sampleGroupIds: string[],
) {
  const rates = new Map<string, NonNullable<Row["sampleRates"]>>();
  if (!caseIds.length || !sampleGroupIds.length) return rates;
  // 比较列可以只含组内的部分样本。逐题通过率使用该组全部样本的结算状态。
  const { rows } = await client.query<
    Omit<NonNullable<Row["sampleRates"]>[number], "passRate"> & { caseId: string }
  >(
    `SELECT c.case_id AS "caseId",b.sample_group_id AS "sampleGroupId",
       count(*)::int AS selected,
       count(*) FILTER (WHERE c.outcome='passed')::int AS passed,
       count(*) FILTER (WHERE c.outcome='failed')::int AS failed,
       count(*) FILTER (WHERE c.outcome='unknown')::int AS unknown,
       count(*) FILTER (WHERE c.outcome='cancelled')::int AS cancelled,
       count(*) FILTER (WHERE c.outcome IN ('queued','running'))::int AS pending
       FROM agent_evaluation_runs b
       JOIN admin_evaluation_matrix_cells c ON c.batch_id=b.id AND c.suite_id=b.suite_id
       WHERE b.suite_id=$1 AND b.sample_group_id=ANY($2) AND c.case_id=ANY($3)
       GROUP BY c.case_id,b.sample_group_id ORDER BY c.case_id,b.sample_group_id`,
    [suiteId, sampleGroupIds, caseIds],
  );
  for (const { caseId, ...row } of rows) {
    const judged = row.passed + row.failed;
    const rate = { ...row, passRate: judged ? row.passed / judged : null };
    const existing = rates.get(caseId);
    if (existing) existing.push(rate);
    else rates.set(caseId, [rate]);
  }
  return rates;
}
