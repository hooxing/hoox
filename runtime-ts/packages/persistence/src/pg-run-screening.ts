import { randomUUID } from "node:crypto";
import {
  AdminControlServiceError,
  decideRunScreening,
  decisionInputUsdPerMillion,
  ruleScreening,
  type ScreeningDecisionOutcome,
  type ScreeningEvent,
  type ScreeningEvidence,
  screeningDefaultLimit,
  screeningDisclosure,
  screeningEstimatedTokensPerRun,
  screeningLabelMatches,
  screeningMaximumBatchSize,
  screeningReasonText,
} from "@hoox/admin-control";
import type {
  RunScreeningCategory,
  RunScreeningDetail,
  RunScreeningPageQuery,
  RunScreeningReview,
  RunScreeningScope,
  RunScreeningSettingsWrite,
} from "@hoox/protocol";
import { readFileReferences } from "@hoox/protocol/file-references";
import { stripAttachmentsFromUserFacingPrompt } from "@hoox/resource";
import type { Pool, PoolClient } from "pg";
import { resolveActiveEvaluationContentAccess } from "./pg-evaluation-import.js";
import {
  type EncryptedModelProviderCredential,
  ModelProviderCredentialCipher,
} from "./model-provider-credential.js";
import { withTransaction } from "./postgres.js";

type Settings = {
  credential: EncryptedModelProviderCredential | null;
  enabled_since: Date | null;
  agent_definition_ids: string[];
};
type StoredScreeningDetail = RunScreeningDetail & {
  diagnosticReason?: RunScreeningDetail["reason"];
  decisionFailure?: RunScreeningDetail["failure"];
};

type ResultRow = {
  state: "queued" | "processing" | "done" | "cancelled";
  machine: StoredScreeningDetail | null;
  review: RunScreeningReview | null;
};
type Job = { tenant_id: string; run_id: string; actor_user_id: string };
type BatchRow = {
  id: string;
  tenant_id: string;
  scope: RunScreeningScope;
  created_at: Date;
  cancelled_at: Date | null;
  total: number;
  queued: number;
  cancelled: number;
  processing: number;
  processed: number;
  issues: number;
  failed: number;
  input_tokens: number;
  category_counts: Partial<Record<RunScreeningCategory, number>> | null;
};

const compatibleReason: Partial<
  Record<NonNullable<RunScreeningDetail["reason"]>, RunScreeningDetail["reason"]>
> = {
  protocol_failed: "run_failed",
  persistence_failed: "run_failed",
  run_cancelled: "insufficient_evidence",
  reply_issue: "observed_issue",
  screening_uncertain: "insufficient_evidence",
};
const compatibleFailure: Partial<
  Record<NonNullable<RunScreeningDetail["failure"]>, RunScreeningDetail["failure"]>
> = {
  provider_rate_limited: "provider_unavailable",
  provider_request_rejected: "invalid_response",
  provider_timeout: "provider_unavailable",
};

function storeRunScreening(result: RunScreeningDetail): StoredScreeningDetail {
  const reason = result.reason && compatibleReason[result.reason];
  const failure = result.failure && compatibleFailure[result.failure];
  // 回滚时旧进程仍能读取通用原因及失败码。
  return {
    ...result,
    ...(reason ? { reason, diagnosticReason: result.reason } : {}),
    ...(failure ? { failure, decisionFailure: result.failure } : {}),
  };
}

export function projectRunScreening(row: ResultRow | undefined): RunScreeningDetail | undefined {
  if (!row) return undefined;
  const status =
    row.state === "done"
      ? row.review
        ? "completed"
        : (row.machine?.status ?? "failed")
      : row.state;
  if (!row.review) {
    if (!row.machine) return { status };
    const { diagnosticReason, decisionFailure, ...machine } = row.machine;
    const reason = diagnosticReason ?? machine.reason;
    return {
      ...machine,
      status,
      ...(decisionFailure ? { failure: decisionFailure } : {}),
      ...(reason
        ? { reason, reasonText: screeningReasonText(reason, machine.evidence?.sequence) }
        : {}),
    };
  }
  const evidence = row.review.evidence ?? row.machine?.evidence;
  return {
    status,
    category: row.review.category,
    source: "manual",
    reason: "reviewed",
    reasonText: screeningReasonText("reviewed", evidence?.sequence),
    ...(row.review.label ? { label: row.review.label } : {}),
    ...(evidence ? { evidence } : {}),
    ...(row.machine?.candidates ? { candidates: row.machine.candidates } : {}),
  };
}

function settingsView(settings: Settings | undefined) {
  return {
    credentialConfigured: Boolean(settings?.credential),
    automatic: {
      enabled: Boolean(settings?.enabled_since),
      agentDefinitionIds: settings?.agent_definition_ids ?? [],
    },
    disclosure: screeningDisclosure,
  };
}

function batchView(row: BatchRow) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    scope: row.scope,
    createdAt: row.created_at.toISOString(),
    status: row.cancelled_at
      ? "cancelled"
      : row.processing > 0
        ? "running"
        : row.queued > 0
          ? "queued"
          : "completed",
    total: row.total,
    processed: row.processed,
    issues: row.issues,
    failed: row.failed,
    cancelled: row.cancelled + (row.cancelled_at ? row.queued : 0),
    inputTokens: row.input_tokens,
    ...(row.category_counts ? { categoryCounts: row.category_counts } : {}),
  } as const;
}

const batchProjection = `SELECT batch.*,stats.*,cats.category_counts FROM run_screening_batches batch CROSS JOIN LATERAL (
  SELECT count(*)::int AS total, count(*) FILTER (WHERE result.state='queued')::int AS queued,
         count(*) FILTER (WHERE result.state='cancelled')::int AS cancelled,
         count(*) FILTER (WHERE result.state='processing')::int AS processing,
         count(*) FILTER (WHERE result.state='done')::int AS processed,
         count(*) FILTER (WHERE COALESCE(result.review->>'category', result.machine->>'category') NOT IN ('no_issue','insufficient_evidence'))::int AS issues,
         count(*) FILTER (WHERE result.state='done' AND result.machine ? 'failure')::int AS failed,
         COALESCE(sum(result.input_tokens),0)::float8 AS input_tokens
    FROM run_screening_batch_runs item JOIN run_screening_results result USING (tenant_id,run_id)
   WHERE item.tenant_id=batch.tenant_id AND item.batch_id=batch.id
) stats CROSS JOIN LATERAL (
  SELECT COALESCE(jsonb_object_agg(cat, cnt), '{}'::jsonb) AS category_counts FROM (
    SELECT COALESCE(result.review->>'category', result.machine->>'category') AS cat, count(*)::int AS cnt
      FROM run_screening_batch_runs item JOIN run_screening_results result USING (tenant_id,run_id)
     WHERE item.tenant_id=batch.tenant_id AND item.batch_id=batch.id
       AND COALESCE(result.review->>'category', result.machine->>'category') IS NOT NULL
     GROUP BY 1
  ) grouped
) cats`;

const matchRuns = `FROM admin_run_screening_terminal_runs run
  WHERE run.tenant_id=$1 AND run.created_at >= $2 AND run.created_at <= $3
    AND ($4::text[] IS NULL OR run.agent_definition_id=ANY($4))
    AND ($5::text IS NULL OR run.agent_revision_id=$5)
    AND ($6::text IS NULL OR run.origin=$6)
    AND ($7::text[] IS NULL OR run.run_id=ANY($7))`;
const decisionTokensPerMinute = 39_000;
const decisionMaxRetries = 3;
const decisionInitialBackoffMs = 15_000;
const suspicious = `(run.status='failed' OR feedback.run_id IS NOT NULL OR COALESCE(directory.failed_tool_calls,0)>0 OR COALESCE(directory.error_count,0)>0)`;
const candidates = `WITH matches AS MATERIALIZED (SELECT run.* ${matchRuns})
  SELECT run.run_id, run.created_at, ${suspicious} AS suspicious FROM matches run
    LEFT JOIN admin_run_screening_negative_feedback feedback USING (tenant_id,run_id)
    LEFT JOIN admin_run_directory directory USING (tenant_id,run_id)`;

const cancelUnscheduled = `UPDATE run_screening_results result SET state='cancelled',
    decision_retries=0,updated_at=clock_timestamp()
  WHERE result.tenant_id=$1 AND result.state='queued'
    AND NOT EXISTS (SELECT 1 FROM run_screening_settings settings WHERE settings.tenant_id=result.tenant_id
      AND result.automatic_since=settings.enabled_since)
    AND NOT EXISTS (SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
      ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
      WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL)`;

function scopeParams(scope: RunScreeningScope) {
  if (
    (scope.refresh && !scope.runIds?.length) ||
    Date.parse(scope.createdFrom) > Date.parse(scope.createdTo) ||
    !Number.isFinite(Date.parse(scope.createdFrom)) ||
    !Number.isFinite(Date.parse(scope.createdTo))
  ) {
    throw new AdminControlServiceError("INVALID_INPUT");
  }
  return [
    scope.tenantId,
    scope.createdFrom,
    scope.createdTo,
    scope.agentDefinitionIds?.length ? scope.agentDefinitionIds : null,
    scope.agentRevisionId ?? null,
    scope.origin ?? null,
    scope.runIds ?? null,
  ];
}

async function findSettings(client: PoolClient, tenantId: string, lock = false) {
  return (
    await client.query<Settings>(
      `SELECT credential,enabled_since,agent_definition_ids
    FROM run_screening_settings WHERE tenant_id=$1 ${lock ? "FOR UPDATE" : ""}`,
      [tenantId],
    )
  ).rows[0];
}

function requireRow<T>(value: T | undefined): T {
  if (value === undefined) throw new AdminControlServiceError("NOT_FOUND");
  return value;
}

/** HTTP 与后台领取共用同一份逐租户标注，批次仅保存纳入的 Run。 */
export class PgRunScreeningRepository {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: ModelProviderCredentialCipher,
    private readonly decide = decideRunScreening,
  ) {}

  private scoped<T>(
    actor: string,
    tenantId: string,
    operation: (client: PoolClient) => Promise<T>,
  ) {
    return withTransaction(this.pool, async (client) => {
      if (!(await resolveActiveEvaluationContentAccess(client, actor))) {
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      }
      await client.query("SELECT set_config('app.run_screening_tenant_id',$1,true)", [tenantId]);
      requireRow(
        (
          await client.query(
            "SELECT 1 FROM admin_integration_tenant_directory WHERE tenant_id=$1",
            [tenantId],
          )
        ).rows[0],
      );
      return await operation(client);
    });
  }

  private dispatch<T extends Record<string, unknown>>(query: string) {
    return withTransaction(
      this.pool,
      async (client) => {
        await client.query("SELECT set_config('app.run_screening_dispatch','true',true)");
        return (await client.query<T>(query)).rows[0];
      },
      { readOnly: true },
    );
  }

  settings(actor: string, tenantId: string) {
    return this.scoped(actor, tenantId, async (client) =>
      settingsView(await findSettings(client, tenantId)),
    );
  }

  saveSettings(actor: string, tenantId: string, input: RunScreeningSettingsWrite) {
    return this.scoped(actor, tenantId, async (client) => {
      await client.query(
        `INSERT INTO run_screening_settings(tenant_id,actor_user_id)
        VALUES($1,$2) ON CONFLICT (tenant_id) DO NOTHING`,
        [tenantId, actor],
      );
      const previous = requireRow(await findSettings(client, tenantId, true));
      const credential =
        input.apiKey === undefined
          ? previous.credential
          : input.apiKey === null
            ? null
            : this.cipher.encrypt(`run-screening:${tenantId}`, input.apiKey);
      const agentIds = input.automatic?.agentDefinitionIds ?? previous.agent_definition_ids;
      if (input.automatic?.enabled && !credential)
        throw new AdminControlServiceError("INVALID_INPUT");
      const enabled =
        Boolean(credential) && (input.automatic?.enabled ?? previous.enabled_since !== null);
      const sameSelection =
        agentIds.length === previous.agent_definition_ids.length &&
        agentIds.every((id) => previous.agent_definition_ids.includes(id));
      const updated = await client.query<Settings>(
        `UPDATE run_screening_settings
          SET credential=$3, enabled_since=CASE WHEN $4 THEN
                CASE WHEN $5 THEN COALESCE(enabled_since,clock_timestamp()) ELSE clock_timestamp() END END,
              agent_definition_ids=$6, actor_user_id=$2, updated_at=clock_timestamp()
        WHERE tenant_id=$1 RETURNING credential,enabled_since,agent_definition_ids`,
        [tenantId, actor, credential, enabled, sameSelection, agentIds],
      );
      if (!enabled || !sameSelection) await client.query(cancelUnscheduled, [tenantId]);
      return settingsView(updated.rows[0]);
    });
  }

  preview(actor: string, scope: RunScreeningScope) {
    return this.scoped(actor, scope.tenantId, async (client) => {
      const row = requireRow(
        (
          await client.query<{ matched: number; suspicious: number }>(
            `SELECT count(*)::int AS matched, count(*) FILTER(WHERE suspicious)::int AS suspicious FROM (${candidates}) candidate`,
            scopeParams(scope),
          )
        ).rows[0],
      );
      const selection = scope.selection ?? "suspect";
      const limit =
        scope.limit ??
        scope.runIds?.length ??
        (selection === "all" ? row.matched : screeningDefaultLimit);
      const plannedRuns = Math.min(row.matched, limit);
      const credentialConfigured = Boolean(
        (await findSettings(client, scope.tenantId))?.credential,
      );
      const estimatedInputTokens = plannedRuns * screeningEstimatedTokensPerRun;
      return {
        matchedRuns: row.matched,
        suspiciousRuns: row.suspicious,
        plannedRuns,
        credentialConfigured,
        estimatedInputTokens,
        estimatedCostUsd: (estimatedInputTokens * decisionInputUsdPerMillion) / 1_000_000,
        inputUsdPerMillion: decisionInputUsdPerMillion,
        windowDays: (Date.parse(scope.createdTo) - Date.parse(scope.createdFrom)) / 86_400_000,
      };
    });
  }

  launch(actor: string, scope: RunScreeningScope, key: string) {
    return this.scoped(actor, scope.tenantId, async (client) => {
      const parameters = scopeParams(scope);
      const selection = scope.selection ?? "suspect";
      const inserted = (
        await client.query<{ id: string }>(
          `INSERT INTO run_screening_batches(tenant_id,id,actor_user_id,idempotency_key,scope)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING id`,
          [scope.tenantId, randomUUID(), actor, key, JSON.stringify(scope)],
        )
      ).rows[0];
      if (!inserted) {
        const previous = (
          await client.query<{ id: string; same: boolean }>(
            `SELECT id,scope=$3::jsonb AND actor_user_id=$4 AS same
          FROM run_screening_batches WHERE tenant_id=$1 AND idempotency_key=$2`,
            [scope.tenantId, key, JSON.stringify(scope), actor],
          )
        ).rows[0];
        if (!previous?.same) throw new AdminControlServiceError("CONFLICT");
        return this.getBatchInside(client, scope.tenantId, previous.id);
      }
      const unboundedBackfill = selection === "all" && scope.limit === undefined && !scope.runIds;
      const limit =
        scope.limit ??
        scope.runIds?.length ??
        (unboundedBackfill ? screeningMaximumBatchSize + 1 : screeningDefaultLimit);
      const configured = Boolean((await findSettings(client, scope.tenantId))?.credential);
      if (scope.refresh && !configured)
        throw new AdminControlServiceError("INVALID_INPUT", "重新判别需要配置 Decision API 密钥");
      const selected = await client.query<{ run_id: string }>(
        `WITH eligible AS (${candidates}), ranked AS (
        SELECT *,row_number() OVER(ORDER BY md5(run_id||$8)) AS sample_rank FROM eligible
      ) SELECT run_id FROM ranked ORDER BY
        CASE WHEN $9='random' OR ($9='suspect' AND sample_rank<=GREATEST(1,$10::int/10)) THEN sample_rank END ASC NULLS LAST,
        CASE WHEN $9='suspect' THEN suspicious END DESC,created_at DESC,run_id DESC LIMIT $10::int`,
        [...parameters, inserted.id, selection, limit],
      );
      const ids = selected.rows.map((row) => row.run_id).sort();
      if (ids.length > screeningMaximumBatchSize)
        throw new AdminControlServiceError("INVALID_INPUT", "请缩小历史回补时间范围");
      if (scope.runIds && scope.runIds.some((id) => !ids.includes(id)))
        throw new AdminControlServiceError("NOT_FOUND");
      await client.query(
        `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id)
        SELECT $1,id,$2 FROM unnest($3::text[]) AS selected(id)
        ON CONFLICT(tenant_id,run_id) DO UPDATE SET state='queued', actor_user_id=EXCLUDED.actor_user_id,
          updated_at=clock_timestamp()
        WHERE (run_screening_results.state IN ('queued','cancelled') OR (run_screening_results.state='done' AND
               ($4 AND ($5 OR run_screening_results.machine->>'source' IS DISTINCT FROM 'decision' OR run_screening_results.machine ? 'failure'))))`,
        [scope.tenantId, actor, ids, configured, scope.refresh === true],
      );
      await client.query(
        `INSERT INTO run_screening_batch_runs(tenant_id,batch_id,run_id)
        SELECT $1,$2,id FROM unnest($3::text[]) AS selected(id)`,
        [scope.tenantId, inserted.id, ids],
      );
      return this.getBatchInside(client, scope.tenantId, inserted.id);
    });
  }

  private async getBatchInside(client: PoolClient, tenantId: string, batchId: string) {
    return batchView(
      requireRow(
        (
          await client.query<BatchRow>(
            `${batchProjection} WHERE batch.tenant_id=$1 AND batch.id=$2`,
            [tenantId, batchId],
          )
        ).rows[0],
      ),
    );
  }

  getBatch(actor: string, tenantId: string, batchId: string) {
    return this.scoped(actor, tenantId, (client) => this.getBatchInside(client, tenantId, batchId));
  }

  listBatches(actor: string, tenantId: string, query: RunScreeningPageQuery) {
    return this.scoped(actor, tenantId, async (client) => {
      const limit = query.limit ?? 50;
      const rows = (
        await client.query<BatchRow>(
          `${batchProjection} WHERE batch.tenant_id=$1
         AND ($2::text IS NULL OR (batch.created_at,batch.id)<(SELECT created_at,id FROM run_screening_batches WHERE tenant_id=$1 AND id=$2))
        ORDER BY batch.created_at DESC,batch.id DESC LIMIT $3`,
          [tenantId, query.cursor ?? null, limit + 1],
        )
      ).rows;
      const items = rows.slice(0, limit).map(batchView);
      return { items, ...(rows.length > limit ? { nextCursor: items.at(-1)?.id } : {}) };
    });
  }

  listResults(actor: string, tenantId: string, batchId: string, query: RunScreeningPageQuery) {
    return this.scoped(actor, tenantId, async (client) => {
      const batch = await this.getBatchInside(client, tenantId, batchId);
      const limit = query.limit ?? 50;
      const rows = (
        await client.query<
          ResultRow & {
            run_id: string;
            thread_title: string | null;
            user_input: string | null;
            user_email: string | null;
            user_display_name: string | null;
            agent_display_name: string | null;
            agent_definition_id: string | null;
            agent_revision_id: string | null;
            run_status: string | null;
            run_origin: string | null;
            run_created_at: Date | string | null;
          }
        >(
          `SELECT result.run_id,result.state,result.machine,result.review,
                  directory.thread_title,directory.user_input,directory.user_email,
                  directory.user_display_name,directory.agent_display_name,
                  directory.agent_definition_id,directory.agent_revision_id,
                  directory.status AS run_status,directory.origin AS run_origin,
                  directory.created_at AS run_created_at
        FROM run_screening_batch_runs item
        JOIN run_screening_results result USING (tenant_id,run_id)
        LEFT JOIN admin_run_directory directory
          ON directory.tenant_id=item.tenant_id AND directory.run_id=item.run_id
        WHERE item.tenant_id=$1 AND item.batch_id=$2 AND ($3::text IS NULL OR item.run_id>$3)
        ORDER BY item.run_id LIMIT $4`,
          [tenantId, batch.id, query.cursor ?? null, limit + 1],
        )
      ).rows;
      const pageRows = rows.slice(0, limit);
      if (pageRows.some((row) => row.user_input !== null || row.thread_title)) {
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
           VALUES($1,$2,$3,'*',NULL,$4::jsonb,$5)`,
          [
            randomUUID(),
            actor,
            tenantId,
            JSON.stringify({ reason: "run_screening_results", batchId: batch.id }),
            pageRows.length,
          ],
        );
      }
      const items = pageRows.map((row) => {
        const createdAt =
          row.run_created_at instanceof Date
            ? row.run_created_at.toISOString()
            : typeof row.run_created_at === "string"
              ? new Date(row.run_created_at).toISOString()
              : undefined;
        return {
          runId: row.run_id,
          screening: requireRow(projectRunScreening(row)),
          ...(row.run_status !== null && createdAt !== undefined
            ? {
                run: {
                  threadTitle: row.thread_title ?? "",
                  ...(row.user_input ? { userInput: row.user_input } : {}),
                  ...(row.user_email ? { userEmail: row.user_email } : {}),
                  ...(row.user_display_name ? { userDisplayName: row.user_display_name } : {}),
                  ...(row.agent_display_name ? { agentDisplayName: row.agent_display_name } : {}),
                  agentDefinitionId: row.agent_definition_id,
                  agentRevisionId: row.agent_revision_id,
                  status: row.run_status,
                  origin: row.run_origin,
                  createdAt,
                },
              }
            : {}),
        };
      });
      return { items, ...(rows.length > limit ? { nextCursor: items.at(-1)?.runId } : {}) };
    });
  }

  cancel(actor: string, tenantId: string, batchId: string) {
    return this.scoped(actor, tenantId, async (client) => {
      await client.query(
        `UPDATE run_screening_batches SET cancelled_at=COALESCE(cancelled_at,clock_timestamp()) WHERE tenant_id=$1 AND id=$2`,
        [tenantId, batchId],
      );
      await client.query(cancelUnscheduled, [tenantId]);
      return this.getBatchInside(client, tenantId, batchId);
    });
  }

  review(actor: string, tenantId: string, runId: string, review: RunScreeningReview) {
    return this.scoped(actor, tenantId, async (client) => {
      if (review.label && !screeningLabelMatches(review.category, review.label))
        throw new AdminControlServiceError("INVALID_INPUT");
      requireRow(
        (
          await client.query(
            "SELECT 1 FROM admin_run_screening_terminal_runs WHERE tenant_id=$1 AND run_id=$2",
            [tenantId, runId],
          )
        ).rows[0],
      );
      if (review.evidence) {
        const entry = await client.query(
          `SELECT 1 FROM admin_run_event_outline WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3 AND sequence=$4`,
          [tenantId, runId, review.evidence.attemptId, review.evidence.sequence],
        );
        if (!entry.rowCount) throw new AdminControlServiceError("INVALID_INPUT");
      }
      const result = await client.query<ResultRow>(
        `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id,state,review,reviewed_by,reviewed_at)
        VALUES($1,$2,$3,'done',$4,$3,clock_timestamp()) ON CONFLICT(tenant_id,run_id) DO UPDATE
        SET review=EXCLUDED.review,reviewed_by=EXCLUDED.reviewed_by,reviewed_at=EXCLUDED.reviewed_at
        RETURNING state, machine, review`,
        [tenantId, runId, actor, JSON.stringify(review)],
      );
      return requireRow(projectRunScreening(result.rows[0]));
    });
  }

  async discoverAutomatic() {
    const target = await this.dispatch<{
      tenant_id: string;
      actor_user_id: string;
    }>(`SELECT tenant_id,actor_user_id FROM admin_run_screening_auto
      WHERE polled_at < now()-interval '5 seconds' ORDER BY polled_at,tenant_id LIMIT 1`);
    if (!target) return;
    await this.scoped(target.actor_user_id, target.tenant_id, async (client) => {
      const settings = (
        await client.query<Settings>(
          `UPDATE run_screening_settings SET polled_at=clock_timestamp()
        WHERE tenant_id=$1 AND actor_user_id=$2 AND enabled_since IS NOT NULL AND polled_at<now()-interval '5 seconds'
        RETURNING credential,enabled_since,agent_definition_ids`,
          [target.tenant_id, target.actor_user_id],
        )
      ).rows[0];
      if (!settings?.credential) return;
      await client.query(
        `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id,automatic_since)
        SELECT run.tenant_id,run.run_id,$2,settings.enabled_since FROM admin_run_screening_terminal_runs run
        JOIN run_screening_settings settings USING (tenant_id)
        LEFT JOIN run_screening_results previous USING (tenant_id,run_id)
        WHERE run.tenant_id=$1 AND run.updated_at >= settings.enabled_since
        AND (cardinality(settings.agent_definition_ids)=0 OR run.agent_definition_id=ANY(settings.agent_definition_ids))
        AND (previous.run_id IS NULL OR (previous.automatic_since IS DISTINCT FROM settings.enabled_since AND
          (previous.state IN ('queued','cancelled') OR (previous.state='done'
            AND previous.machine->>'source' IS DISTINCT FROM 'decision' AND NOT COALESCE(previous.machine ? 'failure',false)))))
        ORDER BY run.updated_at,run.run_id LIMIT 100
        ON CONFLICT (tenant_id,run_id) DO UPDATE SET state='queued',automatic_since=EXCLUDED.automatic_since,
          updated_at=clock_timestamp()
        WHERE run_screening_results.automatic_since IS DISTINCT FROM EXCLUDED.automatic_since
          AND (run_screening_results.state IN ('queued','cancelled') OR (run_screening_results.state='done'
            AND run_screening_results.machine->>'source' IS DISTINCT FROM 'decision'
            AND NOT COALESCE(run_screening_results.machine ? 'failure',false)))`,
        [target.tenant_id, target.actor_user_id],
      );
    });
  }

  async tick() {
    await this.discoverAutomatic();
    const job = await this.dispatch<Job>(
      `SELECT tenant_id,run_id,actor_user_id FROM admin_run_screening_pending
      ORDER BY updated_at,tenant_id,run_id LIMIT 1`,
    );
    if (!job) return false;
    const claim = randomUUID();
    const reservation = await this.scoped(job.actor_user_id, job.tenant_id, async (client) => {
      const result = (
        await client.query<{
          state: "queued" | "processing";
          decision_retries: number;
          configured: boolean;
        }>(
          `SELECT result.state,result.decision_retries,settings.credential IS NOT NULL AS configured
        FROM run_screening_results result
        JOIN admin_run_screening_pending pending USING (tenant_id,run_id)
        LEFT JOIN run_screening_settings settings USING (tenant_id)
        WHERE result.tenant_id=$1 AND result.run_id=$2 AND pending.actor_user_id=$3 FOR UPDATE OF result SKIP LOCKED`,
          [job.tenant_id, job.run_id, job.actor_user_id],
        )
      ).rows[0];
      if (!result) return undefined;
      const decision = result.state === "queued" && result.configured;
      if (decision) {
        const quota = await client.query(
          `UPDATE run_screening_decision_quota
             SET available_at=clock_timestamp()+interval '1 minute',claim_id=$1
           WHERE available_at<=clock_timestamp()`,
          [claim],
        );
        if (!quota.rowCount) return undefined;
      }
      await client.query(
        `UPDATE run_screening_results SET state='processing',claim_id=$3,actor_user_id=$4,lease_until=clock_timestamp()+interval '1 minute'
        WHERE tenant_id=$1 AND run_id=$2`,
        [job.tenant_id, job.run_id, claim, job.actor_user_id],
      );
      return { ...result, decision };
    });
    if (!reservation) return false;
    // 租约过期可能意味着请求已计费。显式报告中断，避免领取者自动重发。
    let outcome: ScreeningDecisionOutcome = {
      result: {
        status: "failed",
        failure: reservation.state === "processing" ? "interrupted" : "source_unavailable",
      },
      tokens: 0,
    };
    if (reservation.state === "queued") {
      const input = await this.scoped(job.actor_user_id, job.tenant_id, (client) =>
        this.evidence(client, job),
      );
      if (input) {
        outcome =
          input.apiKey && reservation.decision
            ? await this.decide(input.evidence, input.apiKey)
            : { result: ruleScreening(input.evidence), tokens: 0 };
      }
    }
    await this.scoped(job.actor_user_id, job.tenant_id, async (client) => {
      const rateLimited = outcome.result.failure === "provider_rate_limited";
      if (rateLimited && reservation.decision_retries < decisionMaxRetries) {
        // 429 明确拒绝了本次请求，可释放租约并让原批次在配额恢复后重领。
        await client.query(
          `UPDATE run_screening_results SET state='queued',claim_id=NULL,lease_until=NULL,
            decision_retries=decision_retries+1,updated_at=clock_timestamp()
           WHERE tenant_id=$1 AND run_id=$2 AND claim_id=$3 AND lease_until>clock_timestamp()`,
          [job.tenant_id, job.run_id, claim],
        );
        await client.query(`${cancelUnscheduled} AND result.run_id=$2`, [
          job.tenant_id,
          job.run_id,
        ]);
      } else {
        await client.query(
          `UPDATE run_screening_results SET state='done',claim_id=NULL,lease_until=NULL,machine=$4,
            input_tokens=$5,decision_retries=0,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND run_id=$2 AND claim_id=$3 AND lease_until>clock_timestamp()`,
          [
            job.tenant_id,
            job.run_id,
            claim,
            JSON.stringify(storeRunScreening(outcome.result)),
            outcome.tokens,
          ],
        );
      }
      if (reservation.decision) {
        const tokens =
          outcome.tokens || (outcome.result.failure ? screeningEstimatedTokensPerRun : 0);
        const delay = rateLimited
          ? Math.max(
              1_000,
              outcome.retryAfterMs ?? decisionInitialBackoffMs * 2 ** reservation.decision_retries,
            )
          : Math.ceil((tokens * 60_000) / decisionTokensPerMinute);
        await client.query(
          `UPDATE run_screening_decision_quota SET claim_id=NULL,
           available_at=clock_timestamp()+($2::double precision * interval '1 millisecond')
           WHERE claim_id=$1`,
          [claim, delay],
        );
      }
    });
    return true;
  }

  private async evidence(client: PoolClient, job: Job) {
    const run = (
      await client.query<{
        status: ScreeningEvidence["status"];
        latest_attempt_id: string | null;
        attempt_count: number;
        negative: boolean;
        previous_file_delivery: boolean;
      }>(
        `SELECT run.status,directory.latest_attempt_id,directory.attempt_count::int,
          feedback.run_id IS NOT NULL AS negative,
          directory.attempt_count>1 AND EXISTS (
            SELECT 1 FROM admin_run_event_outline event
            WHERE event.tenant_id=run.tenant_id AND event.run_id=run.run_id
              AND event.attempt_id<>directory.latest_attempt_id AND event.kind='agent_event'
              AND event.payload @> '{"type":"tool.completed","name":"deliver_file","isError":false}'
          ) AS previous_file_delivery
        FROM admin_run_screening_terminal_runs run JOIN admin_run_directory directory USING (tenant_id,run_id)
        LEFT JOIN admin_run_screening_negative_feedback feedback USING (tenant_id,run_id)
        WHERE run.tenant_id=$1 AND run.run_id=$2`,
        [job.tenant_id, job.run_id],
      )
    ).rows[0];
    if (!run) return undefined;
    const auditId = randomUUID();
    await client.query(
      `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
      VALUES($1,$2,$3,$4,$5,'{"reason":"run_screening"}')`,
      [auditId, job.actor_user_id, job.tenant_id, job.run_id, run.latest_attempt_id],
    );
    await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [auditId]);
    const input =
      (
        await client.query<{ input: string }>(
          `SELECT input_text AS input
      FROM admin_run_screening_inputs WHERE tenant_id=$1 AND run_id=$2`,
          [job.tenant_id, job.run_id],
        )
      ).rows[0]?.input ?? "";
    const items = (
      await client.query<{
        sequence: number;
        type: string;
        name: string | null;
        code: string | null;
      }>(
        `SELECT sequence::float8 AS sequence,
        CASE WHEN kind='attempt_state_changed' THEN 'attempt_failed'
             WHEN payload->>'type'='tool.completed' THEN CASE WHEN payload->'isError'='true'::jsonb THEN 'tool_error' ELSE 'tool_success' END
             ELSE payload->>'type' END AS type,
        left(payload->>'name',128) AS name,left(COALESCE(payload->>'code',payload->'failure'->>'code'),128) AS code
        FROM admin_run_event_content WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3
          AND ((kind='attempt_state_changed' AND payload->>'status' IN ('failed','cancelled')) OR (kind='agent_event' AND
            payload->>'type' IN ('tool.completed','error','runtime.notice')))
        ORDER BY sequence DESC LIMIT 256`,
        [job.tenant_id, job.run_id, run.latest_attempt_id],
      )
    ).rows.reverse();
    const replyEvent = (
      await client.query<{
        sequence: number;
        stop_reason: string | null;
        reply: string | null;
      }>(
        `WITH completions AS MATERIALIZED (
          SELECT sequence,payload->>'stopReason' AS stop_reason FROM admin_run_event_content
          WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3 AND kind='agent_event'
            AND payload->>'type'='message.completed'
          ORDER BY sequence DESC LIMIT 2
        )
        SELECT completion.sequence::float8 AS sequence,completion.stop_reason,body.reply
        FROM (SELECT * FROM completions ORDER BY sequence DESC LIMIT 1) completion
        LEFT JOIN LATERAL (
          SELECT string_agg(segment.text,'' ORDER BY segment.sequence) AS reply
          FROM (
            SELECT delta.sequence,delta.payload->>'delta' AS text,
              sum(octet_length(delta.payload->>'delta')) OVER () AS bytes
            FROM admin_run_event_content delta
            WHERE delta.tenant_id=$1 AND delta.run_id=$2 AND delta.attempt_id=$3 AND delta.kind='agent_event'
              AND delta.payload->>'type'='message.delta' AND delta.sequence<completion.sequence
              AND delta.sequence>COALESCE((SELECT sequence FROM completions ORDER BY sequence DESC OFFSET 1),-1)
          ) segment WHERE segment.bytes<=262144
        ) body ON completion.stop_reason IS DISTINCT FROM 'toolUse'`,
        [job.tenant_id, job.run_id, run.latest_attempt_id],
      )
    ).rows[0];
    const latestSuccessfulTool = new Map<string, number>();
    for (const item of items)
      if (item.type === "tool_success" && item.name)
        latestSuccessfulTool.set(item.name, item.sequence);
    const attemptId = run.latest_attempt_id;
    const events: ScreeningEvent[] = [];
    const reply = replyEvent?.reply ?? "";
    if (attemptId) {
      const runtime = items.filter(
        (item) => item.type !== "tool_error" && item.type !== "tool_success",
      );
      const failures = items.filter((item) => item.type === "tool_error");
      const successes = items.filter(
        (item) => item.name && latestSuccessfulTool.get(item.name) === item.sequence,
      );
      const selected = [
        ...new Set([...runtime.slice(0, 1), ...runtime.slice(-3)]),
        ...failures.slice(0, 4),
        ...successes.slice(-3),
      ];
      for (const item of selected) {
        events.push({
          attemptId,
          sequence: item.sequence,
          type: item.type,
          ...(item.name ? { name: item.name } : {}),
          ...(item.code ? { code: item.code } : {}),
          ...(item.type === "tool_error" &&
          item.name &&
          (latestSuccessfulTool.get(item.name) ?? -1) > item.sequence
            ? { laterSameToolSucceeded: true }
            : {}),
        });
      }
      if (replyEvent && reply.trim())
        events.push({ attemptId, sequence: replyEvent.sequence, type: "message.completed" });
      events.sort((a, b) => a.sequence - b.sequence);
    }
    const evidence: ScreeningEvidence = {
      status: run.status,
      negativeFeedback: run.negative,
      input: readFileReferences(stripAttachmentsFromUserFacingPrompt(input)).text,
      reply,
      replyIncomplete: replyEvent?.stop_reason === "length",
      events,
      attemptCount: run.attempt_count,
      previousFileDelivery: run.previous_file_delivery,
    };
    const settings = await findSettings(client, job.tenant_id);
    return {
      evidence,
      ...(settings?.credential
        ? { apiKey: this.cipher.decrypt(`run-screening:${job.tenant_id}`, settings.credential) }
        : {}),
    };
  }
}
