import { randomUUID } from "node:crypto";
import {
  type AdminControlRepository,
  type AdminControlStatisticsPort,
  type AgentMetricsBucket,
  type AgentMetricsQuery,
  type ControlAuditEvent,
  type ControlMutationContext,
  type ControlMutationResult,
  type ControlObjectKind,
  type ControlOperatorRole,
  type ControlRevision,
  compactionMaxOutputTokensConflictMessage,
  defaultModelConfiguration,
  type MemoryProviderConfiguration,
  type ModelProviderConfiguration,
  normalizeRuntimeSettingsConfiguration,
  normalizeStoredMemoryProviderConfiguration,
  normalizeStoredModelProviderConfiguration,
  type PinnedRunModelConfiguration,
  type PinnedRunModelConfigurationPort,
  type PinnedRunModelReference,
  PinnedRunModelUnavailableError,
  type PlatformUserPage,
  type PlatformUserStatus,
  type PlatformUserSummary,
  type RuntimeControlConfigurationPort,
  type RuntimeControlConfigurationSnapshot,
  type RuntimeSettingsConfiguration,
  type ModelUsage24h,
  type RuntimeStatistics,
  resolveModelProtocol,
} from "@hoox/admin-control";
import { digestCanonical } from "@hoox/domain";
import { sameModelProviderBaseUrl } from "@hoox/protocol";
import type { ModelCallFailureCategory } from "@hoox/run-contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import {
  type EncryptedModelProviderCredential,
  isEncryptedModelProviderCredential,
  type ModelProviderCredentialCipher,
} from "./model-provider-credential.js";
import { withEvaluationDeadline } from "./pg-evaluation-deadline.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";
import { resolveControlOperatorRole, withControlTransaction } from "./control-transaction.js";
import { pgTimestamp } from "./row-mappers.js";

type Configuration =
  | ModelProviderConfiguration
  | MemoryProviderConfiguration
  | RuntimeSettingsConfiguration;

interface RevisionRow extends QueryResultRow {
  readonly object_kind: ControlObjectKind;
  readonly object_key: string;
  readonly revision: string;
  readonly configuration: unknown;
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly version_token: string;
  readonly projection_status: "draft" | "active" | "retired";
  readonly probe_status: "untested" | "healthy" | "failed";
  readonly updated_at: Date | string;
  readonly activated_at: Date | string | null;
}

interface CommandRow extends QueryResultRow {
  readonly request_digest: string;
  readonly response: unknown;
}

interface ModelUsageRow {
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly generationDurationMs: number;
}

/**
 * 命中率分母为未命中输入、缓存读取与缓存写入之和；未指定模型时合并全部模型。
 * 空串模型（无计价快照）只参与合计，不进入可选模型列表。
 */
function modelUsageFromRows(
  all: readonly ModelUsageRow[],
  modelId: string | undefined,
): ModelUsage24h {
  const rows = all.filter((row) => modelId === undefined || row.modelId === modelId);
  const total = (selector: (row: ModelUsageRow) => number) =>
    rows.reduce((sum, row) => sum + selector(row), 0);
  const outputTokens = total((row) => row.outputTokens);
  const cacheReadTokens = total((row) => row.cacheReadTokens);
  const cacheWriteTokens = total((row) => row.cacheWriteTokens);
  const inputTokens = safeInteger(
    String(total((row) => row.inputTokens) + cacheReadTokens + cacheWriteTokens),
    "模型总输入 Token",
  );
  const generationDurationMs = total((row) => row.generationDurationMs);
  return Object.freeze({
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokensPerSecond:
      generationDurationMs > 0 ? outputTokens / (generationDurationMs / 1_000) : null,
    cacheHitRate: inputTokens > 0 ? cacheReadTokens / inputTokens : null,
    ...(modelId === undefined ? {} : { modelId }),
    models: Object.freeze(all.map((row) => row.modelId).filter((id) => id !== "")),
  });
}

interface StatisticsRow extends QueryResultRow {
  readonly generated_at: Date | string;
  readonly users_total: string;
  readonly users_registered_24h: string;
  readonly users_active_7d: string;
  readonly users_disabled: string;
  readonly conversations_total: string;
  readonly conversations_created_24h: string;
  readonly conversations_active_24h: string;
  readonly conversations_archived: string;
  readonly runs_total: string;
  readonly runs_queued: string;
  readonly runs_running: string;
  readonly runs_succeeded_24h: string;
  readonly runs_failed_24h: string;
  readonly runs_cancelled_24h: string;
  readonly dispatch_pending: string;
  readonly dispatch_claimed: string;
  readonly sandboxes_active: string;
  readonly sandboxes_paused: string;
  readonly sandbox_cleanup_pending: string;
  readonly memory_pending: string;
  readonly memory_failed: string;
  readonly automations_active: string;
  readonly automation_failed_occurrences_24h: string;
  readonly skills_published: string;
  readonly skills_installed: string;
  readonly model_input_tokens_24h: string;
  readonly model_output_tokens_24h: string;
  readonly model_cache_read_tokens_24h: string;
  readonly model_generation_duration_ms_24h: string;
}

interface PlatformUserRow extends QueryResultRow {
  readonly user_id: string;
  readonly email: string;
  readonly display_name: string;
  readonly source?: "api_mapping" | null;
  readonly status: PlatformUserStatus;
  readonly created_at: Date | string;
  readonly last_active_at: Date | string | null;
  readonly active_sessions: string;
  readonly conversation_count: string;
  readonly run_count: string;
}

function safeInteger(value: string, name: string, minimum = 0): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error(`${name} 无效`);
  return parsed;
}

async function modelCredentialForSave(
  client: PoolClient,
  providerKey: string,
  revision: number,
  baseUrl: string,
): Promise<
  | { readonly outcome: "conflict"; readonly detail: string }
  | {
      readonly outcome: "resolved";
      readonly credential: EncryptedModelProviderCredential | undefined;
    }
> {
  const source = await client.query<{
    readonly configuration: { readonly baseUrl?: unknown; readonly credential?: unknown } | null;
  }>(
    `SELECT configuration FROM admin_control_config_revisions
      WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2`,
    [providerKey, revision],
  );
  const configuration = source.rows[0]?.configuration;
  const credential = configuration?.credential;
  if (
    typeof configuration?.baseUrl === "string" &&
    !sameModelProviderBaseUrl(configuration.baseUrl, baseUrl)
  ) {
    return { outcome: "conflict", detail: "接口地址已更改，请重新填写 API Key 后保存" };
  }
  return {
    outcome: "resolved",
    credential:
      typeof configuration?.baseUrl === "string" && isEncryptedModelProviderCredential(credential)
        ? credential
        : undefined,
  };
}

export function mapSavedModelProviderConfiguration(value: unknown): ModelProviderConfiguration {
  if (typeof value !== "object" || value === null) throw new Error("控制面配置损坏");
  const {
    credential,
    secretRef: _legacySecretRef,
    ...configuration
  } = value as Record<string, unknown>;
  return normalizeStoredModelProviderConfiguration({
    ...configuration,
    credentialConfigured: isEncryptedModelProviderCredential(credential),
  } as unknown as ModelProviderConfiguration);
}

function mapConfiguration(kind: ControlObjectKind, value: unknown): Configuration {
  if (typeof value !== "object" || value === null) throw new Error("控制面配置损坏");
  if (kind === "model_provider") return mapSavedModelProviderConfiguration(value);
  if (kind === "memory_provider") {
    return normalizeStoredMemoryProviderConfiguration(value as MemoryProviderConfiguration);
  }
  return normalizeRuntimeSettingsConfiguration(value as RuntimeSettingsConfiguration);
}

function mapRevision<T extends Configuration>(row: RevisionRow): ControlRevision<T> {
  return Object.freeze({
    revision: safeInteger(row.revision, "配置 Revision", 1),
    versionToken: safeInteger(row.version_token, "配置版本令牌", 1),
    status: row.projection_status,
    configuration: mapConfiguration(row.object_kind, row.configuration) as T,
    probeStatus: row.probe_status,
    createdBy: row.created_by,
    createdAt: pgTimestamp(row.created_at),
    updatedAt: pgTimestamp(row.updated_at),
    ...(row.activated_at === null ? {} : { activatedAt: pgTimestamp(row.activated_at) }),
  });
}

function mapPlatformUser(row: PlatformUserRow): PlatformUserSummary {
  return Object.freeze({
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    ...(row.source === "api_mapping" ? { source: row.source } : {}),
    status: row.status,
    createdAt: pgTimestamp(row.created_at),
    ...(row.last_active_at === null ? {} : { lastActiveAt: pgTimestamp(row.last_active_at) }),
    activeSessions: safeInteger(row.active_sessions, "活跃会话数"),
    conversationCount: safeInteger(row.conversation_count, "用户对话数"),
    runCount: safeInteger(row.run_count, "用户运行数"),
  });
}

const revisionProjectionSql = `
  SELECT revision.object_kind,revision.object_key,revision.revision::text,
         revision.configuration,revision.created_by,revision.created_at,
         (1+COALESCE(probe_count.total,0)+COALESCE(activation_count.total,0))::text AS version_token,
         CASE
           WHEN active.object_key=revision.object_key AND active.revision=revision.revision THEN 'active'
           WHEN EXISTS (
             SELECT 1 FROM admin_control_activation_events event
              WHERE event.object_kind=revision.object_kind
                AND event.object_key=revision.object_key AND event.revision=revision.revision
           ) THEN 'retired'
           ELSE 'draft'
         END AS projection_status,
         COALESCE(probe.status,'untested') AS probe_status,
         GREATEST(
           revision.created_at,
           COALESCE(probe.created_at,revision.created_at),
           COALESCE(activation_count.activated_at,revision.created_at)
         ) AS updated_at,
         activation_count.activated_at
    FROM admin_control_config_revisions revision
    LEFT JOIN admin_control_active_configs active
      ON active.object_kind=revision.object_kind
    LEFT JOIN LATERAL (
      SELECT candidate.sequence,candidate.status,candidate.created_at
        FROM admin_control_provider_probes candidate
       WHERE candidate.object_kind=revision.object_kind
         AND candidate.object_key=revision.object_key AND candidate.revision=revision.revision
       ORDER BY candidate.sequence DESC LIMIT 1
    ) probe ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::bigint AS total
        FROM admin_control_provider_probes candidate
       WHERE candidate.object_kind=revision.object_kind
         AND candidate.object_key=revision.object_key AND candidate.revision=revision.revision
    ) probe_count ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::bigint AS total,max(event.created_at) AS activated_at
        FROM admin_control_activation_events event
       WHERE event.object_kind=revision.object_kind
         AND event.object_key=revision.object_key AND event.revision=revision.revision
    ) activation_count ON true`;

async function projectedRevision(
  client: PoolClient,
  kind: ControlObjectKind,
  key: string,
  revision: number,
): Promise<RevisionRow | undefined> {
  const result = await client.query<RevisionRow>(
    `${revisionProjectionSql}
      WHERE revision.object_kind=$1 AND revision.object_key=$2 AND revision.revision=$3`,
    [kind, key, revision],
  );
  return result.rows[0];
}

async function recordAudit(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly kind: ControlObjectKind;
    readonly key: string;
    readonly revision: number;
    readonly action: ControlAuditEvent["action"];
    readonly reason: string;
    readonly outcome: ControlAuditEvent["outcome"];
  },
): Promise<void> {
  await client.query(
    `INSERT INTO admin_control_audits(
       audit_id,actor_user_id,object_kind,object_key,revision,action,reason,outcome
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      `audit_${randomUUID().replaceAll("-", "")}`,
      input.actorUserId,
      input.kind,
      input.key,
      input.revision,
      input.action,
      input.reason,
      input.outcome,
    ],
  );
}

async function idempotentMutation<T>(
  client: PoolClient,
  context: ControlMutationContext,
  operation: () => Promise<ControlMutationResult<T>>,
): Promise<ControlMutationResult<T>> {
  // 同一 actor/key 的并发请求必须先串行化，后到请求才能读到已提交响应并稳定重放。
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [
    context.actorUserId,
    context.idempotencyKey,
  ]);
  const existing = await client.query<CommandRow>(
    `SELECT request_digest,response FROM admin_control_commands
      WHERE actor_user_id=$1 AND idempotency_key=$2`,
    [context.actorUserId, context.idempotencyKey],
  );
  const command = existing.rows[0];
  if (command !== undefined) {
    if (command.request_digest !== context.requestDigest) return { outcome: "key_conflict" };
    return { outcome: "replayed", value: command.response as T };
  }
  const result = await operation();
  if (result.outcome !== "applied") return result;
  await client.query(
    `INSERT INTO admin_control_commands(actor_user_id,idempotency_key,request_digest,response)
     VALUES($1,$2,$3,$4::jsonb)`,
    [
      context.actorUserId,
      context.idempotencyKey,
      context.requestDigest,
      JSON.stringify(result.value),
    ],
  );
  return result;
}

async function activateConfiguration(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly kind: ControlObjectKind;
    readonly objectKey: string;
    readonly revision: number;
    readonly reason: string;
  },
  currentGeneration: number,
): Promise<void> {
  const previous = await client.query<{ readonly object_key: string; readonly revision: string }>(
    "SELECT object_key,revision::text FROM admin_control_active_configs WHERE object_kind=$1",
    [input.kind],
  );
  const previousActive = previous.rows[0];
  if (
    previousActive?.object_key === input.objectKey &&
    Number(previousActive.revision) === input.revision
  )
    return;
  const generation = currentGeneration + 1;
  const activatedBefore = await client.query(
    "SELECT 1 FROM admin_control_activation_events WHERE object_kind=$1 AND object_key=$2 AND revision=$3 LIMIT 1",
    [input.kind, input.objectKey, input.revision],
  );
  await client.query(
    `INSERT INTO admin_control_active_configs(object_kind,object_key,revision,generation,activated_by,reason)
     VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(object_kind) DO UPDATE SET object_key=EXCLUDED.object_key,revision=EXCLUDED.revision,
       generation=EXCLUDED.generation,activated_by=EXCLUDED.activated_by,
       reason=EXCLUDED.reason,activated_at=clock_timestamp()`,
    [input.kind, input.objectKey, input.revision, generation, input.actorUserId, input.reason],
  );
  await client.query(
    `INSERT INTO admin_control_activation_events(generation,object_kind,object_key,revision,replaced_object_key,replaced_revision,actor_user_id,reason)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      generation,
      input.kind,
      input.objectKey,
      input.revision,
      previousActive?.object_key ?? null,
      previousActive?.revision ?? null,
      input.actorUserId,
      input.reason,
    ],
  );
  await client.query(
    "UPDATE admin_control_generation SET generation=$1,updated_at=clock_timestamp() WHERE singleton='global'",
    [generation],
  );
  await recordAudit(client, {
    actorUserId: input.actorUserId,
    kind: input.kind,
    key: input.objectKey,
    revision: input.revision,
    action: activatedBefore.rowCount === 0 ? "publish" : "rollback",
    reason: input.reason,
    outcome: "succeeded",
  });
}

export class PgAdminControlRepository
  implements AdminControlRepository, AdminControlStatisticsPort
{
  constructor(
    private readonly pool: Pool,
    private readonly credentialCipher: ModelProviderCredentialCipher,
    private readonly legacyModelApiKey?: string,
    transactionClient?: PoolClient,
  ) {
    this.db = transactionClient ?? pool;
  }
  private readonly db: Pool | PoolClient;

  async recordRuntimeImport(actorUserId: string, changed: number) {
    return withControlTransaction(this.db, actorUserId, (client) =>
      recordAudit(client, {
        actorUserId,
        kind: "runtime_settings",
        key: "runtime-config",
        revision: 1,
        action: "publish",
        reason: `导入运行配置（格式 v1），更新 ${changed} 项`,
        outcome: "succeeded",
      }),
    );
  }

  async resolveActor(userId: string): Promise<{ readonly displayName: string } | undefined> {
    try {
      return await withControlTransaction(
        this.db,
        userId,
        async (client) => {
          const result = await client.query<{
            readonly display_name: string;
          }>(`SELECT display_name FROM user_accounts WHERE user_id=$1`, [userId]);
          const row = result.rows[0];
          return row === undefined ? undefined : { displayName: row.display_name };
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, "读取当前后台操作人身份");
    }
  }

  /** 按访问者身份批量读取显示名；读取范围由账号资料的行级策略决定，读不到的用户不在结果里。 */
  async resolveDisplayNames(
    actorUserId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (userIds.length === 0) return new Map();
    return await this.readAs(actorUserId, async (client) => {
      const result = await client.query<{
        readonly user_id: string;
        readonly display_name: string;
      }>(`SELECT user_id,display_name FROM user_accounts WHERE user_id=ANY($1::text[])`, [userIds]);
      return new Map(result.rows.map((row) => [row.user_id, row.display_name]));
    });
  }

  async resolveRole(userId: string): Promise<ControlOperatorRole | undefined> {
    try {
      return await resolveControlOperatorRole(this.db, userId);
    } catch (error) {
      throw mapPersistenceError(error, "解析后台控制面角色");
    }
  }

  async generation(userId: string): Promise<number> {
    return await this.readAs(userId, async (client) => {
      const result = await client.query<{ readonly generation: string }>(
        "SELECT generation::text FROM admin_control_generation WHERE singleton='global'",
      );
      return safeInteger(result.rows[0]?.generation ?? "", "控制面 Generation");
    });
  }

  async listModelProviders(userId: string) {
    return await this.listRevisions<ModelProviderConfiguration>(userId, "model_provider");
  }

  async listMemoryProviders(userId: string) {
    return await this.listRevisions<MemoryProviderConfiguration>(userId, "memory_provider");
  }

  async listRuntimeSettings(userId: string) {
    return await this.listRevisions<RuntimeSettingsConfiguration>(userId, "runtime_settings");
  }

  async getActiveRuntimeSettings(userId: string) {
    return (await this.listRuntimeSettings(userId)).find(
      (revision) => revision.status === "active",
    );
  }

  async saveModelConfiguration(
    input: Parameters<AdminControlRepository["saveModelConfiguration"]>[0],
  ) {
    return await this.saveProviderConfiguration<ModelProviderConfiguration>(
      input,
      "model_provider",
    );
  }

  async saveMemoryConfiguration(
    input: Parameters<AdminControlRepository["saveMemoryConfiguration"]>[0],
  ) {
    return await this.saveProviderConfiguration<MemoryProviderConfiguration>(
      input,
      "memory_provider",
    );
  }

  private async saveProviderConfiguration<
    T extends ModelProviderConfiguration | MemoryProviderConfiguration,
  >(
    input:
      | Parameters<AdminControlRepository["saveModelConfiguration"]>[0]
      | Parameters<AdminControlRepository["saveMemoryConfiguration"]>[0],
    kind: "model_provider" | "memory_provider",
  ): Promise<ControlMutationResult<ControlRevision<T>>> {
    try {
      return await withControlTransaction(this.db, input.actorUserId, async (client) => {
        const role = await client.query<{ readonly role: string }>(
          "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active'",
          [input.actorUserId],
        );
        if (role.rows[0]?.role !== "admin") return { outcome: "not_authorized" };
        return await idempotentMutation(client, input, async () => {
          // 一次保存同时写入不可变配置与当前指针；旧页面的并发保存不能覆盖新决定。
          const locked = await client.query<{ readonly generation: string }>(
            "SELECT generation::text FROM admin_control_generation WHERE singleton='global' FOR UPDATE",
          );
          const generation = safeInteger(locked.rows[0]?.generation ?? "", "配置更新状态");
          const { expectedGeneration, reason, ...command } = input.command;
          if (generation !== expectedGeneration) return { outcome: "conflict" };
          const key = command.providerKey;
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${kind}:${key}`]);
          let stored: object;
          if (kind === "model_provider") {
            const { apiKey, reuseCredentialFromRevision, ...configuration } = command as Omit<
              Parameters<AdminControlRepository["saveModelConfiguration"]>[0]["command"],
              "expectedGeneration" | "reason"
            >;
            let credential: EncryptedModelProviderCredential | undefined;
            if (apiKey !== undefined) {
              credential = this.credentialCipher.encrypt(key, apiKey);
            } else if (reuseCredentialFromRevision !== undefined) {
              const reused = await modelCredentialForSave(
                client,
                key,
                reuseCredentialFromRevision,
                configuration.baseUrl,
              );
              if (reused.outcome === "conflict") return reused;
              credential = reused.credential;
            }
            if (credential === undefined) {
              return {
                outcome: "conflict",
                detail: "无法复用所选版本的模型密钥，请重新输入 API Key 后保存",
              };
            }
            stored = { ...configuration, credential };
          } else {
            const { apiKey, reuseCredentialFromRevision, ...configuration } = command as Omit<
              Parameters<AdminControlRepository["saveMemoryConfiguration"]>[0]["command"],
              "expectedGeneration" | "reason"
            >;
            let credential: EncryptedModelProviderCredential | undefined;
            if (apiKey !== undefined)
              credential = this.credentialCipher.encrypt(`memory:${key}`, apiKey);
            else if (reuseCredentialFromRevision !== undefined) {
              const source = await client.query<{
                readonly configuration: Record<string, unknown>;
              }>(
                "SELECT configuration FROM admin_control_config_revisions WHERE object_kind='memory_provider' AND object_key=$1 AND revision=$2",
                [key, reuseCredentialFromRevision],
              );
              const candidate = source.rows[0]?.configuration.credential;
              if (isEncryptedModelProviderCredential(candidate)) credential = candidate;
            }
            if (configuration.apiSecretRef === "managed:memory-api" && credential === undefined) {
              return {
                outcome: "conflict",
                detail: "无法复用所选版本的记忆密钥，请重新输入 API Key 后保存",
              };
            }
            stored = { ...configuration, ...(credential === undefined ? {} : { credential }) };
          }
          const configurationDigest = digestCanonical(stored);
          const duplicate = await client.query<{ readonly revision: string }>(
            "SELECT revision::text FROM admin_control_config_revisions WHERE object_kind=$1 AND object_key=$2 AND configuration_digest=$3 ORDER BY revision DESC LIMIT 1",
            [kind, key, configurationDigest],
          );
          let revision = duplicate.rows[0]?.revision;
          if (revision === undefined) {
            const next = await client.query<{ readonly revision: string }>(
              "SELECT (COALESCE(max(revision),0)+1)::text AS revision FROM admin_control_config_revisions WHERE object_kind=$1 AND object_key=$2",
              [kind, key],
            );
            revision = String(safeInteger(next.rows[0]?.revision ?? "", "配置快照", 1));
            await client.query(
              `INSERT INTO admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
               VALUES($1,$2,$3,$4::jsonb,$5,$6)`,
              [kind, key, revision, JSON.stringify(stored), configurationDigest, input.actorUserId],
            );
          }
          await activateConfiguration(
            client,
            {
              actorUserId: input.actorUserId,
              kind,
              objectKey: key,
              revision: safeInteger(revision, "配置快照", 1),
              reason,
            },
            generation,
          );
          const projected = await projectedRevision(client, kind, key, Number(revision));
          if (projected === undefined) throw new Error("保存后的配置投影缺失");
          return { outcome: "applied", value: mapRevision<T>(projected) };
        });
      });
    } catch (error) {
      throw mapPersistenceError(error, "保存并使用服务配置");
    }
  }

  async createModelDraft(input: Parameters<AdminControlRepository["createModelDraft"]>[0]) {
    const { reason, apiKey, reuseCredentialFromRevision, pendingCredential, ...configuration } =
      input.command;
    const key = configuration.providerKey;
    try {
      return await withControlTransaction(
        this.db,
        input.actorUserId,
        async (client) =>
          await idempotentMutation(client, input, async () => {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
              `model_provider:${key}`,
            ]);
            let credential: EncryptedModelProviderCredential | undefined;
            if (apiKey !== undefined) {
              credential = this.credentialCipher.encrypt(key, apiKey);
            } else if (reuseCredentialFromRevision !== undefined) {
              const reused = await modelCredentialForSave(
                client,
                key,
                reuseCredentialFromRevision,
                configuration.baseUrl,
              );
              if (reused.outcome === "conflict") return reused;
              credential = reused.credential;
            }
            if (credential === undefined && !pendingCredential) {
              return {
                outcome: "conflict",
                detail: "无法复用所选版本的模型密钥，请重新输入 API Key 后保存",
              };
            }
            const storedConfiguration = {
              ...configuration,
              ...(credential === undefined ? {} : { credential }),
            };
            const configurationDigest = digestCanonical(storedConfiguration);
            const duplicate = await client.query(
              `SELECT 1 FROM admin_control_config_revisions
                WHERE object_kind='model_provider' AND object_key=$1 AND configuration_digest=$2`,
              [key, configurationDigest],
            );
            if ((duplicate.rowCount ?? 0) > 0) return { outcome: "conflict" };
            const next = await client.query<{ readonly revision: string }>(
              `SELECT (COALESCE(max(revision),0)+1)::text AS revision
                 FROM admin_control_config_revisions
                WHERE object_kind='model_provider' AND object_key=$1`,
              [key],
            );
            const revision = safeInteger(next.rows[0]?.revision ?? "", "下一个 Revision", 1);
            await client.query(
              `INSERT INTO admin_control_config_revisions(
                 object_kind,object_key,revision,configuration,configuration_digest,created_by
               ) VALUES('model_provider',$1,$2,$3::jsonb,$4,$5)`,
              [
                key,
                revision,
                JSON.stringify(storedConfiguration),
                configurationDigest,
                input.actorUserId,
              ],
            );
            await recordAudit(client, {
              actorUserId: input.actorUserId,
              kind: "model_provider",
              key,
              revision,
              action: "create_draft",
              reason,
              outcome: "succeeded",
            });
            const projected = await projectedRevision(client, "model_provider", key, revision);
            if (projected === undefined) throw new Error("草稿配置投影缺失");
            return {
              outcome: "applied",
              value: mapRevision<ModelProviderConfiguration>(projected),
            };
          }),
      );
    } catch (error) {
      throw mapPersistenceError(error, "创建模型 Provider 草稿");
    }
  }

  async resolveEvaluationReviewerProvider(
    userId: string,
    model: {
      readonly providerKey: string;
      readonly providerRevision: number;
      readonly providerDigest?: string;
    },
    deadline: number,
  ) {
    return await withEvaluationDeadline(this.pool, deadline, async (client) => {
      await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
      if (!model.providerDigest) return undefined;
      const result = await client.query<{ configuration: unknown; configuration_digest: string }>(
        `SELECT revision.configuration,revision.configuration_digest
           FROM admin_control_active_configs active
           JOIN admin_control_config_revisions revision
             ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
            AND revision.revision=active.revision
          WHERE active.object_kind='model_provider' AND active.object_key=$1 AND active.revision=$2
            AND revision.configuration_digest=$3`,
        [model.providerKey, model.providerRevision, model.providerDigest],
      );
      const row = result.rows[0];
      const configuration = row?.configuration;
      if (typeof configuration !== "object" || configuration === null) return undefined;
      const credential = (configuration as Record<string, unknown>).credential;
      if (!isEncryptedModelProviderCredential(credential)) return undefined;
      const apiKey = this.credentialCipher.decrypt(model.providerKey, credential);
      return { configuration: mapSavedModelProviderConfiguration(configuration), apiKey };
    });
  }

  async resolveModelCredential(userId: string, providerKey: string, revision: number) {
    return await this.readAs(userId, async (client) => {
      const result = await client.query<{ readonly configuration: unknown }>(
        `SELECT configuration FROM admin_control_config_revisions
          WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2`,
        [providerKey, revision],
      );
      const raw = result.rows[0]?.configuration;
      if (typeof raw !== "object" || raw === null) return undefined;
      const credential = (raw as Record<string, unknown>).credential;
      return isEncryptedModelProviderCredential(credential)
        ? this.credentialCipher.decrypt(providerKey, credential)
        : this.legacyModelApiKey;
    });
  }

  async createMemoryDraft(input: Parameters<AdminControlRepository["createMemoryDraft"]>[0]) {
    const { reason, ...configuration } = input.command;
    return await this.createDraft<MemoryProviderConfiguration>(
      input,
      "memory_provider",
      configuration,
      reason,
    );
  }

  async resolveMemoryCredential(userId: string, providerKey: string, revision: number) {
    return await this.readAs(userId, async (client) => {
      const result = await client.query<{ readonly configuration: Record<string, unknown> }>(
        "SELECT configuration FROM admin_control_config_revisions WHERE object_kind='memory_provider' AND object_key=$1 AND revision=$2",
        [providerKey, revision],
      );
      const credential = result.rows[0]?.configuration.credential;
      return isEncryptedModelProviderCredential(credential)
        ? this.credentialCipher.decrypt(`memory:${providerKey}`, credential)
        : undefined;
    });
  }

  async createRuntimeSettingsDraft(
    input: Parameters<AdminControlRepository["createRuntimeSettingsDraft"]>[0],
  ) {
    const { reason, ...configuration } = input.command;
    return await this.createDraft<RuntimeSettingsConfiguration>(
      input,
      "runtime_settings",
      configuration,
      reason,
      "global",
    );
  }

  async saveRuntimeSettingsConfiguration(
    input: Parameters<AdminControlRepository["saveRuntimeSettingsConfiguration"]>[0],
  ): Promise<ControlMutationResult<ControlRevision<RuntimeSettingsConfiguration>>> {
    try {
      return await withControlTransaction(this.db, input.actorUserId, async (client) => {
        const role = await client.query<{ readonly role: string }>(
          "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active'",
          [input.actorUserId],
        );
        if (role.rows[0]?.role !== "admin") return { outcome: "not_authorized" };
        return await idempotentMutation(client, input, async () => {
          const locked = await client.query<{ readonly generation: string }>(
            "SELECT generation::text FROM admin_control_generation WHERE singleton='global' FOR UPDATE",
          );
          const generation = safeInteger(locked.rows[0]?.generation ?? "", "配置更新状态");
          const { expectedGeneration, reason, ...configuration } = input.command;
          if (generation !== expectedGeneration) return { outcome: "conflict" };
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            "runtime_settings:global",
          ]);
          const digest = digestCanonical(configuration);
          const duplicate = await client.query<{ readonly revision: string }>(
            "SELECT revision::text FROM admin_control_config_revisions WHERE object_kind=$1 AND object_key=$2 AND configuration_digest=$3 ORDER BY revision DESC LIMIT 1",
            ["runtime_settings", "global", digest],
          );
          let revision = duplicate.rows[0]?.revision;
          if (revision === undefined) {
            const next = await client.query<{ readonly revision: string }>(
              "SELECT (COALESCE(max(revision),0)+1)::text AS revision FROM admin_control_config_revisions WHERE object_kind=$1 AND object_key=$2",
              ["runtime_settings", "global"],
            );
            revision = String(safeInteger(next.rows[0]?.revision ?? "", "配置快照", 1));
            await client.query(
              `INSERT INTO admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
               VALUES($1,$2,$3,$4::jsonb,$5,$6)`,
              [
                "runtime_settings",
                "global",
                revision,
                JSON.stringify(configuration),
                digest,
                input.actorUserId,
              ],
            );
          }
          // 保存与启用处于同一事务，设置不依赖管理员预先接入模型。
          await activateConfiguration(
            client,
            {
              actorUserId: input.actorUserId,
              kind: "runtime_settings",
              objectKey: "global",
              revision: Number(revision),
              reason,
            },
            generation,
          );
          const projected = await projectedRevision(
            client,
            "runtime_settings",
            "global",
            Number(revision),
          );
          if (projected === undefined) throw new Error("保存后的运行设置投影缺失");
          return {
            outcome: "applied",
            value: mapRevision<RuntimeSettingsConfiguration>(projected),
          };
        });
      });
    } catch (error) {
      throw mapPersistenceError(error, "保存并使用运行设置");
    }
  }

  async recordProbe(
    input: Parameters<AdminControlRepository["recordProbe"]>[0],
  ): ReturnType<AdminControlRepository["recordProbe"]> {
    try {
      return await withControlTransaction(
        this.db,
        input.actorUserId,
        async (client) =>
          await idempotentMutation<
            | ControlRevision<ModelProviderConfiguration>
            | ControlRevision<MemoryProviderConfiguration>
          >(client, input, async () => {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
              `${input.kind}:${input.objectKey}:${input.revision}:probe`,
            ]);
            const current = await projectedRevision(
              client,
              input.kind,
              input.objectKey,
              input.revision,
            );
            if (current === undefined) return { outcome: "not_found" };
            if (safeInteger(current.version_token, "版本令牌", 1) !== input.expectedVersionToken) {
              return { outcome: "conflict" };
            }
            const latestProbe = await client.query<{ readonly sequence: string }>(
              `SELECT COALESCE(max(sequence),0)::text AS sequence
               FROM admin_control_provider_probes
              WHERE object_kind=$1 AND object_key=$2 AND revision=$3`,
              [input.kind, input.objectKey, input.revision],
            );
            const sequence = safeInteger(latestProbe.rows[0]?.sequence ?? "", "探针 Sequence") + 1;
            await client.query(
              `INSERT INTO admin_control_provider_probes(
               object_kind,object_key,revision,sequence,status,reason,actor_user_id
             ) VALUES($1,$2,$3,$4,$5,$6,$7)`,
              [
                input.kind,
                input.objectKey,
                input.revision,
                sequence,
                input.status,
                input.reason,
                input.actorUserId,
              ],
            );
            await recordAudit(client, {
              actorUserId: input.actorUserId,
              kind: input.kind,
              key: input.objectKey,
              revision: input.revision,
              action: "probe",
              reason: input.reason,
              outcome: input.status === "healthy" ? "succeeded" : "failed",
            });
            const projected = await projectedRevision(
              client,
              input.kind,
              input.objectKey,
              input.revision,
            );
            if (projected === undefined) throw new Error("探针结果投影缺失");
            return {
              outcome: "applied",
              value: mapRevision(projected) as
                | ControlRevision<ModelProviderConfiguration>
                | ControlRevision<MemoryProviderConfiguration>,
            };
          }),
      );
    } catch (error) {
      throw mapPersistenceError(error, "记录 Provider 探针");
    }
  }

  async publish(
    input: Parameters<AdminControlRepository["publish"]>[0],
  ): ReturnType<AdminControlRepository["publish"]> {
    try {
      return await withControlTransaction(
        this.db,
        input.actorUserId,
        async (client) =>
          await idempotentMutation<
            | ControlRevision<ModelProviderConfiguration>
            | ControlRevision<MemoryProviderConfiguration>
            | ControlRevision<RuntimeSettingsConfiguration>
          >(client, input, async () => {
            const generationResult = await client.query<{ readonly generation: string }>(
              `SELECT generation::text FROM admin_control_generation
                WHERE singleton='global' FOR UPDATE`,
            );
            const current = await projectedRevision(
              client,
              input.kind,
              input.objectKey,
              input.revision,
            );
            if (current === undefined) return { outcome: "not_found" };
            if (safeInteger(current.version_token, "版本令牌", 1) !== input.expectedVersionToken) {
              return { outcome: "conflict" };
            }
            const incompatibility = await publishPairIncompatibility(client, input.kind, current);
            if (incompatibility !== undefined) {
              return { outcome: "conflict", detail: incompatibility };
            }
            await activateConfiguration(
              client,
              input,
              safeInteger(generationResult.rows[0]?.generation ?? "", "控制面 Generation"),
            );
            const projected = await projectedRevision(
              client,
              input.kind,
              input.objectKey,
              input.revision,
            );
            if (projected === undefined) throw new Error("发布配置投影缺失");
            return {
              outcome: "applied",
              value: mapRevision(projected) as
                | ControlRevision<ModelProviderConfiguration>
                | ControlRevision<MemoryProviderConfiguration>
                | ControlRevision<RuntimeSettingsConfiguration>,
            };
          }),
      );
    } catch (error) {
      throw mapPersistenceError(error, "发布后台控制面配置");
    }
  }

  async listAudits(userId: string, limit: number): Promise<readonly ControlAuditEvent[]> {
    return await this.readAs(userId, async (client) => {
      const result = await client.query<{
        readonly audit_id: string;
        readonly actor_user_id: string;
        readonly actor_name: string | null;
        readonly object_kind: ControlAuditEvent["objectKind"];
        readonly object_key: string;
        readonly revision: string;
        readonly action: ControlAuditEvent["action"];
        readonly reason: string;
        readonly outcome: ControlAuditEvent["outcome"];
        readonly created_at: Date | string;
      }>(
        // 账号资料沿用既有行级策略：只有管理员读得到别人的显示名，其他角色得到空值。
        `SELECT audit.audit_id,audit.actor_user_id,account.display_name AS actor_name,
                audit.object_kind,audit.object_key,audit.revision::text,
                audit.action,audit.reason,audit.outcome,audit.created_at
           FROM admin_control_audits audit
           LEFT JOIN user_accounts account ON account.user_id=audit.actor_user_id
          ORDER BY audit.created_at DESC,audit.audit_id DESC LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({
        auditId: row.audit_id,
        actorUserId: row.actor_user_id,
        ...(row.actor_name?.trim() ? { actorName: row.actor_name.trim() } : {}),
        objectKind: row.object_kind,
        objectKey: row.object_key,
        revision: safeInteger(row.revision, "审计 Revision", 1),
        action: row.action,
        reason: row.reason,
        outcome: row.outcome,
        createdAt: pgTimestamp(row.created_at),
      }));
    });
  }

  async listUsers(input: {
    readonly actorUserId: string;
    readonly query?: string;
    readonly limit: number;
  }): Promise<PlatformUserPage> {
    return await this.readAs(input.actorUserId, async (client) => {
      const parameters: (string | null)[] = [input.query ?? null];
      const where = `WHERE $1::text IS NULL
        OR strpos(lower(user_id),lower($1))>0
        OR strpos(lower(email),lower($1))>0
        OR strpos(lower(display_name),lower($1))>0`;
      const [total, users] = await Promise.all([
        client.query<{ readonly total: string }>(
          `SELECT count(*)::text AS total FROM admin_user_directory ${where}`,
          parameters,
        ),
        client.query<PlatformUserRow>(
          `SELECT user_id,email,display_name,source,status,created_at,last_active_at,
                  active_sessions::text,conversation_count::text,run_count::text
             FROM admin_user_directory ${where}
            ORDER BY status,last_active_at DESC NULLS LAST,created_at DESC,user_id
            LIMIT $2`,
          [input.query ?? null, input.limit],
        ),
      ]);
      return Object.freeze({
        items: Object.freeze(users.rows.map(mapPlatformUser)),
        total: safeInteger(total.rows[0]?.total ?? "", "用户总数"),
      });
    });
  }

  async updateUserStatus(
    input: Parameters<AdminControlRepository["updateUserStatus"]>[0],
  ): ReturnType<AdminControlRepository["updateUserStatus"]> {
    try {
      return await withControlTransaction(
        this.db,
        input.actorUserId,
        async (client) =>
          await idempotentMutation(client, input, async () => {
            const current = await this.readPlatformUser(client, input.targetUserId);
            if (current === undefined) return { outcome: "not_found" };
            if (current.status === input.status) return { outcome: "applied", value: current };
            await client.query(
              current.source === "api_mapping"
                ? "UPDATE api_end_users SET status=$2 WHERE user_id=$1"
                : "UPDATE user_accounts SET status=$2,updated_at=clock_timestamp() WHERE user_id=$1",
              [input.targetUserId, input.status],
            );
            if (input.status === "disabled") {
              await client.query(
                `UPDATE admin_access_tokens SET revoked_at=clock_timestamp()
                  WHERE created_by=$1 AND revoked_at IS NULL`,
                [input.targetUserId],
              );
            }
            if (input.status === "disabled" && current.source !== "api_mapping") {
              await client.query("DELETE FROM user_sessions WHERE user_id=$1", [
                input.targetUserId,
              ]);
              await client.query(
                `DELETE FROM better_auth_sessions
                  WHERE user_id=(
                    SELECT better_auth_user_id FROM user_accounts WHERE user_id=$1
                  )`,
                [input.targetUserId],
              );
            }
            await client.query(
              `INSERT INTO admin_user_account_audits(
                 audit_id,actor_user_id,target_user_id,previous_status,status,reason
               ) VALUES($1,$2,$3,$4,$5,$6)`,
              [
                `user_audit_${randomUUID().replaceAll("-", "")}`,
                input.actorUserId,
                input.targetUserId,
                current.status,
                input.status,
                input.reason,
              ],
            );
            const updated = await this.readPlatformUser(client, input.targetUserId);
            if (updated === undefined) throw new Error("用户状态更新后投影缺失");
            return { outcome: "applied", value: updated };
          }),
        { isolationLevel: "SERIALIZABLE" },
      );
    } catch (error) {
      throw mapPersistenceError(error, "更新后台用户状态");
    }
  }

  async readAgentMetrics(input: AgentMetricsQuery): Promise<readonly AgentMetricsBucket[]> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const lock = await client.query<{ readonly acquired: boolean }>(
          "SELECT pg_try_advisory_xact_lock(6711329, 2403) AS acquired",
        );
        if (!lock.rows[0]?.acquired) {
          throw new PersistenceError("UNAVAILABLE", "指标查询繁忙，请稍后重试");
        }
        await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
        await client.query(
          `SELECT set_config('app.agent_metrics_from',$1,true),
                  set_config('app.agent_metrics_to',$2,true),
                  set_config('app.agent_metrics_agent_id',$3,true),
                  set_config('app.agent_metrics_revision_id',$4,true),
                  set_config('app.agent_metrics_tenant_id',$5,true),
                  set_config('app.agent_metrics_origin',$6,true)`,
          [
            input.from,
            input.to,
            input.agentDefinitionId ?? "",
            input.agentRevisionId ?? "",
            input.tenantId ?? "",
            input.origin ?? "",
          ],
        );
        const result = await client.query<QueryResultRow & Record<string, unknown>>(
          `WITH buckets AS MATERIALIZED (
             SELECT window_start,agent_definition_id,agent_revision_id,tenant_id,origin,currency,
                  run_count,succeeded_count,failed_count,result_unknown_count,
                  -- 视图只在内部用已结束次数做分母：从计数和比率还原；三类都为零时只剩取消。
                  CASE WHEN succeeded_count>0 THEN round(succeeded_count/success_rate)
                       WHEN failed_count>0 THEN round(failed_count/failure_rate)
                       WHEN result_unknown_count>0 THEN round(result_unknown_count/result_unknown_rate)
                       ELSE cancelled_count END AS resolved_count,
                  success_rate,failure_rate,result_unknown_rate,tool_failure_rate,
                  latency_p50_ms,latency_p90_ms,latency_p99_ms,average_model_rounds,
                  tool_calls,failed_tool_calls,input_tokens,output_tokens,cache_read_tokens,cost,
                  feedback_up_count,feedback_down_count,feedback_up_rate,feedback_down_rate
             FROM admin_agent_metrics_hourly
            ORDER BY window_start,agent_definition_id,agent_revision_id,tenant_id,currency
            LIMIT 10001
           ), spaces AS MATERIALIZED (
             SELECT ids.tenant_id, directory.kind, directory.display_name,
                    mapped.external_id AS api_user_id,
                    COALESCE(NULLIF(account.display_name,''), mapped.external_id,
                             NULLIF(directory.display_name,'个人空间')) AS owner_name
               FROM (SELECT DISTINCT tenant_id FROM buckets) ids
               LEFT JOIN admin_integration_tenant_directory directory ON directory.tenant_id=ids.tenant_id
               LEFT JOIN feature_team_creator_accounts account ON directory.kind='personal'
                    AND account.email=directory.display_name
               LEFT JOIN api_end_users mapped ON directory.kind='personal' AND mapped.personal_tenant_id=ids.tenant_id
           )
           SELECT b.*, COALESCE(r.content->>'displayName', current_revision.content->>'displayName',
                    CASE WHEN b.agent_definition_id IS NULL THEN '未记录 Agent'
                         WHEN actor.role='admin' THEN '已删除的 Agent' ELSE 'Agent 名称不可见' END) AS agent_name,
                  r.revision AS revision_number, r.version_notes,
                  CASE WHEN r.revision IS NOT NULL THEN concat('第 ',r.revision,' 版',CASE WHEN nullif(r.version_notes,'') IS NOT NULL THEN ' · '||r.version_notes ELSE '' END)
                       WHEN b.agent_revision_id IS NULL THEN '未记录版本'
                       WHEN actor.role='admin' THEN '已删除的版本' ELSE '版本不可见' END AS revision_label,
                  -- 空间名里的中文后缀只给非界面调用方；界面按类型和归属人自己拼。
                  CASE WHEN space.kind='team' THEN 'team'
                       WHEN space.api_user_id IS NOT NULL THEN 'api_user'
                       WHEN space.kind IS NULL AND actor.role='admin' THEN 'removed'
                       ELSE 'personal' END AS tenant_kind,
                  CASE WHEN space.kind IS DISTINCT FROM 'team' THEN space.owner_name END AS tenant_owner,
                  CASE WHEN space.kind='team' THEN space.display_name
                       WHEN space.owner_name IS NOT NULL THEN space.owner_name || '的个人空间'
                       WHEN space.kind IS NULL AND actor.role='admin' THEN '已删除的空间'
                       ELSE '个人空间' END AS tenant_name
             FROM buckets b
             JOIN platform_control_operators actor ON actor.user_id=$1 AND actor.status='active'
             LEFT JOIN agent_definitions d ON d.id=b.agent_definition_id
             LEFT JOIN agent_revisions r ON r.definition_id=d.id AND r.id=b.agent_revision_id
             LEFT JOIN agent_revisions current_revision ON current_revision.id=d.current_revision_id
             JOIN spaces space ON space.tenant_id=b.tenant_id
            ORDER BY b.window_start,b.agent_definition_id,b.agent_revision_id,b.tenant_id,b.currency`,
          [input.actorUserId],
        );
        if (result.rows.length > 10_000)
          throw new Error("指标筛选结果过多，请缩短时间范围或增加筛选条件");
        const num = (value: unknown): number => {
          const parsed = Number(value);
          if (!Number.isFinite(parsed)) throw new Error("指标聚合数据损坏");
          return parsed;
        };
        const nullableNum = (value: unknown): number | null => (value === null ? null : num(value));
        return Object.freeze(
          result.rows.map((row) =>
            Object.freeze({
              windowStart: pgTimestamp(row.window_start as Date | string),
              agentName: String(row.agent_name),
              revisionNumber: nullableNum(row.revision_number),
              revisionLabel: String(row.revision_label),
              versionNotes: row.version_notes as string | null,
              tenantName: String(row.tenant_name),
              tenantKind: row.tenant_kind as AgentMetricsBucket["tenantKind"],
              ...(typeof row.tenant_owner === "string" ? { tenantOwner: row.tenant_owner } : {}),
              originLabel:
                (
                  {
                    normal: "工作台",
                    api: "API",
                    playground: "Playground",
                    evaluation: "评测",
                  } as Record<string, string>
                )[String(row.origin)] ?? "未知来源",
              agentDefinitionId: row.agent_definition_id as string | null,
              agentRevisionId: row.agent_revision_id as string | null,
              tenantId: String(row.tenant_id),
              origin: String(row.origin),
              currency: row.currency as string | null,
              runCount: num(row.run_count),
              succeededCount: num(row.succeeded_count),
              failedCount: num(row.failed_count),
              resultUnknownCount: num(row.result_unknown_count),
              resolvedCount: num(row.resolved_count),
              successRate: nullableNum(row.success_rate),
              failureRate: nullableNum(row.failure_rate),
              resultUnknownRate: nullableNum(row.result_unknown_rate),
              feedbackUpCount: num(row.feedback_up_count),
              feedbackDownCount: num(row.feedback_down_count),
              feedbackUpRate: nullableNum(row.feedback_up_rate),
              feedbackDownRate: nullableNum(row.feedback_down_rate),
              toolFailureRate: nullableNum(row.tool_failure_rate),
              latencyP50Ms: nullableNum(row.latency_p50_ms),
              latencyP90Ms: nullableNum(row.latency_p90_ms),
              latencyP99Ms: nullableNum(row.latency_p99_ms),
              averageModelRounds: nullableNum(row.average_model_rounds),
              toolCalls: num(row.tool_calls),
              failedToolCalls: num(row.failed_tool_calls),
              inputTokens: num(row.input_tokens),
              outputTokens: num(row.output_tokens),
              cacheReadTokens: num(row.cache_read_tokens),
              cost: nullableNum(row.cost),
            }),
          ),
        );
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取 Agent 指标");
    }
  }

  async read(userId: string): Promise<RuntimeStatistics> {
    // 失败原因与失败总数读同一快照，避免期间新增的失败让原因次数超过总数。
    const collect = async (client: PoolClient): Promise<RuntimeStatistics> => {
      const result = await client.query<StatisticsRow>("SELECT * FROM admin_runtime_statistics");
      const row = result.rows[0];
      if (row === undefined) throw new Error("运行统计投影缺失");
      const count = (value: string) => safeInteger(value, "运行统计");
      const modelUsage24h = await this.queryModelUsage(client, undefined);
      const topModelFailure24h = await this.queryTopModelFailure(client);
      return Object.freeze({
        generatedAt: pgTimestamp(row.generated_at),
        users: Object.freeze({
          total: count(row.users_total),
          registered24h: count(row.users_registered_24h),
          active7d: count(row.users_active_7d),
          disabled: count(row.users_disabled),
        }),
        conversations: Object.freeze({
          total: count(row.conversations_total),
          created24h: count(row.conversations_created_24h),
          active24h: count(row.conversations_active_24h),
          archived: count(row.conversations_archived),
        }),
        runs: Object.freeze({
          total: count(row.runs_total),
          queued: count(row.runs_queued),
          running: count(row.runs_running),
          succeeded24h: count(row.runs_succeeded_24h),
          failed24h: count(row.runs_failed_24h),
          cancelled24h: count(row.runs_cancelled_24h),
          ...(topModelFailure24h === undefined ? {} : { topModelFailure24h }),
        }),
        dispatch: Object.freeze({
          pending: count(row.dispatch_pending),
          claimed: count(row.dispatch_claimed),
        }),
        sandboxes: Object.freeze({
          active: count(row.sandboxes_active),
          paused: count(row.sandboxes_paused),
          cleanupPending: count(row.sandbox_cleanup_pending),
        }),
        memory: Object.freeze({
          pending: count(row.memory_pending),
          failed: count(row.memory_failed),
        }),
        automations: Object.freeze({
          active: count(row.automations_active),
          failedOccurrences24h: count(row.automation_failed_occurrences_24h),
        }),
        skills: Object.freeze({
          published: count(row.skills_published),
          installed: count(row.skills_installed),
        }),
        modelUsage24h,
      });
    };
    return await this.readAs(userId, collect, "REPEATABLE READ");
  }

  async readModelUsage(userId: string, modelId?: string): Promise<ModelUsage24h> {
    return await this.readAs(userId, (client) => this.queryModelUsage(client, modelId));
  }

  private async queryModelUsage(
    client: PoolClient,
    modelId: string | undefined,
  ): Promise<ModelUsage24h> {
    const result = await client.query<{
      readonly model_id: string;
      readonly metric_name: string;
      readonly total: string | number;
    }>(
      `SELECT model_id,metric_name,sum(value) AS total
         FROM admin_model_usage_observations
        WHERE origin<>'playground' AND observed_at>=clock_timestamp()-interval '24 hours'
        GROUP BY model_id,metric_name`,
    );
    const byModel = new Map<string, ModelUsageRow>();
    for (const row of result.rows) {
      const total = Number(row.total);
      if (!Number.isFinite(total) || total < 0) throw new Error("模型用量无效");
      const current = byModel.get(row.model_id) ?? {
        modelId: row.model_id,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        generationDurationMs: 0,
      };
      const field = {
        model_input_tokens: "inputTokens",
        model_output_tokens: "outputTokens",
        model_cache_read_tokens: "cacheReadTokens",
        model_cache_write_tokens: "cacheWriteTokens",
        model_generation_duration_ms: "generationDurationMs",
      }[row.metric_name] as keyof Omit<ModelUsageRow, "modelId"> | undefined;
      if (field === undefined) continue;
      byModel.set(row.model_id, { ...current, [field]: current[field] + total });
    }
    return modelUsageFromRows(
      [...byModel.values()].sort((left, right) => left.modelId.localeCompare(right.modelId)),
      modelId,
    );
  }

  /**
   * 运行范围须与 admin_runtime_statistics 的 failed24h 一致。时间下界取本语句时刻，
   * 晚于统计语句，因此结果只会是 failed24h 的子集。
   */
  private async queryTopModelFailure(
    client: PoolClient,
  ): Promise<RuntimeStatistics["runs"]["topModelFailure24h"]> {
    const result = await client.query<{
      readonly category: ModelCallFailureCategory;
      readonly total: string;
    }>(
      `SELECT failure.category,count(*) AS total
         FROM admin_run_directory run
         JOIN admin_run_model_call_failures failure
           ON failure.tenant_id=run.tenant_id AND failure.run_id=run.run_id
          AND failure.attempt_id=run.latest_attempt_id
        WHERE run.status='failed' AND run.origin<>'playground'
          AND run.updated_at>=statement_timestamp()-interval '24 hours'
        GROUP BY failure.category
        ORDER BY total DESC,failure.category
        LIMIT 1`,
    );
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : Object.freeze({ category: row.category, count: safeInteger(row.total, "运行统计") });
  }

  private async readAs<T>(
    userId: string,
    operation: (client: PoolClient) => Promise<T>,
    isolationLevel?: "REPEATABLE READ",
  ): Promise<T> {
    try {
      return await withControlTransaction(this.db, userId, operation, {
        readOnly: true,
        ...(isolationLevel === undefined ? {} : { isolationLevel }),
      });
    } catch (error) {
      throw mapPersistenceError(error, "读取后台控制面");
    }
  }

  private async readPlatformUser(
    client: PoolClient,
    targetUserId: string,
  ): Promise<PlatformUserSummary | undefined> {
    const result = await client.query<PlatformUserRow>(
      `SELECT user_id,email,display_name,source,status,created_at,last_active_at,
              active_sessions::text,conversation_count::text,run_count::text
         FROM admin_user_directory WHERE user_id=$1`,
      [targetUserId],
    );
    const row = result.rows[0];
    return row === undefined ? undefined : mapPlatformUser(row);
  }

  private async listRevisions<T extends Configuration>(
    userId: string,
    kind: ControlObjectKind,
  ): Promise<readonly ControlRevision<T>[]> {
    return await this.readAs(userId, async (client) => {
      const result = await client.query<RevisionRow>(
        `${revisionProjectionSql}
          WHERE revision.object_kind=$1
          ORDER BY revision.object_key,revision.revision DESC`,
        [kind],
      );
      return result.rows.map((row) => mapRevision<T>(row));
    });
  }

  private async createDraft<T extends Configuration>(
    context: ControlMutationContext,
    kind: ControlObjectKind,
    configuration: T,
    reason: string,
    forcedKey?: string,
  ): Promise<ControlMutationResult<ControlRevision<T>>> {
    const key = forcedKey ?? (configuration as ModelProviderConfiguration).providerKey;
    try {
      return await withControlTransaction(
        this.db,
        context.actorUserId,
        async (client) =>
          await idempotentMutation(client, context, async () => {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${kind}:${key}`]);
            const configurationDigest = digestCanonical(configuration);
            const duplicate = await client.query(
              `SELECT 1 FROM admin_control_config_revisions
              WHERE object_kind=$1 AND object_key=$2 AND configuration_digest=$3 ORDER BY revision DESC LIMIT 1`,
              [kind, key, configurationDigest],
            );
            if ((duplicate.rowCount ?? 0) > 0) return { outcome: "conflict" };
            const next = await client.query<{ readonly revision: string }>(
              `SELECT (COALESCE(max(revision),0)+1)::text AS revision
               FROM admin_control_config_revisions WHERE object_kind=$1 AND object_key=$2`,
              [kind, key],
            );
            const revision = safeInteger(next.rows[0]?.revision ?? "", "下一个 Revision", 1);
            await client.query(
              `INSERT INTO admin_control_config_revisions(
               object_kind,object_key,revision,configuration,configuration_digest,created_by
             ) VALUES($1,$2,$3,$4::jsonb,$5,$6)`,
              [
                kind,
                key,
                revision,
                JSON.stringify(configuration),
                configurationDigest,
                context.actorUserId,
              ],
            );
            await recordAudit(client, {
              actorUserId: context.actorUserId,
              kind,
              key,
              revision,
              action: "create_draft",
              reason,
              outcome: "succeeded",
            });
            const projected = await projectedRevision(client, kind, key, revision);
            if (projected === undefined) throw new Error("草稿配置投影缺失");
            return { outcome: "applied", value: mapRevision<T>(projected) };
          }),
      );
    } catch (error) {
      throw mapPersistenceError(error, "创建后台控制面草稿");
    }
  }
}

async function activeConfiguration(
  client: PoolClient,
  kind: "model_provider" | "runtime_settings",
): Promise<Configuration | undefined> {
  const result = await client.query<{ readonly configuration: unknown }>(
    `SELECT revision.configuration
       FROM admin_control_active_configs active
       JOIN admin_control_config_revisions revision
         ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
        AND revision.revision=active.revision
      WHERE active.object_kind=$1`,
    [kind],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : mapConfiguration(kind, row.configuration);
}

async function publishPairIncompatibility(
  client: PoolClient,
  kind: ControlObjectKind,
  target: RevisionRow,
): Promise<string | undefined> {
  if (kind === "model_provider") {
    const configuration = target.configuration as Record<string, unknown>;
    return configuration.credential === undefined && configuration.secretRef !== "deployment:model"
      ? "请在后台填写模型密钥后保存"
      : undefined;
  }
  if (kind !== "runtime_settings") return undefined;
  const model = (await activeConfiguration(client, "model_provider")) as
    | ModelProviderConfiguration
    | undefined;
  const settings = mapConfiguration(kind, target.configuration) as RuntimeSettingsConfiguration;
  const title = settings.titleGeneration;
  if (title?.enabled) {
    const selected = await client.query<{ readonly configuration: unknown }>(
      "SELECT configuration FROM admin_control_config_revisions WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2",
      [title.providerKey, title.providerRevision],
    );
    const selectedRow = selected.rows[0];
    if (selectedRow === undefined) return "请选择已保存且启用的标题模型";
    const provider = mapConfiguration(
      "model_provider",
      selectedRow.configuration,
    ) as ModelProviderConfiguration;
    if (
      !provider.credentialConfigured ||
      !provider.models.some(
        (candidate) =>
          candidate.id === title.modelId && candidate.enabled && candidate.maxTokens >= 32,
      )
    )
      return "请选择已保存且启用的标题模型";
  }

  if (model !== undefined) {
    const defaultModel = defaultModelConfiguration(model);
    if (settings.compactionMaxOutputTokens > defaultModel.maxTokens) {
      return compactionMaxOutputTokensConflictMessage(
        settings.compactionMaxOutputTokens,
        defaultModel.id,
        defaultModel.maxTokens,
      );
    }
  }
  return undefined;
}

interface ActiveConfigurationRow extends QueryResultRow {
  readonly generation: string;
  readonly model_key: string | null;
  readonly model_revision: string | null;
  readonly model_configuration: unknown;
  readonly model_created_by: string | null;
  readonly model_created_at: Date | string | null;
  readonly memory_key: string | null;
  readonly memory_revision: string | null;
  readonly memory_configuration: unknown | null;
  readonly memory_created_by: string | null;
  readonly memory_created_at: Date | string | null;
  readonly settings_key: string | null;
  readonly settings_revision: string | null;
  readonly settings_configuration: unknown | null;
  readonly settings_created_by: string | null;
  readonly settings_created_at: Date | string | null;
}

const activeConfigurationSql = `
  SELECT generation.generation::text,
         model.object_key AS model_key,model.revision::text AS model_revision,
         model_revision.configuration AS model_configuration,
         model_revision.created_by AS model_created_by,model_revision.created_at AS model_created_at,
         memory.object_key AS memory_key,memory.revision::text AS memory_revision,
         memory_revision.configuration AS memory_configuration,
         memory_revision.created_by AS memory_created_by,memory_revision.created_at AS memory_created_at,
         settings.object_key AS settings_key,settings.revision::text AS settings_revision,
         settings_revision.configuration AS settings_configuration,
         settings_revision.created_by AS settings_created_by,
         settings_revision.created_at AS settings_created_at
    FROM admin_control_generation generation
    LEFT JOIN admin_control_active_configs model ON model.object_kind='model_provider'
    LEFT JOIN admin_control_config_revisions model_revision
      ON model_revision.object_kind=model.object_kind AND model_revision.object_key=model.object_key
     AND model_revision.revision=model.revision
    LEFT JOIN admin_control_active_configs memory ON memory.object_kind='memory_provider'
    LEFT JOIN admin_control_config_revisions memory_revision
      ON memory_revision.object_kind=memory.object_kind AND memory_revision.object_key=memory.object_key
     AND memory_revision.revision=memory.revision
    LEFT JOIN admin_control_active_configs settings
      ON settings.object_kind='runtime_settings' AND settings.object_key='global'
    LEFT JOIN admin_control_config_revisions settings_revision
      ON settings_revision.object_kind=settings.object_kind
     AND settings_revision.object_key=settings.object_key
     AND settings_revision.revision=settings.revision
   WHERE generation.singleton='global'`;

function snapshotRevision<T extends Configuration>(input: {
  readonly configuration: T;
  readonly revision: number;
  readonly createdBy: string;
  readonly createdAt: Date | string;
}): ControlRevision<T> {
  const createdAt = pgTimestamp(input.createdAt);
  return Object.freeze({
    revision: input.revision,
    versionToken: 1,
    status: "active",
    configuration: input.configuration,
    probeStatus: "healthy",
    createdBy: input.createdBy,
    createdAt,
    updatedAt: createdAt,
  });
}

function resolveRuntimeModelConfiguration(
  row: Pick<ActiveConfigurationRow, "model_key" | "model_configuration">,
  credentialCipher: ModelProviderCredentialCipher,
  legacyModelApiKey?: string,
): { readonly configuration: ModelProviderConfiguration; readonly apiKey: string } {
  const configuration = mapConfiguration(
    "model_provider",
    row.model_configuration,
  ) as ModelProviderConfiguration;
  const rawModel = row.model_configuration as Record<string, unknown>;
  const encryptedCredential = rawModel.credential;
  const apiKey = isEncryptedModelProviderCredential(encryptedCredential)
    ? credentialCipher.decrypt(row.model_key as string, encryptedCredential)
    : rawModel.secretRef === "deployment:model" && encryptedCredential === undefined
      ? legacyModelApiKey
      : undefined;
  if (apiKey === undefined) throw new Error("MODEL_CREDENTIAL_UNAVAILABLE");
  return Object.freeze({ configuration, apiKey });
}

function mapRuntimeSnapshot(
  row: ActiveConfigurationRow,
  credentialCipher: ModelProviderCredentialCipher,
  legacyModelApiKey?: string,
  pinned?: PinnedRunModelConfiguration,
): RuntimeControlConfigurationSnapshot {
  const model =
    pinned !== undefined || row.model_configuration === null
      ? undefined
      : resolveRuntimeModelConfiguration(row, credentialCipher, legacyModelApiKey);
  const memoryConfiguration =
    row.memory_configuration === null
      ? undefined
      : mapConfiguration("memory_provider", row.memory_configuration);
  const settingsConfiguration =
    row.settings_configuration === null
      ? undefined
      : mapConfiguration("runtime_settings", row.settings_configuration);
  const rawMemory = row.memory_configuration as Record<string, unknown> | null;
  const memoryCredential = rawMemory?.credential;
  const memoryApiKey = isEncryptedModelProviderCredential(memoryCredential)
    ? credentialCipher.decrypt(`memory:${row.memory_key}`, memoryCredential)
    : undefined;
  if (
    (memoryConfiguration as MemoryProviderConfiguration | undefined)?.apiSecretRef ===
      "managed:memory-api" &&
    memoryApiKey === undefined
  )
    throw new Error("MEMORY_CREDENTIAL_UNAVAILABLE");
  return Object.freeze({
    generation: safeInteger(row.generation, "运行配置 Generation", 0),
    ...(memoryApiKey === undefined ? {} : { memoryApiKey }),
    ...(pinned !== undefined
      ? {
          model: pinned.model,
          modelApiKey: pinned.apiKey,
          platformModelConfigured: row.model_key !== null,
        }
      : model === undefined
        ? {}
        : {
            modelApiKey: model.apiKey,
            model: snapshotRevision({
              configuration: model.configuration,
              revision: safeInteger(row.model_revision as string, "模型 Revision", 1),
              createdBy: row.model_created_by as string,
              createdAt: row.model_created_at as Date | string,
            }),
          }),
    ...(memoryConfiguration === undefined ||
    row.memory_revision === null ||
    row.memory_created_by === null ||
    row.memory_created_at === null
      ? {}
      : {
          memory: snapshotRevision({
            configuration: memoryConfiguration as MemoryProviderConfiguration,
            revision: safeInteger(row.memory_revision, "记忆 Revision", 1),
            createdBy: row.memory_created_by,
            createdAt: row.memory_created_at,
          }),
        }),
    ...(settingsConfiguration === undefined ||
    row.settings_revision === null ||
    row.settings_created_by === null ||
    row.settings_created_at === null
      ? {}
      : {
          runtimeSettings: snapshotRevision({
            configuration: settingsConfiguration as RuntimeSettingsConfiguration,
            revision: safeInteger(row.settings_revision, "运行设置 Revision", 1),
            createdBy: row.settings_created_by,
            createdAt: row.settings_created_at,
          }),
        }),
  });
}

type RunConfigurationScope = { readonly tenantId: string; readonly runId: string };

/** Runtime 为自己的 Tenant/Run 固定平台配置，仅能精确读取该 Run 引用的额外模型版本。 */
export class PgRuntimeControlConfigurationRepository
  implements RuntimeControlConfigurationPort, PinnedRunModelConfigurationPort
{
  constructor(
    private readonly pool: Pool,
    private readonly credentialCipher: ModelProviderCredentialCipher,
    private readonly legacyModelApiKey?: string,
  ) {}

  /** 只读当前已发布模型，不创建 Run 快照；仅无 active 时返回 undefined，坏凭据不回退。 */
  async resolveActiveModelConfiguration(): Promise<
    { readonly configuration: ModelProviderConfiguration; readonly apiKey: string } | undefined
  > {
    try {
      const result = await this.pool.query<
        Pick<ActiveConfigurationRow, "model_key" | "model_configuration">
      >(
        `SELECT active.object_key AS model_key,revision.configuration AS model_configuration
           FROM admin_control_active_configs active
           LEFT JOIN admin_control_config_revisions revision
             ON revision.object_kind=active.object_kind
            AND revision.object_key=active.object_key
            AND revision.revision=active.revision
          WHERE active.object_kind='model_provider'`,
      );
      const row = result.rows[0];
      return row === undefined
        ? undefined
        : resolveRuntimeModelConfiguration(row, this.credentialCipher, this.legacyModelApiKey);
    } catch (error) {
      throw mapPersistenceError(error, "读取已发布模型配置");
    }
  }

  private async readActiveRuntimeSettings(
    queryable: Pick<PoolClient, "query">,
  ): Promise<RuntimeSettingsConfiguration | undefined> {
    const result = await queryable.query<{ readonly configuration: unknown }>(
      `SELECT revision.configuration
         FROM admin_control_active_configs active
         JOIN admin_control_config_revisions revision
           ON revision.object_kind=active.object_kind
          AND revision.object_key=active.object_key
          AND revision.revision=active.revision
        WHERE active.object_kind='runtime_settings' AND active.object_key='global'`,
    );
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : (mapConfiguration("runtime_settings", row.configuration) as RuntimeSettingsConfiguration);
  }

  async resolveActiveRuntimeSettings(): Promise<RuntimeSettingsConfiguration | undefined> {
    try {
      return await this.readActiveRuntimeSettings(this.pool);
    } catch (error) {
      throw mapPersistenceError(error, "读取已发布运行设置");
    }
  }

  /** undefined 表示没有后台接管，null 表示显式关闭；错误绝不能回退到部署密钥。 */
  async resolveTitleModelConfiguration(): Promise<
    | {
        readonly protocol: ModelProviderConfiguration["protocol"];
        readonly baseUrl: string;
        readonly apiKey: string;
        readonly modelId: string;
        readonly maximumOutputTokens: number;
      }
    | null
    | undefined
  > {
    try {
      // 模型修订的 RLS 也依赖当前运行设置；两次读取必须共享快照。
      return await withTransaction(
        this.pool,
        async (client) => {
          const settings = await this.readActiveRuntimeSettings(client);
          const title = settings?.titleGeneration;
          if (title === undefined) return undefined;
          if (!title.enabled) return null;
          const result = await client.query<{ readonly configuration: unknown }>(
            `SELECT configuration FROM admin_control_config_revisions
            WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2`,
            [title.providerKey, title.providerRevision],
          );
          const row = result.rows[0];
          if (!row) throw new Error("TITLE_MODEL_CONFIGURATION_UNAVAILABLE");
          const resolved = resolveRuntimeModelConfiguration(
            { model_key: title.providerKey, model_configuration: row.configuration },
            this.credentialCipher,
          );
          const model = resolved.configuration.models.find(
            (model) => model.id === title.modelId && model.enabled && model.maxTokens >= 32,
          );
          if (!model) throw new Error("TITLE_MODEL_CONFIGURATION_UNAVAILABLE");
          return Object.freeze({
            protocol: resolveModelProtocol(resolved.configuration, model),
            baseUrl: resolved.configuration.baseUrl,
            apiKey: resolved.apiKey,
            modelId: title.modelId,
            maximumOutputTokens: Math.min(128, model.maxTokens),
          });
        },
        { readOnly: true, isolationLevel: "REPEATABLE READ" },
      );
    } catch (error) {
      throw mapPersistenceError(error, "读取标题模型配置");
    }
  }

  async resolvePinnedModelConfiguration(
    scope: RunConfigurationScope,
    reference: PinnedRunModelReference,
  ): Promise<PinnedRunModelConfiguration> {
    try {
      return await withTenantTransaction(
        this.pool,
        scope,
        (client) => this.readPinnedModel(client, scope, reference),
        { readOnly: true },
      );
    } catch (error) {
      if (error instanceof PinnedRunModelUnavailableError) throw error;
      throw mapPersistenceError(error, "读取 Agent 固定模型配置");
    }
  }

  private async readPinnedModel(
    client: PoolClient,
    scope: RunConfigurationScope,
    reference: PinnedRunModelReference,
  ): Promise<PinnedRunModelConfiguration> {
    await client.query("SELECT set_config('app.pinned_model_run_id',$1,true)", [scope.runId]);
    const result = await client.query<{
      model_key: string;
      model_configuration: unknown;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT c.object_key AS model_key,c.configuration AS model_configuration,c.created_by,c.created_at
       FROM run_agent_snapshots s
       JOIN admin_control_config_revisions c ON c.object_kind='model_provider'
         AND c.object_key=$3 AND c.revision=$4
       WHERE s.tenant_id=$1 AND s.run_id=$2 AND s.content #> '{model}'=jsonb_build_object(
         'mode','pinned','providerKey',$3::text,'providerRevision',$4::bigint,'modelId',$5::text)`,
      [
        scope.tenantId,
        scope.runId,
        reference.providerKey,
        reference.providerRevision,
        reference.modelId,
      ],
    );
    const row = result.rows[0];
    if (row === undefined) throw new PinnedRunModelUnavailableError();
    let resolved: ReturnType<typeof resolveRuntimeModelConfiguration>;
    try {
      resolved = resolveRuntimeModelConfiguration(row, this.credentialCipher);
    } catch {
      throw new PinnedRunModelUnavailableError();
    }
    const { configuration, apiKey } = resolved;
    if (
      !apiKey ||
      configuration.providerKey !== reference.providerKey ||
      !configuration.models.some((model) => model.id === reference.modelId && model.enabled)
    )
      throw new PinnedRunModelUnavailableError();
    return Object.freeze({
      model: snapshotRevision({
        configuration: Object.freeze({ ...configuration, defaultModelId: reference.modelId }),
        revision: reference.providerRevision,
        createdBy: row.created_by,
        createdAt: row.created_at,
      }),
      apiKey,
    });
  }

  async resolveForRun(input: RunConfigurationScope) {
    try {
      return await withTenantTransaction(this.pool, input, async (client) => {
        // 记忆可能先于 Session 创建平台快照，两条路径均从持久化 Agent 快照读取引用。
        const reference = await client.query<{ model: PinnedRunModelReference }>(
          `SELECT content->'model' AS model FROM run_agent_snapshots
           WHERE tenant_id=$1 AND run_id=$2 AND content #>> '{model,mode}'='pinned'`,
          [input.tenantId, input.runId],
        );
        const model = reference.rows[0]?.model;
        const pinned =
          model === undefined ? undefined : await this.readPinnedModel(client, input, model);
        const existing = await this.readSnapshot(client, input, pinned);
        if (existing !== undefined) return existing;
        const active = await client.query<ActiveConfigurationRow>(activeConfigurationSql);
        const row = active.rows[0];
        if (row === undefined) return undefined;
        await client.query(
          `INSERT INTO run_runtime_config_snapshots(
             tenant_id,run_id,generation,model_object_key,model_revision,
             memory_object_kind,memory_object_key,memory_revision,
             runtime_settings_object_kind,runtime_settings_object_key,runtime_settings_revision
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT(tenant_id,run_id) DO NOTHING`,
          [
            input.tenantId,
            input.runId,
            row.generation,
            row.model_key,
            row.model_revision,
            row.memory_key === null ? null : "memory_provider",
            row.memory_key,
            row.memory_revision,
            row.settings_key === null ? null : "runtime_settings",
            row.settings_key,
            row.settings_revision,
          ],
        );
        return (
          (await this.readSnapshot(client, input, pinned)) ??
          mapRuntimeSnapshot(row, this.credentialCipher, this.legacyModelApiKey, pinned)
        );
      });
    } catch (error) {
      if (error instanceof PinnedRunModelUnavailableError) throw error;
      throw mapPersistenceError(error, "解析 Run 固定运行配置");
    }
  }

  private async readSnapshot(
    client: PoolClient,
    input: RunConfigurationScope,
    pinned?: PinnedRunModelConfiguration,
  ): Promise<RuntimeControlConfigurationSnapshot | undefined> {
    const result = await client.query<ActiveConfigurationRow>(
      `SELECT snapshot.generation::text,
              snapshot.model_object_key AS model_key,snapshot.model_revision::text AS model_revision,
              model.configuration AS model_configuration,model.created_by AS model_created_by,
              model.created_at AS model_created_at,
              snapshot.memory_object_key AS memory_key,snapshot.memory_revision::text AS memory_revision,
              memory.configuration AS memory_configuration,memory.created_by AS memory_created_by,
              memory.created_at AS memory_created_at,
              snapshot.runtime_settings_object_key AS settings_key,
              snapshot.runtime_settings_revision::text AS settings_revision,
              settings.configuration AS settings_configuration,settings.created_by AS settings_created_by,
              settings.created_at AS settings_created_at
         FROM run_runtime_config_snapshots snapshot
         LEFT JOIN admin_control_config_revisions model
           ON model.object_kind='model_provider' AND model.object_key=snapshot.model_object_key
          AND model.revision=snapshot.model_revision
         LEFT JOIN admin_control_config_revisions memory
           ON memory.object_kind='memory_provider' AND memory.object_key=snapshot.memory_object_key
          AND memory.revision=snapshot.memory_revision
         LEFT JOIN admin_control_config_revisions settings
           ON settings.object_kind='runtime_settings'
          AND settings.object_key=snapshot.runtime_settings_object_key
          AND settings.revision=snapshot.runtime_settings_revision
        WHERE snapshot.tenant_id=$1 AND snapshot.run_id=$2`,
      [input.tenantId, input.runId],
    );
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : mapRuntimeSnapshot(row, this.credentialCipher, this.legacyModelApiKey, pinned);
  }
}
