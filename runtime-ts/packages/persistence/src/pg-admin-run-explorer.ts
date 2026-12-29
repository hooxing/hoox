import { randomUUID } from "node:crypto";
import {
  type CliRunAccess,
  type ControlOperatorRole,
  type EvaluationEvidence,
  RUN_EXPLORER_ORIGINS,
  RUN_EXPLORER_STATUSES,
  type RunArtifactAccess,
  RunExplorerError,
  type RunExplorerAttempt,
  type RunExplorerEventRow,
  type RunExplorerOrigin,
  type RunExplorerRepository,
  type RunExplorerRunRecord,
  type RunExplorerStatus,
  type RunExplorerSummary,
} from "@hoox/admin-control";
import type { RunScreeningSummary } from "@hoox/protocol";
import type { ModelCallFailureCategory } from "@hoox/run-contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { readAttemptEventPayload, readAttemptStatus } from "./attempt-read-status.js";
import type { BlobStore, StableBlobRef } from "./blob-store.js";
import { cliRunAccessPredicate, setCliRunAccess } from "./cli-user-app-run-scope.js";
import { mapPersistenceError } from "./errors.js";
import { completeEvaluationEventRange, evaluationFinalReply } from "./evaluation-final-reply.js";
import { type EvaluationSql, withEvaluationDeadline } from "./pg-evaluation-deadline.js";
import { mapRunFeedback, type RunFeedbackRow } from "./pg-run-feedback.js";
import { withTransaction } from "./postgres.js";
import { apiEndUserJoin } from "./api-end-user-join.js";
import { projectRunScreening } from "./pg-run-screening.js";
import { pgTimestamp } from "./row-mappers.js";

interface DirectoryRow extends QueryResultRow {
  readonly screening?: Parameters<typeof projectRunScreening>[0];
  readonly screening_summary?: RunScreeningSummary | null;
  readonly tenant_id: string;
  readonly run_id: string;
  readonly thread_id: string;
  readonly thread_title: string;
  readonly user_input: string | null;
  readonly user_email: string | null;
  readonly user_display_name: string | null;
  readonly api_external_id: string | null;
  readonly conversation_creator_email: string | null;
  readonly conversation_creator_display_name: string | null;
  readonly agent_display_name: string | null;
  readonly status: string;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly agent_definition_id: string | null;
  readonly agent_revision_id: string | null;
  readonly origin: string | null;
  readonly attempt_count: string;
  readonly attempts: unknown;
  readonly latest_attempt_id: string | null;
  readonly latest_attempt_status: string | null;
  readonly latest_attempt_started_at: Date | string | null;
  readonly latest_attempt_finished_at: Date | string | null;
  readonly model_calls: string;
  readonly input_tokens: string;
  readonly output_tokens: string;
  readonly cache_read_tokens: string;
  readonly cache_write_tokens: string | null;
  readonly generation_duration_ms: string;
  readonly tool_calls: string;
  readonly failed_tool_calls: string;
  readonly error_count: string;
}

interface EventRow extends QueryResultRow {
  readonly attempt_id: string;
  readonly sequence: string;
  readonly kind: string;
  readonly occurred_at: Date | string;
  readonly payload: unknown;
}

// 缓存写入来自独立的模型用量观测视图；无观测行时为 NULL，表示未上报（区别于上报 0）。
const directorySource = `(SELECT directory.*,written.cache_write_tokens,
      api_user.external_id AS api_external_id
    FROM admin_run_directory directory
    ${apiEndUserJoin("directory.tenant_id")}
    LEFT JOIN LATERAL (
      SELECT sum(usage.value)::text AS cache_write_tokens
        FROM admin_model_usage_observations usage
       WHERE usage.tenant_id=directory.tenant_id AND usage.run_id=directory.run_id
         AND usage.metric_name='model_cache_write_tokens'
    ) written ON true) admin_run_directory`;

const directoryColumns = `tenant_id,run_id,thread_id,status,created_at,updated_at,
  thread_title,user_input,user_email,user_display_name,api_external_id,agent_display_name,
  conversation_creator_email,conversation_creator_display_name,
  agent_definition_id,agent_revision_id,origin,attempt_count::text,attempts,
  latest_attempt_id,latest_attempt_status,latest_attempt_started_at,latest_attempt_finished_at,
  model_calls::text,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,generation_duration_ms,
  tool_calls::text,failed_tool_calls::text,error_count::text`;

const terminalStatuses = new Set<RunExplorerStatus>(["succeeded", "failed", "cancelled"]);

function count(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${name} 无效`);
  return parsed;
}

function nonnegative(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} 无效`);
  return parsed;
}

function mapAttempts(value: unknown): readonly RunExplorerAttempt[] {
  if (!Array.isArray(value)) throw new Error("Run Attempt 投影损坏");
  return Object.freeze(
    value.map((item: unknown) => {
      const attempt = item as Readonly<Record<string, unknown>>;
      if (
        typeof attempt.attemptId !== "string" ||
        typeof attempt.status !== "string" ||
        typeof attempt.stage !== "string" ||
        typeof attempt.createdAt !== "string"
      ) {
        throw new Error("Run Attempt 投影损坏");
      }
      return Object.freeze({
        attemptId: attempt.attemptId,
        status: readAttemptStatus(attempt.status),
        stage: attempt.stage,
        createdAt: pgTimestamp(attempt.createdAt),
        ...(typeof attempt.finishedAt === "string"
          ? { finishedAt: pgTimestamp(attempt.finishedAt) }
          : {}),
      });
    }),
  );
}

interface ModelFailureRow {
  readonly attempt_id: string;
  readonly category: ModelCallFailureCategory;
  readonly http_status: number | null;
  readonly provider_code: string | null;
  readonly provider_message: string | null;
}

/** 调用方须已在同一事务内确认该 Run 对当前操作者可见；错误码与说明由视图按角色裁剪。 */
async function withModelFailures(
  client: PoolClient,
  run: RunExplorerRunRecord,
): Promise<RunExplorerRunRecord> {
  const { rows } = await client.query<ModelFailureRow>(
    `SELECT attempt_id,category,http_status,provider_code,provider_message
       FROM admin_run_model_call_failures WHERE tenant_id=$1 AND run_id=$2`,
    [run.tenantId, run.runId],
  );
  if (rows.length === 0) return run;
  const failures = new Map(rows.map((row) => [row.attempt_id, row]));
  return {
    ...run,
    attempts: run.attempts.map((attempt) => {
      const row = failures.get(attempt.attemptId);
      if (row === undefined) return attempt;
      return {
        ...attempt,
        modelFailure: {
          category: row.category,
          ...(row.http_status === null ? {} : { httpStatus: row.http_status }),
          ...(row.provider_code === null ? {} : { providerCode: row.provider_code }),
          ...(row.provider_message === null ? {} : { providerMessage: row.provider_message }),
        },
      };
    }),
  };
}

function mapRun(row: DirectoryRow): RunExplorerRunRecord {
  const screening = projectRunScreening(row.screening);
  if (!RUN_EXPLORER_STATUSES.includes(row.status as RunExplorerStatus))
    throw new Error("Run 状态投影损坏");
  const status = row.status as RunExplorerStatus;
  const origin =
    row.origin !== null && RUN_EXPLORER_ORIGINS.includes(row.origin as RunExplorerOrigin)
      ? (row.origin as RunExplorerOrigin)
      : null;
  const createdAt = pgTimestamp(row.created_at);
  const finishedAt =
    terminalStatuses.has(status) && row.latest_attempt_finished_at !== null
      ? pgTimestamp(row.latest_attempt_finished_at)
      : undefined;
  return Object.freeze({
    tenantId: row.tenant_id,
    runId: row.run_id,
    threadId: row.thread_id,
    threadTitle: row.thread_title,
    ...(row.user_input === null ? {} : { userInput: row.user_input }),
    ...(row.user_email === null ? {} : { userEmail: row.user_email }),
    ...(row.user_display_name === null ? {} : { userDisplayName: row.user_display_name }),
    // 沿用 userDisplayName，命令行对含邮箱姓名的默认隐藏才会一并生效。
    ...(row.api_external_id === null
      ? {}
      : { userDisplayName: row.api_external_id, userSource: "api_mapping" as const }),
    ...(row.conversation_creator_email === null
      ? {}
      : { conversationCreatorEmail: row.conversation_creator_email }),
    ...(row.conversation_creator_display_name === null
      ? {}
      : { conversationCreatorDisplayName: row.conversation_creator_display_name }),
    ...(row.agent_display_name === null ? {} : { agentDisplayName: row.agent_display_name }),
    status,
    createdAt,
    updatedAt: pgTimestamp(row.updated_at),
    agentDefinitionId: row.agent_definition_id,
    agentRevisionId: row.agent_revision_id,
    origin,
    attemptCount: count(row.attempt_count, "Attempt 数"),
    attempts: mapAttempts(row.attempts),
    ...(screening ? { screening } : {}),
    ...(row.latest_attempt_id === null ? {} : { latestAttemptId: row.latest_attempt_id }),
    ...(row.latest_attempt_status === null
      ? {}
      : { latestAttemptStatus: readAttemptStatus(row.latest_attempt_status) }),
    ...(row.latest_attempt_started_at === null
      ? {}
      : { startedAt: pgTimestamp(row.latest_attempt_started_at) }),
    ...(finishedAt === undefined
      ? {}
      : {
          finishedAt,
          durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(createdAt)),
        }),
    modelCalls: count(row.model_calls, "模型调用数"),
    toolCalls: count(row.tool_calls, "工具调用数"),
    failedToolCalls: count(row.failed_tool_calls, "失败工具调用数"),
    errorCount: count(row.error_count, "错误数"),
    usage: Object.freeze({
      inputTokens: count(row.input_tokens, "输入 Token"),
      outputTokens: count(row.output_tokens, "输出 Token"),
      cacheReadTokens: count(row.cache_read_tokens, "缓存读取 Token"),
      ...(row.cache_write_tokens === null
        ? {}
        : { cacheWriteTokens: count(row.cache_write_tokens, "缓存写入 Token") }),
      generationDurationMs: nonnegative(row.generation_duration_ms, "模型生成时长"),
    }),
  });
}

function summary(row: DirectoryRow): RunExplorerSummary {
  const { attempts: _attempts, screening: _detail, ...run } = mapRun(row);
  return Object.freeze({
    ...run,
    ...(row.screening_summary ? { screening: row.screening_summary } : {}),
  });
}

const screeningDetailJoin = `LEFT JOIN LATERAL (SELECT state,machine,review FROM run_screening_results result
  WHERE result.tenant_id=admin_run_directory.tenant_id AND result.run_id=admin_run_directory.run_id) screening ON true`;

function archivedThread(run: string): string {
  return `EXISTS (SELECT 1 FROM admin_run_archived_threads archived
    WHERE archived.tenant_id=${run}.tenant_id AND archived.thread_id=${run}.thread_id)`;
}

/** 运行列表与“是否有归档记录被隐藏”共用的范围；参数顺序见 listValues。 */
function listScope(
  source: string,
  cliRunAccess: CliRunAccess | undefined,
  archived: boolean | undefined,
): string {
  return `FROM ${source}
           LEFT JOIN (SELECT tenant_id,run_id,status AS screening_status,category,label,source,confidence,metric_flags
               FROM admin_run_screening_list) screening USING (tenant_id,run_id)
          WHERE ($1::text IS NULL OR tenant_id=$1)
            AND ($2::text IS NULL OR status=$2)
            AND ($3::timestamptz IS NULL OR created_at>=$3)
            AND ($4::timestamptz IS NULL OR created_at<=$4)
            AND ($5::text IS NULL OR agent_definition_id=$5)
            AND ($6::text IS NULL OR agent_revision_id=$6)
            AND ($7::text IS NULL OR origin=$7 OR ($7='formal' AND origin IN ('normal','api')))
            AND ($8::text IS NULL OR thread_title ILIKE '%'||$8||'%' OR user_input ILIKE '%'||$8||'%')
            AND ($9::timestamptz IS NULL
                 OR (created_at,tenant_id,run_id) < ($9::timestamptz,$10::text,$11::text))
            AND ($13::text IS NULL OR CASE WHEN $13='has_issue'
                 THEN screening.category NOT IN ('no_issue','insufficient_evidence') ELSE screening.category=$13 END)
            AND ($14::text IS NULL OR screening.label=$14)
            AND ($15::text IS NULL OR COALESCE(screening.screening_status,'not_screened')=$15)
            AND ($16::text IS NULL OR $16=ANY(screening.metric_flags))
            ${archived === undefined ? "" : `AND ${archived ? "" : "NOT "}${archivedThread("admin_run_directory")}`}
            ${cliRunAccessPredicate(cliRunAccess, "admin_run_directory.tenant_id", "admin_run_directory.run_id")}`;
}

function listValues(
  input: Parameters<RunExplorerRepository["listRuns"]>[0],
  after: Parameters<RunExplorerRepository["listRuns"]>[0]["after"],
  limit: number,
) {
  return [
    input.tenantId ?? null,
    input.status ?? null,
    input.createdFrom ?? null,
    input.createdTo ?? null,
    input.agentDefinitionId ?? null,
    input.agentRevisionId ?? null,
    input.origin ?? null,
    input.search ?? null,
    after?.createdAt ?? null,
    after?.tenantId ?? null,
    after?.runId ?? null,
    limit,
    input.screeningCategory ?? null,
    input.screeningLabel ?? null,
    input.screeningStatus ?? null,
    input.screeningMetric ?? null,
  ];
}

async function bindScreeningScope(
  client: PoolClient,
  input: Parameters<RunExplorerRepository["listRuns"]>[0],
  aggregate: "quality_coverage" | "archived_hidden",
) {
  await client.query(
    `WITH access AS (
      INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary)
      VALUES($1,$2,$3,'*',$4::jsonb) RETURNING audit_id
    ) SELECT set_config('app.run_content_audit_id',audit_id,true) FROM access`,
    [
      randomUUID(),
      input.actorUserId,
      input.tenantId ?? "*",
      JSON.stringify({
        ...input.audit?.querySummary,
        type: "run_list_screening_scope",
        aggregate,
      }),
    ],
  );
}

function mapEvent(row: EventRow): RunExplorerEventRow {
  return Object.freeze({
    attemptId: row.attempt_id,
    sequence: count(row.sequence, "事件序号"),
    kind: row.kind,
    occurredAt: pgTimestamp(row.occurred_at),
    payload: readAttemptEventPayload(row.kind, row.payload),
  });
}

/**
 * Admin Control 角色只读 Migrator 持有的 Run 受限视图；底表、Thread 标题与输入均不可读。
 * 每个事务都设置 app.user_id，视图与 RLS 据此确认有效控制面身份。
 */
export class PgAdminRunExplorerRepository implements RunExplorerRepository {
  constructor(
    private readonly pool: Pool,
    private readonly artifactBlobs?: Pick<BlobStore, "getBytes">,
  ) {}

  async resolveRole(userId: string): Promise<ControlOperatorRole | undefined> {
    return await this.read(userId, "解析后台控制面角色", async (client) => {
      const result = await client.query<{ readonly role: ControlOperatorRole }>(
        "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active'",
        [userId],
      );
      return result.rows[0]?.role;
    });
  }

  async listRuns(
    input: Parameters<RunExplorerRepository["listRuns"]>[0],
  ): Promise<readonly RunExplorerSummary[]> {
    const operation = async (client: PoolClient) => {
      if (input.audit !== undefined) {
        // 结果查询前绑定本事务的审计范围。返回条数另行追加，避免改写审计。
        await client.query(
          `WITH access AS (
          INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary)
          VALUES($1,$2,$3,'*','{"type":"run_list_screening_scope"}') RETURNING audit_id
        ) SELECT set_config('app.run_content_audit_id',audit_id,true) FROM access`,
          [randomUUID(), input.actorUserId, input.tenantId ?? "*"],
        );
      }
      const result = await client.query<DirectoryRow>(
        `SELECT ${directoryColumns},CASE WHEN screening.screening_status IS NOT NULL THEN
             jsonb_strip_nulls(jsonb_build_object('status',screening.screening_status,'category',screening.category,
               'label',screening.label,'source',screening.source,'confidence',screening.confidence)) END AS screening_summary
           ${listScope(directorySource, input.cliRunAccess, input.excludeArchived ? false : undefined)}
          ORDER BY created_at DESC,tenant_id DESC,run_id DESC
          LIMIT $12`,
        listValues(input, input.after, input.limit),
      );
      if (input.audit !== undefined) {
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
           VALUES($1,$2,$3,'*',NULL,$4::jsonb,$5)`,
          [
            input.audit.auditId,
            input.actorUserId,
            input.tenantId ?? "*",
            JSON.stringify(input.audit.querySummary),
            Math.min(result.rows.length, input.limit - 1),
          ],
        );
      }
      return Object.freeze(result.rows.map(summary));
    };
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
        await setCliRunAccess(client, input.cliRunAccess);
        return operation(client);
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取 Run 列表");
    }
  }

  async hasArchivedRuns(input: Parameters<RunExplorerRepository["listRuns"]>[0]) {
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
        await setCliRunAccess(client, input.cliRunAccess);
        // 筛查摘要视图只对带审计范围的事务返回行，按筛查条件判断时需要同样绑定。
        if (
          input.screeningCategory ||
          input.screeningLabel ||
          input.screeningStatus ||
          input.screeningMetric
        )
          await bindScreeningScope(client, input, "archived_hidden");
        const { rows } = await client.query<{ present: boolean }>(
          `SELECT EXISTS(SELECT 1 ${listScope("admin_run_directory", input.cliRunAccess, true)}
             LIMIT $12) AS present`,
          listValues(input, undefined, 1),
        );
        return rows[0]?.present === true;
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取 Run 列表");
    }
  }

  async readQualityCoverage(input: Parameters<RunExplorerRepository["listRuns"]>[0]) {
    return withTransaction(this.pool, async (client) => {
      await client.query(`SELECT set_config('app.user_id',$1,true)`, [input.actorUserId]);
      await setCliRunAccess(client, input.cliRunAccess);
      await bindScreeningScope(client, input, "quality_coverage");
      const { rows } = await client.query<{ judged: number; unjudged: number }>(
        `SELECT count(*) FILTER (WHERE COALESCE($12=ANY(screening.judged_flags),false))::int AS judged,
           count(*) FILTER (WHERE NOT COALESCE($12=ANY(screening.judged_flags),false))::int AS unjudged
        FROM admin_run_directory directory
        LEFT JOIN admin_run_screening_list screening USING (tenant_id,run_id)
        WHERE directory.status IN ('succeeded','failed','cancelled') AND directory.origin IN ('normal','api')
          AND ($1::text IS NULL OR tenant_id=$1)
          AND ($2::text IS NULL OR directory.status=$2)
          AND ($3::timestamptz IS NULL OR directory.created_at>=$3)
          AND ($4::timestamptz IS NULL OR directory.created_at<=$4)
          AND ($5::text IS NULL OR directory.agent_definition_id=$5)
          AND ($6::text IS NULL OR directory.agent_revision_id=$6)
          AND ($7::text IS NULL OR directory.origin=$7 OR $7='formal')
          AND ($8::text IS NULL OR directory.thread_title ILIKE '%'||$8||'%' OR directory.user_input ILIKE '%'||$8||'%')
          AND ($9::text IS NULL OR CASE WHEN $9='has_issue'
             THEN screening.category NOT IN ('no_issue','insufficient_evidence') ELSE screening.category=$9 END)
          AND ($10::text IS NULL OR screening.label=$10)
          AND ($11::text IS NULL OR COALESCE(screening.status,'not_screened')=$11)
          ${input.excludeArchived ? `AND NOT ${archivedThread("directory")}` : ""}
          ${cliRunAccessPredicate(input.cliRunAccess, "directory.tenant_id", "directory.run_id")}`,
        [
          input.tenantId ?? null,
          input.status ?? null,
          input.createdFrom ?? null,
          input.createdTo ?? null,
          input.agentDefinitionId ?? null,
          input.agentRevisionId ?? null,
          input.origin ?? null,
          input.search ?? null,
          input.screeningCategory ?? null,
          input.screeningLabel ?? null,
          input.screeningStatus ?? null,
          input.screeningMetric ?? null,
        ],
      );
      return rows[0] ?? { judged: 0, unjudged: 0 };
    });
  }

  async getRun(
    input: Parameters<RunExplorerRepository["getRun"]>[0],
  ): Promise<RunExplorerRunRecord | undefined> {
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
        await setCliRunAccess(client, input.cliRunAccess);
        if (input.inputAuditId)
          await client.query("SELECT set_config('app.run_screening_tenant_id',$1,true)", [
            input.tenantId,
          ]);
        const result = await client.query<DirectoryRow>(
          `SELECT ${directoryColumns},to_jsonb(screening) AS screening FROM ${directorySource} ${screeningDetailJoin}
            WHERE tenant_id=$1 AND run_id=$2
            ${cliRunAccessPredicate(input.cliRunAccess, "$1", "$2")}`,
          [input.tenantId, input.runId],
        );
        const row = result.rows[0];
        if (row === undefined) return undefined;
        const run = await withModelFailures(client, mapRun(row));
        if (input.inputAuditId !== undefined) {
          await client.query(
            `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
             VALUES($1,$2,$3,$4,NULL,'{"type":"run_detail_input"}'::jsonb,1)`,
            [input.inputAuditId, input.actorUserId, input.tenantId, input.runId],
          );
          await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
            input.inputAuditId,
          ]);
          const feedback = await client.query<RunFeedbackRow>(
            `SELECT run_id,revision_id,user_id,rating,comment,created_at,updated_at
             FROM admin_run_feedback_content WHERE tenant_id=$1 AND run_id=$2 ORDER BY created_at,user_id`,
            [input.tenantId, input.runId],
          );
          return { ...run, feedback: feedback.rows.map(mapRunFeedback) };
        }
        return run;
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取 Run 摘要");
    }
  }

  async readOutline(
    input: Parameters<RunExplorerRepository["readOutline"]>[0],
  ): Promise<readonly RunExplorerEventRow[]> {
    return await this.read(input.actorUserId, "读取 Run 结构事件", async (client) => {
      await setCliRunAccess(client, input.cliRunAccess);
      const result = await client.query<EventRow>(
        `SELECT event.attempt_id,event.sequence::text,event.kind,event.occurred_at,event.payload
           FROM admin_run_event_outline event
          WHERE event.tenant_id=$1 AND event.run_id=$2 AND event.attempt_id=$3
          ${cliRunAccessPredicate(input.cliRunAccess, "$1", "$2")}
          ORDER BY event.sequence`,
        [input.tenantId, input.runId, input.attemptId],
      );
      return Object.freeze(result.rows.map(mapEvent));
    });
  }

  async readContent(
    input: Parameters<RunExplorerRepository["readContent"]>[0],
  ): Promise<readonly RunExplorerEventRow[]> {
    try {
      return await withTransaction(this.pool, async (client) => {
        return auditedEvents(client, input);
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取 Run 正文");
    }
  }

  async listArtifacts(input: RunArtifactAccess) {
    return this.auditedArtifactRead(input, async (client) => {
      const result = await client.query<{ id: string; name: string; size: string }>(
        "SELECT id,name,size::text FROM admin_run_artifacts ORDER BY created_at,id",
      );
      return result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        sizeBytes: count(row.size, "交付文件大小"),
      }));
    });
  }

  async downloadArtifact(input: RunArtifactAccess & { readonly artifactId: string }) {
    if (this.artifactBlobs === undefined) throw new RunExplorerError("UNAVAILABLE");
    const blob = await this.auditedArtifactRead(
      input,
      async (client): Promise<StableBlobRef | undefined> => {
        const {
          rows: [row],
        } = await client.query<{
          size: string;
          media_type: string;
          digest: string;
          blob_purpose: StableBlobRef["purpose"];
          blob_incarnation_id: string;
          physical_object_key: string;
        }>(
          `SELECT size::text,media_type,digest,blob_purpose,blob_incarnation_id::text,physical_object_key
           FROM admin_run_artifacts WHERE id=$1`,
          [input.artifactId],
        );
        if (row === undefined) return undefined;
        return {
          kind: "stable",
          tenantId: input.tenantId,
          purpose: row.blob_purpose,
          size: count(row.size, "交付文件大小"),
          mediaType: row.media_type,
          sha256: row.digest,
          incarnationId: row.blob_incarnation_id,
          physicalObjectKey: row.physical_object_key,
        };
      },
    );
    if (blob === undefined) return undefined;
    try {
      const bytes = await this.artifactBlobs.getBytes({ tenantId: input.tenantId }, blob);
      return { bytes, sizeBytes: blob.size, sha256: blob.sha256 };
    } catch {
      throw new RunExplorerError("UNAVAILABLE");
    }
  }

  private async auditedArtifactRead<T>(
    input: RunArtifactAccess & { readonly artifactId?: string },
    read: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query(
          "SELECT set_config('app.user_id',$1,true),set_config('app.tenant_id',$2,true)",
          [input.actorUserId, input.tenantId],
        );
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary)
           VALUES($1,$2,$3,$4,$5::jsonb)`,
          [
            input.auditId,
            input.actorUserId,
            input.tenantId,
            input.runId,
            JSON.stringify({ reason: "run_artifacts", artifactId: input.artifactId }),
          ],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
          input.auditId,
        ]);
        return read(client);
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取运行交付物");
    }
  }

  async evaluationEvidence(
    actorUserId: string,
    tenantId: string,
    runId: string,
    deadline = performance.now() + 15_000,
  ): Promise<EvaluationEvidence> {
    const { events, artifacts, attemptId } = await withEvaluationDeadline(
      this.pool,
      deadline,
      async (client) => {
        await client.query(
          "SELECT set_config('app.user_id',$1,true),set_config('app.tenant_id',$2,true)",
          [actorUserId, tenantId],
        );
        const attempt = (
          await client.query<{ latest_attempt_id: string | null }>(
            `SELECT latest_attempt_id FROM admin_run_directory WHERE tenant_id=$1 AND run_id=$2 AND origin='evaluation' AND status='succeeded'
             AND EXISTS(SELECT 1 FROM admin_evaluation_review_executor e JOIN agent_evaluation_runs b ON b.created_by=e.user_id AND b.tenant_id=e.tenant_id
               JOIN agent_evaluation_case_jobs j ON j.evaluation_run_id=b.id WHERE e.tenant_id=$1 AND j.planned_run_id=admin_run_directory.thread_id AND j.tenant_id=$1)`,
            [tenantId, runId],
          )
        ).rows[0]?.latest_attempt_id;
        if (!attempt) throw new Error("缺少评测 Attempt");
        const events = await auditedEvents(
          client,
          { actorUserId, tenantId, runId, attemptId: attempt, auditId: randomUUID() },
          "评测结算",
        );
        if (!events.length) return { events, attemptId: attempt, artifacts: [] };
        const artifacts = await client.query<{ name: string | null; type: string | null }>(
          "SELECT CASE WHEN length(name)<=256 THEN name END AS name,CASE WHEN length(media_type)<=128 THEN media_type END AS type FROM admin_evaluation_artifact_evidence LIMIT 129",
        );
        if (artifacts.rows.length > 128) throw new Error("评测 Artifact 数超过取证预算");
        return {
          events,
          attemptId: attempt,
          artifacts: artifacts.rows.map(({ name, type }) => {
            if (name === null || type === null) throw new Error("评测 Artifact 字段超过取证预算");
            return { name, type };
          }),
        };
      },
      "REPEATABLE READ",
    );
    const { finalText, toolCalls } = evaluationFinalReply(
      events
        .filter((row) => row.kind === "agent_event")
        .map((row) => {
          const payload = row.payload as Record<string, unknown>;
          return { type: String(payload.type), payload };
        }),
    );
    if (finalText === undefined) throw new Error("缺少最终回复");
    if (toolCalls.length > 128) throw new Error("评测工具数超过取证预算");
    const evidence = { finalText, toolCalls, artifacts };
    if (Buffer.byteLength(JSON.stringify(evidence), "utf8") > 40 * 1024)
      throw new Error("评测证据超过 40 KiB JSON 字节预算");
    return { ...evidence, attemptId };
  }

  private async read<T>(
    userId: string,
    action: string,
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await withTransaction(
        this.pool,
        async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
          return await operation(client);
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, action);
    }
  }
}

async function auditedEvents(
  client: EvaluationSql,
  input: Parameters<RunExplorerRepository["readContent"]>[0],
  reason?: "评测结算",
) {
  await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
  await setCliRunAccess(client, input.cliRunAccess);
  // 审计与正文读取在同一事务：审计写入被 RLS 拒绝（非有效 admin）时整个读取失败；
  // 正文视图只认本事务写入、且号码与 app.run_content_audit_id 一致的审计。
  await client.query(
    `INSERT INTO admin_run_content_access_audits(
             audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary
           ) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      input.auditId,
      input.actorUserId,
      input.tenantId,
      input.runId,
      input.attemptId,
      reason ? JSON.stringify({ reason }) : null,
    ],
  );
  await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [input.auditId]);
  if (reason === "评测结算") {
    const budget = await client.query<{
      bytes: string;
      count: number;
      first: string;
      last: string;
      next: string | null;
    }>(
      `SELECT COALESCE(sum(octet_length(payload::text)),0)::text AS bytes,
              count(*)::int AS count,min(sequence)::text AS first,max(sequence)::text AS last,
              (SELECT next_event_sequence::text FROM admin_evaluation_settlement_attempt) AS next
         FROM (
           SELECT sequence,payload - 'arguments' AS payload FROM admin_run_event_content
            WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3 LIMIT 10001
         ) events`,
      [input.tenantId, input.runId, input.attemptId],
    );
    const row = budget.rows[0];
    if (!row || row.count > 10000 || Number(row.bytes) > 128 * 1024) return [];
    if (
      !completeEvaluationEventRange(
        row.count,
        Number(row.first),
        Number(row.last),
        Number(row.next),
      )
    )
      return [];
  }
  const result = await client.query<EventRow>(
    `SELECT event.attempt_id,event.sequence::text,event.kind,event.occurred_at,event.payload
             FROM admin_run_event_content event
            WHERE event.tenant_id=$1 AND event.run_id=$2 AND event.attempt_id=$3
            ${cliRunAccessPredicate(input.cliRunAccess, "$1", "$2")}
            ORDER BY event.sequence`,
    [input.tenantId, input.runId, input.attemptId],
  );
  return Object.freeze(result.rows.map(mapEvent));
}
