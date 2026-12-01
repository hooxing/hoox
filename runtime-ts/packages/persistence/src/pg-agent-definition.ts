import { createHash } from "node:crypto";
import {
  agentBuiltinToolLimit,
  agentDefinitionAccess,
  agentRevisionChangedSections,
  type ControlOperatorRole,
  EvaluationRedesignError,
} from "@hoox/admin-control";
import {
  type AgentAvailability,
  type AgentRevisionContent,
  DomainError,
  tenantId,
  decodeStoredAgentRevisionContent,
  validateAgentRevisionContent,
  validateAgentVersionNotes,
} from "@hoox/domain";
import type { EvaluationGateRule } from "@hoox/protocol";
import type { QueryResultRow } from "pg";
import type {
  AgentDefinitionAdminRepositoryPort,
  AgentDefinitionCommandInput,
  AgentEvaluationGateConfiguration,
  AgentEvaluationGatePrecheck,
  AgentPublishResult,
  PublishAgentRevisionInput,
  AgentDefinitionRepositoryPort,
  SetAgentAvailabilityInput,
  StoredAgentDefinition,
  StoredAgentRevision,
  StoredAgentRevisionSummary,
} from "./agent-definition-port.js";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { EXTERNAL_TOOL_REVOCATION_LOCK } from "./external-tool-version-write.js";
import { mapSavedModelProviderConfiguration } from "./pg-admin-control.js";
import {
  evaluationGateBlocks,
  lockEvaluationGateSuites,
  readEvaluationGateDecisions,
  readEvaluationGates,
  unmetEvaluationGateWarnings,
} from "./pg-evaluation-gates.js";
import { resolveActiveEvaluationContentAccess } from "./pg-evaluation-import.js";
import type { Pool, PoolClient } from "./postgres.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

interface DefinitionRow extends QueryResultRow {
  id: string;
  status: StoredAgentDefinition["status"];
  generation: string;
  availability_mode: "all_tenants" | "selected_tenants";
  current_revision_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}
interface RevisionRow extends QueryResultRow {
  id: string;
  definition_id: string;
  revision: string;
  status: StoredAgentRevision["status"];
  content: AgentRevisionContent;
  version_notes: string | null;
  content_digest: string;
  created_by: string;
  created_by_display_name?: string;
  created_at: Date | string;
}
function timestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
    .join(",")}}`;
}
function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
function mapDefinition(
  row: DefinitionRow,
  tenantIds: readonly string[] = [],
): StoredAgentDefinition {
  const availability: AgentAvailability =
    row.availability_mode === "all_tenants"
      ? { mode: "all_tenants" }
      : { mode: "selected_tenants", tenantIds: Object.freeze(tenantIds.map(tenantId)) };
  return Object.freeze({
    id: row.id,
    status: row.status,
    generation: Number(row.generation),
    availability,
    ...(row.current_revision_id === null ? {} : { currentRevisionId: row.current_revision_id }),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  });
}
function decodeRevisionContent(row: RevisionRow): AgentRevisionContent {
  if (digest(row.content) !== row.content_digest) throw new TypeError("AgentRevision 摘要不匹配");
  const { longTermMemoryEnabled, ...contentWithMemory } = row.content as AgentRevisionContent & {
    readonly longTermMemoryEnabled?: boolean;
  };
  // 初始种子只在读取时投影为当前协议，历史正文与摘要保持不变。
  return decodeStoredAgentRevisionContent(
    row.id === "agent_default_revision_1" && typeof longTermMemoryEnabled === "boolean"
      ? {
          ...contentWithMemory,
          memory: { mode: "configured", longTermEnabled: longTermMemoryEnabled },
        }
      : row.content,
  );
}
function mapRevision(row: RevisionRow, revoked: boolean): StoredAgentRevision {
  const content = decodeRevisionContent(row);
  return Object.freeze({
    id: row.id,
    definitionId: row.definition_id,
    revision: Number(row.revision),
    status: revoked ? "revoked" : row.status,
    content,
    ...(row.version_notes == null ? {} : { versionNotes: row.version_notes }),
    digest: row.content_digest,
    createdAt: timestamp(row.created_at),
    createdBy: row.created_by,
    createdByDisplayName: row.created_by_display_name ?? "",
  });
}
export class AgentDefinitionAccessError extends PersistenceError {
  constructor() {
    super("CONSTRAINT_VIOLATION", "Agent 管理权限不足");
  }
}

export class AgentDefinitionValidationError extends PersistenceError {
  constructor(message: string) {
    super("CONSTRAINT_VIOLATION", message);
  }
}

function versionNotes(value: string | undefined): string | null {
  try {
    validateAgentVersionNotes(value);
    return value ?? null;
  } catch (error) {
    if (error instanceof DomainError) throw new AgentDefinitionValidationError(error.message);
    throw error;
  }
}

async function resolveAgentAccess(client: PoolClient, actorUserId: string) {
  await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
  const result = await client.query<{ role: ControlOperatorRole }>(
    "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active'",
    [actorUserId],
  );
  const access = agentDefinitionAccess(result.rows[0]?.role);
  if (!access) throw new AgentDefinitionAccessError();
  return access;
}

async function admin<T>(
  pool: Pool,
  actorUserId: string,
  action: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    if (!(await resolveAgentAccess(client, actorUserId)).canManage) {
      throw new AgentDefinitionAccessError();
    }
    return action(client);
  });
}

async function adminRead<T>(
  pool: Pool,
  actorUserId: string,
  action: (client: PoolClient, canManage: boolean) => Promise<T>,
): Promise<T> {
  try {
    return await withTransaction(
      pool,
      async (client) => {
        const { canManage } = await resolveAgentAccess(client, actorUserId);
        return action(client, canManage);
      },
      { readOnly: true, isolationLevel: "REPEATABLE READ" },
    );
  } catch (error) {
    if (error instanceof EvaluationRedesignError) throw error;
    throw mapPersistenceError(error, "读取 Agent 管理数据");
  }
}

async function builtinToolLimit(client: PoolClient) {
  const result = await client.query<{ configuration: { enabledTools?: unknown } }>(`
    SELECT c.configuration
    FROM admin_control_active_configs a
    JOIN admin_control_config_revisions c USING (object_kind,object_key,revision)
    WHERE a.object_kind='runtime_settings' AND a.object_key='global'
  `);
  return agentBuiltinToolLimit(result.rows[0]?.configuration.enabledTools);
}

type PinnedModel = Extract<AgentRevisionContent["model"], { mode: "pinned" }>;

function selectableModels(
  objectKey: string,
  revision: string,
  configuration: unknown,
): PinnedModel[] {
  const provider = mapSavedModelProviderConfiguration(configuration);
  const providerRevision = Number(revision);
  if (
    !provider.credentialConfigured ||
    provider.providerKey !== objectKey ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u.test(objectKey) ||
    !Number.isSafeInteger(providerRevision) ||
    providerRevision < 1
  )
    return [];
  return provider.models.flatMap((model) =>
    model.enabled && Buffer.byteLength(model.id, "utf8") <= 200
      ? [{ mode: "pinned", providerKey: objectKey, providerRevision, modelId: model.id }]
      : [],
  );
}

async function listPinnedModelOptions(client: PoolClient): Promise<PinnedModel[]> {
  const result = await client.query<{
    object_key: string;
    revision: string;
    configuration: unknown;
  }>(
    `SELECT object_key,revision::text,configuration FROM admin_control_config_revisions
      WHERE object_kind='model_provider' ORDER BY object_key,admin_control_config_revisions.revision DESC`,
  );
  return result.rows.flatMap((row) =>
    selectableModels(row.object_key, row.revision, row.configuration),
  );
}

// 保存草稿允许引用尚未激活的 Provider 版本；发布必须引用 active 版本，因为运行时只能读取 active 或已固定的 Revision。
async function validateDraft(client: PoolClient, value: AgentRevisionContent) {
  let content: AgentRevisionContent;
  try {
    content = validateAgentRevisionContent(value);
  } catch (error) {
    if (error instanceof DomainError) throw new AgentDefinitionValidationError(error.message);
    throw error;
  }
  await validateRevisionReferences(client, content);
  return content;
}

async function validateRevisionReferences(
  client: PoolClient,
  content: AgentRevisionContent,
  options: { requireActiveProvider?: boolean } = {},
): Promise<void> {
  if (content.model.mode === "pinned") {
    const { providerKey, providerRevision, modelId } = content.model;
    const result = await client.query<{ configuration: unknown }>(
      `SELECT configuration FROM admin_control_config_revisions
        WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2`,
      [providerKey, providerRevision],
    );
    const row = result.rows[0];
    if (
      !row ||
      !selectableModels(providerKey, String(providerRevision), row.configuration).some(
        (model) => model.modelId === modelId,
      )
    )
      throw new AgentDefinitionValidationError("请选择已保存、已启用且绑定托管凭据的模型");
    if (options.requireActiveProvider) {
      // model_provider 的 active 行只有一行（object_kind 为主键）。FOR SHARE 锁住该行，使并发激活等待到发布提交之后，
      // 避免“检查时仍 active、提交前被替换”的 TOCTOU；锁后按最新行内容比较。
      const active = await client.query<{ object_key: string; revision: string }>(
        `SELECT object_key,revision::text FROM admin_control_active_configs
          WHERE object_kind='model_provider' FOR SHARE`,
      );
      const current = active.rows[0];
      if (current?.object_key !== providerKey || Number(current.revision) !== providerRevision)
        throw new AgentDefinitionValidationError(
          `发布引用的模型 Provider「${providerKey}」版本 ${providerRevision} 未激活，请先激活该版本或改选已激活版本；保存草稿不受此限制`,
        );
    }
  }
  if (content.skillVersions.length > 0) {
    const skills = await client.query<{
      skill_id: string;
      skill_version: string;
      invocation_name: string | null;
      skill_status: string | null;
      version_status: string | null;
    }>(
      `SELECT requested.skill_id,requested.skill_version,skill.canonical_key AS invocation_name,
              skill.status AS skill_status,version.status AS version_status
         FROM unnest($1::text[],$2::text[]) WITH ORDINALITY
              AS requested(skill_id,skill_version,ordinality)
         LEFT JOIN skills skill ON skill.id=requested.skill_id
         LEFT JOIN skill_versions version
           ON version.skill_id=requested.skill_id AND version.version=requested.skill_version
        ORDER BY requested.ordinality`,
      [
        content.skillVersions.map((reference) => reference.skillId),
        content.skillVersions.map((reference) => reference.version),
      ],
    );
    const invocationNames = skills.rows.map((skill) => skill.invocation_name);
    if (
      skills.rows.length !== content.skillVersions.length ||
      skills.rows.some(
        (skill) => skill.skill_status !== "active" || skill.version_status !== "available",
      )
    ) {
      throw new AgentDefinitionValidationError("只能引用可用状态的 Skill 精确版本");
    }
    if (new Set(invocationNames).size !== invocationNames.length) {
      throw new AgentDefinitionValidationError("Agent 中的 Skill 调用名不得重复");
    }
  }
  const selectedTools = content.tools;
  if (selectedTools.mode === "configured") {
    const reserved = new Set([
      ...agentBuiltinToolLimit(undefined),
      "collapse_process_for_final_answer",
      "run_code",
    ]);
    if (
      selectedTools.clientTools.some((t) => reserved.has(t.name) || /^(?:http|mcp)__/u.test(t.name))
    )
      throw new AgentDefinitionValidationError("客户端工具不能占用平台或外部工具名");
    if (
      selectedTools.clientTools.length &&
      selectedTools.builtinTools.length +
        selectedTools.externalTools.length +
        selectedTools.clientTools.length +
        1 >
        64
    )
      throw new AgentDefinitionValidationError("模型可见工具数量不得超过 64");
    const externalIds = selectedTools.externalTools.map((tool) => tool.versionId);
    if (externalIds.length > 0) {
      // 与外部工具撤销的排他锁互斥：校验通过后到提交前，所选版本不会被并发撤销。
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text,0))", [
        EXTERNAL_TOOL_REVOCATION_LOCK,
      ]);
      const selectable = await client.query<{
        tool_version_id: string;
        source: string;
        model_tool_name: string;
      }>(
        "SELECT tool_version_id,source,model_tool_name FROM external_tool_selectable_versions WHERE tool_version_id=ANY($1::text[])",
        [externalIds],
      );
      const byId = new Map(selectable.rows.map((row) => [row.tool_version_id, row]));
      if (
        externalIds.some(
          (id, index) => byId.get(id)?.source !== selectedTools.externalTools[index]?.kind,
        )
      )
        throw new AgentDefinitionValidationError("只能选择已发布且未撤销的匹配类型外部工具版本");
      const modelNames = externalIds.map((id) => byId.get(id)?.model_tool_name);
      if (new Set(modelNames).size !== modelNames.length)
        throw new AgentDefinitionValidationError(
          "所选外部工具的模型工具名重复，请为每个工具只选一个版本",
        );
    }
    // 平台运行设置使用同一行的排他锁激活，避免校验通过后按过期名单提交。
    await client.query(
      "SELECT generation FROM admin_control_generation WHERE singleton='global' FOR SHARE",
    );
    const allowed = await builtinToolLimit(client);
    const requested = selectedTools.builtinTools;
    if (
      new Set(requested).size !== requested.length ||
      requested.some((name) => !allowed.includes(name))
    ) {
      throw new AgentDefinitionValidationError(
        "内置工具只能选择平台运行设置中启用的工具，且不得重复",
      );
    }
  }
}

function availabilityIds(availability: AgentAvailability) {
  if (availability.mode === "all_tenants") return [];
  const ids = availability.tenantIds;
  if (ids.length < 1 || ids.length > 1000 || new Set(ids).size !== ids.length) {
    throw new AgentDefinitionValidationError("请提供 1 至 1000 个不重复的 Tenant ID");
  }
  return [...ids].sort();
}
function normalizedAvailability(availability: AgentAvailability): AgentAvailability {
  return availability.mode === "selected_tenants"
    ? { mode: availability.mode, tenantIds: availabilityIds(availability) }
    : availability;
}

async function insertScopes(
  client: PoolClient,
  id: string,
  ids: readonly string[],
  available: boolean,
) {
  if (ids.length === 0) return;
  await client.query(
    `INSERT INTO agent_definition_tenants(definition_id,tenant_id,available)
     SELECT $1,tenant_id,$3 FROM unnest($2::text[]) AS tenant_id`,
    [id, ids, available],
  );
}
async function lockIdempotency(
  client: PoolClient,
  key: string,
  request: unknown,
): Promise<unknown | undefined> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
    `agent-definition:${key}`,
  ]);
  const found = await client.query<{ request_digest: string; response: unknown }>(
    "SELECT request_digest,response FROM agent_definition_commands WHERE idempotency_key=$1",
    [key],
  );
  const prior = found.rows[0];
  if (prior === undefined) return undefined;
  if (prior.request_digest !== digest(request))
    throw new PersistenceError("CONFLICT", "Agent 幂等键已用于不同请求");
  return prior.response;
}
async function recordCommand(
  client: PoolClient,
  key: string,
  request: unknown,
  response: unknown,
): Promise<void> {
  await client.query(
    "INSERT INTO agent_definition_commands(idempotency_key,request_digest,response) VALUES($1,$2,$3)",
    [key, digest(request), JSON.stringify(response)],
  );
}
async function readDefinition(
  client: PoolClient,
  id: string,
  lock = false,
): Promise<DefinitionRow | undefined> {
  const row = await client.query<DefinitionRow>(
    `SELECT id,status,generation::text,availability_mode,current_revision_id,created_at,updated_at FROM agent_definitions WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  return row.rows[0];
}
async function scopeIds(
  client: PoolClient,
  id: string,
  includeInactive = false,
): Promise<string[]> {
  const result = await client.query<{ tenant_id: string }>(
    "SELECT tenant_id FROM agent_definition_tenants WHERE definition_id=$1 AND ($2 OR available) ORDER BY tenant_id",
    [id, includeInactive],
  );
  return result.rows.map((row) => row.tenant_id);
}
async function readRevision(client: PoolClient, id: string): Promise<RevisionRow | undefined> {
  const result = await client.query<RevisionRow>(
    "SELECT id,definition_id,revision::text,status,content,version_notes,content_digest,created_by,created_at,to_jsonb(agent_revisions)->>'created_by_display_name' AS created_by_display_name FROM agent_revisions WHERE id=$1",
    [id],
  );
  return result.rows[0];
}
async function revocationExists(client: PoolClient, id: string): Promise<boolean> {
  const result = await client.query(
    "SELECT 1 FROM agent_revision_revocations WHERE revision_id=$1",
    [id],
  );
  return result.rowCount === 1;
}
interface RevisionSummaryRow extends Omit<RevisionRow, "content"> {
  display_name: string;
  revoked: boolean;
}
async function hasRevisionCreatorDisplayNameColumn(client: PoolClient): Promise<boolean> {
  const result = await client.query<{ readonly present: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='agent_revisions' AND column_name='created_by_display_name') AS present",
  );
  return result.rows[0]?.present === true;
}

async function actorDisplayName(client: PoolClient, actorUserId: string): Promise<string> {
  const result = await client.query<{ readonly display_name: string | null }>(
    "SELECT display_name FROM user_accounts WHERE user_id=$1",
    [actorUserId],
  );
  return result.rows[0]?.display_name ?? "";
}

const revisionSummaryColumns = `r.id,r.definition_id,r.revision::text,r.status,r.content_digest,r.version_notes,
  r.created_by,to_jsonb(r)->>'created_by_display_name' AS created_by_display_name,r.created_at,r.content->>'displayName' AS display_name,
  EXISTS(SELECT 1 FROM agent_revision_revocations v WHERE v.revision_id=r.id) AS revoked`;

function mapRevisionSummary(row: RevisionSummaryRow): StoredAgentRevisionSummary {
  return {
    id: row.id,
    definitionId: row.definition_id,
    revision: Number(row.revision),
    status: row.revoked ? "revoked" : row.status,
    displayName: row.display_name,
    ...(row.version_notes == null ? {} : { versionNotes: row.version_notes }),
    digest: row.content_digest,
    createdBy: row.created_by,
    createdByDisplayName: row.created_by_display_name ?? "",
    createdAt: timestamp(row.created_at),
  };
}

export class PgAgentDefinitionRepository
  implements AgentDefinitionRepositoryPort, AgentDefinitionAdminRepositoryPort
{
  constructor(private readonly pool: Pool) {}

  async validateImport(
    actorUserId: string,
    configuration: {
      readonly id: string;
      readonly availability: AgentAvailability;
      readonly content: AgentRevisionContent;
      readonly definitionId?: string;
      readonly expectedGeneration?: number;
    },
  ): Promise<void> {
    try {
      await admin(this.pool, actorUserId, async (client) => {
        availabilityIds(configuration.availability);
        if (configuration.definitionId !== undefined) {
          const definition = await readDefinition(client, configuration.definitionId, true);
          if (
            !definition ||
            definition.id !== configuration.id ||
            definition.status === "revoked" ||
            (configuration.expectedGeneration !== undefined &&
              Number(definition.generation) !== configuration.expectedGeneration)
          ) {
            throw new PersistenceError("CONFLICT", "导入目标 Agent 状态或 generation 已变化");
          }
          const currentAvailability = mapDefinition(
            definition,
            await scopeIds(client, definition.id, true),
          ).availability;
          if (
            canonical(normalizedAvailability(currentAvailability)) !==
            canonical(normalizedAvailability(configuration.availability))
          ) {
            throw new AgentDefinitionValidationError("文件的可用范围与目标 Agent 不一致");
          }
        } else if (await readDefinition(client, configuration.id)) {
          throw new PersistenceError("CONFLICT", "导入文件中的 Agent ID 已被占用");
        }
        await validateDraft(client, configuration.content);
      });
    } catch (error) {
      throw mapPersistenceError(error, "校验 Agent 配置导入");
    }
  }

  async readRevisionForExport(actorUserId: string, definitionId: string, revisionId: string) {
    try {
      return await admin(this.pool, actorUserId, async (client) => {
        const definition = await readDefinition(client, definitionId);
        const row = await readRevision(client, revisionId);
        if (!definition || !row || row.definition_id !== definitionId) return undefined;
        const revision = mapRevision(row, await revocationExists(client, row.id));
        const storedDefinition = mapDefinition(
          definition,
          await scopeIds(client, definitionId, true),
        );
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason) VALUES($1,$2,$3,'exported',$4,'导出 Agent 配置文件')",
          [actorUserId, definitionId, revisionId, storedDefinition.generation],
        );
        return { definition: storedDefinition, revision };
      });
    } catch (error) {
      throw mapPersistenceError(error, "导出 Agent 配置");
    }
  }

  async listDefinitions(actorUserId: string) {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      const result = await client.query<
        DefinitionRow & { tenant_ids: string[]; summary: RevisionSummaryRow | null }
      >(
        `SELECT d.id,d.status,d.generation::text,d.availability_mode,d.current_revision_id,
           d.created_at,d.updated_at,
           ARRAY(SELECT tenant_id FROM agent_definition_tenants s WHERE s.definition_id=d.id ORDER BY tenant_id) AS tenant_ids,
           row_to_json(summary) AS summary
         FROM agent_definitions d
         LEFT JOIN LATERAL (
           SELECT ${revisionSummaryColumns} FROM agent_revisions r
          WHERE r.definition_id=d.id
             AND ($1 OR r.status IN ('published','revoked'))
             AND (r.id=d.current_revision_id OR d.current_revision_id IS NULL)
           ORDER BY r.revision DESC LIMIT 1
         ) summary ON true
         WHERE $1 OR d.status<>'draft'
         ORDER BY d.is_builtin DESC,d.id`,
        [canManage],
      );
      return {
        canManage,
        builtinToolLimit: canManage ? await builtinToolLimit(client) : [],
        pinnedModelOptions: canManage ? await listPinnedModelOptions(client) : [],
        skillOptions: canManage
          ? (
              await client.query<{
                skill_id: string;
                display_name: string;
                description: string;
                versions: string[];
                version_labels: { version: string; versionLabel: string }[];
              }>(`WITH labeled_versions AS (
                  SELECT skill_id,version,description,status,created_at,
                    'v'||row_number() OVER (PARTITION BY skill_id ORDER BY created_at ASC,version ASC)::text AS version_label
                  FROM skill_versions
                )
                SELECT s.id AS skill_id,s.display_name,
                  (array_agg(v.description ORDER BY v.created_at DESC,v.version DESC))[1] AS description,
                  array_agg(v.version ORDER BY (v.version=s.recommended_version) DESC,v.created_at DESC,v.version DESC) AS versions,
                  array_agg(json_build_object('version',v.version,'versionLabel',v.version_label)
                    ORDER BY (v.version=s.recommended_version) DESC,v.created_at DESC,v.version DESC) AS version_labels
                FROM skills s JOIN labeled_versions v ON v.skill_id=s.id
                WHERE s.status='active' AND v.status='available'
                GROUP BY s.id,s.display_name ORDER BY s.display_name,s.id`)
            ).rows.map((row) => ({
              skillId: row.skill_id,
              displayName: row.display_name,
              description: row.description,
              versions: row.versions,
              versionLabels: row.version_labels,
            }))
          : [],
        externalToolOptions: canManage
          ? (
              await client.query<{
                tool_version_id: string;
                source: "mcp" | "http";
                model_tool_name: string;
                description: string;
                batch_name: string;
              }>(
                "SELECT tool_version_id,source,model_tool_name,description,batch_name FROM external_tool_selectable_versions ORDER BY batch_name,model_tool_name",
              )
            ).rows.map((row) => ({
              toolVersionId: row.tool_version_id,
              source: row.source,
              modelToolName: row.model_tool_name,
              description: row.description,
              batchName: row.batch_name,
            }))
          : [],
        items: result.rows.map((row) => ({
          definition: mapDefinition(row, row.tenant_ids),
          ...(row.summary === null ? {} : { revision: mapRevisionSummary(row.summary) }),
        })),
      };
    });
  }

  async listRevisions(actorUserId: string, definitionId: string) {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      const row = await readDefinition(client, definitionId);
      if (!row || (!canManage && row.status === "draft")) return undefined;
      const revisions = await client.query<RevisionSummaryRow & { content: AgentRevisionContent }>(
        `SELECT ${revisionSummaryColumns},r.content FROM agent_revisions r
          WHERE r.definition_id=$1 AND ($2 OR r.status IN ('published','revoked')) ORDER BY r.revision DESC`,
        [definitionId, canManage],
      );
      return {
        definition: mapDefinition(row, await scopeIds(client, definitionId, true)),
        items: revisions.rows.map((revision, index) => {
          const previous = revisions.rows[index + 1];
          return {
            ...mapRevisionSummary(revision),
            ...(previous === undefined
              ? {}
              : {
                  changedSections: agentRevisionChangedSections(revision.content, previous.content),
                }),
          };
        }),
      };
    });
  }

  async readAdminRevision(actorUserId: string, definitionId: string, revisionId: string) {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      const result = await client.query<RevisionRow>(
        "SELECT id,definition_id,revision::text,status,content,version_notes,content_digest,created_by,created_at,to_jsonb(agent_revisions)->>'created_by_display_name' AS created_by_display_name FROM agent_revisions WHERE id=$1",
        [revisionId],
      );
      const row = result.rows[0];
      if (!row || row.definition_id !== definitionId || (!canManage && row.status === "draft")) {
        return undefined;
      }
      return mapRevision(row, await revocationExists(client, row.id));
    });
  }

  async createDraft(input: {
    versionNotes?: string;
    actorUserId: string;
    id: string;
    availability: AgentAvailability;
    content: AgentRevisionContent;
    revisionId: string;
    idempotencyKey: string;
    expectedGeneration: number;
    auditAction?: "created" | "imported";
  }): Promise<{ definition: StoredAgentDefinition; revision: StoredAgentRevision }> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined)
          return replay as { definition: StoredAgentDefinition; revision: StoredAgentRevision };
        if (input.expectedGeneration !== 0)
          throw new PersistenceError("CONFLICT", "Agent generation 已变化");
        const normalizedContent = await validateDraft(client, input.content);
        const digestValue = digest(normalizedContent);
        const hasCreatorName = await hasRevisionCreatorDisplayNameColumn(client);
        const displayName = hasCreatorName ? await actorDisplayName(client, input.actorUserId) : "";
        const ids = availabilityIds(input.availability);
        await client.query(
          "INSERT INTO agent_definitions(id,status,generation,availability_mode) VALUES($1,'draft',0,$2)",
          [input.id, input.availability.mode],
        );
        await insertScopes(client, input.id, ids, false);
        await client.query(
          hasCreatorName
            ? "INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by,version_notes,created_by_display_name) VALUES($1,$2,1,'draft',$3,$4,$5,$6,$7)"
            : "INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by,version_notes) VALUES($1,$2,1,'draft',$3,$4,$5,$6)",
          [
            input.revisionId,
            input.id,
            JSON.stringify(normalizedContent),
            digestValue,
            input.actorUserId,
            versionNotes(input.versionNotes),
            ...(hasCreatorName ? [displayName] : []),
          ],
        );
        const row = await readDefinition(client, input.id);
        const revision = await readRevision(client, input.revisionId);
        if (!row || !revision) throw new TypeError("Agent 草稿写入后缺少记录");
        const result = {
          definition: mapDefinition(row, ids),
          revision: mapRevision(revision, false),
        };
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason) VALUES($1,$2,$3,$4,0,$5)",
          [
            input.actorUserId,
            input.id,
            input.revisionId,
            input.auditAction ?? "created",
            input.auditAction === "imported" ? "导入 Agent 配置并创建草稿" : "创建 Agent 草稿",
          ],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      throw mapPersistenceError(error, "创建 Agent 草稿");
    }
  }

  async createDraftRevision(input: {
    versionNotes?: string;
    actorUserId: string;
    definitionId: string;
    revisionId: string;
    content: AgentRevisionContent;
    idempotencyKey: string;
    expectedGeneration: number;
    auditAction?: "created" | "imported";
    importDefinition?: { readonly id: string; readonly availability: AgentAvailability };
  }): Promise<StoredAgentRevision> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined) return replay as StoredAgentRevision;
        const definition = await readDefinition(client, input.definitionId, true);
        if (
          !definition ||
          Number(definition.generation) !== input.expectedGeneration ||
          definition.status === "revoked"
        ) {
          throw new PersistenceError("CONFLICT", "Agent generation 或状态已变化");
        }
        if (input.importDefinition !== undefined) {
          if (input.importDefinition.id !== definition.id) {
            throw new AgentDefinitionValidationError("文件中的 Agent ID 与导入目标不一致");
          }
          const currentAvailability = mapDefinition(
            definition,
            await scopeIds(client, definition.id, true),
          ).availability;
          if (
            canonical(normalizedAvailability(currentAvailability)) !==
            canonical(normalizedAvailability(input.importDefinition.availability))
          ) {
            throw new AgentDefinitionValidationError("文件的可用范围与目标 Agent 不一致");
          }
        }
        const content = await validateDraft(client, input.content);
        const hasCreatorName = await hasRevisionCreatorDisplayNameColumn(client);
        const displayName = hasCreatorName ? await actorDisplayName(client, input.actorUserId) : "";
        const latest = await client.query<{ next_revision: string }>(
          "SELECT (COALESCE(max(revision),0)+1)::text AS next_revision FROM agent_revisions WHERE definition_id=$1",
          [input.definitionId],
        );
        const revisionNumber = Number(latest.rows[0]?.next_revision);
        await client.query(
          hasCreatorName
            ? "INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by,version_notes,created_by_display_name) VALUES($1,$2,$3,'draft',$4,$5,$6,$7,$8)"
            : "INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by,version_notes) VALUES($1,$2,$3,'draft',$4,$5,$6,$7)",
          [
            input.revisionId,
            input.definitionId,
            revisionNumber,
            JSON.stringify(content),
            digest(content),
            input.actorUserId,
            versionNotes(input.versionNotes),
            ...(hasCreatorName ? [displayName] : []),
          ],
        );
        await client.query(
          "UPDATE agent_definitions SET generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId],
        );
        const revision = await readRevision(client, input.revisionId);
        const next = await readDefinition(client, input.definitionId);
        if (!revision || !next) throw new TypeError("Agent 草稿 Revision 写入后缺少记录");
        const result = mapRevision(revision, false);
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason) VALUES($1,$2,$3,$4,$5,$6)",
          [
            input.actorUserId,
            input.definitionId,
            input.revisionId,
            input.auditAction ?? "created",
            next.generation,
            input.auditAction === "imported"
              ? "导入 Agent 配置并创建草稿 Revision"
              : "创建 Agent 草稿 Revision",
          ],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      throw mapPersistenceError(error, "创建 Agent 草稿 Revision");
    }
  }

  async getEvaluationGates(
    actorUserId: string,
    definitionId: string,
  ): Promise<AgentEvaluationGateConfiguration> {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      if (!canManage) throw new AgentDefinitionAccessError();
      const definition = await readDefinition(client, definitionId);
      if (!definition) throw new EvaluationRedesignError("NOT_FOUND");
      return {
        definitionId,
        generation: Number(definition.generation),
        canManageGates: await resolveActiveEvaluationContentAccess(client, actorUserId),
        rules: await readEvaluationGates(client, definitionId),
      };
    });
  }

  async replaceEvaluationGates(
    input: AgentDefinitionCommandInput & { rules: EvaluationGateRule[] },
  ): Promise<AgentEvaluationGateConfiguration> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const { actorUserId, definitionId, idempotencyKey, expectedGeneration } = input;
        if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
          throw new EvaluationRedesignError("FORBIDDEN");
        const ids = input.rules.map((rule) => rule.suiteId);
        if (new Set(ids).size !== ids.length) throw new EvaluationRedesignError("INVALID_REQUEST");
        const request = { action: "evaluation_gates_changed", ...input };
        const replay = await lockIdempotency(client, idempotencyKey, request);
        if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
          throw new EvaluationRedesignError("FORBIDDEN");
        if (replay !== undefined) return replay as AgentEvaluationGateConfiguration;
        const definition = await readDefinition(client, definitionId, true);
        if (!definition) throw new EvaluationRedesignError("NOT_FOUND");
        if (Number(definition.generation) !== expectedGeneration)
          throw new EvaluationRedesignError("CONFLICT");
        const before = await readEvaluationGates(client, definitionId);
        const suites = await lockEvaluationGateSuites(client, [
          ...new Set([...ids, ...before.map((rule) => rule.suiteId)]),
        ]);
        if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
          throw new EvaluationRedesignError("FORBIDDEN");
        if (ids.some((id) => !suites.has(id))) throw new EvaluationRedesignError("NOT_FOUND");
        if (ids.some((id) => suites.get(id) !== null))
          throw new EvaluationRedesignError("CONFLICT");
        await client.query("DELETE FROM agent_evaluation_gates WHERE definition_id=$1", [
          definitionId,
        ]);
        await client.query(
          `INSERT INTO agent_evaluation_gates(definition_id,suite_id,minimum_pass_rate_bps,mode,updated_by)
           SELECT $1,g."suiteId",g."minimumPassRateBps",g.mode,$2
           FROM jsonb_to_recordset($3::jsonb) AS g("suiteId" text,"minimumPassRateBps" integer,mode text)`,
          [definitionId, actorUserId, JSON.stringify(input.rules)],
        );
        const {
          rows: [updated],
        } = await client.query<{ generation: string }>(
          "UPDATE agent_definitions SET generation=generation+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING generation",
          [definitionId],
        );
        if (!updated) throw new AgentDefinitionAccessError();
        const rules = await readEvaluationGates(client, definitionId);
        await client.query(
          `INSERT INTO agent_definition_audits(actor_user_id,definition_id,action,generation,reason,evaluation_gate_details)
           VALUES($1,$2,'evaluation_gates_changed',$3,'替换 Agent 发布门槛',$4::jsonb)`,
          [actorUserId, definitionId, updated.generation, JSON.stringify({ before, after: rules })],
        );
        if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
          throw new EvaluationRedesignError("FORBIDDEN");
        const result = {
          definitionId,
          generation: Number(updated.generation),
          rules,
          canManageGates: true,
        };
        await recordCommand(client, idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      if (error instanceof EvaluationRedesignError) throw error;
      throw mapPersistenceError(error, "替换 Agent 发布门槛");
    }
  }

  async precheckEvaluationGates(
    actorUserId: string,
    definitionId: string,
    revisionId: string,
  ): Promise<AgentEvaluationGatePrecheck> {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      if (!canManage) throw new AgentDefinitionAccessError();
      const definition = await readDefinition(client, definitionId);
      if (
        !definition ||
        !(
          await client.query("SELECT 1 FROM agent_revisions WHERE id=$1 AND definition_id=$2", [
            revisionId,
            definitionId,
          ])
        ).rowCount
      )
        throw new EvaluationRedesignError("NOT_FOUND");
      const rules = await readEvaluationGateDecisions(client, definitionId, revisionId);
      const decision = evaluationGateBlocks(rules)
        ? "block"
        : unmetEvaluationGateWarnings(rules).length > 0
          ? "allow_with_warnings"
          : "allow";
      return {
        definitionId,
        revisionId,
        generation: Number(definition.generation),
        decision,
        rules,
      };
    });
  }

  async publish(input: PublishAgentRevisionInput): Promise<AgentPublishResult> {
    try {
      if ("evaluationGate" in input) throw new EvaluationRedesignError("INVALID_REQUEST");
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (!(await resolveAgentAccess(client, input.actorUserId)).canManage)
          throw new AgentDefinitionAccessError();
        if (replay !== undefined) {
          const stored = replay as StoredAgentDefinition & Partial<AgentPublishResult>;
          return { ...stored, evaluationGateWarnings: stored.evaluationGateWarnings ?? [] };
        }
        const definition = await readDefinition(client, input.definitionId, true);
        if (!definition) throw new EvaluationRedesignError("NOT_FOUND");
        if (Number(definition.generation) !== input.expectedGeneration)
          throw new PersistenceError("CONFLICT", "Agent generation 已变化");
        if (!["draft", "published", "disabled"].includes(definition.status))
          throw new PersistenceError("CONSTRAINT_VIOLATION", "Agent 当前状态不能发布");
        const revision = await readRevision(client, input.revisionId);
        if (!revision || revision.definition_id !== input.definitionId)
          throw new EvaluationRedesignError("NOT_FOUND");
        if (revision.status !== "draft")
          throw new PersistenceError("CONSTRAINT_VIOLATION", "Agent 草稿 Revision 不存在");
        await validateRevisionReferences(client, decodeRevisionContent(revision), {
          requireActiveProvider: true,
        });
        const policy = await readEvaluationGates(client, input.definitionId);
        await lockEvaluationGateSuites(
          client,
          policy.map((rule) => rule.suiteId),
        );
        if (!(await resolveAgentAccess(client, input.actorUserId)).canManage)
          throw new AgentDefinitionAccessError();
        const rules = await readEvaluationGateDecisions(
          client,
          input.definitionId,
          input.revisionId,
        );
        if (rules.length !== policy.length) throw new AgentDefinitionAccessError();
        if (evaluationGateBlocks(rules)) {
          throw new EvaluationRedesignError("EVALUATION_GATES_BLOCKED", {
            definitionId: input.definitionId,
            revisionId: input.revisionId,
            rules,
          });
        }
        await client.query(
          "UPDATE agent_definition_tenants SET available=true WHERE definition_id=$1",
          [input.definitionId],
        );
        const updatedDefinition = await client.query(
          "UPDATE agent_definitions SET status='published',generation=generation+1,current_revision_id=$2,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, input.revisionId],
        );
        const updatedRevision = await client.query(
          "UPDATE agent_revisions SET status='published' WHERE id=$1 AND definition_id=$2",
          [input.revisionId, input.definitionId],
        );
        if (
          updatedDefinition.rowCount !== 1 ||
          updatedRevision.rowCount !== 1 ||
          !(await resolveAgentAccess(client, input.actorUserId)).canManage
        )
          throw new AgentDefinitionAccessError();
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 发布后记录缺失");
        const result = {
          ...mapDefinition(row, await scopeIds(client, row.id, true)),
          evaluationGateWarnings: unmetEvaluationGateWarnings(rules),
        };
        await client.query(
          `INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason,evaluation_gate_details,evaluation_gate_evidence_version)
           VALUES($1,$2,$3,'published',$4,'发布 Agent Revision',$5::jsonb,$6)`,
          [
            input.actorUserId,
            input.definitionId,
            input.revisionId,
            row.generation,
            rules.length ? JSON.stringify(rules) : null,
            rules.length ? 1 : null,
          ],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      if (error instanceof EvaluationRedesignError) throw error;
      throw mapPersistenceError(error, "发布 Agent Revision");
    }
  }

  async setAvailability(input: SetAgentAvailabilityInput): Promise<StoredAgentDefinition> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { action: "availability_changed", ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined) return replay as StoredAgentDefinition;
        const def = await readDefinition(client, input.definitionId, true);
        if (!def || Number(def.generation) !== input.expectedGeneration)
          throw new PersistenceError("CONFLICT", "Agent generation 已变化");
        const ids = availabilityIds(input.availability);
        await client.query("DELETE FROM agent_definition_tenants WHERE definition_id=$1", [
          input.definitionId,
        ]);
        await insertScopes(client, input.definitionId, ids, def.status === "published");
        await client.query(
          "UPDATE agent_definitions SET availability_mode=$2,generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, input.availability.mode],
        );
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 可用范围更新后记录缺失");
        const result = mapDefinition(row, ids);
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,action,generation,reason) VALUES($1,$2,'availability_changed',$3,$4)",
          [input.actorUserId, input.definitionId, row.generation, "设置 Agent 可用范围"],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      throw mapPersistenceError(error, "设置 Agent 可用范围");
    }
  }

  async deactivate(input: {
    actorUserId: string;
    definitionId: string;
    idempotencyKey: string;
    expectedGeneration: number;
  }): Promise<StoredAgentDefinition> {
    return this.changeDefinition(input, "disabled", "disabled", "停用 Agent");
  }
  async revoke(input: {
    actorUserId: string;
    definitionId: string;
    revisionId: string;
    reason: string;
    idempotencyKey: string;
    expectedGeneration: number;
  }): Promise<StoredAgentDefinition> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined) return replay as StoredAgentDefinition;
        const def = await readDefinition(client, input.definitionId, true);
        if (!def || Number(def.generation) !== input.expectedGeneration)
          throw new PersistenceError("CONFLICT", "Agent generation 已变化");
        const revision = await readRevision(client, input.revisionId);
        if (
          !revision ||
          revision.definition_id !== input.definitionId ||
          revision.status !== "published"
        )
          throw new PersistenceError("CONSTRAINT_VIOLATION", "已发布 Revision 不存在");
        await client.query("INSERT INTO agent_revision_revocations(revision_id) VALUES($1)", [
          input.revisionId,
        ]);
        const nextStatus = def.current_revision_id === input.revisionId ? "revoked" : def.status;
        if (def.current_revision_id === input.revisionId)
          await client.query(
            "UPDATE agent_definition_tenants SET available=false WHERE definition_id=$1",
            [input.definitionId],
          );
        await client.query(
          "UPDATE agent_definitions SET status=$2,generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, nextStatus],
        );
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 撤销后记录缺失");
        const result = mapDefinition(row, await scopeIds(client, row.id, true));
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason) VALUES($1,$2,$3,'revoked',$4,$5)",
          [input.actorUserId, input.definitionId, input.revisionId, row.generation, input.reason],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      throw mapPersistenceError(error, "撤销 Agent Revision");
    }
  }
  private async changeDefinition(
    input: {
      actorUserId: string;
      definitionId: string;
      idempotencyKey: string;
      expectedGeneration: number;
    },
    status: "disabled",
    action: "disabled",
    reason: string,
  ): Promise<StoredAgentDefinition> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined) return replay as StoredAgentDefinition;
        const def = await readDefinition(client, input.definitionId, true);
        if (!def || Number(def.generation) !== input.expectedGeneration)
          throw new PersistenceError("CONFLICT", "Agent generation 已变化");
        if (def.status !== "published")
          throw new PersistenceError("CONSTRAINT_VIOLATION", "只有已发布 AgentDefinition 可以停用");
        // 默认 Agent 也可被停用；不可删除由管理连接不持有 DELETE ACL 保证。
        await client.query(
          "UPDATE agent_definition_tenants SET available=false WHERE definition_id=$1",
          [input.definitionId],
        );
        await client.query(
          "UPDATE agent_definitions SET status=$2,generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, status],
        );
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 状态变更后记录缺失");
        const result = mapDefinition(row, await scopeIds(client, row.id, true));
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,action,generation,reason) VALUES($1,$2,$3,$4,$5)",
          [input.actorUserId, input.definitionId, action, row.generation, reason],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      throw mapPersistenceError(error, "变更 Agent 状态");
    }
  }

  async readVisibleCurrent(
    tenantId: string,
    definitionId: string,
  ): Promise<
    | { readonly definition: StoredAgentDefinition; readonly revision?: StoredAgentRevision }
    | undefined
  > {
    return withTenantTransaction(
      this.pool,
      { tenantId },
      async (client) => {
        const result = await client.query<DefinitionRow>(
          `SELECT id,status,generation::text,availability_mode,current_revision_id,created_at,updated_at
             FROM agent_definitions WHERE id=$1`,
          [definitionId],
        );
        const row = result.rows[0];
        if (row === undefined) return undefined;
        if (row.current_revision_id === null) return { definition: mapDefinition(row) };
        const revision = await readRevision(client, row.current_revision_id);
        if (revision === undefined || (await revocationExists(client, revision.id))) {
          return { definition: mapDefinition(row) };
        }
        try {
          return {
            definition: mapDefinition(row),
            revision: mapRevision(revision, false),
          };
        } catch {
          return { definition: mapDefinition(row) };
        }
      },
      { readOnly: true },
    );
  }
  async listAvailable(
    tenantId: string,
  ): Promise<readonly { definition: StoredAgentDefinition; revision: StoredAgentRevision }[]> {
    return withTenantTransaction(
      this.pool,
      { tenantId },
      async (client) => {
        const result = await client.query<DefinitionRow>(
          `SELECT d.id,d.status,d.generation::text,d.availability_mode,d.current_revision_id,d.created_at,d.updated_at FROM agent_definitions d WHERE d.status='published' AND (d.availability_mode='all_tenants' OR EXISTS(SELECT 1 FROM agent_definition_tenants s WHERE s.definition_id=d.id AND s.tenant_id=$1 AND s.available)) ORDER BY d.id`,
          [tenantId],
        );
        const values = [];
        for (const row of result.rows) {
          if (!row.current_revision_id) continue;
          const rev = await readRevision(client, row.current_revision_id);
          if (!rev || (await revocationExists(client, rev.id))) continue;
          values.push(
            Object.freeze({
              definition: mapDefinition(row, await scopeIds(client, row.id)),
              revision: mapRevision(rev, false),
            }),
          );
        }
        return Object.freeze(values);
      },
      { readOnly: true },
    );
  }
  async readCurrentPublished(
    tenantId: string,
    definitionId: string,
  ): Promise<StoredAgentRevision | undefined> {
    return withTenantTransaction(
      this.pool,
      { tenantId },
      async (client) => {
        const row = await client.query<{ current_revision_id: string | null }>(
          "SELECT current_revision_id FROM agent_definitions WHERE id=$1 AND status='published'",
          [definitionId],
        );
        const id = row.rows[0]?.current_revision_id;
        if (!id) return undefined;
        const rev = await readRevision(client, id);
        return rev && !(await revocationExists(client, id)) ? mapRevision(rev, false) : undefined;
      },
      { readOnly: true },
    );
  }
  /** A3 按固定 Revision ID 读取完整不可变内容；撤销事实独立检查并失败关闭。 */
  async readRevisionById(
    tenantId: string,
    revisionId: string,
  ): Promise<StoredAgentRevision | undefined> {
    return withTenantTransaction(
      this.pool,
      { tenantId },
      async (client) => {
        const rev = await readRevision(client, revisionId);
        if (!rev) return undefined;
        const allowed = await client.query(
          "SELECT 1 FROM agent_definitions d WHERE d.id=$1 AND (d.availability_mode='all_tenants' OR EXISTS(SELECT 1 FROM agent_definition_tenants s WHERE s.definition_id=d.id AND s.tenant_id=$2 AND s.available))",
          [rev.definition_id, tenantId],
        );
        if (allowed.rowCount !== 1) return undefined;
        if (await revocationExists(client, revisionId))
          throw new PersistenceError("CONSTRAINT_VIOLATION", "Agent Revision 已撤销");
        return mapRevision(rev, false);
      },
      { readOnly: true },
    );
  }
}
