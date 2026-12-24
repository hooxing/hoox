import type { EvaluationMatrix } from "@hoox/protocol";
import { evaluationPage } from "./pg-evaluation-suites.js";
import type { PoolClient } from "./postgres.js";

type Row = EvaluationMatrix["rows"][number];

// 行顺序与用例列表一致：按用例创建时间，并列时按标识。
export const evaluationMatrixRowsSql = `WITH snapshots AS MATERIALIZED (
  SELECT j.case_id,j.batch_id,j.case_name,j.is_imported,j.outcome,j.score,test_case.created_at AS position
  FROM unnest($1::text[]) AS selected(batch_id)
  JOIN admin_evaluation_matrix_cells j ON j.batch_id=selected.batch_id AND j.suite_id=$2
  JOIN agent_evaluation_cases test_case ON test_case.suite_id=$2 AND test_case.id=j.case_id
  WHERE ($5::text IS NULL OR (test_case.created_at,test_case.id COLLATE "C")>(SELECT prior.created_at,prior.id COLLATE "C"
    FROM agent_evaluation_cases prior WHERE prior.suite_id=$2 AND prior.id=$5))
), compared AS (
  SELECT s.*,
  CASE
    WHEN s.batch_id=$3 THEN 'unchanged'
    WHEN b.outcome='passed' AND s.outcome IN ('failed','unknown') THEN 'regressed'
    WHEN s.outcome='passed' AND b.outcome IN ('failed','unknown') THEN 'improved'
    WHEN s.outcome='passed' AND b.outcome='passed' AND b.score-s.score>0.15 THEN 'regressed'
    WHEN s.outcome='passed' AND b.outcome='passed' AND s.score-b.score>0.15 THEN 'improved'
    WHEN s.outcome IS DISTINCT FROM b.outcome THEN 'changed'
    ELSE 'unchanged'
  END AS change,
  CASE
    WHEN b.case_id IS NULL THEN 'coverage_change'
    WHEN s.outcome IS DISTINCT FROM b.outcome THEN 'status_change'
    WHEN s.outcome='passed' AND b.outcome='passed' AND b.score-s.score>0.15 THEN 'score_drop'
    WHEN s.outcome='passed' AND b.outcome='passed' AND s.score-b.score>0.15 THEN 'score_gain'
  END AS reason
  FROM snapshots s LEFT JOIN snapshots b ON b.case_id=s.case_id AND b.batch_id=$3
), page AS (
  SELECT case_id,min(position) AS position,
    (array_agg(case_name ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS name,
    (array_agg(is_imported ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS imported,
    jsonb_object_agg(batch_id,jsonb_strip_nulls(jsonb_build_object('batchId',batch_id,'outcome',outcome,
      'score',score,'change',change,'changeReason',reason,'canOpenDetail',true))) AS cells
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
