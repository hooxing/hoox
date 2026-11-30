import type { EvaluationMatrix } from "@hoox/protocol";
import { evaluationPage } from "./pg-evaluation-suites.js";
import type { PoolClient } from "./postgres.js";

type Row = EvaluationMatrix["rows"][number];

export const evaluationMatrixRowsSql = `WITH snapshots AS MATERIALIZED (
  SELECT j.case_id,j.batch_id,j.case_name,j.is_imported,j.outcome,j.score
  FROM unnest($1::text[]) AS selected(batch_id)
  JOIN admin_evaluation_matrix_cells j ON j.batch_id=selected.batch_id AND j.suite_id=$2
  WHERE ($5::text IS NULL OR j.case_id COLLATE "C">$5)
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
  SELECT case_id,
    (array_agg(case_name ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS name,
    (array_agg(is_imported ORDER BY (batch_id=$3) DESC,array_position($4::text[],batch_id)))[1] AS imported,
    jsonb_object_agg(batch_id,jsonb_strip_nulls(jsonb_build_object('batchId',batch_id,'outcome',outcome,
      'score',score,'change',change,'changeReason',reason,'canOpenDetail',true))) AS cells
  FROM compared GROUP BY case_id
  HAVING $6='all' OR ($6='regressed' AND bool_or(change='regressed'))
    OR ($6='changed' AND (count(*)<cardinality($1::text[]) OR bool_or(change<>'unchanged')))
  ORDER BY case_id COLLATE "C" LIMIT $7
)
SELECT * FROM page ORDER BY case_id COLLATE "C"`;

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
