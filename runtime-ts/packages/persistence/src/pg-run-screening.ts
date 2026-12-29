import { randomUUID } from "node:crypto";
import type { CliRunAccess } from "@hoox/admin-control";
import {
  AdminControlServiceError,
  canInspectScreeningFile,
  decideRunScreening,
  decisionInputUsdPerMillion,
  defaultScreeningProfile,
  type FullScreeningEvidence,
  fullScreeningEstimatedTokens,
  fullScreeningVersion,
  type RunTrajectoryReaderPort,
  ruleScreening,
  type ScreeningDecisionOutcome,
  type ScreeningEvent,
  type ScreeningEvidence,
  type ScreeningFile,
  screeningAssessment,
  screeningDefaultLimit,
  screeningDisclosure,
  screeningEstimatedTokensPerRun,
  screeningLabelMatches,
  screeningMaximumBatchSize,
  screeningReasonText,
  screeningStructuredText,
} from "@hoox/admin-control";
import type {
  RunScreeningBatchListQuery,
  RunScreeningCategory,
  RunScreeningCoverageSource,
  RunScreeningDetail,
  RunScreeningFileFact,
  RunScreeningGroupEstimate,
  RunScreeningGroupLaunch,
  RunScreeningGroupResultQuery,
  RunScreeningGroupScope,
  RunScreeningPageQuery,
  RunScreeningProfile,
  RunScreeningReview,
  RunScreeningScope,
  RunScreeningSettingsWrite,
  RunScreeningTrendQuery,
} from "@hoox/protocol";
import { readFileReferences } from "@hoox/protocol/file-references";
import { stripAttachmentsFromUserFacingPrompt } from "@hoox/resource";
import type { SkillContentStore } from "@hoox/skill";
import type { Pool, PoolClient } from "pg";
import { apiEndUserJoin } from "./api-end-user-join.js";
import type { BlobStore, StableBlobRef } from "./blob-store.js";
import { cliRunAccessPredicate, setCliRunAccess } from "./cli-user-app-run-scope.js";
import type {
  EncryptedModelProviderCredential,
  ModelProviderCredentialCipher,
} from "./model-provider-credential.js";
import { resolveActiveEvaluationContentAccess } from "./pg-evaluation-import.js";
import { readScreeningTrends } from "./pg-run-screening-trends.js";
import { withTransaction } from "./postgres.js";
import {
  normalizeGroupScope,
  type ScreeningCandidate,
  screeningGroupView,
  selectAcrossSpaces,
} from "./run-screening-group.js";

type Settings = {
  credential: EncryptedModelProviderCredential | null;
  /** AES-GCM 的关联数据；升级搬运的密文保留原空间绑定。 */
  credential_binding: string | null;
  enabled_since: Date | null;
  agent_definition_ids: string[];
  automatic_all_spaces: boolean;
  profiles: RunScreeningSettingsWrite["context"] | null;
  rate_scope: string | null;
  revision: string;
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
  historical_results: boolean;
  reused_runs: number;
  reused_finished_at: Date | null;
  group_request: RunScreeningGroupScope | null;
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
    assessment:
      result.assessment ??
      screeningAssessment({
        version: requestProfile?.mode === "full" ? fullScreeningVersion : "summary-v1",
        definitions: {},
        skipped: result.source !== "decision",
      }),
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
  const failure = row.machine?.decisionFailure ?? row.machine?.failure;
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
    ...(row.machine?.assessment ? { assessment: row.machine.assessment } : {}),
    ...(row.machine?.providerError ? { providerError: row.machine.providerError } : {}),
    ...(failure ? { failure } : {}),
  };
}

function settingsView(settings: Settings | undefined) {
  return {
    credentialConfigured: Boolean(settings?.credential),
    automatic: {
      enabled: Boolean(settings?.enabled_since),
      agentDefinitionIds: settings?.agent_definition_ids ?? [],
      allSpaces: settings?.automatic_all_spaces ?? false,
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
    historicalResults: row.historical_results,
    ...(row.reused_finished_at
      ? {
          reusedRuns: row.reused_runs,
          reusedFinishedAt: row.reused_finished_at.toISOString(),
        }
      : {}),
    ...(row.category_counts ? { categoryCounts: row.category_counts } : {}),
  } as const;
}

const batchResult = `
  FROM run_screening_batch_runs item
  JOIN run_screening_results result USING (tenant_id,run_id)
  LEFT JOIN run_screening_decision_snapshots archived USING (tenant_id,batch_id,run_id)
  CROSS JOIN LATERAL (
    SELECT CASE WHEN archived.run_id IS NOT NULL THEN archived.decision->>'state'
                WHEN item.request_profile IS NULL THEN result.state
                WHEN result.state IN ('queued','processing') THEN result.state
                ELSE 'queued' END AS state,
           CASE WHEN archived.run_id IS NOT NULL THEN archived.decision->'machine'
                WHEN item.request_profile IS NULL THEN result.machine END AS machine,
           CASE WHEN archived.run_id IS NOT NULL THEN archived.decision->'review'
                WHEN item.request_profile IS NULL THEN result.review END AS review,
           CASE WHEN archived.run_id IS NOT NULL THEN archived.input_tokens
                WHEN item.request_profile IS NULL THEN result.input_tokens ELSE 0 END AS input_tokens
  ) frozen`;

const batchProjection = `SELECT batch.*,stats.*,cats.category_counts FROM run_screening_batches batch CROSS JOIN LATERAL (
  SELECT count(*)::int AS total, count(*) FILTER (WHERE frozen.state='queued')::int AS queued,
         count(*) FILTER (WHERE frozen.state='cancelled')::int AS cancelled,
         count(*) FILTER (WHERE frozen.state='processing')::int AS processing,
         count(*) FILTER (WHERE frozen.state='done')::int AS processed,
         count(*) FILTER (WHERE COALESCE(frozen.review->>'category',frozen.machine->>'category') NOT IN ('no_issue','insufficient_evidence'))::int AS issues,
         count(*) FILTER (WHERE frozen.state='done' AND frozen.machine ? 'failure')::int AS failed,
         COALESCE(sum(frozen.input_tokens),0)::float8 AS input_tokens,
         COALESCE(bool_and(item.request_profile IS NOT NULL),true) AS historical_results,
         count(*) FILTER (WHERE archived.reused)::int AS reused_runs,
         max(archived.finished_at) FILTER (WHERE archived.reused) AS reused_finished_at
    ${batchResult}
   WHERE item.tenant_id=batch.tenant_id AND item.batch_id=batch.id
) stats CROSS JOIN LATERAL (
  SELECT COALESCE(jsonb_object_agg(cat, cnt), '{}'::jsonb) AS category_counts FROM (
    SELECT COALESCE(frozen.review->>'category',frozen.machine->>'category') AS cat, count(*)::int AS cnt
      ${batchResult}
     WHERE item.tenant_id=batch.tenant_id AND item.batch_id=batch.id
       AND COALESCE(frozen.review->>'category',frozen.machine->>'category') IS NOT NULL
     GROUP BY 1
  ) grouped
) cats`;

const runFilters = `run.created_at >= $2 AND run.created_at <= $3
    AND ($4::text[] IS NULL OR run.agent_definition_id=ANY($4))
    AND ($5::text IS NULL OR run.agent_revision_id=$5)
    AND ($6::text IS NULL OR run.origin=$6)
    AND ($7::text[] IS NULL OR run.run_id=ANY($7))`;
const matchRuns = `FROM admin_run_screening_terminal_runs run
  WHERE run.tenant_id=$1 AND ${runFilters}`;
/**
 * 一次列出范围内有终态运行的空间，其余空间不必逐个进入：候选查询单是规划就比它的执行贵。
 * 这里只取租户标识，取数仍逐空间经 app.run_screening_tenant_id 限定的视图。
 */
const spacesWithRuns = `SELECT DISTINCT run.tenant_id FROM admin_run_directory run
  WHERE ($1::text IS NULL OR run.tenant_id=$1)
    AND run.status IN ('succeeded','failed','cancelled') AND run.origin IN ('normal','api')
    AND ${runFilters}`;
const decisionMaxRetries = 3;
const sharedCredentialBinding = "run-screening:platform";
/** 单批上限来自一次发起在同一事务内固定全部记录和取证设置；报错文案与后台界面一致。 */
const batchLimitMessage = `单批最多 ${screeningMaximumBatchSize} 条。请缩小时间范围，分几批筛查。`;
const decisionInitialBackoffMs = 15_000;
const suspicious = `(run.status='failed' OR feedback.run_id IS NOT NULL OR COALESCE(directory.failed_tool_calls,0)>0 OR COALESCE(directory.error_count,0)>0)`;
/**
 * 目录视图带 security_barrier，关联列上的条件推不进视图；必须用 $1 常量限定租户，
 * 否则每个空间的候选查询都要先算出全部空间的运行目录，耗时随“空间数 × 总运行数”增长。
 */
function candidates(cliRunAccess?: CliRunAccess) {
  return `WITH matches AS MATERIALIZED (SELECT run.* ${matchRuns}
    ${cliRunAccessPredicate(cliRunAccess, "run.tenant_id", "run.run_id")})
  SELECT run.run_id, run.created_at, run.agent_definition_id, ${suspicious} AS suspicious FROM matches run
    LEFT JOIN admin_run_screening_negative_feedback feedback USING (tenant_id,run_id)
    LEFT JOIN admin_run_directory directory ON directory.tenant_id=$1 AND directory.run_id=run.run_id`;
}

const cancelUnscheduled = `UPDATE run_screening_results result SET state='cancelled',
    decision_retries=0,updated_at=clock_timestamp()
  WHERE result.tenant_id=$1 AND result.state='queued'
    AND NOT EXISTS (SELECT 1 FROM run_screening_shared_settings shared
      LEFT JOIN run_screening_settings schedule ON schedule.tenant_id=result.tenant_id
      WHERE result.automatic_since=shared.enabled_since
        AND (shared.automatic_all_spaces OR schedule.enabled_since=shared.enabled_since))
    AND NOT EXISTS (SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
      ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
      WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
        AND COALESCE(item.evaluation_generation,0)=result.evaluation_generation)`;

/** tenantId 缺省时第一个参数为 NULL，只有跨空间的列空间查询这样用。 */
function scopeParams(scope: Omit<RunScreeningScope, "tenantId"> & { tenantId?: string }) {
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

function screeningScope(requested: RunScreeningScope, access: CliRunAccess | undefined) {
  if (access?.kind !== "user-app") return requested;
  const limit = requested.limit ?? requested.runIds?.length ?? 50;
  if (limit > 50 || (requested.runIds?.length ?? 0) > 50)
    throw new AdminControlServiceError("INVALID_INPUT", "用户端批次最多筛查 50 条运行");
  return { ...requested, limit };
}

const settingsColumns =
  "credential,credential_binding,enabled_since,agent_definition_ids,automatic_all_spaces,profiles,rate_scope,revision";

/** 全部空间共用同一行配置。 */
async function findSettings(client: PoolClient, lock = false) {
  return (
    await client.query<Settings>(
      `SELECT ${settingsColumns} FROM run_screening_shared_settings ${lock ? "FOR UPDATE" : ""}`,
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

type ExcludedUnsupportedRun = {
  readonly runId: string;
  readonly origin: "playground" | "evaluation";
  readonly reason: "unsupported_origin";
};

/** 仅返回当前凭据有权读取且位于当前空间的试跑/评测运行，无权运行按不存在处理。 */
async function findUnsupportedOriginRuns(
  client: PoolClient,
  tenantId: string,
  runIds: readonly string[] | undefined,
  cliRunAccess: CliRunAccess | undefined,
): Promise<readonly ExcludedUnsupportedRun[]> {
  if (!runIds?.length) return [];
  const rows = (
    await client.query<{ run_id: string; origin: "playground" | "evaluation" }>(
      `SELECT directory.run_id, directory.origin
         FROM admin_run_directory directory
        WHERE directory.tenant_id=$1
          AND directory.run_id=ANY($2::text[])
          AND directory.origin IN ('playground','evaluation')
          ${cliRunAccessPredicate(cliRunAccess, "directory.tenant_id", "directory.run_id")}
        ORDER BY directory.run_id`,
      [tenantId, runIds],
    )
  ).rows;
  return rows.map((row) => ({
    runId: row.run_id,
    origin: row.origin,
    reason: "unsupported_origin" as const,
  }));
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

  private platform<T>(actor: string, operation: (client: PoolClient) => Promise<T>) {
    return withTransaction(this.pool, async (client) => {
      if (!(await resolveActiveEvaluationContentAccess(client, actor))) {
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      }
      return await operation(client);
    });
  }

  private async enterTenant(client: PoolClient, tenantId: string) {
    await client.query("SELECT set_config('app.run_screening_tenant_id',$1,true)", [tenantId]);
    requireRow(
      (
        await client.query("SELECT 1 FROM admin_integration_tenant_directory WHERE tenant_id=$1", [
          tenantId,
        ])
      ).rows[0],
    );
  }

  private scoped<T>(
    actor: string,
    tenantId: string,
    operation: (client: PoolClient) => Promise<T>,
  ) {
    return this.platform(actor, async (client) => {
      await this.enterTenant(client, tenantId);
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

  settings(actor: string) {
    return this.platform(actor, async (client) => settingsView(await findSettings(client)));
  }

  trends(
    actor: string,
    tenantId: string,
    query: RunScreeningTrendQuery,
    cliRunAccess?: CliRunAccess,
  ) {
    return this.scoped(actor, tenantId, async (client) => {
      const trend = await readScreeningTrends(client, tenantId, query, cliRunAccess);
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

  saveSettings(actor: string, input: RunScreeningSettingsWrite) {
    return this.platform(actor, async (client) => {
      const previous = requireRow(await findSettings(client, true));
      if (
        input.context &&
        new Set(input.context.agents.map((entry) => entry.agentDefinitionId)).size !==
          input.context.agents.length
      ) {
        throw new AdminControlServiceError("INVALID_INPUT");
      }
      const replaced = input.apiKey !== undefined;
      const credential = replaced
        ? input.apiKey === null
          ? null
          : this.cipher.encrypt(sharedCredentialBinding, input.apiKey as string)
        : previous.credential;
      const binding = replaced
        ? credential && sharedCredentialBinding
        : previous.credential_binding;
      const rateScope = replaced
        ? input.apiKey === null
          ? null
          : this.keyRateScope(input.apiKey as string)
        : previous.rate_scope;
      const agentIds = input.automatic?.agentDefinitionIds ?? previous.agent_definition_ids;
      if (input.automatic?.enabled && !credential)
        throw new AdminControlServiceError("INVALID_INPUT");
      const wasEnabled = previous.enabled_since !== null;
      const enabled = Boolean(credential) && (input.automatic?.enabled ?? wasEnabled);
      const sameSelection =
        agentIds.length === previous.agent_definition_ids.length &&
        agentIds.every((id) => previous.agent_definition_ids.includes(id));
      // 原样回传的自动筛查设置不算重新配置：升级沿用的单空间范围保持不变。
      const reconfigured =
        enabled &&
        (!wasEnabled ||
          !sameSelection ||
          (input.automatic?.allSpaces === true && !previous.automatic_all_spaces));
      const updated = await client.query<Settings>(
        `UPDATE run_screening_shared_settings
          SET credential=$1,credential_binding=$2,rate_scope=$3,profiles=$4,
              enabled_since=CASE WHEN NOT $5 THEN NULL WHEN $6 THEN clock_timestamp() ELSE enabled_since END,
              automatic_all_spaces=$5 AND ($6 OR automatic_all_spaces),
              agent_definition_ids=$7,actor_user_id=$8,revision=revision+1,updated_at=clock_timestamp()
        RETURNING ${settingsColumns}`,
        [
          credential,
          binding,
          rateScope,
          input.context ?? previous.profiles,
          enabled,
          reconfigured,
          agentIds,
          actor,
        ],
      );
      if (wasEnabled && (!enabled || reconfigured)) {
        for (const tenantId of await this.tenantIds(client)) {
          await this.enterTenant(client, tenantId);
          await client.query(cancelUnscheduled, [tenantId]);
        }
      }
      return settingsView(updated.rows[0]);
    });
  }

  /** 固定的空间顺序使跨空间写入按同一顺序取锁。 */
  private async tenantIds(client: PoolClient, only?: string) {
    const rows = (
      await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM admin_integration_tenant_directory
          WHERE $1::text IS NULL OR tenant_id=$1 ORDER BY tenant_id`,
        [only ?? null],
      )
    ).rows;
    return rows.map((row) => row.tenant_id);
  }

  async preview(actor: string, requested: RunScreeningScope, cliRunAccess?: CliRunAccess) {
    const scope = screeningScope(requested, cliRunAccess);
    return this.scoped(actor, scope.tenantId, async (client) => {
      await setCliRunAccess(client, cliRunAccess);
      const row = requireRow(
        (
          await client.query<{ matched: number; suspicious: number }>(
            `SELECT count(*)::int AS matched, count(*) FILTER(WHERE suspicious)::int AS suspicious FROM (${candidates(cliRunAccess)}) candidate`,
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
      const settings = await findSettings(client);
      const credentialConfigured = Boolean(settings?.credential);
      const groups =
        plannedRuns && settings?.profiles
          ? await client.query<{ agent_definition_id: string | null; n: number }>(
              `SELECT agent_definition_id,count(*)::int AS n FROM (${candidates(cliRunAccess)}) candidate GROUP BY agent_definition_id`,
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
      const excludedRuns = await findUnsupportedOriginRuns(
        client,
        scope.tenantId,
        scope.runIds,
        cliRunAccess,
      );
      return {
        matchedRuns: row.matched,
        suspiciousRuns: row.suspicious,
        plannedRuns,
        credentialConfigured,
        estimatedInputTokens,
        estimatedCostUsd: (estimatedInputTokens * decisionInputUsdPerMillion) / 1_000_000,
        inputUsdPerMillion: decisionInputUsdPerMillion,
        windowDays: (Date.parse(scope.createdTo) - Date.parse(scope.createdFrom)) / 86_400_000,
        ...(excludedRuns.length > 0 ? { excludedRuns } : {}),
      };
    });
  }

  async launch(
    actor: string,
    requested: RunScreeningScope,
    key: string,
    cliRunAccess?: CliRunAccess,
  ) {
    const scope = screeningScope(requested, cliRunAccess);
    return this.scoped(actor, scope.tenantId, async (client) => {
      await setCliRunAccess(client, cliRunAccess);
      const parameters = scopeParams(scope);
      const selection = scope.selection ?? "suspect";
      const userAppOnly = cliRunAccess?.kind === "user-app";
      const inserted = (
        await client.query<{ id: string }>(
          `INSERT INTO run_screening_batches(tenant_id,id,actor_user_id,idempotency_key,scope${userAppOnly ? ",cli_user_app_only" : ""})
        VALUES($1,$2,$3,$4,$5${userAppOnly ? ",true" : ""}) ON CONFLICT(tenant_id,idempotency_key) DO NOTHING RETURNING id`,
          [scope.tenantId, randomUUID(), actor, key, JSON.stringify(scope)],
        )
      ).rows[0];
      if (!inserted) {
        const previous = (
          await client.query<{ id: string; same: boolean }>(
            `SELECT id,scope=$3::jsonb AND actor_user_id=$4
              AND COALESCE((to_jsonb(batch)->>'cli_user_app_only')::boolean,false)=$5 AS same
          FROM run_screening_batches batch WHERE tenant_id=$1 AND idempotency_key=$2`,
            [scope.tenantId, key, JSON.stringify(scope), actor, cliRunAccess?.kind === "user-app"],
          )
        ).rows[0];
        if (!previous?.same) throw new AdminControlServiceError("CONFLICT");
        return this.getBatchInside(client, scope.tenantId, previous.id, cliRunAccess);
      }
      const unboundedBackfill = selection === "all" && scope.limit === undefined && !scope.runIds;
      const limit =
        scope.limit ??
        scope.runIds?.length ??
        (unboundedBackfill ? screeningMaximumBatchSize + 1 : screeningDefaultLimit);
      const settings = await findSettings(client);
      const configured = Boolean(settings?.credential);
      if (scope.refresh && !configured)
        throw new AdminControlServiceError("INVALID_INPUT", "重新判别需要配置 Decision API 密钥");
      const selected = await client.query<{ run_id: string; agent_definition_id: string | null }>(
        `WITH eligible AS (${candidates(cliRunAccess)}), ranked AS (
        SELECT *,row_number() OVER(ORDER BY md5(run_id||$8)) AS sample_rank FROM eligible
      ) SELECT run_id,agent_definition_id FROM ranked ORDER BY
        CASE WHEN $9='random' OR ($9='suspect' AND sample_rank<=GREATEST(1,$10::int/10)) THEN sample_rank END ASC NULLS LAST,
        CASE WHEN $9='suspect' THEN suspicious END DESC,created_at DESC,run_id DESC LIMIT $10::int`,
        [...parameters, inserted.id, selection, limit],
      );
      const ids = selected.rows.map((row) => row.run_id).sort();
      if (ids.length > screeningMaximumBatchSize)
        throw new AdminControlServiceError("INVALID_INPUT", batchLimitMessage);
      if (scope.runIds && scope.runIds.some((id) => !ids.includes(id))) {
        const excludedRuns = await findUnsupportedOriginRuns(
          client,
          scope.tenantId,
          scope.runIds,
          cliRunAccess,
        );
        if (excludedRuns.length > 0) {
          const indexByRunId = new Map(scope.runIds.map((id, index) => [id, index]));
          const validationErrors = excludedRuns.slice(0, 100).map((item) => ({
            path: `/runIds/${indexByRunId.get(item.runId) ?? 0}`,
            code: "UNSUPPORTED_RUN_ORIGIN",
            message: `${item.runId} 来源为${item.origin === "playground" ? "试跑（playground）" : "评测（evaluation）"}，不可筛查`,
          }));
          throw new AdminControlServiceError(
            "INVALID_INPUT",
            "指定的 runIds 中包含试跑或评测运行，筛查仅统计已结束的用户真实对话（normal、api）。请移除这些运行后重试。",
            validationErrors,
          );
        }
        throw new AdminControlServiceError("NOT_FOUND");
      }
      await this.enqueue(client, {
        actor,
        tenantId: scope.tenantId,
        batchId: inserted.id,
        selected: selected.rows,
        settings,
        refresh: scope.refresh === true,
      });
      return this.getBatchInside(client, scope.tenantId, inserted.id, cliRunAccess);
    });
  }

  /** 在当前空间的 RLS 下固定一批记录的取证设置与已有结果。 */
  private async enqueue(
    client: PoolClient,
    input: {
      readonly actor: string;
      readonly tenantId: string;
      readonly batchId: string;
      readonly selected: readonly { run_id: string; agent_definition_id: string | null }[];
      readonly settings: Settings | undefined;
      readonly refresh: boolean;
    },
  ) {
    const { actor, tenantId, batchId, settings } = input;
    const ids = input.selected.map((row) => row.run_id).sort();
    const profiles = JSON.stringify(
      Object.fromEntries(
        input.selected.map((row) => [row.run_id, profileFor(settings, row.agent_definition_id)]),
      ),
    );
    await client.query(
      `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id)
        SELECT $1,id,$2 FROM unnest($3::text[]) AS selected(id)
        ON CONFLICT(tenant_id,run_id) DO UPDATE SET state='queued', actor_user_id=EXCLUDED.actor_user_id,
          evaluation_generation=run_screening_results.evaluation_generation+CASE WHEN run_screening_results.state IN ('done','cancelled') THEN 1 ELSE 0 END,
          decision_started_at=CASE WHEN run_screening_results.state='queued' THEN run_screening_results.decision_started_at END,
          updated_at=clock_timestamp()
        WHERE (run_screening_results.state IN ('queued','cancelled') OR (run_screening_results.state='done' AND
               ($4 AND ($5 OR run_screening_results.machine->>'source' IS DISTINCT FROM 'decision'
                 OR run_screening_results.machine ? 'failure'
                 OR run_screening_results.machine #>> '{assessment,version}' IS DISTINCT FROM
                    (CASE WHEN $6::jsonb->run_screening_results.run_id->>'mode'='full' THEN $8 ELSE 'summary-v1' END)
                 OR COALESCE(run_screening_results.machine->'requestProfile',$7::jsonb)
                    IS DISTINCT FROM ($6::jsonb->run_screening_results.run_id)))))`,
      [
        tenantId,
        actor,
        ids,
        Boolean(settings?.credential),
        input.refresh,
        profiles,
        JSON.stringify(defaultScreeningProfile),
        fullScreeningVersion,
      ],
    );
    await client.query(
      `INSERT INTO run_screening_batch_runs(tenant_id,batch_id,run_id,request_profile,evaluation_generation)
        SELECT $1,$2,result.run_id,$4::jsonb->result.run_id,result.evaluation_generation
        FROM run_screening_results result WHERE result.tenant_id=$1 AND result.run_id=ANY($3::text[])`,
      [tenantId, batchId, ids, profiles],
    );
    await client.query(
      `INSERT INTO run_screening_decision_snapshots(tenant_id,batch_id,run_id,decision,profile,
             input_tokens,started_at,finished_at,retries,reused)
        SELECT item.tenant_id,item.batch_id,item.run_id,
          jsonb_build_object('state',result.state,'machine',result.machine,'review',result.review),
          COALESCE(result.machine->'requestProfile',item.request_profile),result.input_tokens,
          result.decision_started_at,result.updated_at,result.last_decision_retries,true
        FROM run_screening_batch_runs item JOIN run_screening_results result USING (tenant_id,run_id)
        WHERE item.tenant_id=$1 AND item.batch_id=$2 AND result.state='done'
        ON CONFLICT DO NOTHING`,
      [tenantId, batchId],
    );
  }

  private async getBatchInside(
    client: PoolClient,
    tenantId: string,
    batchId: string,
    cliRunAccess?: CliRunAccess,
  ) {
    const batchFilter =
      cliRunAccess === undefined
        ? ""
        : `
      AND batch.cli_user_app_only IS ${cliRunAccess.kind === "user-app" ? "TRUE" : "FALSE"}
      ${cliRunAccess.kind === "user-app" ? "AND batch.actor_user_id=NULLIF(current_setting('app.user_id',true),'')" : ""}
      AND NOT EXISTS (
        SELECT 1 FROM run_screening_batch_runs item WHERE item.tenant_id=batch.tenant_id AND item.batch_id=batch.id
        AND NOT (true ${cliRunAccessPredicate(cliRunAccess, "item.tenant_id", "item.run_id")})
      )`;
    return batchView(
      requireRow(
        (
          await client.query<BatchRow>(
            `${batchProjection} WHERE batch.tenant_id=$1 AND batch.id=$2 ${batchFilter}`,
            [tenantId, batchId],
          )
        ).rows[0],
      ),
    );
  }

  getBatch(actor: string, tenantId: string, batchId: string, cliRunAccess?: CliRunAccess) {
    return this.scoped(actor, tenantId, async (client) => {
      await setCliRunAccess(client, cliRunAccess);
      return this.getBatchInside(client, tenantId, batchId, cliRunAccess);
    });
  }

  listBatches(actor: string, tenantId: string, query: RunScreeningBatchListQuery) {
    return this.scoped(actor, tenantId, async (client) => {
      const limit = query.limit ?? 50;
      const rows = (
        await client.query<BatchRow>(
          `${batchProjection} WHERE batch.tenant_id=$1
         AND ($2::text IS NULL OR (batch.created_at,batch.id)<(SELECT created_at,id FROM run_screening_batches WHERE tenant_id=$1 AND id=$2))
         AND ($4::text IS NULL OR EXISTS (
           SELECT 1 FROM run_screening_batch_runs member
           JOIN admin_run_screening_terminal_runs run USING (tenant_id,run_id)
           WHERE member.tenant_id=batch.tenant_id AND member.batch_id=batch.id
             AND run.agent_definition_id=$4
         ))
        ORDER BY batch.created_at DESC,batch.id DESC LIMIT $3`,
          [tenantId, query.cursor ?? null, limit + 1, query.agentDefinitionId ?? null],
        )
      ).rows;
      const items = rows.slice(0, limit).map(batchView);
      return { items, ...(rows.length > limit ? { nextCursor: items.at(-1)?.id } : {}) };
    });
  }

  listResults(
    actor: string,
    tenantId: string,
    batchId: string,
    query: RunScreeningPageQuery,
    cliRunAccess?: CliRunAccess,
  ) {
    return this.scoped(actor, tenantId, async (client) => {
      await setCliRunAccess(client, cliRunAccess);
      return this.listResultsInside(client, actor, tenantId, batchId, query, cliRunAccess);
    });
  }

  private async listResultsInside(
    client: PoolClient,
    actor: string,
    tenantId: string,
    batchId: string,
    query: RunScreeningPageQuery,
    cliRunAccess?: CliRunAccess,
  ) {
    const batch = await this.getBatchInside(client, tenantId, batchId, cliRunAccess);
    const limit = query.limit ?? 50;
    const rows = (
      await client.query<
        ResultRow & {
          run_id: string;
          snapshot_profile: RunScreeningProfile | null;
          snapshot_started_at: Date | null;
          snapshot_finished_at: Date | null;
          snapshot_input_tokens: number | null;
          snapshot_retries: number | null;
          snapshot_reused: boolean | null;
          thread_title: string | null;
          user_input: string | null;
          user_email: string | null;
          user_display_name: string | null;
          api_external_id: string | null;
          agent_display_name: string | null;
          agent_definition_id: string | null;
          agent_revision_id: string | null;
          run_status: string | null;
          run_origin: string | null;
          run_created_at: Date | string | null;
        }
      >(
        `SELECT item.run_id,frozen.state,frozen.machine,frozen.review,
                  archived.profile AS snapshot_profile,archived.started_at AS snapshot_started_at,
                  archived.finished_at AS snapshot_finished_at,archived.input_tokens AS snapshot_input_tokens,
                  archived.retries AS snapshot_retries,archived.reused AS snapshot_reused,
                  directory.thread_title,directory.user_input,directory.user_email,
                  directory.user_display_name,api_user.external_id AS api_external_id,
                  directory.agent_display_name,
                  directory.agent_definition_id,directory.agent_revision_id,
                  directory.status AS run_status,directory.origin AS run_origin,
                  directory.created_at AS run_created_at
        ${batchResult}
        LEFT JOIN admin_run_directory directory
          ON directory.tenant_id=item.tenant_id AND directory.run_id=item.run_id
        ${apiEndUserJoin("directory.tenant_id")}
        WHERE item.tenant_id=$1 AND item.batch_id=$2 AND ($3::text IS NULL OR item.run_id>$3)
        ${cliRunAccessPredicate(cliRunAccess, "item.tenant_id", "item.run_id")}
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
        ...(row.snapshot_profile && row.snapshot_finished_at
          ? {
              snapshot: {
                profile: row.snapshot_profile,
                inputTokens: row.snapshot_input_tokens ?? 0,
                finishedAt: row.snapshot_finished_at.toISOString(),
                ...(row.snapshot_started_at
                  ? { startedAt: row.snapshot_started_at.toISOString() }
                  : {}),
                retries: row.snapshot_retries ?? 0,
                reused: row.snapshot_reused ?? false,
              },
            }
          : {}),
        ...(row.run_status !== null && createdAt !== undefined
          ? {
              run: {
                threadTitle: row.thread_title ?? "",
                ...(row.user_input ? { userInput: row.user_input } : {}),
                ...(row.user_email ? { userEmail: row.user_email } : {}),
                ...(row.user_display_name ? { userDisplayName: row.user_display_name } : {}),
                ...(row.api_external_id
                  ? { userDisplayName: row.api_external_id, userSource: "api_mapping" as const }
                  : {}),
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
  }

  cancel(actor: string, tenantId: string, batchId: string, cliRunAccess?: CliRunAccess) {
    return this.scoped(actor, tenantId, async (client) => {
      if (cliRunAccess !== undefined)
        await this.getBatchInside(client, tenantId, batchId, cliRunAccess);
      await this.cancelInside(client, tenantId, batchId, cliRunAccess);
      return this.getBatchInside(client, tenantId, batchId);
    });
  }

  private async cancelInside(
    client: PoolClient,
    tenantId: string,
    batchId: string,
    cliRunAccess?: CliRunAccess,
  ) {
    await client.query(
      `UPDATE run_screening_batches SET cancelled_at=COALESCE(cancelled_at,clock_timestamp()) WHERE tenant_id=$1 AND id=$2`,
      [tenantId, batchId],
    );
    await client.query(
      `INSERT INTO run_screening_decision_snapshots(tenant_id,batch_id,run_id,decision,
            profile,input_tokens,finished_at,retries,reused)
          SELECT item.tenant_id,item.batch_id,item.run_id,'{"state":"cancelled"}'::jsonb,
                item.request_profile,0,clock_timestamp(),0,false
          FROM run_screening_batch_runs item JOIN run_screening_results result USING (tenant_id,run_id)
          WHERE item.tenant_id=$1 AND item.batch_id=$2 AND item.request_profile IS NOT NULL
            AND item.evaluation_generation=result.evaluation_generation AND result.state='queued'
          ON CONFLICT DO NOTHING`,
      [tenantId, batchId],
    );
    await client.query(
      `${cancelUnscheduled} ${cliRunAccessPredicate(cliRunAccess, "result.tenant_id", "result.run_id")}`,
      [tenantId],
    );
  }

  /** 逐空间在原租户 RLS 下取候选，再按总条数合并抽样。 */
  private async selectGroup(client: PoolClient, actor: string, requested: RunScreeningGroupScope) {
    const scope = normalizeGroupScope(requested);
    if (scope.limit !== undefined && scope.limit > screeningMaximumBatchSize)
      throw new AdminControlServiceError("INVALID_INPUT", batchLimitMessage);
    const selection = scope.selection ?? "suspect";
    const { limit: _limit, ...criteria } = scope;
    const seed = this.cipher.runtimeConfigSignature(JSON.stringify(criteria));
    const fetchLimit =
      scope.limit ?? (selection === "all" ? screeningMaximumBatchSize : screeningDefaultLimit);
    const settings = await findSettings(client);
    const candidatesFound: ScreeningCandidate[] = [];
    const matched = new Map<string, number>();
    let suspicious = 0;
    const occupied = new Set(
      (await client.query<{ tenant_id: string }>(spacesWithRuns, scopeParams(criteria))).rows.map(
        (row) => row.tenant_id,
      ),
    );
    for (const tenantId of await this.tenantIds(client, scope.tenantId)) {
      if (!occupied.has(tenantId)) continue;
      await this.enterTenant(client, tenantId);
      const rows = (
        await client.query<
          Omit<ScreeningCandidate, "tenantId"> & { matched: number; suspicious_total: number }
        >(
          `WITH eligible AS (${candidates()}), ranked AS (
             SELECT *,md5(run_id||$8) AS sample_key,count(*) OVER()::int AS matched,
               count(*) FILTER(WHERE suspicious) OVER()::int AS suspicious_total FROM eligible
           ), ordered AS (
             SELECT *,row_number() OVER(ORDER BY sample_key,run_id) AS by_sample,
               row_number() OVER(ORDER BY created_at DESC,run_id DESC) AS by_recent,
               row_number() OVER(ORDER BY suspicious DESC,created_at DESC,run_id DESC) AS by_priority
             FROM ranked
           ) SELECT run_id,agent_definition_id,created_at,suspicious,sample_key,matched,suspicious_total
             FROM ordered WHERE by_sample<=$9 OR by_recent<=$9 OR by_priority<=$9`,
          [...scopeParams({ ...criteria, tenantId }), seed, fetchLimit],
        )
      ).rows;
      const first = rows[0];
      if (!first) continue;
      matched.set(tenantId, first.matched);
      suspicious += first.suspicious_total;
      for (const row of rows) candidatesFound.push({ ...row, tenantId });
    }
    const matchedRuns = [...matched.values()].reduce((total, value) => total + value, 0);
    const limit = scope.limit ?? (selection === "all" ? matchedRuns : screeningDefaultLimit);
    const plannedRuns = Math.min(matchedRuns, limit);
    const picks =
      plannedRuns > screeningMaximumBatchSize
        ? []
        : selectAcrossSpaces(candidatesFound, selection, plannedRuns);
    const confirmation = this.cipher.runtimeConfigSignature(
      JSON.stringify([
        "screening-group",
        actor,
        scope,
        settings?.revision ?? null,
        picks.map((item) => `${item.tenantId}/${item.run_id}`),
      ]),
    );
    return { scope, settings, matched, matchedRuns, suspicious, plannedRuns, picks, confirmation };
  }

  previewGroup(actor: string, requested: RunScreeningGroupScope) {
    return this.platform(actor, async (client): Promise<RunScreeningGroupEstimate> => {
      const selected = await this.selectGroup(client, actor, requested);
      const { settings, picks, plannedRuns } = selected;
      // 超过单批上限时不生成记录清单，按摘要模式给出下限估算。
      const estimatedInputTokens = picks.length
        ? picks.reduce(
            (total, item) =>
              total +
              (profileFor(settings, item.agent_definition_id).mode === "full"
                ? fullScreeningEstimatedTokens
                : screeningEstimatedTokensPerRun),
            0,
          )
        : plannedRuns * screeningEstimatedTokensPerRun;
      return {
        matchedRuns: selected.matchedRuns,
        suspiciousRuns: selected.suspicious,
        plannedRuns,
        maximumRuns: screeningMaximumBatchSize,
        spaces: [...selected.matched].map(([tenantId, matchedRuns]) => ({
          tenantId,
          matchedRuns,
          plannedRuns: picks.filter((item) => item.tenantId === tenantId).length,
        })),
        credentialConfigured: Boolean(settings?.credential),
        estimatedInputTokens,
        estimatedCostUsd: (estimatedInputTokens * decisionInputUsdPerMillion) / 1_000_000,
        inputUsdPerMillion: decisionInputUsdPerMillion,
        confirmation: selected.confirmation,
      };
    });
  }

  launchGroup(actor: string, input: RunScreeningGroupLaunch, key: string) {
    const { confirmation, ...requested } = input;
    return this.platform(actor, async (client) => {
      const idempotencyKey = `group:${key}`;
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `run-screening-group:${actor}:${key}`,
      ]);
      // 重放先于确认核对：原请求成功后记录与配置可能已经变化。
      const previous = await this.groupMembers(client, "actor_user_id=$1 AND idempotency_key=$2", [
        actor,
        idempotencyKey,
      ]);
      if (previous[0]) {
        const group = await this.getGroupInside(client, previous[0].group_id);
        if (
          JSON.stringify(normalizeGroupScope(group.scope)) !==
          JSON.stringify(normalizeGroupScope(requested))
        )
          throw new AdminControlServiceError("CONFLICT");
        return group;
      }
      const selected = await this.selectGroup(client, actor, requested);
      if (selected.plannedRuns > screeningMaximumBatchSize)
        throw new AdminControlServiceError("INVALID_INPUT", batchLimitMessage);
      if (selected.confirmation !== confirmation)
        throw new AdminControlServiceError("CONFLICT", "筛查范围或配置已变化，请重新预览");
      if (!selected.picks.length)
        throw new AdminControlServiceError("INVALID_INPUT", "当前条件下没有可筛查的运行");
      const groupId = randomUUID();
      for (const tenantId of [...selected.matched.keys()].sort()) {
        const rows = selected.picks.filter((item) => item.tenantId === tenantId);
        if (!rows.length) continue;
        await this.enterTenant(client, tenantId);
        const batchId = randomUUID();
        const { limit: _limit, ...criteria } = selected.scope;
        await client.query(
          `INSERT INTO run_screening_batches(tenant_id,id,actor_user_id,idempotency_key,scope,group_id,group_request)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            tenantId,
            batchId,
            actor,
            idempotencyKey,
            JSON.stringify({ ...criteria, tenantId, limit: rows.length }),
            groupId,
            JSON.stringify(selected.scope),
          ],
        );
        await this.enqueue(client, {
          actor,
          tenantId,
          batchId,
          selected: rows,
          settings: selected.settings,
          refresh: false,
        });
      }
      return this.getGroupInside(client, groupId);
    });
  }

  private async groupMembers(client: PoolClient, where: string, params: unknown[]) {
    return (
      await client.query<{ group_id: string; id: string; tenant_id: string }>(
        `SELECT group_id,id,tenant_id FROM admin_run_screening_groups
          WHERE ${where} ORDER BY tenant_id`,
        params,
      )
    ).rows;
  }

  private async requireGroup(client: PoolClient, groupId: string) {
    const members = await this.groupMembers(client, "group_id=$1", [groupId]);
    requireRow(members[0]);
    return members;
  }

  /** 一次读取多个组：每个空间只进入一次。 */
  private async readGroups(
    client: PoolClient,
    members: readonly { group_id: string; id: string; tenant_id: string }[],
  ) {
    const byTenant = new Map<string, string[]>();
    for (const member of members)
      byTenant.set(member.tenant_id, [...(byTenant.get(member.tenant_id) ?? []), member.id]);
    const rows: BatchRow[] = [];
    for (const [tenantId, ids] of byTenant) {
      await this.enterTenant(client, tenantId);
      rows.push(
        ...(
          await client.query<BatchRow>(
            `${batchProjection} WHERE batch.tenant_id=$1 AND batch.id=ANY($2::text[])`,
            [tenantId, ids],
          )
        ).rows,
      );
    }
    const found = new Map(rows.map((row) => [`${row.tenant_id}/${row.id}`, row]));
    const groups = new Map<string, BatchRow[]>();
    for (const member of members) {
      const row = requireRow(found.get(`${member.tenant_id}/${member.id}`));
      groups.set(member.group_id, [...(groups.get(member.group_id) ?? []), row]);
    }
    return new Map(
      [...groups].map(([groupId, group]) => [
        groupId,
        screeningGroupView(
          groupId,
          requireRow(group[0]?.group_request ?? undefined),
          group.map(batchView),
        ),
      ]),
    );
  }

  private async getGroupInside(client: PoolClient, groupId: string) {
    const members = await this.requireGroup(client, groupId);
    return requireRow((await this.readGroups(client, members)).get(groupId));
  }

  getGroup(actor: string, groupId: string) {
    return this.platform(actor, (client) => this.getGroupInside(client, groupId));
  }

  listGroups(actor: string, query: RunScreeningBatchListQuery) {
    return this.platform(actor, async (client) => {
      const limit = query.limit ?? 50;
      const page = (
        await client.query<{ group_id: string }>(
          `WITH grouped AS (
             SELECT group_id,min(created_at) AS created_at FROM admin_run_screening_groups
             ${query.agentDefinitionId === undefined ? "" : "WHERE group_id IN (SELECT group_id FROM admin_run_screening_group_agents WHERE agent_definition_id=$3)"}
             GROUP BY group_id
           ) SELECT group_id FROM grouped
             WHERE $1::text IS NULL OR (created_at,group_id)<(SELECT created_at,group_id FROM grouped WHERE group_id=$1)
             ORDER BY created_at DESC,group_id DESC LIMIT $2`,
          [
            query.cursor ?? null,
            limit + 1,
            ...(query.agentDefinitionId === undefined ? [] : [query.agentDefinitionId]),
          ],
        )
      ).rows.map((row) => row.group_id);
      const ids = page.slice(0, limit);
      const groups = await this.readGroups(
        client,
        await this.groupMembers(client, "group_id=ANY($1::text[])", [ids]),
      );
      return {
        items: ids.map((id) => requireRow(groups.get(id))),
        ...(page.length > limit ? { nextCursor: ids.at(-1) } : {}),
      };
    });
  }

  listGroupResults(actor: string, groupId: string, query: RunScreeningGroupResultQuery) {
    return this.platform(actor, async (client) => {
      const members = await this.requireGroup(client, groupId);
      const limit = query.limit ?? 50;
      const separator = query.cursor?.indexOf(":") ?? -1;
      const cursorBatch = query.cursor?.slice(0, separator);
      let runCursor = query.cursor?.slice(separator + 1);
      let index = cursorBatch ? members.findIndex((member) => member.id === cursorBatch) : 0;
      if (index < 0) throw new AdminControlServiceError("INVALID_INPUT");
      const items = [];
      let nextCursor: string | undefined;
      for (; index < members.length && items.length < limit; index += 1) {
        const member = requireRow(members[index]);
        await this.enterTenant(client, member.tenant_id);
        const page = await this.listResultsInside(client, actor, member.tenant_id, member.id, {
          limit: limit - items.length,
          ...(runCursor ? { cursor: runCursor } : {}),
        });
        runCursor = undefined;
        items.push(
          ...page.items.map((item) => ({
            ...item,
            tenantId: member.tenant_id,
            batchId: member.id,
          })),
        );
        const last = page.items.at(-1);
        // 页在空间边界填满时，从该批次末尾续读下一空间。
        nextCursor =
          last && (page.nextCursor || (items.length >= limit && index + 1 < members.length))
            ? `${member.id}:${last.runId}`
            : undefined;
      }
      return { items, ...(nextCursor ? { nextCursor } : {}) };
    });
  }

  cancelGroup(actor: string, groupId: string) {
    return this.platform(actor, async (client) => {
      for (const member of await this.requireGroup(client, groupId)) {
        await this.enterTenant(client, member.tenant_id);
        await this.cancelInside(client, member.tenant_id, member.id);
      }
      return this.getGroupInside(client, groupId);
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
      await client.query(
        `INSERT INTO run_screening_settings(tenant_id,actor_user_id)
          VALUES($1,$2) ON CONFLICT (tenant_id) DO NOTHING`,
        [target.tenant_id, target.actor_user_id],
      );
      const polled = await client.query(
        `UPDATE run_screening_settings SET polled_at=clock_timestamp()
          WHERE tenant_id=$1 AND polled_at<now()-interval '5 seconds'`,
        [target.tenant_id],
      );
      if (!polled.rowCount) return;
      // 时间戳在 SQL 内比较，避免经过 Date 丢失微秒。
      await client.query(
        `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id,automatic_since)
        SELECT run.tenant_id,run.run_id,$2,shared.enabled_since FROM admin_run_screening_terminal_runs run
        CROSS JOIN run_screening_shared_settings shared
        JOIN run_screening_settings schedule USING (tenant_id)
        LEFT JOIN run_screening_results previous USING (tenant_id,run_id)
        WHERE run.tenant_id=$1 AND run.updated_at >= shared.enabled_since
        AND shared.credential IS NOT NULL AND shared.actor_user_id=$2
        AND (shared.automatic_all_spaces OR schedule.enabled_since=shared.enabled_since)
        AND (cardinality(shared.agent_definition_ids)=0 OR run.agent_definition_id=ANY(shared.agent_definition_ids))
        AND (previous.run_id IS NULL OR (previous.automatic_since IS DISTINCT FROM shared.enabled_since AND
          (previous.state IN ('queued','cancelled') OR (previous.state='done'
            AND previous.machine->>'source' IS DISTINCT FROM 'decision' AND NOT COALESCE(previous.machine ? 'failure',false)))))
        ORDER BY run.updated_at,run.run_id LIMIT 100
        ON CONFLICT (tenant_id,run_id) DO UPDATE SET state='queued',automatic_since=EXCLUDED.automatic_since,
          evaluation_generation=run_screening_results.evaluation_generation+CASE WHEN run_screening_results.state IN ('done','cancelled') THEN 1 ELSE 0 END,
          decision_started_at=CASE WHEN run_screening_results.state='queued' THEN run_screening_results.decision_started_at END,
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
          evaluation_generation: string;
        }>(
          `SELECT result.state,result.decision_retries,result.evaluation_generation
        FROM run_screening_results result
        JOIN admin_run_screening_pending pending USING (tenant_id,run_id)
        WHERE result.tenant_id=$1 AND result.run_id=$2 AND pending.actor_user_id=$3 FOR UPDATE OF result SKIP LOCKED`,
          [job.tenant_id, job.run_id, job.actor_user_id],
        )
      ).rows[0];
      if (!result) return undefined;
      const settings = result.state === "queued" ? await findSettings(client, true) : undefined;
      let rateScope: string | undefined;
      if (settings?.credential && (await this.decisionAllowed(client, job, claim, false))) {
        rateScope = settings.rate_scope ?? this.keyRateScope(this.decryptKey(settings));
        await client.query("SELECT set_config('app.run_screening_rate_scope',$1,true)", [
          rateScope,
        ]);
        if (!settings.rate_scope)
          await client.query("UPDATE run_screening_shared_settings SET rate_scope=$1", [rateScope]);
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
        `UPDATE run_screening_results SET state='processing',claim_id=$3,actor_user_id=$4,lease_until=clock_timestamp()+interval '3 minutes',
          decision_started_at=COALESCE(decision_started_at,clock_timestamp())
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
        this.evidence(client, job, reservation.rateScope !== undefined),
      );
      // 规则筛查不发送内容，批次固定的取证设置与它无关。
      if (input?.apiKey && reservation.rateScope) {
        const rateScope = reservation.rateScope;
        const projected = await this.includeTrajectories(
          job,
          await this.includeFileAndSkillContent(job, input.evidence, input.contextRows),
          input.attempts,
        );
        const permitted = () =>
          this.scoped(job.actor_user_id, job.tenant_id, async (client) => {
            if (!(await this.decisionAllowed(client, job, claim, true, input.evidence.profile)))
              return false;
            const current = await findSettings(client);
            return (
              Boolean(current?.credential) &&
              current?.rate_scope === rateScope &&
              JSON.stringify(profileFor(current, input.agentDefinitionId)) ===
                JSON.stringify(input.evidence.profile)
            );
          });
        let revoked = !(await permitted());
        // 文件上传与判别各自重新授权；删除供应商临时文件不发送内容，始终放行。
        const guarded: typeof fetch = async (target, init) => {
          if (init?.method !== "DELETE" && (revoked || !(await permitted()))) {
            revoked = true;
            throw new Error("Screening dispatch revoked");
          }
          return fetch(target, init);
        };
        requestProfile = input.evidence.profile;
        if (!revoked) outcome = await this.decide(projected, input.apiKey, guarded);
        if (revoked)
          outcome = { result: { status: "failed", failure: "configuration_changed" }, tokens: 0 };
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
        const machine = storeRunScreening(outcome.result, requestProfile);
        await client.query(
          `WITH settled AS (
            UPDATE run_screening_results SET state='done',claim_id=NULL,lease_until=NULL,machine=$4,
              input_tokens=$5,last_decision_retries=decision_retries,decision_retries=0,updated_at=clock_timestamp()
            WHERE tenant_id=$1 AND run_id=$2 AND claim_id=$3 AND lease_until>clock_timestamp()
            RETURNING *
          )
          INSERT INTO run_screening_decision_snapshots(tenant_id,batch_id,run_id,decision,profile,
              input_tokens,started_at,finished_at,retries,reused)
          SELECT item.tenant_id,item.batch_id,item.run_id,
            CASE WHEN item.request_profile=$6::jsonb OR $6::jsonb IS NULL THEN
              jsonb_build_object('state','done','machine',settled.machine,'review',settled.review)
            ELSE '{"state":"done","machine":{"status":"failed","failure":"configuration_changed"}}'::jsonb END,
            item.request_profile,CASE WHEN item.request_profile=$6::jsonb THEN settled.input_tokens ELSE 0 END,
            settled.decision_started_at,settled.updated_at,settled.last_decision_retries,false
          FROM settled JOIN run_screening_batch_runs item USING (tenant_id,run_id)
          WHERE item.evaluation_generation=settled.evaluation_generation AND item.request_profile IS NOT NULL
          ON CONFLICT DO NOTHING`,
          [
            job.tenant_id,
            job.run_id,
            claim,
            JSON.stringify(machine),
            outcome.tokens,
            requestProfile ?? null,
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

  private decryptKey(settings: Settings) {
    if (!settings.credential || !settings.credential_binding)
      throw new AdminControlServiceError("INVALID_INPUT");
    return this.cipher.decrypt(settings.credential_binding, settings.credential);
  }

  /**
   * 判断这条运行当前是否仍可交给 Decision API：自动范围仍覆盖它，或存在未取消且允许外发的批次。
   * `live` 同时要求本次领取仍持有足够长的租约。
   */
  private async decisionAllowed(
    client: PoolClient,
    job: Job,
    claim: string,
    live: boolean,
    profile?: RunScreeningProfile,
  ) {
    const found = await client.query(
      `SELECT 1 FROM run_screening_results result
       CROSS JOIN run_screening_shared_settings shared
       LEFT JOIN run_screening_settings schedule USING (tenant_id)
       WHERE result.tenant_id=$1 AND result.run_id=$2
         AND (NOT $4 OR (result.claim_id=$3 AND result.lease_until>clock_timestamp()+interval '60 seconds'))
         AND ((result.automatic_since=shared.enabled_since
               AND (shared.automatic_all_spaces OR schedule.enabled_since=shared.enabled_since))
           OR EXISTS (
             SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
               ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
             WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id
               AND item.decision_allowed
               AND COALESCE(item.evaluation_generation,0)=result.evaluation_generation
               AND ($5::jsonb IS NULL OR item.request_profile IS NULL OR item.request_profile=$5::jsonb)
               AND batch.cancelled_at IS NULL
           ))`,
      [job.tenant_id, job.run_id, claim, live, profile ?? null],
    );
    return Boolean(found.rowCount);
  }

  private async evidence(client: PoolClient, job: Job, decision: boolean) {
    const run = (
      await client.query<{
        status: ScreeningEvidence["status"];
        latest_attempt_id: string | null;
        attempt_count: number;
        negative: boolean;
        previous_deliverables: { attemptId: string; sequence: number }[];
        agent_definition_id: string | null;
        attempts: { attemptId: string; status: string; stage: string }[];
      }>(
        `SELECT run.status,directory.latest_attempt_id,directory.attempt_count::int,run.agent_definition_id,directory.attempts,
          feedback.run_id IS NOT NULL AS negative,
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object('attemptId',delivery.attempt_id,'sequence',delivery.sequence) ORDER BY delivery.occurred_at,delivery.sequence)
            FROM (
              SELECT event.attempt_id,event.sequence,event.occurred_at FROM admin_run_event_outline event
              WHERE event.tenant_id=run.tenant_id AND event.run_id=run.run_id
                AND event.attempt_id<>directory.latest_attempt_id AND event.kind='agent_event'
                AND event.payload @> '{"type":"tool.completed","name":"deliver_file","isError":false}'
              ORDER BY event.occurred_at DESC,event.sequence DESC LIMIT 3
            ) delivery
          ),'[]'::jsonb) AS previous_deliverables
        FROM admin_run_screening_terminal_runs run JOIN admin_run_directory directory USING (tenant_id,run_id)
        LEFT JOIN admin_run_screening_negative_feedback feedback USING (tenant_id,run_id)
        WHERE run.tenant_id=$1 AND run.run_id=$2`,
        [job.tenant_id, job.run_id],
      )
    ).rows[0];
    if (!run) return undefined;
    const settings = await findSettings(client);
    const profile = profileFor(settings, run.agent_definition_id);
    const outbound = decision && Boolean(settings?.credential);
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
        call_id: string | null;
      }>(
        `SELECT sequence::float8 AS sequence,
        CASE WHEN kind='attempt_state_changed' THEN 'attempt_failed'
             WHEN payload->>'type'='tool.completed' THEN CASE WHEN payload->'isError'='true'::jsonb THEN 'tool_error' ELSE 'tool_success' END
             ELSE payload->>'type' END AS type,
        left(payload->>'name',128) AS name,left(COALESCE(payload->>'code',payload->'failure'->>'code'),128) AS code,
        payload->>'callId' AS call_id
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
          ...(item.call_id ? { callId: item.call_id } : {}),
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
      outbound && (profile.mode === "full" || profile.includeFiles)
        ? await this.readContextRows(client, job, profile.mode === "summary")
        : [];
    if (profile.mode === "full")
      events.unshift(
        ...run.previous_deliverables.map((delivery) => ({
          ...delivery,
          type: "tool_success",
          name: "deliver_file",
        })),
      );
    const evidence: ScreeningEvidence = {
      status: run.status,
      negativeFeedback: run.negative,
      input: readFileReferences(stripAttachmentsFromUserFacingPrompt(input)).text,
      reply,
      replyIncomplete: replyEvent?.stop_reason === "length" || replyEvent?.reduced === true,
      events,
      attemptCount: run.attempt_count,
      previousFileDelivery: run.previous_deliverables.length > 0,
      profile,
      ...(this.sources ? { platformSecrets: this.sources.platformSecrets } : {}),
      ...(profile.mode === "full" && outbound
        ? { full: this.fullContext(contextRows, run.attempts) }
        : {}),
    };
    return {
      evidence,
      agentDefinitionId: run.agent_definition_id,
      attempts: run.attempts,
      contextRows,
      ...(outbound && settings ? { apiKey: this.decryptKey(settings) } : {}),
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
    const fileFacts: RunScreeningFileFact[] = [];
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
      if (row.source !== "files") continue;
      const { mediaType, role, previewName, bytes: size } = body;
      if (role !== "attachment" && role !== "deliverable") continue;
      const index = fileFacts.length;
      const published = role === "deliverable" && body.publication === "published";
      const fact = { role, published, sent: false } as const;
      fileFacts.push(fact);
      const ref = asRecord(body.blob);
      const reason = !evidence.profile?.includeFiles
        ? "disabled"
        : typeof mediaType !== "string" ||
            !canInspectScreeningFile(
              mediaType,
              typeof previewName === "string" ? previewName : undefined,
            )
          ? "unsupported"
          : typeof size !== "number" || size < 1 || size > 8 * 1024 * 1024 || files.length >= 3
            ? "too_large"
            : undefined;
      if (reason) {
        fileFacts[index] = { ...fact, reason };
        filesIncomplete = true;
        continue;
      }
      if (
        !this.sources ||
        typeof mediaType !== "string" ||
        typeof size !== "number" ||
        typeof ref.sha256 !== "string" ||
        typeof ref.incarnationId !== "string" ||
        typeof ref.physicalObjectKey !== "string"
      ) {
        fileFacts[index] = { ...fact, readable: false, reason: "unavailable" };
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
          factIndex: index,
          ...(typeof previewName === "string" ? { previewName } : {}),
          bytes: await this.sources.blobs.getBytes({ tenantId: job.tenant_id }, blob),
        });
      } catch {
        fileFacts[index] = { ...fact, readable: false, reason: "unavailable" };
        filesIncomplete = true;
      }
    }
    const full = evidence.full;
    return {
      ...evidence,
      ...(files.length ? { files } : {}),
      ...(fileFacts.length ? { fileFacts } : {}),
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
    const resultCalls = new Map<string, Set<string>>();
    const eventSlots = new Map<string, Map<string, string>>();
    for (const [index, event] of evidence.events.slice(0, 24).entries()) {
      if (!event.callId) continue;
      const slots = eventSlots.get(event.attemptId) ?? new Map<string, string>();
      slots.set(event.callId, `event_${index + 1}`);
      eventSlots.set(event.attemptId, slots);
    }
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
            const callId = data.toolCallId ?? receipt.callId;
            const eventSlot =
              typeof callId === "string"
                ? eventSlots.get(attempt.attemptId)?.get(callId)
                : undefined;
            const text = content.flatMap((part) =>
              part.type === "text" && typeof part.text === "string" ? [part.text] : [],
            );
            if (
              item.type === "tool_execution_end" &&
              typeof data.toolCallId === "string" &&
              text.some((value) => value.trim())
            ) {
              const calls = resultCalls.get(attempt.attemptId) ?? new Set<string>();
              calls.add(data.toolCallId);
              resultCalls.set(attempt.attemptId, calls);
            }
            entries.push({
              attempt: index + 1,
              type: item.type,
              ...(eventSlot ? { eventSlot } : {}),
              tool: data.toolName ?? receipt.name,
              arguments: data.args,
              result: text,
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
      events: evidence.events.map((event) =>
        event.callId && resultCalls.get(event.attemptId)?.has(event.callId)
          ? { ...event, toolResultAvailable: true }
          : event,
      ),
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
