import { randomUUID } from "node:crypto";
import {
  AdminControlServiceError,
  type CliRunAccess,
  type EvaluationAssertionResult,
  EvaluationRedesignError,
  evaluationFieldError,
  summarizeEvaluationAssertions,
  validateEvaluationAssertions,
  validateEvaluationScoreRubrics,
} from "@hoox/admin-control";
import { digestCanonical } from "@hoox/domain";
import type {
  AgentRevisionContentDto,
  EvaluationBatchSummary,
  EvaluationImportCaseRequest,
  EvaluationImportCaseResult,
  EvaluationImportPreview,
  EvaluationImportSourceRunPage,
  EvaluationImportSourceRunsQuery,
  EvaluationImportTurnItem,
  EvaluationRedesignRequest,
  EvaluationReviewerModel,
  EvaluationReviewerModelOption,
  EvaluationReviewerModelOptions,
  EvaluationRunSummary,
  EvaluationSuite,
} from "@hoox/protocol";
import { evaluationMaxRepeats } from "@hoox/protocol";
import {
  type CliCaseAccess,
  cliCaseSourcePredicate,
  setCliRunAccess,
} from "./cli-user-app-run-scope.js";
import { PersistenceError } from "./errors.js";
import type { EvaluationAttachmentProxyPort } from "./pg-evaluation-attachment-proxy.js";
import { PgEvaluationDetails } from "./pg-evaluation-details.js";
import {
  evaluationReplayColumn,
  importCaseFromRealRun,
  listThreadTurnsForEvaluationImport,
  previewRunForEvaluationImport,
  readProtectedEvaluationAttachment,
  reclaimReleasedEvaluationBlobs,
  resolveActiveEvaluationContentAccess,
  resolveEvaluationActorRole,
  searchFormalRunsForEvaluationImport,
  stageReleasedEvaluationBlobs,
} from "./pg-evaluation-import.js";
import { draftRunCases, importRunCases } from "./pg-evaluation-import-batch.js";
import {
  readEvaluationMatrixComparisons,
  readEvaluationMatrixRows,
  readEvaluationSampleGroups,
  readEvaluationSampleRates,
} from "./pg-evaluation-matrix.js";
import { approvedReviewerModel, reviewerConfiguration } from "./pg-evaluation-reviewer-config.js";
import {
  type EvaluationData,
  evaluationBatchStatusSql,
  evaluationCommand,
  evaluationPage,
  lockEvaluationSuite,
  PgIndependentEvaluationSuites,
  requireEvaluationRole,
} from "./pg-evaluation-suites.js";
import type { Pool, PoolClient } from "./postgres.js";
import { withTransaction } from "./postgres.js";

const stagingCleanupIntervalMs = 10_000;

async function authorized(client: PoolClient, actorUserId: string): Promise<void> {
  const role = await resolveEvaluationActorRole(client, actorUserId);
  if (role === undefined) throw new AdminControlServiceError("NOT_AUTHORIZED");
}

type LaunchInput = EvaluationRedesignRequest<"launchBatches">["body"];
type Target = LaunchInput["targets"][number];
type RunInput = Target & {
  readonly id: string;
  readonly suiteId: string;
  readonly maxConcurrency: number;
  readonly caseIds?: readonly string[];
  readonly sampleGroupId?: string;
};

type BatchRow = {
  id: string;
  definition_id: string;
  revision_id: string;
  revision_status: TargetStatus;
  suite_id: string;
  sample_group_id: string | null;
  suite_version: string;
  status: EvaluationBatchSummary["status"];
  max_concurrency: number;
  total_cases: number;
  passed_cases: number;
  failed_cases: number;
  unknown_cases: number;
  scored_cases: number;
  average_score: number | null;
  cancelled_cases: number;
  created_at: Date;
  finished_at: Date | null;
  cancel_requested_at: Date | null;
};
type TargetStatus = EvaluationBatchSummary["target"]["revisionStatus"];
type HistoryBatch = EvaluationData<"listAgentBatches">["items"][number];
type HistoryBatchRow = Omit<BatchRow, "cancelled_cases" | "max_concurrency"> & {
  suite_name: string;
  revision: string;
  case_set_digest?: string | null;
  samples: HistoryBatch["samples"] | null;
};
type UsageRow = {
  population: string;
  token_samples: string;
  cost_samples: string;
  latency_samples: string;
  input_tokens: string | null;
  output_tokens: string | null;
  cache_read_tokens: string | null;
  latency: string | null;
  costs: EvaluationBatchSummary["metrics"]["runUsage"]["costs"];
};
const scoreColumns = `scores.scored_cases,scores.average_score`;
const scoreJoin = `LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE outcome='scored')::int AS scored_cases,
  avg(score)::float8 AS average_score FROM agent_evaluation_results r WHERE r.evaluation_run_id=b.id AND r.suite_id=b.suite_id) scores ON true`;
const batchProjection = `SELECT b.id,b.definition_id,b.revision_id,b.suite_id,b.suite_version,${evaluationBatchStatusSql("b")} AS status,b.max_concurrency,
  b.total_cases,b.passed_cases,b.failed_cases,b.unknown_cases,b.cancel_requested_at,b.created_at,b.finished_at,
  ${scoreColumns},
  to_jsonb(b)->>'sample_group_id' AS sample_group_id,
  CASE WHEN revoked.revision_id IS NOT NULL THEN 'revoked' ELSE r.status END AS revision_status,
  (SELECT count(*)::int FROM agent_evaluation_case_jobs j WHERE j.evaluation_run_id=b.id AND j.status='cancelled') AS cancelled_cases
  FROM agent_evaluation_runs b JOIN agent_revisions r ON r.id=b.revision_id AND r.definition_id=b.definition_id
  LEFT JOIN agent_revision_revocations revoked ON revoked.revision_id=b.revision_id ${scoreJoin}`;
const historyBatchColumns = `b.id,b.definition_id,b.revision_id,b.suite_id,b.suite_version,
  ${evaluationBatchStatusSql("b")} AS status,b.total_cases,b.passed_cases,b.failed_cases,b.unknown_cases,
  b.cancel_requested_at,b.created_at,b.finished_at,b.sample_group_id,
  ${scoreColumns},
  CASE WHEN revoked.revision_id IS NOT NULL THEN 'revoked' ELSE r.status END AS revision_status,
  r.revision::text,suite.name AS suite_name,
  (SELECT jsonb_agg(jsonb_build_object('batchId',run.id,'passedCases',run.passed_cases,
    'totalCases',run.total_cases,'status',${evaluationBatchStatusSql("run")}) ORDER BY run.created_at,run.id)
   FROM agent_evaluation_runs run WHERE run.suite_id=b.suite_id AND run.sample_group_id=b.sample_group_id) AS samples`;
// 仅按套件取最新比较时才聚合题目集合摘要，避免普通历史与轮询重复扫描作业表。
const latestPerSuiteBatchColumns = `${historyBatchColumns},
  COALESCE(
    (SELECT md5(string_agg(j.case_id,',' ORDER BY j.case_id)) FROM agent_evaluation_case_jobs j WHERE j.evaluation_run_id=b.id),
    (SELECT md5(string_agg(res.case_id,',' ORDER BY res.case_id)) FROM agent_evaluation_results res WHERE res.evaluation_run_id=b.id)
  ) AS case_set_digest`;
const historyBatchJoins = `JOIN agent_evaluation_suites suite ON suite.id=b.suite_id
  JOIN agent_revisions r ON r.id=b.revision_id AND r.definition_id=b.definition_id
  LEFT JOIN agent_revision_revocations revoked ON revoked.revision_id=b.revision_id ${scoreJoin}`;

function historyBatch(row: HistoryBatchRow): HistoryBatch {
  return {
    batchId: row.id,
    suiteId: row.suite_id,
    suiteName: row.suite_name,
    suiteVersion: Number(row.suite_version),
    target: {
      definitionId: row.definition_id,
      revisionId: row.revision_id,
      revisionStatus: row.revision_status,
    },
    revision: Number(row.revision),
    status: row.status,
    totalCases: row.total_cases,
    passedCases: row.passed_cases,
    failedCases: row.failed_cases,
    unknownCases: row.unknown_cases,
    scoredCases: row.scored_cases,
    averageScore: row.average_score,
    passRate: evaluationPassRate(row.passed_cases, row.failed_cases),
    canCancel:
      row.cancel_requested_at === null && (row.status === "queued" || row.status === "running"),
    createdAt: row.created_at.toISOString(),
    ...(row.finished_at ? { finishedAt: row.finished_at.toISOString() } : {}),
    ...(row.case_set_digest ? { caseSetDigest: row.case_set_digest } : {}),
    ...(row.sample_group_id && row.samples
      ? { sampleGroupId: row.sample_group_id, samples: row.samples }
      : {}),
  };
}

const usageProjection = `, currency_cost AS (SELECT n,currency,sum(cost)::text AS amount FROM facts WHERE cost IS NOT NULL AND currency IS NOT NULL GROUP BY n,currency)
  SELECT n,population, count(input_tokens)::text AS token_samples,count(cost)::text AS cost_samples,count(latency_ms)::text AS latency_samples,
    sum(input_tokens)::text AS input_tokens,sum(output_tokens)::text AS output_tokens,sum(cache_read_tokens)::text AS cache_read_tokens,
    avg(latency_ms)::text AS latency,COALESCE((SELECT jsonb_agg(jsonb_build_object('currency',currency,'amount',amount) ORDER BY currency) FROM currency_cost f WHERE f.n=facts.n),'[]'::jsonb) AS costs
  FROM facts GROUP BY n,population`;
function coverage(
  samples: number,
  population: number,
): EvaluationBatchSummary["metrics"]["latencyCoverage"] {
  return {
    state: samples === 0 ? "missing" : samples === population ? "complete" : "partial",
    samples,
    population,
  };
}
function usage(
  row: UsageRow | undefined,
  population: number,
): EvaluationBatchSummary["metrics"]["runUsage"] {
  const tokens =
    row?.input_tokens === null || row?.input_tokens === undefined
      ? null
      : {
          input: Number(row.input_tokens),
          output: Number(row.output_tokens),
          cacheRead: Number(row.cache_read_tokens ?? 0),
        };
  const safeTokens = tokens && Object.values(tokens).every(Number.isSafeInteger) ? tokens : null;
  return {
    tokens: safeTokens,
    tokenCoverage: coverage(safeTokens ? Number(row?.token_samples ?? 0) : 0, population),
    costs: row?.costs ?? [],
    costCoverage: coverage(Number(row?.cost_samples ?? 0), population),
  };
}
/**
 * 批次有未执行的用例、本批没有 Run 在执行、且发起人个人空间的执行数已达单用户上限时，
 * 返回该上限。其他情况（含全平台评测槽已满）原因不明，不返回。只回答发起人本人的批次。
 */
async function readUserRunLimitWaits(
  client: PoolClient,
  rows: BatchRow[],
): Promise<ReadonlyMap<string, number>> {
  const ids = rows
    .filter(
      (row) =>
        row.cancel_requested_at === null && (row.status === "queued" || row.status === "running"),
    )
    .map((row) => row.id);
  if (ids.length === 0) return new Map();
  const result = await client.query<{ id: string; run_limit: number }>(
    `SELECT b.id,settings.run_limit
       FROM agent_evaluation_runs b
      CROSS JOIN (
        SELECT (revision.configuration->>'userMaxConcurrentRunsPerTenant')::int AS run_limit
          FROM admin_control_active_configs active
          JOIN admin_control_config_revisions revision
            ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
           AND revision.revision=active.revision
         WHERE active.object_kind='runtime_settings' AND active.object_key='global'
      ) settings
      WHERE b.id=ANY($1::text[]) AND b.created_by=current_setting('app.user_id',true)
        AND EXISTS (
          SELECT 1 FROM agent_evaluation_case_jobs job
            LEFT JOIN admin_run_directory run
              ON run.tenant_id=job.tenant_id AND run.run_id=COALESCE(job.run_id,job.planned_run_id)
           WHERE job.evaluation_run_id=b.id AND job.status IN ('queued','starting','running')
             AND (job.status='queued' OR run.status='queued'))
        AND NOT EXISTS (
          SELECT 1 FROM agent_evaluation_case_jobs job
            JOIN admin_run_directory run
              ON run.tenant_id=job.tenant_id AND run.run_id=COALESCE(job.run_id,job.planned_run_id)
           WHERE job.evaluation_run_id=b.id AND run.status='running')
        AND (SELECT count(*) FROM admin_run_directory run
              WHERE run.tenant_id=b.tenant_id AND run.status='running')>=settings.run_limit`,
    [ids],
  );
  return new Map(result.rows.map((row) => [row.id, row.run_limit]));
}

async function summarizeBatches(
  client: PoolClient,
  rows: BatchRow[],
  caseId?: string,
): Promise<EvaluationBatchSummary[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  await client.query("SELECT set_config('app.evaluation_usage_batch_ids',$1,true)", [
    ids.join(","),
  ]);
  const run = await client.query<UsageRow & { n: string }>(
    `WITH facts AS MATERIALIZED (
      SELECT u.evaluation_run_id AS n,count(*) OVER (PARTITION BY u.evaluation_run_id) + CASE WHEN $2::text IS NULL THEN b.total_cases-(SELECT count(*) FROM agent_evaluation_case_jobs j WHERE j.evaluation_run_id=b.id AND j.run_id IS NOT NULL) ELSE 0 END AS population,
        CASE WHEN u.output_tokens IS NOT NULL AND u.cache_read_tokens IS NOT NULL THEN u.input_tokens END AS input_tokens,
        CASE WHEN u.input_tokens IS NOT NULL AND u.cache_read_tokens IS NOT NULL THEN u.output_tokens END AS output_tokens,
        CASE WHEN u.input_tokens IS NOT NULL AND u.output_tokens IS NOT NULL THEN u.cache_read_tokens END AS cache_read_tokens,
        u.cost,u.currency,u.latency_ms
      FROM admin_evaluation_selected_run_usage u JOIN agent_evaluation_runs b ON b.id=u.evaluation_run_id AND b.tenant_id=u.tenant_id
      WHERE b.id=ANY($1::text[]) AND ($2 IS NULL OR u.case_id=$2)) ${usageProjection}`,
    [ids, caseId ?? null],
  );
  const review = await client.query<UsageRow & { n: string }>(
    `WITH facts AS MATERIALIZED (
      SELECT evaluation_run_id AS n,count(*) OVER (PARTITION BY evaluation_run_id) AS population,input_tokens,output_tokens,
        0 AS cache_read_tokens,currency,cost,NULL::numeric AS latency_ms FROM admin_evaluation_review_usage
      WHERE evaluation_run_id=ANY($1::text[]) AND ($2::text IS NULL OR case_id=$2)) ${usageProjection}`,
    [ids, caseId ?? null],
  );
  const waits = await readUserRunLimitWaits(client, rows);
  const sampleGroups = await readEvaluationSampleGroups(client, rows);
  const runById = new Map(run.rows.map((row) => [row.n, row]));
  const reviewById = new Map(review.rows.map((row) => [row.n, row]));
  return rows.map((row) => {
    const runUsage = runById.get(row.id);
    const population = Number(runUsage?.population ?? (caseId === undefined ? row.total_cases : 1));
    const reviewUsage = reviewById.get(row.id);
    const sampleGroup = sampleGroups.get(row.id);
    return {
      batchId: row.id,
      suiteId: row.suite_id,
      suiteVersion: Number(row.suite_version),
      ...(row.sample_group_id ? { sampleGroupId: row.sample_group_id } : {}),
      ...(sampleGroup ? { sampleGroup } : {}),
      target: {
        definitionId: row.definition_id,
        revisionId: row.revision_id,
        revisionStatus: row.revision_status,
      },
      status: row.status,
      maxConcurrency: row.max_concurrency,
      totalCases: row.total_cases,
      passedCases: row.passed_cases,
      failedCases: row.failed_cases,
      unknownCases: row.unknown_cases,
      scoredCases: row.scored_cases,
      averageScore: row.average_score,
      cancelledCases: row.cancelled_cases,
      passRate: evaluationPassRate(row.passed_cases, row.failed_cases),
      createdAt: row.created_at.toISOString(),
      ...(row.finished_at ? { finishedAt: row.finished_at.toISOString() } : {}),
      canCancel:
        row.cancel_requested_at === null && (row.status === "queued" || row.status === "running"),
      ...(waits.has(row.id)
        ? { waitReason: { code: "user_run_limit" as const, limit: waits.get(row.id) as number } }
        : {}),
      metrics: {
        runUsage: usage(runUsage, population),
        reviewUsage: usage(reviewUsage, Number(reviewUsage?.population ?? 0)),
        averageLatencyMs: runUsage?.latency == null ? null : Number(runUsage.latency),
        latencyCoverage: coverage(Number(runUsage?.latency_samples ?? 0), population),
      },
    };
  });
}

type Metric = EvaluationBatchSummary["metrics"];

function combineEvaluationMetrics(samples: Metric[]): Metric | null {
  const sumCoverage = (items: Metric["latencyCoverage"][]) =>
    coverage(
      items.reduce((count, item) => count + item.samples, 0),
      items.reduce((count, item) => count + item.population, 0),
    );
  function summarizeUsage(items: Metric["runUsage"][]): Metric["runUsage"] {
    const tokenCoverage = sumCoverage(items.map((item) => item.tokenCoverage));
    const tokenValues = items.flatMap((item) => (item.tokens ? [item.tokens] : []));
    const tokens = tokenValues.reduce(
      (sum, item) => ({
        input: sum.input + item.input,
        output: sum.output + item.output,
        cacheRead: sum.cacheRead + item.cacheRead,
      }),
      { input: 0, output: 0, cacheRead: 0 },
    );
    const safeTokens =
      tokenValues.length && Object.values(tokens).every(Number.isSafeInteger) ? tokens : null;
    const totals = new Map<string, { whole: bigint; precision: number }>();
    for (const { currency, amount } of items.flatMap((item) => item.costs)) {
      const [whole, fraction = ""] = amount.split(".");
      const prior = totals.get(currency);
      const precision = Math.max(prior?.precision ?? 0, fraction.length);
      const scaled =
        (prior?.whole ?? 0n) * 10n ** BigInt(precision - (prior?.precision ?? 0)) +
        BigInt(`${whole}${fraction.padEnd(precision, "0")}`);
      totals.set(currency, { whole: scaled, precision });
    }
    const costs = [...totals]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, total]) => {
        const digits = total.whole.toString().padStart(total.precision + 1, "0");
        return {
          currency,
          amount: total.precision
            ? `${digits.slice(0, -total.precision)}.${digits.slice(-total.precision)}`
            : digits,
        };
      });
    return {
      tokens: safeTokens,
      tokenCoverage: safeTokens ? tokenCoverage : coverage(0, tokenCoverage.population),
      costs,
      costCoverage: sumCoverage(items.map((item) => item.costCoverage)),
    };
  }
  const latencyCoverage = sumCoverage(samples.map((item) => item.latencyCoverage));
  const latencySum = samples.reduce(
    (sum, item) => sum + (item.averageLatencyMs ?? 0) * item.latencyCoverage.samples,
    0,
  );
  const runUsage = summarizeUsage(samples.map((item) => item.runUsage));
  const reviewUsage = summarizeUsage(samples.map((item) => item.reviewUsage));
  if (
    !latencyCoverage.samples &&
    !runUsage.tokenCoverage.samples &&
    !runUsage.costCoverage.samples &&
    !reviewUsage.tokenCoverage.samples &&
    !reviewUsage.costCoverage.samples
  )
    return null;
  return {
    runUsage,
    reviewUsage,
    averageLatencyMs: latencyCoverage.samples ? latencySum / latencyCoverage.samples : null,
    latencyCoverage,
  };
}

export class PgEvaluationRepository {
  readonly independent: PgIndependentEvaluationSuites;
  private lastStagingCleanupAt = 0;

  constructor(
    private readonly pool: Pool,
    private readonly attachmentProxy?: EvaluationAttachmentProxyPort,
  ) {
    this.independent = new PgIndependentEvaluationSuites(pool, attachmentProxy);
  }

  close(): void {
    this.attachmentProxy?.close?.();
  }

  async listReviewerModels(actorUserId: string): Promise<EvaluationReviewerModelOptions> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      if (!contentAccess) return { contentAccess: false, models: [] };
      const result = await client.query<{
        provider_key: string;
        provider_revision: number;
        provider_digest: string;
        configuration: unknown;
      }>(
        `SELECT active.object_key AS provider_key,active.revision AS provider_revision,
                revision.configuration_digest AS provider_digest,revision.configuration
           FROM admin_control_active_configs active
           JOIN admin_control_config_revisions revision
             ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
            AND revision.revision=active.revision
          WHERE active.object_kind='model_provider'
          ORDER BY active.object_key`,
      );
      const models = result.rows.flatMap((row) => {
        const { models, hasCredential } = reviewerConfiguration(row.configuration);
        if (!hasCredential) return [];
        return models.flatMap((candidate): EvaluationReviewerModelOption[] => {
          return candidate.enabled === true && typeof candidate.id === "string"
            ? [
                {
                  mode: "pinned",
                  providerKey: row.provider_key,
                  providerRevision: Number(row.provider_revision),
                  providerDigest: row.provider_digest,
                  modelId: candidate.id,
                },
              ]
            : [];
        });
      });
      return { contentAccess, models };
    });
  }

  async listSuites(actorUserId: string, definitionId: string): Promise<readonly EvaluationSuite[]> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const account = await client.query(
        "SELECT 1 FROM admin_evaluation_executor_scope WHERE user_id=$1",
        [actorUserId],
      );
      if (!account.rowCount) throw new AdminControlServiceError("NOT_AUTHORIZED");
      // 正文语句必须看到此前已提交的撤权；只解封本语句实际写入审计的来源。
      const result = await client.query<{ suite: EvaluationSuite; content_access: boolean }>(
        `WITH content_access AS MATERIALIZED (
           SELECT EXISTS (
             SELECT 1 FROM platform_control_operators actor
              JOIN user_accounts account ON account.user_id=actor.user_id AND account.status='active'
              WHERE actor.user_id=$2 AND actor.status='active' AND actor.role='admin'
           ) AS allowed
         ), audited AS (
           INSERT INTO admin_run_content_access_audits(
             audit_id, actor_user_id, tenant_id, run_id, query_summary, returned_run_count
           )
           SELECT 'eval_audit_' || gen_random_uuid()::text, $2, test_case.source_tenant_id,
                  test_case.source_run_id, jsonb_build_object(
                    'reason','评测正文读取','definitionId',suite.definition_id,'suiteId',suite.id,
                    'threadId',test_case.source_thread_id,'importAuditId',test_case.import_audit_id
                  ), 1
             FROM admin_evaluation_case_projection test_case
             JOIN agent_evaluation_suites suite ON suite.id=test_case.suite_id
             CROSS JOIN content_access
            WHERE suite.definition_id=$1 AND suite.archived_at IS NULL AND content_access.allowed AND test_case.is_imported
              AND EXISTS (SELECT 1 FROM agent_evaluation_cases c WHERE c.id=test_case.id AND c.removed_at IS NULL)
              AND test_case.import_audit_id IS NOT NULL
           RETURNING tenant_id, run_id, query_summary->>'suiteId' AS suite_id,
                     query_summary->>'threadId' AS thread_id,
                     query_summary->>'importAuditId' AS import_audit_id
         )
         SELECT content_access.allowed AS content_access, jsonb_strip_nulls(jsonb_build_object(
           'id',suite.id,'definitionId',suite.definition_id,'name',suite.name,
           'description',suite.description,
           'reviewerModel',CASE WHEN content_access.allowed THEN config.reviewer_model END,
           'reviewerRubric',CASE WHEN content_access.allowed THEN NULLIF(config.reviewer_rubric,'') END,
           'cases',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id',test_case.id,
             'name',CASE WHEN disclosure.audited OR NOT test_case.is_imported THEN test_case.name ELSE '[已脱敏导入用例]' END,
             'inputText',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.input_text ELSE '' END,
             'attachments',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.attachments ELSE '[]'::jsonb END,
             'assertions',CASE WHEN content_access.allowed AND (disclosure.audited OR NOT test_case.is_imported) THEN test_case.assertions ELSE '[]'::jsonb END,
             'source',CASE WHEN disclosure.audited THEN jsonb_build_object(
               'origin',test_case.source_origin,
               'tenantId',test_case.source_tenant_id,
               'threadId',test_case.source_thread_id,
               'runId',test_case.source_run_id,
               'importedAt',to_char(test_case.imported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'importedByUserId',test_case.imported_by_user_id,
               'importAuditId',test_case.import_audit_id
             ) ELSE NULL END
           )) ORDER BY test_case.created_at,test_case.id)
             FROM admin_evaluation_case_projection test_case
             CROSS JOIN LATERAL (
               SELECT EXISTS (
                 SELECT 1 FROM audited
                  WHERE audited.suite_id=test_case.suite_id AND audited.tenant_id=test_case.source_tenant_id
                    AND audited.thread_id=test_case.source_thread_id AND audited.run_id=test_case.source_run_id
                    AND audited.import_audit_id=test_case.import_audit_id
               ) AS audited
             ) disclosure
             WHERE test_case.suite_id=suite.id AND EXISTS (SELECT 1 FROM agent_evaluation_cases c WHERE c.id=test_case.id AND c.removed_at IS NULL)),'[]'::jsonb)
         )) AS suite FROM agent_evaluation_suites suite CROSS JOIN content_access
         LEFT JOIN agent_evaluation_review_configs config ON config.suite_id=suite.id AND content_access.allowed
          WHERE suite.definition_id=$1 AND suite.archived_at IS NULL ORDER BY suite.created_at,suite.id`,
        [definitionId, actorUserId],
      );
      return result.rows.map((row) => ({ ...row.suite, contentAccess: row.content_access }));
    });
  }

  async saveSuite(actorUserId: string, suite: EvaluationSuite): Promise<void> {
    let hasReleased = false;
    await withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      if (!contentAccess || suite.contentAccess === false)
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      if (
        !(await client.query("SELECT 1 FROM agent_definitions WHERE id=$1", [suite.definitionId]))
          .rowCount
      )
        throw new PersistenceError("CONSTRAINT_VIOLATION", "目标 Agent 不存在");
      if (suite.reviewerModel === undefined && suite.reviewerRubric !== undefined)
        throw new PersistenceError("CONSTRAINT_VIOLATION", "填写裁判说明时须配置裁判模型");
      for (const [index, testCase] of suite.cases.entries()) {
        validateEvaluationAssertions(testCase.assertions, `/cases/${index}/assertions`);
        validateEvaluationScoreRubrics(
          testCase.assertions,
          `/cases/${index}/assertions`,
          suite.reviewerRubric,
        );
      }
      const reviewerModel =
        suite.reviewerModel === undefined
          ? undefined
          : await approvedReviewerModel(client, suite.reviewerModel, "/reviewerModel");
      await client.query(
        `INSERT INTO agent_evaluation_suites(id,definition_id,name,description,created_by)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
           content_version=agent_evaluation_suites.content_version+1,updated_at=clock_timestamp()
         WHERE agent_evaluation_suites.definition_id=EXCLUDED.definition_id AND agent_evaluation_suites.archived_at IS NULL`,
        [suite.id, suite.definitionId, suite.name, suite.description, actorUserId],
      );
      const exists = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 AND archived_at IS NULL FOR UPDATE",
        [suite.id, suite.definitionId],
      );
      if (!exists.rowCount)
        throw new PersistenceError("CONSTRAINT_VIOLATION", "评测集不属于指定 Agent");
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      if (reviewerModel) {
        await client.query(
          `INSERT INTO agent_evaluation_review_configs(suite_id,reviewer_model,reviewer_rubric)
          VALUES($1,$2::jsonb,$3) ON CONFLICT(suite_id) DO UPDATE SET reviewer_model=EXCLUDED.reviewer_model,
            reviewer_rubric=EXCLUDED.reviewer_rubric,include_tool_results=false`,
          [
            suite.id,
            JSON.stringify(reviewerModel),
            suite.reviewerRubric?.trim() ? suite.reviewerRubric : "",
          ],
        );
      } else {
        await client.query("DELETE FROM agent_evaluation_review_configs WHERE suite_id=$1", [
          suite.id,
        ]);
      }

      const existingCaseRows = await client.query<{
        readonly id: string;
        readonly is_imported: boolean;
      }>(`SELECT id, is_imported FROM admin_evaluation_case_projection WHERE suite_id=$1`, [
        suite.id,
      ]);
      const existingImportedIds = new Set(
        existingCaseRows.rows.filter((row) => row.is_imported).map((row) => row.id),
      );

      const caseIds = suite.cases.map((item) => item.id);
      const attachmentRows = await client.query<{
        readonly copy_id: string;
        readonly case_id: string;
        readonly name: string;
        readonly media_type: string;
        readonly size_bytes: string;
      }>(
        `SELECT copy_id,case_id,name,media_type,size_bytes::text
             FROM agent_evaluation_case_attachments
            WHERE suite_id=$1`,
        [suite.id],
      );
      const attachmentMap = new Map(attachmentRows.rows.map((row) => [row.copy_id, row] as const));
      const retainedCopyIds: string[] = [];
      for (const item of suite.cases) {
        for (const attachment of item.attachments) {
          if (attachment.kind !== "protected_copy") continue;
          const stored = attachmentMap.get(attachment.copyId);
          if (stored === undefined || stored.case_id !== item.id) {
            throw new PersistenceError(
              "CONSTRAINT_VIOLATION",
              "评测用例受保护附件副本无效或不属于该用例",
            );
          }
          retainedCopyIds.push(stored.copy_id);
        }
      }
      const released = await client.query<{
        readonly copy_id: string;
        readonly physical_object_key: string;
      }>(
        `DELETE FROM agent_evaluation_case_attachments
            WHERE suite_id=$1 AND NOT(copy_id=ANY($2::text[]))
           RETURNING copy_id,physical_object_key`,
        [suite.id, retainedCopyIds],
      );
      if (released.rows.length > 0) {
        await stageReleasedEvaluationBlobs(client, released.rows);
        hasReleased = true;
      }

      await client.query(
        "DELETE FROM agent_evaluation_cases WHERE suite_id=$1 AND NOT(id=ANY($2::text[]))",
        [suite.id, caseIds],
      );

      for (const item of suite.cases) {
        if (item.source !== undefined && !existingImportedIds.has(item.id)) {
          throw new PersistenceError("CONSTRAINT_VIOLATION", "不能通过保存评测集直接伪造导入来源");
        }
        const normalizedAttachments = item.attachments.map((attachment) => {
          if (attachment.kind !== "protected_copy") return attachment;
          const stored = attachmentMap.get(attachment.copyId);
          if (stored === undefined || stored.case_id !== item.id) {
            throw new PersistenceError(
              "CONSTRAINT_VIOLATION",
              "评测用例受保护附件副本无效或不属于该用例",
            );
          }
          return {
            kind: "protected_copy" as const,
            copyId: stored.copy_id,
            name: stored.name,
            mediaType: stored.media_type,
            sizeBytes: Number(stored.size_bytes),
          };
        });

        await client.query(
          // created_at 默认取事务时间，同批用例会并列；逐条取时钟时间以保持提交顺序。
          `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,attachments,assertions,created_at)
           VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,clock_timestamp())
           ON CONFLICT(id) DO UPDATE SET name=$3,input_text=$4,
             attachments=$5::jsonb,assertions=$6::jsonb,updated_at=clock_timestamp()
           WHERE agent_evaluation_cases.suite_id=$2`,
          [
            item.id,
            suite.id,
            item.name,
            item.inputText,
            JSON.stringify(normalizedAttachments),
            JSON.stringify(item.assertions),
          ],
        );
      }
    });
    if (hasReleased) {
      await reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy).catch(() => 0);
    }
  }

  async deleteSuite(actorUserId: string, definitionId: string, suiteId: string): Promise<boolean> {
    let hasReleased = false;
    const deleted = await withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      const suiteCheck = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 AND archived_at IS NULL FOR UPDATE",
        [suiteId, definitionId],
      );
      if (!suiteCheck.rowCount) return false;
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      await client.query("DELETE FROM agent_evaluation_review_configs WHERE suite_id=$1", [
        suiteId,
      ]);
      const released = await client.query<{
        readonly copy_id: string;
        readonly physical_object_key: string;
      }>(
        `DELETE FROM agent_evaluation_case_attachments
            WHERE suite_id=$1
           RETURNING copy_id,physical_object_key`,
        [suiteId],
      );
      if (released.rows.length > 0) {
        await stageReleasedEvaluationBlobs(client, released.rows);
        hasReleased = true;
      }
      const result = await client.query(
        "DELETE FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2",
        [suiteId, definitionId],
      );
      return Boolean(result.rowCount);
    });
    if (hasReleased) {
      await reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy).catch(() => 0);
    }
    return deleted;
  }

  async checkImportContentAccess(
    actorUserId: string,
  ): Promise<{ readonly contentAccess: boolean }> {
    return withTransaction(
      this.pool,
      async (client) => {
        await requireEvaluationRole(client, actorUserId);
        const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
        return { contentAccess };
      },
      { readOnly: true },
    );
  }

  async searchImportSourceRuns(
    actorUserId: string,
    query: EvaluationImportSourceRunsQuery,
  ): Promise<EvaluationImportSourceRunPage> {
    return searchFormalRunsForEvaluationImport(this.pool, actorUserId, query);
  }

  async listImportThreadTurns(
    actorUserId: string,
    tenantId: string,
    threadId: string,
  ): Promise<readonly EvaluationImportTurnItem[] | undefined> {
    return listThreadTurnsForEvaluationImport(this.pool, actorUserId, tenantId, threadId);
  }

  async previewImportSourceRun(
    actorUserId: string,
    input: {
      readonly tenantId: string;
      readonly runId: string;
      readonly includeAssistantReply: boolean;
      readonly textOnly?: boolean;
    },
  ): Promise<EvaluationImportPreview | undefined> {
    return previewRunForEvaluationImport(this.pool, actorUserId, input);
  }

  async importCaseFromRun(
    actorUserId: string,
    definitionId: string,
    suiteId: string,
    input: EvaluationImportCaseRequest,
  ): Promise<EvaluationImportCaseResult | undefined> {
    return importCaseFromRealRun(
      this.pool,
      this.attachmentProxy,
      actorUserId,
      definitionId,
      suiteId,
      input,
    );
  }

  async readProtectedAttachmentContent(
    actorUserId: string,
    input: {
      readonly suiteId: string;
      readonly caseId: string;
      readonly copyId: string;
    },
  ) {
    return readProtectedEvaluationAttachment(this.pool, this.attachmentProxy, actorUserId, input);
  }

  async cleanupReleasedAttachments(
    limit = 50,
    options?: { readonly includeStagingCleanup?: boolean },
  ): Promise<number> {
    const now = Date.now();
    const shouldCleanStaging =
      options?.includeStagingCleanup ?? now - this.lastStagingCleanupAt >= stagingCleanupIntervalMs;
    if (shouldCleanStaging) this.lastStagingCleanupAt = now;
    return reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy, {
      limit,
      includeStagingCleanup: shouldCleanStaging,
    });
  }

  async startRun(actorUserId: string, input: RunInput): Promise<EvaluationRunSummary | undefined> {
    return withTransaction(this.pool, (client) =>
      this.startRunInTransaction(client, actorUserId, input),
    );
  }

  private async startRunInTransaction(
    client: PoolClient,
    actorUserId: string,
    input: RunInput,
    independent = false,
  ): Promise<EvaluationRunSummary | undefined> {
    await authorized(client, actorUserId);
    if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
      throw new AdminControlServiceError("NOT_AUTHORIZED");
    const executor = await client.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=$1",
      [actorUserId],
    );
    const tenantId = executor.rows[0]?.tenant_id;
    if (!tenantId) throw new AdminControlServiceError("NOT_AUTHORIZED");
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    // 先等并发保存提交，再读取锁定套件版本的配置。
    const lockedSuite = await client.query(
      "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND ($2::text IS NULL OR definition_id=$2) AND archived_at IS NULL FOR SHARE",
      [input.suiteId, independent ? null : input.definitionId],
    );
    if (!lockedSuite.rowCount) return undefined;
    const {
      rows: [config],
    } = await client.query<{
      reviewer_model: EvaluationReviewerModel | null;
      reviewer_rubric: string | null;
      include_tool_results: boolean | null;
    }>(
      `SELECT config.reviewer_model,config.reviewer_rubric,config.include_tool_results FROM admin_evaluation_review_executor executor
          LEFT JOIN agent_evaluation_review_configs config ON config.suite_id=$2
         WHERE executor.user_id=$1`,
      [actorUserId, input.suiteId],
    );
    if (!config) throw new AdminControlServiceError("NOT_AUTHORIZED");
    const reviewerModel =
      config.reviewer_model !== null
        ? await approvedReviewerModel(client, config.reviewer_model)
        : null;
    const target = await client.query<{
      definition_id: string;
      content_version: string;
      total_cases: number;
    }>(
      `SELECT revision.definition_id,suite.content_version,count(test_case.id)::int AS total_cases
           FROM agent_evaluation_suites suite
           JOIN agent_revisions revision ON revision.definition_id=$2
             AND revision.id=$3 AND revision.status IN ('draft','published')
           LEFT JOIN agent_evaluation_cases test_case ON test_case.suite_id=suite.id AND test_case.removed_at IS NULL
             AND ($5::text[] IS NULL OR test_case.id=ANY($5))
          WHERE suite.id=$1 AND (NOT $4::boolean OR NOT EXISTS (SELECT 1 FROM agent_revision_revocations WHERE revision_id=$3))
          GROUP BY revision.definition_id,suite.content_version`,
      [input.suiteId, input.definitionId, input.revisionId, independent, input.caseIds ?? null],
    );
    const row = target.rows[0];
    if (!row) {
      if (independent) throw new EvaluationRedesignError("NOT_FOUND");
      throw new PersistenceError("CONSTRAINT_VIOLATION", "评测集或目标 Revision 不存在");
    }
    await client.query(
      `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary,returned_run_count)
       SELECT 'eval_audit_' || gen_random_uuid()::text,$2,p.source_tenant_id,p.run_id,
              jsonb_build_object('reason','评测重放','definitionId',$3::text,'suiteId',$1::text,
                'threadId',p.source_thread_id,'importAuditId',p.import_audit_id,'evaluationRunId',$4::text),1
       FROM (SELECT DISTINCT p.source_tenant_id,p.source_thread_id,replayed.run_id,p.import_audit_id
         FROM admin_evaluation_case_projection p JOIN agent_evaluation_cases c USING(suite_id,id)
         CROSS JOIN LATERAL (SELECT p.source_run_id AS run_id UNION ALL
           SELECT turn->>'runId' FROM jsonb_array_elements(COALESCE(${evaluationReplayColumn("p", "prior_turns")},'[]'::jsonb)) turn) replayed
         WHERE suite_id=$1 AND c.removed_at IS NULL AND p.import_audit_id IS NOT NULL
           AND ($5::text[] IS NULL OR c.id=ANY($5))) p`,
      [input.suiteId, actorUserId, input.definitionId, input.id, input.caseIds ?? null],
    );
    const executionCases = await client.query<{
      readonly id: string;
      readonly attachments: EvaluationSuite["cases"][number]["attachments"];
    }>(
      `SELECT id, e.attachments FROM admin_evaluation_execution_case e JOIN agent_evaluation_cases c USING(suite_id,id)
          WHERE suite_id=$1 AND c.removed_at IS NULL AND ($2::text[] IS NULL OR c.id=ANY($2))`,
      [input.suiteId, input.caseIds ?? null],
    );
    if (executionCases.rowCount !== row.total_cases) {
      throw new PersistenceError("CONSTRAINT_VIOLATION", "无法读取完整评测用例快照");
    }
    const protectedRows = await client.query<{
      readonly copy_id: string;
      readonly case_id: string;
      readonly name: string;
      readonly media_type: string;
      readonly size_bytes: string;
      readonly sha256: string;
      readonly incarnation_id: string;
      readonly physical_object_key: string;
    }>(
      `SELECT copy_id, case_id, name, media_type, size_bytes::text, sha256,
                incarnation_id::text, physical_object_key
           FROM agent_evaluation_case_attachments
          WHERE suite_id=$1 AND ($2::text[] IS NULL OR case_id=ANY($2))`,
      [input.suiteId, input.caseIds ?? null],
    );
    const activeCopyById = new Map(
      protectedRows.rows.map((attRow) => [attRow.copy_id, attRow] as const),
    );
    const batchPins: Array<(typeof protectedRows.rows)[number]> = [];
    const seenPins = new Set<string>();
    for (const caseRow of executionCases.rows) {
      for (const attachment of caseRow.attachments) {
        if (attachment.kind !== "protected_copy") continue;
        const stored = activeCopyById.get(attachment.copyId);
        if (stored === undefined || stored.case_id !== caseRow.id) {
          throw new PersistenceError("CONSTRAINT_VIOLATION", "评测受保护附件副本已释放或不可用");
        }
        const pinKey = `${caseRow.id}\0${stored.copy_id}`;
        if (!seenPins.has(pinKey)) {
          seenPins.add(pinKey);
          batchPins.push(stored);
        }
      }
    }
    const inserted = await client.query(
      `INSERT INTO agent_evaluation_runs(
           id,definition_id,suite_id,suite_version,revision_id,tenant_id,status,max_concurrency,total_cases,created_by,finished_at${input.sampleGroupId ? ",sample_group_id" : ""}
         ) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $8::integer=0 THEN 'completed' ELSE 'queued' END,$7,$8,$9,CASE WHEN $8=0 THEN clock_timestamp() END${input.sampleGroupId ? ",$10" : ""})
         RETURNING id,definition_id,suite_id,revision_id,status,max_concurrency,total_cases,
                   passed_cases,failed_cases,unknown_cases,created_at`,
      [
        input.id,
        row.definition_id,
        input.suiteId,
        row.content_version,
        input.revisionId,
        tenantId,
        input.maxConcurrency,
        row.total_cases,
        actorUserId,
        ...(input.sampleGroupId ? [input.sampleGroupId] : []),
      ],
    );
    if (!inserted.rowCount) throw new TypeError("评测运行未写入");
    const insertedJobs = await client.query(
      `INSERT INTO agent_evaluation_case_jobs(
           evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot,is_imported,import_source,reviewer_model,reviewer_rubric,reviewer_include_tool_results
         ) SELECT $1,$2,id,'queued',$3,
                  jsonb_build_object('id',id,'name',e.name,'inputText',e.input_text,'attachments',e.attachments,'assertions',e.assertions)
                    || CASE WHEN ${evaluationReplayColumn("e", "prior_turns")} IS NULL THEN '{}'::jsonb
                      ELSE jsonb_build_object('priorTurns',to_jsonb(e)->'prior_turns') END
                    || CASE WHEN dialogue.goal IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('goal',dialogue.goal,'maxTurns',dialogue.max_turns) END
                    || CASE WHEN responses.tool_responses IS NULL THEN '{}'::jsonb
                      ELSE jsonb_build_object('toolResponses',responses.tool_responses) END,
                  e.name,e.assertions,is_imported,source,$4::jsonb,$5::text,$7::boolean
             FROM admin_evaluation_execution_case e JOIN agent_evaluation_cases c USING(suite_id,id)
             LEFT JOIN admin_evaluation_case_dialogue dialogue USING(suite_id,id)
             LEFT JOIN admin_evaluation_case_tool_responses responses USING(suite_id,id)
            WHERE suite_id=$2 AND c.removed_at IS NULL AND ($6::text[] IS NULL OR c.id=ANY($6))`,
      [
        input.id,
        input.suiteId,
        tenantId,
        reviewerModel === null ? null : JSON.stringify(reviewerModel),
        config.reviewer_rubric,
        input.caseIds ?? null,
        config.include_tool_results ?? false,
      ],
    );
    const active = await resolveActiveEvaluationContentAccess(client, actorUserId);
    if (!active && independent) throw new EvaluationRedesignError("FORBIDDEN");
    if (!active || insertedJobs.rowCount !== row.total_cases)
      throw new PersistenceError("CONSTRAINT_VIOLATION", "无法保存完整评测用例快照");
    if (batchPins.length)
      await client.query(
        `INSERT INTO agent_evaluation_batch_attachments(
          evaluation_run_id,case_id,copy_id,name,media_type,size_bytes,sha256,incarnation_id,physical_object_key
        ) SELECT $1,p.case_id,p.copy_id,p.name,p.media_type,p.size_bytes,p.sha256,p.incarnation_id,p.physical_object_key
          FROM jsonb_to_recordset($2::jsonb) AS p(case_id text,copy_id text,name text,media_type text,size_bytes bigint,
            sha256 text,incarnation_id uuid,physical_object_key text)`,
        [input.id, JSON.stringify(batchPins)],
      );
    return this.mapRun(inserted.rows[0], 0);
  }

  importIndependentCase(
    actor: string,
    suiteId: string,
    input: EvaluationRedesignRequest<"importSourceCase">["body"],
  ) {
    return importCaseFromRealRun(this.pool, this.attachmentProxy, actor, undefined, suiteId, input);
  }

  draftImportCases(
    actor: string,
    input: EvaluationRedesignRequest<"draftImportCases">["body"],
    cliRunAccess?: CliRunAccess,
  ) {
    return draftRunCases(this.pool, actor, input, cliRunAccess);
  }

  importRunCases(
    actor: string,
    suiteId: string,
    input: EvaluationRedesignRequest<"importSourceCases">["body"],
    cliRunAccess?: CliRunAccess,
  ) {
    return importRunCases(this.pool, this.attachmentProxy, actor, suiteId, input, cliRunAccess);
  }

  async previewBatch(
    actor: string,
    suiteId: string,
    input: LaunchInput,
    cli?: CliCaseAccess,
  ): Promise<EvaluationData<"previewBatch">> {
    return withTransaction(this.pool, async (client) => {
      const { suiteVersion, totalCases, totalRuns, maxSimulatedReplies, missingTools } =
        await this.inspectLaunch(client, actor, suiteId, input, cli);
      return {
        suiteId,
        suiteVersion,
        totalCases,
        totalRuns,
        ...(maxSimulatedReplies ? { maxSimulatedReplies } : {}),
        missingTools,
        estimate:
          input.caseIds || (input.repeats ?? 1) > 1
            ? null
            : await this.estimateBatchMetrics(
                client,
                suiteId,
                suiteVersion,
                totalCases,
                input.targets,
              ),
      };
    });
  }

  private async estimateBatchMetrics(
    client: PoolClient,
    suiteId: string,
    version: number,
    totalCases: number,
    targets: Target[],
  ) {
    const selected = (
      await client.query<BatchRow>(
        `WITH chosen AS MATERIALIZED (
      SELECT target.ordinality,target.definition_id,target.revision_id,latest.id
      FROM unnest($3::text[],$4::text[]) WITH ORDINALITY AS target(definition_id,revision_id,ordinality)
      CROSS JOIN LATERAL (SELECT b.id FROM agent_evaluation_runs b WHERE b.suite_id=$1 AND b.suite_version=$2
        AND b.definition_id=target.definition_id AND b.revision_id=target.revision_id
        AND b.status='completed' AND b.total_cases=$5 AND b.total_cases>0 AND b.finished_at IS NOT NULL
        ORDER BY b.finished_at DESC,b.id DESC LIMIT 1) latest
    ) ${batchProjection} JOIN chosen ON chosen.id=b.id ORDER BY chosen.ordinality`,
        [
          suiteId,
          version,
          targets.map((t) => t.definitionId),
          targets.map((t) => t.revisionId),
          totalCases,
        ],
      )
    ).rows;
    if (selected.length !== targets.length) return null;
    const comparable = await summarizeBatches(client, selected);
    return combineEvaluationMetrics(comparable.map((b) => b.metrics));
  }

  async launchBatches(
    actor: string,
    suiteId: string,
    input: LaunchInput,
    key: string,
    cli?: CliCaseAccess,
  ): Promise<Pick<EvaluationData<"launchBatches">, "batches" | "missingTools">> {
    return withTransaction(this.pool, async (client) =>
      evaluationCommand(
        client,
        actor,
        "launch_batches",
        key,
        digestCanonical([suiteId, input]),
        async () => {
          const { missingTools } = await this.inspectLaunch(client, actor, suiteId, input, cli);
          const batches: EvaluationBatchSummary[] = [];
          for (const target of input.targets) {
            const repeats = input.repeats ?? 1;
            const sampleGroupId = repeats > 1 ? `eval_samples_${randomUUID()}` : undefined;
            const batchIds: string[] = [];
            for (let sample = 0; sample < repeats; sample++) {
              const id = `eval_batch_${randomUUID()}`;
              const inputForSample = {
                ...target,
                id,
                suiteId,
                maxConcurrency: input.maxConcurrency,
                ...(input.caseIds ? { caseIds: input.caseIds } : {}),
                ...(sampleGroupId ? { sampleGroupId } : {}),
              };
              if (!(await this.startRunInTransaction(client, actor, inputForSample, true)))
                throw new EvaluationRedesignError("NOT_FOUND");
              batchIds.push(id);
            }
            for (const id of batchIds) {
              batches.push(await this.getBatchInTransaction(client, suiteId, id));
            }
          }
          await requireEvaluationRole(client, actor, true);
          if (
            !(
              await client.query(
                "SELECT 1 FROM admin_evaluation_review_executor WHERE user_id=$1",
                [actor],
              )
            ).rowCount
          )
            throw new EvaluationRedesignError("FORBIDDEN");
          return { batches, missingTools };
        },
        cli
          ? async ({ batches }) => {
              // 重试使用已有批次的冻结来源，当前用例可能已经修改。
              await setCliRunAccess(client, { kind: "user-app", tokenId: cli.tokenId });
              const denied = await client.query(
                `SELECT 1 FROM admin_evaluation_job_projection j
                 WHERE j.suite_id=$1 AND j.evaluation_run_id=ANY($2::text[]) AND j.is_imported
                   AND ${cliCaseSourcePredicate("$3", "j.source->>'tenantId'", "j.source->>'runId'")} IS NOT TRUE
                 LIMIT 1`,
                [suiteId, batches.map(({ batchId }) => batchId), cli.workspaceId],
              );
              if (denied.rowCount) throw new EvaluationRedesignError("FORBIDDEN");
            }
          : undefined,
      ),
    );
  }

  private async inspectLaunch(
    client: PoolClient,
    actor: string,
    suiteId: string,
    input: LaunchInput,
    cli: CliCaseAccess | undefined,
  ) {
    await requireEvaluationRole(client, actor, true);
    const {
      rows: [executor],
    } = await client.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=$1",
      [actor],
    );
    if (!executor) throw new EvaluationRedesignError("FORBIDDEN");
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [executor.tenant_id]);
    // 与发布/撤销保持 Agent → 套件的加锁顺序；等待后在新语句检查撤销事实。
    const agentIds = [...new Set(input.targets.map((target) => target.definitionId))].sort();
    const locked = await client.query(
      "SELECT id FROM agent_definitions WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE",
      [agentIds],
    );
    if (locked.rowCount !== agentIds.length) throw new EvaluationRedesignError("NOT_FOUND");
    const suiteVersion = await lockEvaluationSuite(
      client,
      suiteId,
      input.expectedContentVersion,
      false,
    );
    if (
      !(
        await client.query("SELECT 1 FROM admin_evaluation_review_executor WHERE user_id=$1", [
          actor,
        ])
      ).rowCount
    )
      throw new EvaluationRedesignError("FORBIDDEN");
    const config = (
      await client.query<{ reviewer_model: EvaluationReviewerModel; bytes: number }>(
        "SELECT reviewer_model,octet_length(reviewer_model::text)+octet_length(reviewer_rubric) AS bytes FROM agent_evaluation_review_configs WHERE suite_id=$1",
        [suiteId],
      )
    ).rows[0];
    if (config) await approvedReviewerModel(client, config.reviewer_model);
    const unique = new Set<string>();
    const configured: Array<{ target: Target; enabled: Set<string> }> = [];
    const externalByTarget: Array<
      Extract<AgentRevisionContentDto["tools"], { mode: "configured" }>["externalTools"]
    > = [];
    for (const target of input.targets) {
      if (unique.has(target.revisionId)) throw new EvaluationRedesignError("INVALID_REQUEST");
      unique.add(target.revisionId);
      const row = (
        await client.query<{ content: AgentRevisionContentDto }>(
          `SELECT r.content FROM agent_revisions r
        JOIN agent_definitions d ON d.id=r.definition_id WHERE r.definition_id=$1 AND r.id=$2
        AND d.status NOT IN ('disabled','revoked') AND r.status IN ('draft','published')
        AND NOT EXISTS(SELECT 1 FROM agent_revision_revocations revoked WHERE revoked.revision_id=r.id)`,
          [target.definitionId, target.revisionId],
        )
      ).rows[0];
      if (!row) throw new EvaluationRedesignError("NOT_FOUND");
      const tools = row.content.tools;
      externalByTarget.push(tools.mode === "configured" ? tools.externalTools : []);
      if (
        tools.mode === "configured" &&
        tools.externalTools.length === 0 &&
        !row.content.includeTenantSkills &&
        row.content.skillVersions.length === 0 &&
        tools.toolCallingMode === "native"
      )
        configured.push({
          target,
          enabled: new Set([...tools.builtinTools, ...tools.clientTools.map((t) => t.name)]),
        });
    }
    const repeats = input.repeats ?? 1;
    if (!Number.isInteger(repeats) || repeats < 1 || repeats > evaluationMaxRepeats)
      throw evaluationFieldError(
        "/repeats",
        "INVALID_VALUE",
        `重复次数须在 1 至 ${evaluationMaxRepeats} 之间`,
      );
    const count = (
      await client.query<{ count: string }>(
        "SELECT count(*) FROM agent_evaluation_cases WHERE suite_id=$1 AND removed_at IS NULL AND ($2::text[] IS NULL OR id=ANY($2))",
        [suiteId, input.caseIds ?? null],
      )
    ).rows[0];
    const totalCases = Number(count?.count ?? 0);
    if (input.caseIds && (input.caseIds.length === 0 || input.caseIds.length !== totalCases))
      throw evaluationFieldError("/caseIds", "INVALID_VALUE", "请指定该套件内仍有效且不重复的用例");

    if (cli) await setCliRunAccess(client, { kind: "user-app", tokenId: cli.tokenId });
    // 仅校验所选用例的来源；在读取或审计前排除无权重放的正文。
    const facts = await client.query<{
      bytes: string;
      readable: string;
      needs_reviewer: boolean;
      simulated: string;
      names: Array<{ toolName: string; cases: number }>;
      responses: Array<{ toolName: string; bytes: number }>;
    }>(
      `
      WITH selected AS MATERIALIZED (SELECT p.*,dialogue.goal,dialogue.max_turns,responses.tool_responses FROM admin_evaluation_case_projection p
        JOIN agent_evaluation_cases c USING(suite_id,id)
        LEFT JOIN admin_evaluation_case_dialogue dialogue USING(suite_id,id)
             LEFT JOIN admin_evaluation_case_tool_responses responses USING(suite_id,id)
        WHERE suite_id=$1 AND c.removed_at IS NULL
          AND ($5::text[] IS NULL OR c.id=ANY($5))
          ${cli ? `AND (NOT p.is_imported OR ${cliCaseSourcePredicate("$6", "p.source_tenant_id", "p.source_run_id")})` : ""}),
      audited AS (INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary,returned_run_count)
        SELECT 'eval_audit_' || gen_random_uuid()::text,$2,source_tenant_id,source_run_id,
          jsonb_build_object('reason','评测发起预检','suiteId',suite_id,'caseId',id,'threadId',source_thread_id,'importAuditId',import_audit_id),1
        FROM selected WHERE is_imported AND import_audit_id IS NOT NULL RETURNING tenant_id,run_id,query_summary),
      allowed AS MATERIALIZED (SELECT p.* FROM selected p WHERE p.input_text IS NOT NULL AND (NOT p.is_imported OR EXISTS(
        SELECT 1 FROM audited a WHERE a.tenant_id=p.source_tenant_id AND a.run_id=p.source_run_id
          AND a.query_summary->>'caseId'=p.id AND a.query_summary->>'suiteId'=p.suite_id
          AND a.query_summary->>'threadId'=p.source_thread_id AND a.query_summary->>'importAuditId'=p.import_audit_id)))
      SELECT (SELECT COALESCE(sum(octet_length(jsonb_build_object('id',id,'name',name,'inputText',input_text,'attachments',attachments,'assertions',assertions)::text)+octet_length(assertions::text)+octet_length(name)+COALESCE(octet_length(tool_responses::text),0)+COALESCE(octet_length(to_jsonb(goal)::text),0)+$4::int+1024),0) FROM allowed)::text AS bytes,
        (SELECT count(*) FROM allowed)::text AS readable,
        (SELECT COALESCE(sum(max_turns-1),0) FROM allowed WHERE goal IS NOT NULL) AS simulated,
        EXISTS(SELECT 1 FROM allowed WHERE goal IS NOT NULL OR assertions @> '[{"kind":"model_score"}]'::jsonb
          OR assertions @> '[{"kind":"model_check"}]'::jsonb) AS needs_reviewer,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('toolName',t.name,'bytes',t.bytes) ORDER BY t.name) FROM (
          SELECT response->>'toolName' AS name,max(octet_length(response->>'body')) AS bytes
          FROM allowed CROSS JOIN LATERAL jsonb_array_elements(tool_responses) response
          GROUP BY response->>'toolName') t),'[]'::jsonb) AS responses,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('toolName',t.name,'cases',t.cases) ORDER BY t.name) FROM (
          SELECT a->>'toolName' AS name,count(DISTINCT p.id)::int AS cases FROM allowed p CROSS JOIN LATERAL jsonb_array_elements(p.assertions) a
          WHERE $3::boolean AND a->>'kind' IN ('tool_called','tool_called_args') AND COALESCE(a->>'negate','false')='false'
            AND char_length(a->>'toolName') BETWEEN 1 AND 128 GROUP BY a->>'toolName') t),'[]'::jsonb) AS names
    `,
      [
        suiteId,
        actor,
        configured.length > 0,
        config?.bytes ?? 0,
        input.caseIds ?? null,
        ...(cli ? [cli.workspaceId] : []),
      ],
    );
    const row = facts.rows[0];
    await requireEvaluationRole(client, actor, true);
    if (
      !row ||
      Number(row.readable) !== totalCases ||
      !(
        await client.query("SELECT 1 FROM admin_evaluation_review_executor WHERE user_id=$1", [
          actor,
        ])
      ).rowCount
    )
      throw new EvaluationRedesignError("FORBIDDEN");
    const maxSimulatedReplies = Number(row.simulated) * input.targets.length * repeats;
    const totalRuns = totalCases * input.targets.length * repeats + maxSimulatedReplies;
    if (totalRuns > 6000) throw new EvaluationRedesignError("PAYLOAD_TOO_LARGE");
    if (!config && row.needs_reviewer)
      throw evaluationFieldError(
        "/reviewer",
        "REVIEWER_REQUIRED",
        "套件含多轮题或模型评分断言，请先配置评审模型和评分标准",
      );
    if (Number(row.bytes) * input.targets.length * repeats > 32 * 1024 * 1024)
      throw new EvaluationRedesignError("PAYLOAD_TOO_LARGE");
    if (row.responses.length) {
      const versions = await client.query<{
        tool_version_id: string;
        source: string;
        model_tool_name: string;
        max_response_bytes: number;
      }>(
        `SELECT selectable.tool_version_id,selectable.source,selectable.model_tool_name,version.max_response_bytes
         FROM external_tool_selectable_versions selectable JOIN external_tool_versions version USING(tool_version_id)
         WHERE selectable.tool_version_id=ANY($1::text[])`,
        [externalByTarget.flatMap((tools) => tools.map((tool) => tool.versionId))],
      );
      const byVersion = new Map(versions.rows.map((version) => [version.tool_version_id, version]));
      for (const [index, tools] of externalByTarget.entries()) {
        const enabled = new Map(
          tools.flatMap(({ versionId, kind }) => {
            const version = byVersion.get(versionId);
            return version?.source === kind
              ? [[version.model_tool_name, version.max_response_bytes] as const]
              : [];
          }),
        );
        for (const response of row.responses) {
          const limit = enabled.get(response.toolName);
          if (limit === undefined || response.bytes > limit) {
            const { toolName } = response;
            throw new EvaluationRedesignError(
              "INVALID_REQUEST",
              {
                kind: "invalid_tool_response_target",
                toolName,
                ...(limit === undefined ? {} : { bodyByteLimit: limit }),
              },
              [
                {
                  path: `/targets/${index}`,
                  code: "INVALID_VALUE",
                  message:
                    limit === undefined
                      ? `目标 Agent 版本未启用 HTTP 或 MCP 工具「${toolName}」`
                      : `工具「${toolName}」的指定正文超出该版本的 ${limit} 字节上限`,
                },
              ],
            );
          }
        }
      }
    }
    const missingTools = configured.flatMap(({ target, enabled }) =>
      row.names
        .filter((name) => !enabled.has(name.toolName))
        .map((name) => ({ target, toolName: name.toolName, affectedCaseCount: name.cases })),
    );
    return { suiteVersion, totalCases, totalRuns, maxSimulatedReplies, missingTools };
  }

  async listBatches(
    actor: string,
    suiteId: string,
    query: EvaluationRedesignRequest<"listBatches">["query"],
  ): Promise<EvaluationData<"listBatches">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      if (
        !(await client.query("SELECT 1 FROM agent_evaluation_suites WHERE id=$1", [suiteId]))
          .rowCount
      )
        throw new EvaluationRedesignError("NOT_FOUND");
      const { cursor, limit = 50, definitionId, revisionId, status, sampleGroupId } = query;
      const page = evaluationPage(cursor, [
        suiteId,
        definitionId ?? null,
        revisionId ?? null,
        status ?? null,
        ...(sampleGroupId ? [sampleGroupId] : []),
      ]);
      const rows = (
        await client.query<BatchRow>(
          `${batchProjection}
        WHERE b.suite_id=$1 AND ($2::text IS NULL OR (b.created_at,b.id)<(SELECT prior.created_at,prior.id FROM agent_evaluation_runs prior WHERE prior.id=$2 AND prior.suite_id=$1))
          AND ($3::text IS NULL OR b.definition_id=$3) AND ($4::text IS NULL OR b.revision_id=$4) AND ($5::text IS NULL OR ${evaluationBatchStatusSql("b")}=$5)
          ${sampleGroupId ? "AND b.sample_group_id=$7" : ""}
        ORDER BY b.created_at DESC,b.id DESC LIMIT $6`,
          [
            suiteId,
            page.after,
            definitionId ?? null,
            revisionId ?? null,
            status ?? null,
            limit + 1,
            ...(sampleGroupId ? [sampleGroupId] : []),
          ],
        )
      ).rows;
      const nextCursor = page.next(rows, limit);
      return {
        items: await summarizeBatches(client, rows.slice(0, limit)),
        ...(nextCursor ? { nextCursor } : {}),
      };
    });
  }

  listAgentBatches(
    actor: string,
    {
      definitionId,
      suiteId,
      revisionId,
      latestPerSuite,
      cursor,
      limit = 50,
    }: EvaluationRedesignRequest<"listAgentBatches">["query"],
  ): Promise<EvaluationData<"listAgentBatches">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      const page = evaluationPage(cursor, [
        "agent-batches",
        definitionId,
        suiteId ?? null,
        revisionId ?? null,
        ...(latestPerSuite ? ["latest-per-suite"] : []),
      ]);
      const source = latestPerSuite
        ? `SELECT DISTINCT ON (b.suite_id) b.*
           FROM agent_evaluation_runs b
           WHERE b.definition_id=$1 AND ($2::text IS NULL OR b.suite_id=$2)
             AND ($3::text IS NULL OR b.revision_id=$3)
           ORDER BY b.suite_id, b.created_at DESC, b.id DESC`
        : `SELECT * FROM agent_evaluation_runs b
           WHERE b.definition_id=$1 AND ($2::text IS NULL OR b.suite_id=$2)
             AND ($3::text IS NULL OR b.revision_id=$3)`;
      const { rows } = await client.query<HistoryBatchRow>(
        `WITH source AS (${source}),
         page AS (
           SELECT * FROM source b
           WHERE ($4::text IS NULL OR (b.created_at,b.id)<(
             SELECT prior.created_at,prior.id FROM agent_evaluation_runs prior WHERE prior.id=$4))
           ORDER BY b.created_at DESC,b.id DESC LIMIT $5
         )
         SELECT ${latestPerSuite ? latestPerSuiteBatchColumns : historyBatchColumns} FROM page b ${historyBatchJoins}
         ORDER BY b.created_at DESC,b.id DESC`,
        [definitionId, suiteId ?? null, revisionId ?? null, page.after, limit + 1],
      );
      const nextCursor = page.next(rows, limit);
      return {
        items: rows.slice(0, limit).map(historyBatch),
        ...(nextCursor ? { nextCursor } : {}),
      };
    });
  }

  listSuiteAgents(
    actor: string,
    suiteId: string,
    { cursor, limit = 50 }: EvaluationRedesignRequest<"listSuiteAgents">["query"],
  ): Promise<EvaluationData<"listSuiteAgents">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      if (
        !(await client.query("SELECT 1 FROM agent_evaluation_suites WHERE id=$1", [suiteId]))
          .rowCount
      )
        throw new EvaluationRedesignError("NOT_FOUND");
      const page = evaluationPage(cursor, ["suite-agents", suiteId]);
      const { rows } = await client.query<
        HistoryBatchRow & { batch_count: string; display_name: string }
      >(
        `WITH page AS MATERIALIZED (
           SELECT DISTINCT definition_id FROM agent_evaluation_runs
           WHERE suite_id=$1 AND definition_id>$2
           ORDER BY definition_id LIMIT $3
         )
         SELECT ${historyBatchColumns},counts.batch_count,r.content->>'displayName' AS display_name
         FROM page
         CROSS JOIN LATERAL (
           SELECT b.* FROM agent_evaluation_runs b
           WHERE b.suite_id=$1 AND b.definition_id=page.definition_id
           ORDER BY (${evaluationBatchStatusSql("b")}='completed') DESC,
             CASE WHEN ${evaluationBatchStatusSql("b")}='completed' THEN b.finished_at END DESC NULLS LAST,
             b.created_at DESC,b.id DESC LIMIT 1
         ) b
         CROSS JOIN LATERAL (
           SELECT count(*)::text AS batch_count FROM agent_evaluation_runs history
           WHERE history.suite_id=$1 AND history.definition_id=page.definition_id
         ) counts
         ${historyBatchJoins}
         ORDER BY page.definition_id`,
        [suiteId, page.after ?? "", limit + 1],
      );
      const nextCursor = page.next(
        rows.map((row) => ({ id: row.definition_id })),
        limit,
      );
      return {
        items: rows.slice(0, limit).map((row) => ({
          definitionId: row.definition_id,
          displayName: row.display_name,
          batchCount: Number(row.batch_count),
          latestCompletedBatch: row.status === "completed" ? historyBatch(row) : null,
        })),
        ...(nextCursor ? { nextCursor } : {}),
      };
    });
  }

  async getMatrix(
    actor: string,
    suiteId: string,
    query: EvaluationRedesignRequest<"getMatrix">["query"],
  ): Promise<EvaluationData<"getMatrix">> {
    const specified = query.batchIds?.split(",");
    if (specified && query.sampleGroupId)
      throw evaluationFieldError("/sampleGroupId", "INVALID_VALUE", "选择重复采样组或指定批次");
    if (specified && new Set(specified).size !== specified.length)
      throw new EvaluationRedesignError("INVALID_REQUEST");
    const readMatrix = async (client: PoolClient): Promise<EvaluationData<"getMatrix">> => {
      await requireEvaluationRole(client, actor);
      if (
        !(await client.query("SELECT 1 FROM agent_evaluation_suites WHERE id=$1", [suiteId]))
          .rowCount
      )
        throw new EvaluationRedesignError("NOT_FOUND");
      const { rows } = await client.query<BatchRow>(
        `${batchProjection} WHERE b.suite_id=$1 AND ($2::text[] IS NULL OR b.id=ANY($2))
          ${query.sampleGroupId ? "AND b.sample_group_id=$3" : ""}
          ORDER BY b.created_at DESC,b.id DESC LIMIT 6`,
        [suiteId, specified ?? null, ...(query.sampleGroupId ? [query.sampleGroupId] : [])],
      );
      if (specified && rows.length !== specified.length)
        throw new EvaluationRedesignError("NOT_FOUND");
      if (query.sampleGroupId && rows.length === 0) throw new EvaluationRedesignError("NOT_FOUND");
      const newest = specified || query.sampleGroupId ? rows : rows.slice(0, 4);
      const ids = specified ?? newest.map(({ id }) => id);
      const baselineBatchId =
        query.baselineBatchId ??
        newest.find((b) => b.revision_status === "published")?.id ??
        newest.at(-1)?.id;
      if (!baselineBatchId) {
        if (query.cursor) throw new EvaluationRedesignError("INVALID_REQUEST");
        return { baselineBatchId: null, columns: [], rows: [] };
      }
      if (!ids.includes(baselineBatchId)) throw new EvaluationRedesignError("INVALID_REQUEST");
      const page = await readEvaluationMatrixRows(client, {
        suiteId,
        ids,
        newestFirst: newest.map(({ id }) => id),
        baselineId: baselineBatchId,
        change: query.change ?? "all",
        limit: query.limit ?? 50,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
      const rates = await readEvaluationSampleRates(
        client,
        suiteId,
        page.rows.map(({ caseId }) => caseId),
        [
          ...new Set(
            newest.flatMap(({ sample_group_id }) => (sample_group_id ? [sample_group_id] : [])),
          ),
        ],
      );
      const batches = await summarizeBatches(client, newest);
      const columnsById = new Map(batches.map((b) => [b.batchId, b]));
      const baseline = columnsById.get(baselineBatchId);
      if (!baseline) throw new EvaluationRedesignError("NOT_FOUND");
      await client.query(
        `SELECT set_config('app.evaluation_matrix_baseline',$1,true),
        set_config('app.evaluation_matrix_columns',$2,true)`,
        [baselineBatchId, ids.join(",")],
      );
      const differences = await client.query<{ batch_id: string; differs: boolean }>(
        "SELECT batch_id,differs FROM admin_evaluation_reviewer_differences",
      );
      const reviewerDiff = new Map(differences.rows.map((row) => [row.batch_id, row.differs]));
      const comparisons = await readEvaluationMatrixComparisons(
        client,
        suiteId,
        ids,
        baselineBatchId,
      );
      return {
        ...page,
        rows: page.rows.map((row) => {
          const sampleRates = rates.get(row.caseId);
          return sampleRates ? { ...row, sampleRates } : row;
        }),
        baselineBatchId,
        columns: ids.map((id) => {
          const batch = columnsById.get(id);
          if (!batch) throw new EvaluationRedesignError("NOT_FOUND");
          const suiteVersionDiffers = batch.suiteVersion !== baseline.suiteVersion;
          const reviewerConfigDiffers = reviewerDiff.get(id) ?? false;
          const comparison = comparisons.get(id);
          const comparable =
            id !== baselineBatchId && !suiteVersionDiffers && !reviewerConfigDiffers;
          const comparedCases = comparable ? (comparison?.compared_cases ?? 0) : null;
          return {
            ...batch,
            comparedCases,
            passRateDelta:
              comparison && comparedCases ? comparison.passed_difference / comparedCases : null,
            averageScoreDelta: comparable ? (comparison?.average_score_delta ?? null) : null,
            passedToUnknownCases: comparison?.passed_to_unknown_cases ?? 0,
            suiteVersionDiffers,
            reviewerConfigDiffers,
          };
        }),
      };
    };
    const matrix = await withTransaction(this.pool, readMatrix, {
      isolationLevel: "REPEATABLE READ",
    });
    // 返回前仍以当前权限为准，避免读取快照内的旧权限掩盖并发撤权。
    await withTransaction(this.pool, (client) => requireEvaluationRole(client, actor));
    return matrix;
  }

  getBatchCase(
    actor: string,
    params: EvaluationRedesignRequest<"getBatchCase">["params"],
    cli?: CliCaseAccess,
  ) {
    const metrics = async (client: PoolClient) => {
      const { rows } = await client.query<BatchRow>(
        `${batchProjection} WHERE b.suite_id=$1 AND b.id=$2`,
        [params.suiteId, params.batchId],
      );
      const [summary] = await summarizeBatches(client, rows, params.caseId);
      if (!summary) throw new EvaluationRedesignError("NOT_FOUND");
      return summary.metrics;
    };
    return new PgEvaluationDetails(this.pool).detail(actor, params, metrics, cli);
  }

  getLocalGraderEvidence(
    actor: string,
    params: EvaluationRedesignRequest<"getLocalGraderEvidence">["params"],
    cli: CliCaseAccess,
  ) {
    return new PgEvaluationDetails(this.pool).localGraderEvidence(actor, params, cli);
  }

  submitLocalGraderVerdict(
    actor: string,
    { suiteId, batchId, caseId }: EvaluationRedesignRequest<"submitLocalGraderVerdict">["params"],
    verdict: EvaluationRedesignRequest<"submitLocalGraderVerdict">["body"],
    cliWorkspaceId?: string,
  ): Promise<EvaluationData<"submitLocalGraderVerdict">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      // 跟 Worker 同序锁批次，重评和用例结算共用一个计数更新顺序。
      const batch = await client.query<{ status: string }>(
        `SELECT status FROM agent_evaluation_runs
         WHERE id=$1 AND suite_id=$2 AND created_by=$3 AND ($4::text IS NULL OR tenant_id=$4)
         FOR UPDATE`,
        [batchId, suiteId, actor, cliWorkspaceId ?? null],
      );
      if (!batch.rows[0]) throw new EvaluationRedesignError("NOT_FOUND");
      if (!["completed", "cancelled"].includes(batch.rows[0].status))
        throw new EvaluationRedesignError("CONFLICT");
      await client.query(
        `SELECT set_config('app.evaluation_cell_suite',$1,true),
          set_config('app.evaluation_cell_batch',$2,true),set_config('app.evaluation_cell_case',$3,true)`,
        [suiteId, batchId, caseId],
      );
      const {
        rows: [result],
      } = await client.query<{
        assertion_results: EvaluationAssertionResult[];
        assertion_index: number | null;
        evidence_attempt_id: string;
      }>(
        `SELECT r.assertion_results,r.evidence_attempt_id,
             array_position(c.assertion_kinds,'local_grader')-1 AS assertion_index
         FROM agent_evaluation_results r JOIN admin_evaluation_cell c
           ON (c.evaluation_run_id,c.suite_id,c.case_id,c.tenant_id,c.run_id)=
              (r.evaluation_run_id,r.suite_id,r.case_id,r.tenant_id,r.run_id)
         WHERE c.status IN ('completed','failed','unknown') AND r.evidence_attempt_id<>''`,
      );
      // Worker 仅在成功 Run 取到绑定证据时写入非空 Attempt。
      const index = result?.assertion_index;
      const previous = index == null ? undefined : result?.assertion_results[index];
      if (index == null || !result || !previous) throw new EvaluationRedesignError("CONFLICT");
      result.assertion_results[index] = {
        ...verdict,
        reason: "脚本评分已记录",
        weight: previous.weight ?? 1,
        required: previous.required ?? true,
      };
      const { outcome, score, reason, assertionResults } = summarizeEvaluationAssertions(
        result.assertion_results,
      );
      const updated = await client.query(
        `UPDATE agent_evaluation_results SET outcome=$3,score=$4,reason=$5,assertion_results=$6
         WHERE evaluation_run_id=$1 AND case_id=$2`,
        [batchId, caseId, outcome, score ?? null, reason, JSON.stringify(assertionResults)],
      );
      if (updated.rowCount !== 1) throw new EvaluationRedesignError("CONFLICT");
      const job = await client.query(
        `UPDATE agent_evaluation_case_jobs SET status=$3,updated_at=clock_timestamp()
         WHERE evaluation_run_id=$1 AND case_id=$2`,
        [batchId, caseId, outcome === "passed" || outcome === "scored" ? "completed" : outcome],
      );
      if (job.rowCount !== 1) throw new EvaluationRedesignError("CONFLICT");
      await client.query(
        `INSERT INTO agent_evaluation_script_verdicts
           (evaluation_run_id,case_id,attempt_id,assertion_index,actor_user_id,passed,score,reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          batchId,
          caseId,
          result.evidence_attempt_id,
          index,
          actor,
          verdict.passed,
          verdict.score ?? null,
          verdict.reason.trim(),
        ],
      );
      await refreshEvaluationBatch(client, batchId);
      return { outcome, ...(score === undefined ? {} : { score }) };
    });
  }

  getCaseTrajectory(
    actor: string,
    params: EvaluationRedesignRequest<"getCaseTrajectory">["params"],
    query: EvaluationRedesignRequest<"getCaseTrajectory">["query"],
    cli?: CliCaseAccess,
  ) {
    return new PgEvaluationDetails(this.pool).trajectory(actor, params, query, cli);
  }

  async getBatch(actor: string, suiteId: string, batchId: string) {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      return this.getBatchInTransaction(client, suiteId, batchId);
    });
  }

  private async getBatchInTransaction(client: PoolClient, suiteId: string, batchId: string) {
    const row = (
      await client.query<BatchRow>(`${batchProjection} WHERE b.suite_id=$1 AND b.id=$2`, [
        suiteId,
        batchId,
      ])
    ).rows[0];
    if (!row) throw new EvaluationRedesignError("NOT_FOUND");
    const [summary] = await summarizeBatches(client, [row]);
    if (!summary) throw new EvaluationRedesignError("NOT_FOUND");
    return summary;
  }

  async cancelIndependentBatch(
    actor: string,
    suiteId: string,
    batchId: string,
  ): Promise<EvaluationData<"cancelBatch">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      const row = (
        await client.query<{ status: string; cancel_requested_at: Date | null }>(
          "SELECT status,cancel_requested_at FROM agent_evaluation_runs WHERE id=$1 AND suite_id=$2 FOR UPDATE",
          [batchId, suiteId],
        )
      ).rows[0];
      await requireEvaluationRole(client, actor);
      if (!row) throw new EvaluationRedesignError("NOT_FOUND");
      if (row.status !== "queued" && row.status !== "running")
        return { batchId, cancellation: "already_settled" };
      if (row.cancel_requested_at !== null) return { batchId, cancellation: "already_requested" };
      await this.requestCancellation(client, batchId);
      return { batchId, cancellation: "requested" };
    });
  }

  private async requestCancellation(client: PoolClient, runId: string) {
    await client.query(
      "UPDATE agent_evaluation_runs SET cancel_requested_at=COALESCE(cancel_requested_at,clock_timestamp()) WHERE id=$1",
      [runId],
    );
    await client.query(
      `UPDATE agent_evaluation_case_jobs SET status='cancelled',claim_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
      WHERE evaluation_run_id=$1 AND status='queued'`,
      [runId],
    );
    await refreshEvaluationBatch(client, runId);
  }

  private mapRun(row: Record<string, unknown>, cancelledCases: number): EvaluationRunSummary {
    if (!row) throw new TypeError("评测运行不存在");
    const createdAt =
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
    return {
      id: String(row.id),
      definitionId: String(row.definition_id),
      suiteId: String(row.suite_id),
      revisionId: String(row.revision_id),
      status: row.status as EvaluationRunSummary["status"],
      maxConcurrency: Number(row.max_concurrency),
      totalCases: Number(row.total_cases),
      passRate: evaluationPassRate(Number(row.passed_cases), Number(row.failed_cases)),
      passedCases: Number(row.passed_cases),
      failedCases: Number(row.failed_cases),
      unknownCases: Number(row.unknown_cases),
      cancelledCases,
      createdAt,
    };
  }
}

function evaluationPassRate(passed: number, failed: number): number | null {
  const judged = passed + failed;
  return judged === 0 ? null : passed / judged;
}

export async function refreshEvaluationBatch(client: PoolClient, runId: string): Promise<void> {
  await client.query(
    `UPDATE agent_evaluation_runs b SET passed_cases=s.passed,failed_cases=s.failed,unknown_cases=s.unknown,
       status=CASE WHEN s.active=0 THEN CASE WHEN b.cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE 'completed' END ELSE b.status END,
       finished_at=CASE WHEN s.active=0 THEN COALESCE(b.finished_at,clock_timestamp()) ELSE b.finished_at END,
       cancelled_at=CASE WHEN s.active=0 AND b.cancel_requested_at IS NOT NULL THEN COALESCE(b.cancelled_at,clock_timestamp()) ELSE b.cancelled_at END
       FROM (SELECT count(*) FILTER (WHERE j.status IN ('queued','starting','running')) AS active,
       count(*) FILTER (WHERE j.status='completed' AND r.outcome IS DISTINCT FROM 'scored') AS passed,
       count(*) FILTER (WHERE j.status='failed') AS failed,count(*) FILTER (WHERE j.status='unknown') AS unknown
       FROM agent_evaluation_case_jobs j LEFT JOIN agent_evaluation_results r USING(evaluation_run_id,suite_id,case_id,tenant_id,run_id)
       WHERE j.evaluation_run_id=$1) s WHERE b.id=$1`,
    [runId],
  );
}
