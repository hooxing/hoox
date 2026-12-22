import { type CliRunAccess, fullScreeningVersion } from "@hoox/admin-control";
import type { RunScreeningTrend, RunScreeningTrendQuery } from "@hoox/protocol";
import type { PoolClient } from "pg";
import { cliRunAccessPredicate } from "./cli-user-app-run-scope.js";

type Series = RunScreeningTrend["versions"][number];
type Day = Series["days"][number];

function totals(days: readonly Day[]): Series["counts"] {
  const counts = {
    eligible: 0,
    screened: 0,
    full: 0,
    completionApplicable: 0,
    completionJudged: 0,
    completed: 0,
    constraintsJudged: 0,
    violations: 0,
    factsJudged: 0,
    conflicts: 0,
  };
  const qualityBands = [0, 0, 0, 0, 0];
  for (const day of days) {
    for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += day[key];
    day.qualityBands.forEach((n, index) => {
      qualityBands[index] = (qualityBands[index] ?? 0) + n;
    });
  }
  return { ...counts, qualityBands };
}

export async function readScreeningTrends(
  client: PoolClient,
  tenantId: string,
  query: RunScreeningTrendQuery,
  cliRunAccess?: CliRunAccess,
): Promise<RunScreeningTrend> {
  const to = new Date();
  const from = new Date(to);
  from.setUTCHours(0, 0, 0, 0);
  from.setUTCDate(from.getUTCDate() - ((query.days ?? 30) - 1));
  const version = query.questionSetVersion ?? fullScreeningVersion;
  const result = await client.query<{
    definition_id: string | null;
    revision_id: string | null;
    agent_name: string | null;
    revision: number | null;
    total_versions: number;
    days: Day[];
    categories: Series["categories"];
  }>(
    `WITH matched AS MATERIALIZED (
      SELECT run.agent_definition_id AS definition_id,run.agent_revision_id AS revision_id,
        (run.created_at AT TIME ZONE 'UTC')::date AS run_day,
        result.run_id IS NOT NULL AND (result.review IS NOT NULL OR
          (result.machine IS NOT NULL AND NOT (result.machine ? 'failure'))) AS screened,
        CASE WHEN result.machine #>> '{metrics,questionSetVersion}'=$6 AND NOT (result.machine ? 'failure')
          THEN result.machine->'metrics' END AS metrics,
        COALESCE(result.review->>'category',result.machine->>'category') AS category
      FROM admin_run_screening_terminal_runs run
      LEFT JOIN run_screening_results result ON result.tenant_id=run.tenant_id
        AND result.run_id=run.run_id AND result.state='done'
      WHERE run.tenant_id=$1 AND run.created_at >= $2 AND run.created_at <= $3
        AND ($4::text IS NULL OR run.agent_definition_id=$4)
        AND ($5::text IS NULL OR run.origin=$5)
        ${cliRunAccessPredicate(cliRunAccess, "run.tenant_id", "run.run_id")}
    ), versions AS (
      SELECT definition_id,revision_id,count(*) OVER ()::int AS total_versions,
        count(metrics)::int AS full_count, count(*)::int AS eligible
      FROM matched GROUP BY definition_id,revision_id
      ORDER BY full_count DESC,eligible DESC,definition_id,revision_id LIMIT 40
    ), selected AS MATERIALIZED (
      SELECT v.definition_id,v.revision_id,m.run_day,m.screened,m.metrics,m.category
      FROM versions v JOIN matched m ON m.definition_id IS NOT DISTINCT FROM v.definition_id
        AND m.revision_id IS NOT DISTINCT FROM v.revision_id
    ), daily AS (
      SELECT s.definition_id,s.revision_id,s.run_day,
        count(*)::int AS eligible,count(*) FILTER(WHERE screened)::int AS screened,
        count(metrics)::int AS full_count,
        count(metrics) FILTER(WHERE COALESCE(metrics->>'expectedOutcome','deliver')='deliver')::int AS completion_applicable,
        count(*) FILTER(WHERE metrics->>'expectedOutcome'='deliver'
          AND jsonb_typeof(metrics->'completed')='boolean')::int AS completion_judged,
        count(*) FILTER(WHERE metrics->>'expectedOutcome'='deliver' AND metrics->>'completed'='true')::int AS completed,
        ARRAY[
          count(*) FILTER(WHERE quality.band=0)::int, count(*) FILTER(WHERE quality.band=1)::int,
          count(*) FILTER(WHERE quality.band=2)::int, count(*) FILTER(WHERE quality.band=3)::int,
          count(*) FILTER(WHERE quality.band=4)::int
        ] AS quality_bands,
        count(*) FILTER(WHERE metrics ? 'constraints')::int AS constraints_judged,
        count(*) FILTER(WHERE metrics->>'constraints' IN ('history','current','agent'))::int AS violations,
        count(*) FILTER(WHERE metrics ? 'facts')::int AS facts_judged,
        count(*) FILTER(WHERE metrics->>'facts'='conflict')::int AS conflicts
      FROM selected s
      LEFT JOIN LATERAL (
        SELECT (level.ordinal-1)::int AS band
        FROM jsonb_array_elements(s.metrics #> '{replyQuality,levels}') WITH ORDINALITY AS level(probability,ordinal)
        ORDER BY level.probability DESC,level.ordinal LIMIT 1
      ) quality ON true
      GROUP BY s.definition_id,s.revision_id,s.run_day
    ), categories AS (
      SELECT definition_id,revision_id,jsonb_object_agg(category,n) AS category_counts
      FROM (
        SELECT definition_id,revision_id,category,count(*)::int AS n
        FROM selected WHERE metrics IS NOT NULL AND category NOT IN ('no_issue','insufficient_evidence')
        GROUP BY definition_id,revision_id,category
      ) counted GROUP BY definition_id,revision_id
    )
    SELECT v.definition_id,v.revision_id,v.total_versions,
      NULLIF(left(btrim(rev.content->>'displayName'),256),'') AS agent_name,
      rev.revision::float8 AS revision,
      COALESCE(c.category_counts,'{}'::jsonb) AS categories,
      (
        SELECT jsonb_agg(jsonb_build_object(
          'date',d.run_day,'eligible',d.eligible,'screened',d.screened,'full',d.full_count,
          'completionApplicable',d.completion_applicable,'completionJudged',d.completion_judged,
          'completed',d.completed,'qualityBands',d.quality_bands,
          'constraintsJudged',d.constraints_judged,'violations',d.violations,
          'factsJudged',d.facts_judged,'conflicts',d.conflicts
        ) ORDER BY d.run_day)
        FROM daily d WHERE d.definition_id IS NOT DISTINCT FROM v.definition_id
          AND d.revision_id IS NOT DISTINCT FROM v.revision_id
      ) AS days
    FROM versions v
    LEFT JOIN agent_revisions rev ON rev.definition_id=v.definition_id AND rev.id=v.revision_id
    LEFT JOIN categories c ON c.definition_id IS NOT DISTINCT FROM v.definition_id
      AND c.revision_id IS NOT DISTINCT FROM v.revision_id
    ORDER BY v.full_count DESC,v.eligible DESC,v.definition_id,v.revision_id`,
    [tenantId, from, to, query.agentDefinitionId ?? null, query.origin ?? null, version],
  );
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    questionSetVersion: version,
    totalVersions: result.rows[0]?.total_versions ?? 0,
    versions: result.rows.map((row) => ({
      agentDefinitionId: row.definition_id,
      agentRevisionId: row.revision_id,
      agentName: row.agent_name,
      revision: row.revision,
      counts: totals(row.days),
      days: row.days,
      categories: row.categories,
    })),
  };
}
