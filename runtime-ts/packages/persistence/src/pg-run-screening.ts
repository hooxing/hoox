import { randomUUID } from "node:crypto";
import {
  AdminControlServiceError,
  canInspectScreeningFile,
  defaultScreeningProfile,
  decideRunScreening,
  decisionInputUsdPerMillion,
  type FullScreeningEvidence,
  fullScreeningEstimatedTokens,
  ruleScreening,
  screeningStructuredText,
  type RunTrajectoryReaderPort,
  type ScreeningFile,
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
  RunScreeningCoverageSource,
  RunScreeningDetail,
  RunScreeningPageQuery,
  RunScreeningReview,
  RunScreeningScope,
  RunScreeningSettingsWrite,
  RunScreeningTrendQuery,
  RunScreeningProfile,
} from "@hoox/protocol";
import { readFileReferences } from "@hoox/protocol/file-references";
import { stripAttachmentsFromUserFacingPrompt } from "@hoox/resource";
import type { Pool, PoolClient } from "pg";
import type { SkillContentStore } from "@hoox/skill";
import type { BlobStore, StableBlobRef } from "./blob-store.js";
import { resolveActiveEvaluationContentAccess } from "./pg-evaluation-import.js";
import {
  type EncryptedModelProviderCredential,
  ModelProviderCredentialCipher,
} from "./model-provider-credential.js";
import { withTransaction } from "./postgres.js";
import { readScreeningTrends } from "./pg-run-screening-trends.js";

type Settings = {
  credential: EncryptedModelProviderCredential | null;
  enabled_since: Date | null;
  agent_definition_ids: string[];
  profiles: RunScreeningSettingsWrite["context"] | null;
  rate_scope: string | null;
};
type StoredScreeningDetail = RunScreeningDetail & {
  diagnosticReason?: RunScreeningDetail["reason"];
  decisionFailure?: RunScreeningDetail["failure"];
  requestProfile?: RunScreeningProfile;
};

type ResultRow = {
  state: "queued" | "processing" | "done" | "cancelled";
  machine: StoredScreeningDetail | null;
  review: RunScreeningReview | null;
};
type Job = { tenant_id: string; run_id: string; actor_user_id: string };
type ContextRow = { source: RunScreeningCoverageSource; incomplete: boolean; body: unknown };
type ScreeningSources = {
  trajectories: RunTrajectoryReaderPort;
  blobs: Pick<BlobStore, "getBytes">;
  skills: SkillContentStore;
  defaultHarness: string;
  platformSecrets: readonly string[];
};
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

function storeRunScreening(
  result: RunScreeningDetail,
  requestProfile?: RunScreeningProfile,
): StoredScreeningDetail {
  const reason = result.reason && compatibleReason[result.reason];
  const failure = result.failure && compatibleFailure[result.failure];
  // 回滚时旧进程仍能读取通用原因及失败码。
  return {
    ...result,
    ...(requestProfile ? { requestProfile } : {}),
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
    const { diagnosticReason, decisionFailure, requestProfile: _profile, ...machine } = row.machine;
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
    ...(row.machine?.metrics ? { metrics: row.machine.metrics } : {}),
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
    context: settings?.profiles ?? { default: defaultScreeningProfile, agents: [] },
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
const decisionMaxRetries = 3;
const decisionInitialBackoffMs = 15_000;
const suspicious = `(run.status='failed' OR feedback.run_id IS NOT NULL OR COALESCE(directory.failed_tool_calls,0)>0 OR COALESCE(directory.error_count,0)>0)`;
const candidates = `WITH matches AS MATERIALIZED (SELECT run.* ${matchRuns})
  SELECT run.run_id, run.created_at, run.agent_definition_id, ${suspicious} AS suspicious FROM matches run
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
      `SELECT credential,enabled_since,agent_definition_ids,profiles,rate_scope
    FROM run_screening_settings WHERE tenant_id=$1 ${lock ? "FOR UPDATE" : ""}`,
      [tenantId],
    )
  ).rows[0];
}
function profileFor(settings: Settings | undefined, agent: string | null): RunScreeningProfile {
  return (
    settings?.profiles?.agents.find((entry) => entry.agentDefinitionId === agent)?.profile ??
    settings?.profiles?.default ??
    defaultScreeningProfile
  );
}

function requireRow<T>(value: T | undefined): T {
  if (value === undefined) throw new AdminControlServiceError("NOT_FOUND");
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function historyEvidence(wrapper: Record<string, unknown>, material = wrapper.body) {
  const body = asRecord(material);
  const entry = { kind: wrapper.kind, order: wrapper.order };
  if (wrapper.kind === "tool_call")
    return { ...entry, tool: wrapper.tool, arguments: body.arguments };
  if (wrapper.kind === "tool_result")
    return { ...entry, tool: wrapper.tool, text: body.text, error: body.isError };
  const segments = Array.isArray(body.content) ? body.content.map(asRecord) : [];
  return {
    ...entry,
    text:
      typeof body.text === "string"
        ? body.text
        : segments
            .filter((item) => item.type === "text" && typeof item.text === "string")
            .map((item) => item.text)
            .join("\n"),
  };
}

/** HTTP 与后台领取共用同一份逐租户标注，批次仅保存纳入的 Run。 */
export class PgRunScreeningRepository {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: ModelProviderCredentialCipher,
    private readonly decide = decideRunScreening,
    private readonly sources?: ScreeningSources,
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

  private keyRateScope(key: string) {
    return this.cipher.runtimeConfigSignature(`screening-rate:v1:${key}`);
  }

  settings(actor: string, tenantId: string) {
    return this.scoped(actor, tenantId, async (client) =>
      settingsView(await findSettings(client, tenantId)),
    );
  }

  trends(actor: string, tenantId: string, query: RunScreeningTrendQuery) {
    return this.scoped(actor, tenantId, async (client) => {
      const trend = await readScreeningTrends(client, tenantId, query);
      await client.query(
        `INSERT INTO admin_run_content_access_audits(
          audit_id,actor_user_id,tenant_id,run_id,query_summary
        ) VALUES($1,$2,$3,'*',$4::jsonb)`,
        [
          randomUUID(),
          actor,
          tenantId,
          JSON.stringify({
            type: "run_screening_trends",
            ...query,
            from: trend.from,
            to: trend.to,
          }),
        ],
      );
      return trend;
    });
  }

  saveSettings(actor: string, tenantId: string, input: RunScreeningSettingsWrite) {
    return this.scoped(actor, tenantId, async (client) => {
      await client.query(
        `INSERT INTO run_screening_settings(tenant_id,actor_user_id)
        VALUES($1,$2) ON CONFLICT (tenant_id) DO NOTHING`,
        [tenantId, actor],
      );
      const previous = requireRow(await findSettings(client, tenantId, true));
      if (
        input.context &&
        new Set(input.context.agents.map((entry) => entry.agentDefinitionId)).size !==
          input.context.agents.length
      ) {
        throw new AdminControlServiceError("INVALID_INPUT");
      }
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
              agent_definition_ids=$6, actor_user_id=$2, updated_at=clock_timestamp(),profiles=$7,rate_scope=$8
        WHERE tenant_id=$1 RETURNING credential,enabled_since,agent_definition_ids,profiles,rate_scope`,
        [
          tenantId,
          actor,
          credential,
          enabled,
          sameSelection,
          agentIds,
          input.context ?? previous.profiles ?? null,
          input.apiKey === undefined
            ? previous.rate_scope
            : input.apiKey === null
              ? null
              : this.keyRateScope(input.apiKey),
        ],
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
      const settings = await findSettings(client, scope.tenantId);
      const credentialConfigured = Boolean(settings?.credential);
      const groups =
        plannedRuns && settings?.profiles
          ? await client.query<{ agent_definition_id: string | null; n: number }>(
              `SELECT agent_definition_id,count(*)::int AS n FROM (${candidates}) candidate GROUP BY agent_definition_id`,
              scopeParams(scope),
            )
          : undefined;
      const estimatedInputTokens =
        groups && row.matched > 0
          ? Math.ceil(
              (plannedRuns *
                groups.rows.reduce(
                  (total, group) =>
                    total +
                    group.n *
                      (profileFor(settings, group.agent_definition_id).mode === "full"
                        ? fullScreeningEstimatedTokens
                        : screeningEstimatedTokensPerRun),
                  0,
                )) /
                row.matched,
            )
          : plannedRuns * screeningEstimatedTokensPerRun;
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
      const settings = await findSettings(client, scope.tenantId);
      const configured = Boolean(settings?.credential);
      if (scope.refresh && !configured)
        throw new AdminControlServiceError("INVALID_INPUT", "重新判别需要配置 Decision API 密钥");
      const selected = await client.query<{ run_id: string; agent_definition_id: string | null }>(
        `WITH eligible AS (${candidates}), ranked AS (
        SELECT *,row_number() OVER(ORDER BY md5(run_id||$8)) AS sample_rank FROM eligible
      ) SELECT run_id,agent_definition_id FROM ranked ORDER BY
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
               ($4 AND ($5 OR run_screening_results.machine->>'source' IS DISTINCT FROM 'decision'
                 OR run_screening_results.machine ? 'failure'
                 OR COALESCE(run_screening_results.machine->'requestProfile',$7::jsonb)
                    IS DISTINCT FROM ($6::jsonb->run_screening_results.run_id)))))`,
        [
          scope.tenantId,
          actor,
          ids,
          configured,
          scope.refresh === true,
          JSON.stringify(
            Object.fromEntries(
              selected.rows.map((row) => [
                row.run_id,
                profileFor(settings, row.agent_definition_id),
              ]),
            ),
          ),
          JSON.stringify(defaultScreeningProfile),
        ],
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
        }>(
          `SELECT result.state,result.decision_retries
        FROM run_screening_results result
        JOIN admin_run_screening_pending pending USING (tenant_id,run_id)
        WHERE result.tenant_id=$1 AND result.run_id=$2 AND pending.actor_user_id=$3 FOR UPDATE OF result SKIP LOCKED`,
          [job.tenant_id, job.run_id, job.actor_user_id],
        )
      ).rows[0];
      if (!result) return undefined;
      const settings =
        result.state === "queued" ? await findSettings(client, job.tenant_id, true) : undefined;
      let rateScope: string | undefined;
      if (settings?.credential) {
        rateScope =
          settings.rate_scope ??
          this.keyRateScope(
            this.cipher.decrypt(`run-screening:${job.tenant_id}`, settings.credential),
          );
        await client.query("SELECT set_config('app.run_screening_rate_scope',$1,true)", [
          rateScope,
        ]);
        if (!settings.rate_scope)
          await client.query("UPDATE run_screening_settings SET rate_scope=$2 WHERE tenant_id=$1", [
            job.tenant_id,
            rateScope,
          ]);
        const quota = await client.query(
          `INSERT INTO run_screening_key_rate(scope,available_at,claim_id)
           VALUES($1,clock_timestamp()+interval '3 minutes',$2)
           ON CONFLICT(scope) DO UPDATE SET available_at=EXCLUDED.available_at,claim_id=EXCLUDED.claim_id
           WHERE run_screening_key_rate.available_at<=clock_timestamp()`,
          [rateScope, claim],
        );
        if (!quota.rowCount) return undefined;
      }
      await client.query(
        `UPDATE run_screening_results SET state='processing',claim_id=$3,actor_user_id=$4,lease_until=clock_timestamp()+interval '3 minutes'
        WHERE tenant_id=$1 AND run_id=$2`,
        [job.tenant_id, job.run_id, claim, job.actor_user_id],
      );
      return { ...result, rateScope };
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
    let requestProfile: RunScreeningProfile | undefined;
    if (reservation.state === "queued") {
      const input = await this.scoped(job.actor_user_id, job.tenant_id, (client) =>
        this.evidence(client, job),
      );
      if (input?.apiKey && reservation.rateScope) {
        const projected = await this.includeTrajectories(
          job,
          await this.includeFileAndSkillContent(job, input.evidence, input.contextRows),
          input.attempts,
        );
        const current = await this.scoped(job.actor_user_id, job.tenant_id, async (client) => {
          const live = await client.query(
            `SELECT 1 FROM run_screening_results
             WHERE tenant_id=$1 AND run_id=$2 AND claim_id=$3 AND lease_until>clock_timestamp()+interval '60 seconds'`,
            [job.tenant_id, job.run_id, claim],
          );
          return live.rowCount ? findSettings(client, job.tenant_id) : undefined;
        });
        if (
          current?.rate_scope === reservation.rateScope &&
          JSON.stringify(profileFor(current, input.agentDefinitionId)) ===
            JSON.stringify(input.evidence.profile)
        ) {
          requestProfile = input.evidence.profile;
          outcome = await this.decide(projected, input.apiKey);
        } else {
          outcome = { result: { status: "failed", failure: "configuration_changed" }, tokens: 0 };
        }
      } else if (input) {
        outcome = { result: ruleScreening(input.evidence), tokens: 0 };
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
            JSON.stringify(storeRunScreening(outcome.result, requestProfile)),
            outcome.tokens,
          ],
        );
      }
      if (reservation.rateScope) {
        await client.query("SELECT set_config('app.run_screening_rate_scope',$1,true)", [
          reservation.rateScope,
        ]);
        await client.query(
          `UPDATE run_screening_key_rate SET claim_id=NULL,
           consecutive_rejections=CASE WHEN $3 THEN LEAST(consecutive_rejections+1,10) ELSE 0 END,
           available_at=clock_timestamp()+(CASE WHEN $3 THEN
             GREATEST(1000,COALESCE($4::double precision,$5::double precision*2^LEAST(consecutive_rejections,5)))
             ELSE 0 END * interval '1 millisecond')
           WHERE scope=$1 AND claim_id=$2`,
          [
            reservation.rateScope,
            claim,
            rateLimited,
            outcome.retryAfterMs ?? null,
            decisionInitialBackoffMs,
          ],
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
        agent_definition_id: string | null;
        attempts: { attemptId: string; status: string; stage: string }[];
      }>(
        `SELECT run.status,directory.latest_attempt_id,directory.attempt_count::int,run.agent_definition_id,directory.attempts,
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
    const settings = await findSettings(client, job.tenant_id);
    const profile = profileFor(settings, run.agent_definition_id);
    const auditId = randomUUID();
    await client.query(
      `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
      VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [
        auditId,
        job.actor_user_id,
        job.tenant_id,
        job.run_id,
        run.latest_attempt_id,
        JSON.stringify({
          reason: "run_screening",
          mode: profile.mode,
          redact: profile.redact,
          includeFiles: profile.includeFiles,
        }),
      ],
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
        reduced: boolean;
      }>(
        `WITH completions AS MATERIALIZED (
          SELECT sequence,payload->>'stopReason' AS stop_reason FROM admin_run_event_content
          WHERE tenant_id=$1 AND run_id=$2 AND attempt_id=$3 AND kind='agent_event'
            AND payload->>'type'='message.completed'
          ORDER BY sequence DESC LIMIT 2
        )
        SELECT completion.sequence::float8 AS sequence,completion.stop_reason,body.reply,body.reduced
        FROM (SELECT * FROM completions ORDER BY sequence DESC LIMIT 1) completion
        LEFT JOIN LATERAL (
          SELECT string_agg(segment.text,'' ORDER BY segment.sequence) FILTER (WHERE segment.bytes<=262144) AS reply,
                 COALESCE(max(segment.bytes)>262144,false) AS reduced
          FROM (
            SELECT delta.sequence,delta.payload->>'delta' AS text,
              sum(octet_length(delta.payload->>'delta')) OVER (ORDER BY delta.sequence) AS bytes
            FROM admin_run_event_content delta
            WHERE delta.tenant_id=$1 AND delta.run_id=$2 AND delta.attempt_id=$3 AND delta.kind='agent_event'
              AND delta.payload->>'type'='message.delta' AND delta.sequence<completion.sequence
              AND delta.sequence>COALESCE((SELECT sequence FROM completions ORDER BY sequence DESC OFFSET 1),-1)
          ) segment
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
    const contextRows =
      settings?.credential && (profile.mode === "full" || profile.includeFiles)
        ? await this.readContextRows(client, job, profile.mode === "summary")
        : [];
    const evidence: ScreeningEvidence = {
      status: run.status,
      negativeFeedback: run.negative,
      input: readFileReferences(stripAttachmentsFromUserFacingPrompt(input)).text,
      reply,
      replyIncomplete: replyEvent?.stop_reason === "length" || replyEvent?.reduced === true,
      events,
      attemptCount: run.attempt_count,
      previousFileDelivery: run.previous_file_delivery,
      profile,
      ...(this.sources ? { platformSecrets: this.sources.platformSecrets } : {}),
      ...(profile.mode === "full" && settings?.credential
        ? { full: this.fullContext(contextRows, run.attempts) }
        : {}),
    };
    return {
      evidence,
      agentDefinitionId: run.agent_definition_id,
      attempts: run.attempts,
      contextRows,
      ...(settings?.credential
        ? { apiKey: this.cipher.decrypt(`run-screening:${job.tenant_id}`, settings.credential) }
        : {}),
    };
  }

  private async readContextRows(client: PoolClient, job: Job, filesOnly: boolean) {
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [job.tenant_id]);
    return (
      await client.query<ContextRow>(
        `SELECT source,incomplete,body FROM (
          SELECT source,incomplete,body,ordinal,ROW_NUMBER() OVER (PARTITION BY source ORDER BY ordinal DESC) AS row_number
          FROM admin_run_screening_context WHERE tenant_id=$1 AND run_id=$2 AND (NOT $3::boolean OR source='files')
        ) picked WHERE row_number<=41 ORDER BY source,ordinal DESC`,
        [job.tenant_id, job.run_id, filesOnly],
      )
    ).rows;
  }

  private fullContext(
    rows: readonly ContextRow[],
    attempts: { status: string; stage: string }[],
  ): FullScreeningEvidence {
    const grouped = new Map<RunScreeningCoverageSource, unknown[]>();
    const reduced = new Set<RunScreeningCoverageSource>();
    const missing = new Set<RunScreeningCoverageSource>();
    for (const row of rows) {
      const group = grouped.get(row.source) ?? [];
      if (group.length >= 40 || row.incomplete) {
        reduced.add(row.source);
        continue;
      }
      const { blob: _blob, skillBlob: _skillBlob, historyBlob, ...body } = asRecord(row.body);
      if (row.source === "instructions" && !body.harnessPrompt && this.sources?.defaultHarness)
        body.harnessPrompt = this.sources.defaultHarness;
      if (row.source === "history" && !historyBlob) group.push(historyEvidence(body));
      else if (row.source !== "history") group.push(body);
      grouped.set(row.source, group);
    }
    if (!grouped.has("instructions")) missing.add("instructions");
    if (attempts.length > 6) reduced.add("attempts");
    return {
      missing: [...missing],
      reduced: [...reduced],
      sections: [
        {
          source: "attempts",
          text: screeningStructuredText(
            attempts.slice(-6).map(({ status, stage }) => ({ status, stage })),
          ),
        },
        ...[...grouped].map(([source, bodies]) => ({
          source,
          text: screeningStructuredText(bodies.reverse()),
        })),
      ],
    };
  }

  private async includeFileAndSkillContent(
    job: Job,
    evidence: ScreeningEvidence,
    contextRows: readonly ContextRow[],
  ): Promise<ScreeningEvidence> {
    const files: ScreeningFile[] = [];
    const descriptions: unknown[] = [];
    const history: unknown[] = [];
    let filesIncomplete = false;
    let skillsIncomplete = false;
    let historyIncomplete = false;
    for (const row of contextRows) {
      const body = asRecord(row.body);
      if (row.source === "history" && body.historyBlob) {
        const ref = asRecord(body.historyBlob);
        if (
          !this.sources ||
          history.length >= 12 ||
          typeof ref.bytes !== "number" ||
          typeof ref.sha256 !== "string" ||
          typeof ref.incarnationId !== "string" ||
          typeof ref.physicalObjectKey !== "string"
        ) {
          historyIncomplete = true;
          continue;
        }
        try {
          const bytes = await this.sources.blobs.getBytes(
            { tenantId: job.tenant_id },
            {
              kind: "stable",
              tenantId: job.tenant_id,
              purpose: "trace",
              mediaType: "application/json; charset=utf-8",
              size: ref.bytes,
              sha256: ref.sha256,
              incarnationId: ref.incarnationId,
              physicalObjectKey: ref.physicalObjectKey,
            },
          );
          history.push(historyEvidence(body, JSON.parse(Buffer.from(bytes).toString("utf8"))));
        } catch {
          historyIncomplete = true;
        }
      }
      if (row.source === "skills" && body.loaded === true) {
        const ref = asRecord(body.skillBlob);
        if (
          !this.sources ||
          typeof ref.blobRef !== "string" ||
          typeof ref.expectedDigest !== "string" ||
          typeof ref.expectedSizeBytes !== "number" ||
          ref.expectedSizeBytes > 48_000 ||
          descriptions.length >= 12
        ) {
          skillsIncomplete = true;
          continue;
        }
        try {
          const bytes = await this.sources.skills.read({
            blobRef: ref.blobRef,
            expectedDigest: ref.expectedDigest,
            expectedSizeBytes: ref.expectedSizeBytes,
          });
          descriptions.push({
            name: body.name,
            version: body.version,
            instructions: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          });
        } catch {
          skillsIncomplete = true;
        }
      }
      if (row.source !== "files" || body.publication === "failed") continue;
      const mediaType = body.mediaType;
      const role = body.role;
      const size = body.bytes;
      const ref = asRecord(body.blob);
      if (
        !evidence.profile?.includeFiles ||
        !this.sources ||
        files.length >= 3 ||
        typeof mediaType !== "string" ||
        !canInspectScreeningFile(mediaType) ||
        (role !== "attachment" && role !== "deliverable") ||
        typeof size !== "number" ||
        size < 1 ||
        size > 8 * 1024 * 1024 ||
        typeof ref.sha256 !== "string" ||
        typeof ref.incarnationId !== "string" ||
        typeof ref.physicalObjectKey !== "string"
      ) {
        filesIncomplete = true;
        continue;
      }
      const blob: StableBlobRef = {
        kind: "stable",
        tenantId: job.tenant_id,
        purpose: "resource",
        mediaType,
        size,
        sha256: ref.sha256,
        incarnationId: ref.incarnationId,
        physicalObjectKey: ref.physicalObjectKey,
      };
      try {
        files.push({
          role,
          mediaType,
          bytes: await this.sources.blobs.getBytes({ tenantId: job.tenant_id }, blob),
        });
      } catch {
        filesIncomplete = true;
      }
    }
    const full = evidence.full;
    return {
      ...evidence,
      ...(files.length ? { files } : {}),
      ...(filesIncomplete ? { filesIncomplete } : {}),
      ...(full
        ? {
            full: {
              ...full,
              missing: [
                ...new Set([
                  ...full.missing,
                  ...(skillsIncomplete ? ["skills" as const] : []),
                  ...(historyIncomplete ? ["history" as const] : []),
                ]),
              ],
              sections: [
                ...full.sections,
                ...(descriptions.length
                  ? [{ source: "skills" as const, text: screeningStructuredText(descriptions) }]
                  : []),
                ...(history.length
                  ? [
                      {
                        source: "history" as const,
                        text: screeningStructuredText(history.reverse()),
                      },
                    ]
                  : []),
              ],
            },
          }
        : {}),
    };
  }

  private async includeTrajectories(
    job: Job,
    evidence: ScreeningEvidence,
    attempts: readonly { attemptId: string }[],
  ): Promise<ScreeningEvidence> {
    if (!evidence.full) return evidence;
    const trace = this.sources?.trajectories;
    const missing = new Set(evidence.full.missing);
    const reduced = new Set(evidence.full.reduced);
    const entries: unknown[] = [];
    const supplements: unknown[] = [];
    if (!trace) missing.add("tools");
    else {
      for (const [index, attempt] of attempts.slice(-6).entries()) {
        try {
          const page = await trace.readPage({
            actorUserId: job.actor_user_id,
            auditId: randomUUID(),
            tenantId: job.tenant_id,
            runId: job.run_id,
            attemptId: attempt.attemptId,
            eventTypes: [
              "tool_execution_start",
              "tool_execution_end",
              "runtime_tool_event",
              "steer",
            ],
            limit: 100,
          });
          if (page.hasMore || page.records.some((item) => item.truncated)) reduced.add("tools");
          for (const item of page.records) {
            if (item.truncated) continue;
            const event = item.event;
            if (event === null || typeof event !== "object") continue;
            // 从逻辑事件选工具语义字段，排除平台诊断字段、宿主标识和原始模型报文。
            const data = event as Record<string, unknown>;
            if (item.type === "steer" && typeof data.text === "string") {
              supplements.push({ attempt: index + 1, text: data.text });
              continue;
            }
            const result = asRecord(data.result);
            const content = Array.isArray(result.content) ? result.content.map(asRecord) : [];
            const receipt = asRecord(data.event);
            entries.push({
              attempt: index + 1,
              type: item.type,
              tool: data.toolName ?? receipt.name,
              arguments: data.args,
              result: content.filter((part) => part.type === "text").map((part) => part.text),
              error: data.isError ?? receipt.isError,
              ...(item.type === "runtime_tool_event"
                ? { receipt: receipt.type, code: asRecord(receipt.failure).code }
                : {}),
            });
          }
        } catch {
          missing.add("tools");
        }
      }
      if (entries.length === 0 && evidence.events.some((item) => item.type.startsWith("tool_")))
        missing.add("tools");
    }
    return {
      ...evidence,
      full: {
        missing: [...missing],
        reduced: [...reduced],
        sections: [
          ...evidence.full.sections,
          ...(entries.length
            ? [{ source: "tools" as const, text: screeningStructuredText(entries) }]
            : []),
          ...(supplements.length
            ? [{ source: "turn" as const, text: screeningStructuredText(supplements) }]
            : []),
        ],
      },
    };
  }
}
