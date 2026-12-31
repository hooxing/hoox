import { randomUUID } from "node:crypto";
import {
  agentBuiltinToolLimit,
  agentDefinitionAccess,
  agentRevisionChangedSections,
  type ControlOperatorRole,
  EvaluationRedesignError,
  evaluationFieldError,
  type ManagedSandboxProviderKey,
  MIN_BROWSER_SANDBOX_MEMORY_MB,
  type SandboxBrowserProbeFailureCode,
  type SandboxBrowserReadiness,
} from "@hoox/admin-control";
import {
  type AgentRevisionContent,
  DomainError,
  decodeStoredAgentRevisionContent,
  digestCanonical,
  validateAgentRevisionContent,
  validateAgentVersionNotes,
} from "@hoox/domain";
import type { AgentPublicationDecision } from "@hoox/protocol";
import type { QueryResultRow } from "pg";
import type {
  AgentDefinitionAdminRepositoryPort,
  AgentDefinitionCommandInput,
  AgentDefinitionRepositoryPort,
  CliPublishAgentResult,
  DeactivateAgentDefinitionInput,
  PublishAgentRevisionInput,
  StoredAgentDefinition,
  StoredAgentRevision,
  StoredAgentRevisionSummary,
} from "./agent-definition-port.js";
import { GenerationConflictError, mapPersistenceError, PersistenceError } from "./errors.js";
import { EXTERNAL_TOOL_REVOCATION_LOCK } from "./external-tool-version-write.js";
import { mapSavedModelProviderConfiguration } from "./pg-admin-control.js";
import {
  readEnabledUserAppGeneration,
  requireAgentNotBoundToUserApp,
  UserAppSettingsError,
} from "./pg-user-app.js";
import type { Pool, PoolClient } from "./postgres.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

interface DefinitionRow extends QueryResultRow {
  id: string;
  status: StoredAgentDefinition["status"];
  generation: string;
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

interface CliPublishRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  definition_id: string;
  current_revision_id: string;
  target_revision_id: string;
  expected_generation: string;
  user_app_generation: string;
  expires_at: Date | string;
  publication_reason?: string | null;
}
function mapDefinition(row: DefinitionRow): StoredAgentDefinition {
  return Object.freeze({
    id: row.id,
    status: row.status,
    generation: Number(row.generation),
    ...(row.current_revision_id === null ? {} : { currentRevisionId: row.current_revision_id }),
    createdAt: pgTimestamp(row.created_at),
    updatedAt: pgTimestamp(row.updated_at),
  });
}
function decodeRevisionContent(row: RevisionRow): AgentRevisionContent {
  if (digestCanonical(row.content) !== row.content_digest)
    throw new TypeError("AgentRevision 摘要不匹配");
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
    createdAt: pgTimestamp(row.created_at),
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

function publicationReason(value: string) {
  if (
    !value.trim() ||
    !value.isWellFormed() ||
    value.includes("\0") ||
    Buffer.byteLength(value) > 500
  )
    throw evaluationFieldError("/reason", "INVALID_VALUE", "原因须为非空正文，且不超过 500 字节");
  return value.trim();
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

async function requireAgentManager(client: PoolClient, actorUserId: string) {
  if (!(await resolveAgentAccess(client, actorUserId)).canManage)
    throw new AgentDefinitionAccessError();
}

async function requireCliAdministratorWorkspace(client: PoolClient, actor: string) {
  await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
  const { rows } = await client.query<{ personal_tenant_id: string }>(
    `SELECT a.personal_tenant_id FROM user_accounts a
     JOIN platform_control_operators o ON o.user_id=a.user_id AND o.status='active' AND o.role='admin'
     WHERE a.user_id=$1 AND a.status='active' AND a.personal_tenant_id IS NOT NULL`,
    [actor],
  );
  const workspace = rows[0]?.personal_tenant_id;
  if (workspace === undefined) throw new AgentDefinitionAccessError();
  return workspace;
}

async function readCliPublishRequest(
  client: PoolClient,
  actor: string,
  definitionId: string,
  id: string,
) {
  const workspace = await requireCliAdministratorWorkspace(client, actor);
  const { rows } = await client.query<CliPublishRow>(
    `SELECT p.* FROM agent_cli_publish_requests p
     JOIN admin_access_tokens token ON token.id=p.token_id AND token.created_by=p.actor_user_id
       AND token.workspace_id=p.workspace_id AND token.revoked_at IS NULL
       AND 'agent-config:write'=ANY(token.scopes)
     JOIN admin_access_token_lifetimes lifetime ON lifetime.id=token.id
       AND lifetime.expires_at > statement_timestamp()
     WHERE p.id=$1 AND p.definition_id=$2 AND p.actor_user_id=$3
       AND p.workspace_id=$4 AND p.expires_at > clock_timestamp()
     FOR SHARE OF token`,
    [id, definitionId, actor, workspace],
  );
  if (rows[0] === undefined) throw new EvaluationRedesignError("NOT_FOUND");
  return rows[0];
}

async function admin<T>(
  pool: Pool,
  actorUserId: string,
  action: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    await requireAgentManager(client, actorUserId);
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

const SANDBOX_PROVIDER_LABELS: Readonly<Record<ManagedSandboxProviderKey, string>> = Object.freeze({
  cube: "CubeSandbox",
  e2b: "E2B",
  "tencent-ags": "腾讯云 AGS",
  aliyun: "阿里云 Agent Sandbox",
});

async function readSandboxBrowserReadiness(client: PoolClient): Promise<SandboxBrowserReadiness> {
  const head = await client.query<{ routing_revision: string | null }>(
    "SELECT routing_revision::text FROM sandbox_control_head WHERE singleton=true",
  );
  const routingRevision = head.rows[0]?.routing_revision;
  if (routingRevision == null) {
    return Object.freeze({
      status: "unmanaged",
      configuredProviders: Object.freeze([]),
      missingProviders: Object.freeze([]),
      minMemoryMb: MIN_BROWSER_SANDBOX_MEMORY_MB,
      summary: `尚未在「沙箱服务」发布托管沙箱模板；运行时将使用部署环境变量中的浏览器模板（内存至少 ${MIN_BROWSER_SANDBOX_MEMORY_MB} MiB / 2 GiB）。`,
    });
  }
  const targets = await client.query<{
    provider_key: ManagedSandboxProviderKey;
    browser_template_id: string | null;
    healthy: boolean | null;
    browser_ready: boolean | null;
    failure_code: SandboxBrowserProbeFailureCode | null;
  }>(
    `SELECT target.provider_key,
            profile.configuration->'policy'->>'browserTemplateId' AS browser_template_id,
            probe.healthy,
            probe.browser_ready,
            probe.failure_code
       FROM sandbox_routing_targets target
       JOIN sandbox_provider_profiles profile
         ON profile.provider_key=target.provider_key AND profile.revision=target.profile_revision
       LEFT JOIN LATERAL (
         SELECT healthy,browser_ready,failure_code
           FROM sandbox_profile_probes
          WHERE provider_key=profile.provider_key AND profile_revision=profile.revision
          ORDER BY created_at DESC,probe_id DESC LIMIT 1
       ) probe ON true
      WHERE target.routing_revision=$1
      ORDER BY target.provider_key`,
    [Number(routingRevision)],
  );
  if (targets.rows.length === 0) {
    return Object.freeze({
      status: "unmanaged",
      configuredProviders: Object.freeze([]),
      missingProviders: Object.freeze([]),
      minMemoryMb: MIN_BROWSER_SANDBOX_MEMORY_MB,
      summary: `尚未在「沙箱服务」发布托管沙箱模板；运行时将使用部署环境变量中的浏览器模板（内存至少 ${MIN_BROWSER_SANDBOX_MEMORY_MB} MiB / 2 GiB）。`,
    });
  }
  const configuredProviders: ManagedSandboxProviderKey[] = [];
  const missingProviders: ManagedSandboxProviderKey[] = [];
  for (const row of targets.rows) {
    if (row.browser_template_id && row.browser_template_id.trim().length > 0) {
      configuredProviders.push(row.provider_key);
    } else {
      missingProviders.push(row.provider_key);
    }
  }
  if (missingProviders.length > 0) {
    const names = missingProviders.map((key) => SANDBOX_PROVIDER_LABELS[key]).join("、");
    return Object.freeze({
      status: "missing_template",
      configuredProviders: Object.freeze(configuredProviders),
      missingProviders: Object.freeze(missingProviders),
      minMemoryMb: MIN_BROWSER_SANDBOX_MEMORY_MB,
      summary: `当前生效的沙箱模板未配置浏览器版模板（缺少：${names}）。请先前往「沙箱服务」为对应供应商配置预装 agent-browser 的浏览器版模板（如 hoox-office-browser，内存至少 ${MIN_BROWSER_SANDBOX_MEMORY_MB} MiB / 2 GiB）并完成探测。`,
    });
  }
  const allReady = targets.rows.every((row) => row.healthy === true && row.browser_ready === true);
  if (allReady) {
    return Object.freeze({
      status: "ready",
      configuredProviders: Object.freeze(configuredProviders),
      missingProviders: Object.freeze([]),
      minMemoryMb: MIN_BROWSER_SANDBOX_MEMORY_MB,
      summary: `当前生效的沙箱模板均已配置浏览器版并通过校验（内存至少 ${MIN_BROWSER_SANDBOX_MEMORY_MB} MiB / 2 GiB）。`,
    });
  }
  const failureCode = targets.rows.find(
    (row) =>
      row.failure_code === "BROWSER_MEMORY_INSUFFICIENT" ||
      row.failure_code === "BROWSER_RUNTIME_UNAVAILABLE",
  )?.failure_code;
  const summary =
    failureCode === "BROWSER_MEMORY_INSUFFICIENT"
      ? `当前浏览器沙箱模板内存校验未通过（至少需要 ${MIN_BROWSER_SANDBOX_MEMORY_MB} MiB / 2 GiB）；请调整模板内存规格并在「沙箱服务」重新探测。`
      : failureCode === "BROWSER_RUNTIME_UNAVAILABLE"
        ? "当前浏览器沙箱模板缺少可用的 agent-browser 或无界面 Chromium；请更换预装浏览器的模板并在「沙箱服务」重新探测。"
        : "当前浏览器沙箱模板尚未通过完整浏览器探活；请前往「沙箱服务」重新执行配置探测。";
  return Object.freeze({
    status: "unverified",
    configuredProviders: Object.freeze(configuredProviders),
    missingProviders: Object.freeze([]),
    minMemoryMb: MIN_BROWSER_SANDBOX_MEMORY_MB,
    summary,
    ...(failureCode == null ? {} : { probeFailureCode: failureCode }),
  });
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
    `SELECT DISTINCT ON (object_key) object_key,revision::text,configuration
       FROM admin_control_config_revisions
      WHERE object_kind='model_provider'
      ORDER BY object_key,admin_control_config_revisions.revision DESC`,
  );
  return result.rows.flatMap((row) =>
    selectableModels(row.object_key, row.revision, row.configuration),
  );
}

// 草稿保存、发布与恢复均校验精确三元组已保存、已启用且绑定托管凭据；Worker 的 readPinnedModel 不要求供应商为全局 active。
async function validateDraft(client: PoolClient, value: AgentRevisionContent) {
  let content: AgentRevisionContent;
  try {
    // 仅在写入新草稿时规范化。历史 Revision 仍按原字节解码与导出。
    content = validateAgentRevisionContent(value, { trimPrompts: true });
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
  } else if (content.browserEnabled === true) {
    await client.query(
      "SELECT generation FROM admin_control_generation WHERE singleton='global' FOR SHARE",
    );
    const allowed = await builtinToolLimit(client);
    if (!allowed.includes("exec_command") || !allowed.includes("skill")) {
      throw new AgentDefinitionValidationError(
        "启用沙箱浏览器能力需要平台运行设置同时开启 exec_command 和 skill 工具",
      );
    }
  }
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
  if (prior.request_digest !== digestCanonical(request))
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
    [key, digestCanonical(request), JSON.stringify(response)],
  );
}
async function readDefinition(
  client: PoolClient,
  id: string,
  lock = false,
): Promise<DefinitionRow | undefined> {
  const row = await client.query<DefinitionRow>(
    `SELECT id,status,generation::text,current_revision_id,created_at,updated_at FROM agent_definitions WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  return row.rows[0];
}
async function lockRevisionCommand(
  client: PoolClient,
  input: Pick<
    AgentDefinitionCommandInput,
    "actorUserId" | "definitionId" | "expectedGeneration"
  > & {
    revisionId: string;
    cliWorkspaceId?: string;
  },
  action: "publish" | "restore" | "revoke" | "decline",
) {
  // 发布、恢复和撤销共用 Definition 行锁；锁内读取撤销事实，不能只看 Revision 状态列。
  const definition = await readDefinition(client, input.definitionId, true);
  await requireAgentManager(client, input.actorUserId);
  await requireCliAgentWorkspace(client, input.definitionId, input.cliWorkspaceId);
  if (!definition && action !== "revoke") throw new EvaluationRedesignError("NOT_FOUND");
  if (action === "publish" && definition?.status === "revoked")
    throw new PersistenceError("AGENT_REVOKED", "Agent 已撤销，请使用恢复操作");
  if (!definition) throw new PersistenceError("CONFLICT", "Agent 不存在");
  if (Number(definition.generation) !== input.expectedGeneration)
    throw new GenerationConflictError(definition.generation);
  if (action === "restore" && definition.status !== "revoked")
    throw new PersistenceError("AGENT_NOT_REVOKED", "只有已撤销的 Agent 可以恢复");
  const revision = await readRevision(client, input.revisionId);
  if (!revision || revision.definition_id !== definition.id) {
    if (action === "publish" || action === "decline")
      throw new EvaluationRedesignError("NOT_FOUND");
    if (action === "restore") throw new AgentDefinitionValidationError("目标 Agent 版本不存在");
    throw new PersistenceError("CONSTRAINT_VIOLATION", "已发布 Revision 不存在");
  }
  if (action === "revoke" && revision.status !== "published")
    throw new PersistenceError("CONSTRAINT_VIOLATION", "已发布 Revision 不存在");
  if (action === "decline" && revision.status !== "draft")
    throw new EvaluationRedesignError("CONFLICT");
  if (revision.status === "revoked" || (await revocationExists(client, revision.id))) {
    if (action === "revoke") throw new PersistenceError("CONFLICT", "Agent Revision 已撤销");
    throw new AgentDefinitionValidationError("Agent Revision 已撤销");
  }
  return { definition, revision };
}

async function applyAgentPublication(
  client: PoolClient,
  input: PublishAgentRevisionInput,
  revision: RevisionRow,
  restoring: boolean,
  confirmed = false,
): Promise<StoredAgentDefinition> {
  const decodedContent = decodeRevisionContent(revision);
  await validateRevisionReferences(client, decodedContent);
  if (decodedContent.browserEnabled === true) {
    const browserReadiness = await readSandboxBrowserReadiness(client);
    if (
      browserReadiness.status === "missing_template" ||
      browserReadiness.status === "unverified"
    ) {
      throw new AgentDefinitionValidationError(browserReadiness.summary);
    }
  }
  await requireAgentManager(client, input.actorUserId);
  const updatedDefinition = await client.query(
    "UPDATE agent_definitions SET status='published',generation=generation+1,current_revision_id=$2,updated_at=clock_timestamp() WHERE id=$1",
    [input.definitionId, input.revisionId],
  );
  const updatedRevision = await client.query(
    "UPDATE agent_revisions SET status='published' WHERE id=$1 AND definition_id=$2",
    [input.revisionId, input.definitionId],
  );
  if (updatedDefinition.rowCount !== 1 || updatedRevision.rowCount !== 1)
    throw new AgentDefinitionAccessError();
  const row = await readDefinition(client, input.definitionId);
  if (!row) throw new TypeError("Agent 当前版本更新后记录缺失");
  const result = mapDefinition(row);
  await client.query(
    `INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [
      input.actorUserId,
      input.definitionId,
      input.revisionId,
      restoring ? "restored" : "published",
      row.generation,
      input.reason ??
        (confirmed
          ? `在后台确认将用户端切换到第 ${revision.revision} 版`
          : restoring
            ? "恢复已撤销 Agent"
            : revision.status === "published"
              ? `重新发布历史版本：第 ${revision.revision} 版`
              : "发布 Agent Revision"),
    ],
  );
  await requireAgentManager(client, input.actorUserId);
  return result;
}

async function requireCliAgentWorkspace(
  client: PoolClient,
  definitionId: string,
  workspaceId: string | undefined,
) {
  if (workspaceId === undefined) return;
  if (
    !(
      await client.query("SELECT 1 FROM agent_definitions WHERE id=$1 AND cli_workspace_id=$2", [
        definitionId,
        workspaceId,
      ])
    ).rowCount
  )
    throw new EvaluationRedesignError("NOT_FOUND");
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
    createdAt: pgTimestamp(row.created_at),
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

      readonly content: AgentRevisionContent;
      readonly definitionId?: string;
      readonly expectedGeneration?: number;
    },
  ): Promise<void> {
    try {
      await admin(this.pool, actorUserId, async (client) => {
        if (configuration.definitionId !== undefined) {
          const definition = await readDefinition(client, configuration.definitionId, true);
          if (
            !definition ||
            definition.id !== configuration.id ||
            definition.status === "revoked"
          ) {
            throw new PersistenceError("CONFLICT", "导入目标 Agent 状态已变化");
          }
          if (
            configuration.expectedGeneration !== undefined &&
            Number(definition.generation) !== configuration.expectedGeneration
          )
            throw new GenerationConflictError(definition.generation);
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
        const storedDefinition = mapDefinition(definition);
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

  async listDefinitions(actorUserId: string, cliWorkspaceId?: string) {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      const result = await client.query<
        DefinitionRow & {
          summary: RevisionSummaryRow | null;
          description: string | null;
          draft_id: string | null;
          draft_revision: string | null;
        }
      >(
        `SELECT d.id,d.status,d.generation::text,d.current_revision_id,
           d.created_at,d.updated_at,summary.description,draft.id AS draft_id,draft.revision AS draft_revision,
           row_to_json(summary) AS summary
         FROM agent_definitions d
         LEFT JOIN agent_revisions current_revision ON current_revision.id=d.current_revision_id
         LEFT JOIN LATERAL (
           SELECT ${revisionSummaryColumns},r.content->>'description' AS description FROM agent_revisions r
          WHERE r.definition_id=d.id
             AND ($1 OR r.status IN ('published','revoked'))
             AND (r.id=d.current_revision_id OR d.current_revision_id IS NULL)
           ORDER BY r.revision DESC LIMIT 1
         ) summary ON true
         LEFT JOIN LATERAL (
           SELECT r.id,r.revision::text FROM agent_revisions r
           WHERE $1 AND d.status<>'revoked' AND r.definition_id=d.id AND r.status='draft'
             AND r.revision>COALESCE(current_revision.revision,0)
           ORDER BY r.revision DESC LIMIT 1
         ) draft ON true
         WHERE ($1 OR d.status<>'draft')${cliWorkspaceId === undefined ? "" : " AND d.cli_workspace_id=$2"}
         ORDER BY d.is_builtin DESC,d.id`,
        [canManage, ...(cliWorkspaceId === undefined ? [] : [cliWorkspaceId])],
      );
      return {
        canManage,
        builtinToolLimit: canManage ? await builtinToolLimit(client) : [],
        sandboxBrowserStatus: await readSandboxBrowserReadiness(client),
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
          definition: mapDefinition(row),
          description: row.description ?? "",
          pendingDraftRevisionId: row.draft_id,
          pendingDraftRevision: row.draft_revision === null ? null : Number(row.draft_revision),
          ...(row.summary === null ? {} : { revision: mapRevisionSummary(row.summary) }),
        })),
      };
    });
  }

  async listRevisions(actorUserId: string, definitionId: string) {
    return adminRead(this.pool, actorUserId, async (client, canManage) => {
      const row = await readDefinition(client, definitionId);
      if (!row || (!canManage && row.status === "draft")) return undefined;
      const revisions = await client.query<
        RevisionSummaryRow & {
          content: AgentRevisionContent;
          decision: AgentPublicationDecision["outcome"] | null;
          decision_reason: string | null;
          decision_at: Date | string | null;
          has_evaluations: boolean;
        }
      >(
        `WITH decisions AS (
           SELECT DISTINCT ON (revision_id) revision_id,action,reason,created_at
           FROM agent_definition_audits
           WHERE definition_id=$1 AND $2 AND action IN ('published','restored','not_published')
           ORDER BY revision_id,audit_id DESC
         )
         SELECT ${revisionSummaryColumns},r.content,
           EXISTS (SELECT 1 FROM agent_evaluation_runs b
                   WHERE b.definition_id=r.definition_id AND b.revision_id=r.id) AS has_evaluations,
           decisions.action AS decision,decisions.reason AS decision_reason,decisions.created_at AS decision_at
          FROM agent_revisions r LEFT JOIN decisions ON decisions.revision_id=r.id
          WHERE r.definition_id=$1 AND ($2 OR r.status IN ('published','revoked')) ORDER BY r.revision DESC`,
        [definitionId, canManage],
      );
      return {
        definition: mapDefinition(row),
        items: revisions.rows.map((revision, index) => {
          const previous = revisions.rows[index + 1];
          return {
            ...mapRevisionSummary(revision),
            hasEvaluations: revision.has_evaluations,
            isCurrent: row.status === "published" && row.current_revision_id === revision.id,
            ...(revision.decision && revision.decision_reason && revision.decision_at
              ? {
                  publicationDecision: {
                    outcome: revision.decision,
                    reason: revision.decision_reason,
                    recordedAt: pgTimestamp(revision.decision_at),
                  },
                }
              : {}),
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
    content: AgentRevisionContent;
    revisionId: string;
    idempotencyKey: string;
    expectedGeneration: number;
    auditAction?: "created" | "imported";
    cliWorkspaceId?: string;
  }): Promise<{ definition: StoredAgentDefinition; revision: StoredAgentRevision }> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined)
          return replay as { definition: StoredAgentDefinition; revision: StoredAgentRevision };
        if (input.expectedGeneration !== 0) throw new GenerationConflictError(0);
        const normalizedContent = await validateDraft(client, input.content);
        const digestValue = digestCanonical(normalizedContent);
        const hasCreatorName = await hasRevisionCreatorDisplayNameColumn(client);
        const displayName = hasCreatorName ? await actorDisplayName(client, input.actorUserId) : "";

        await client.query(
          input.cliWorkspaceId === undefined
            ? "INSERT INTO agent_definitions(id,status,generation) VALUES($1,'draft',0)"
            : "INSERT INTO agent_definitions(id,status,generation,cli_workspace_id) VALUES($1,'draft',0,$2)",
          [input.id, ...(input.cliWorkspaceId === undefined ? [] : [input.cliWorkspaceId])],
        );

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
          definition: mapDefinition(row),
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
    importDefinition?: { readonly id: string };
    cliWorkspaceId?: string;
  }): Promise<StoredAgentRevision> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        if (replay !== undefined) return replay as StoredAgentRevision;
        const definition = await readDefinition(client, input.definitionId, true);
        await requireCliAgentWorkspace(client, input.definitionId, input.cliWorkspaceId);
        if (!definition || definition.status === "revoked")
          throw new PersistenceError("CONFLICT", "Agent 不存在或已撤销");
        if (Number(definition.generation) !== input.expectedGeneration)
          throw new GenerationConflictError(definition.generation);
        if (input.importDefinition !== undefined) {
          if (input.importDefinition.id !== definition.id) {
            throw new AgentDefinitionValidationError("文件中的 Agent ID 与导入目标不一致");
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
            digestCanonical(content),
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
        const result = { ...mapRevision(revision, false), definitionGeneration: next.generation };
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

  async publish(input: PublishAgentRevisionInput): Promise<StoredAgentDefinition> {
    return this.setCurrentRevision(
      input.reason === undefined ? input : { ...input, reason: publicationReason(input.reason) },
      "publish",
    );
  }

  async decline(
    input: PublishAgentRevisionInput & { reason: string },
  ): Promise<AgentPublicationDecision> {
    const reason = publicationReason(input.reason);
    return admin(this.pool, input.actorUserId, async (client) => {
      const request = { ...input, reason, action: "decline" };
      const replay = await lockIdempotency(client, input.idempotencyKey, request);
      await requireCliAgentWorkspace(client, input.definitionId, input.cliWorkspaceId);
      if (replay !== undefined) return replay as AgentPublicationDecision;
      const { definition } = await lockRevisionCommand(client, input, "decline");
      const { rows } = await client.query<{ created_at: Date | string }>(
        `INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason)
         VALUES($1,$2,$3,'not_published',$4,$5) RETURNING created_at`,
        [input.actorUserId, input.definitionId, input.revisionId, definition.generation, reason],
      );
      if (!rows[0]) throw new AgentDefinitionAccessError();
      const result = {
        outcome: "not_published",
        reason,
        recordedAt: pgTimestamp(rows[0].created_at),
      } as const;
      await recordCommand(client, input.idempotencyKey, request, result);
      return result;
    });
  }

  async publishCli({
    tokenId,
    reason: rawReason,
    ...request
  }: PublishAgentRevisionInput & {
    cliWorkspaceId: string;
    tokenId: string;
  }): Promise<CliPublishAgentResult> {
    const reason = rawReason === undefined ? undefined : publicationReason(rawReason);
    const input = reason === undefined ? request : { ...request, reason };
    return admin(this.pool, input.actorUserId, async (client) => {
      if (
        (await requireCliAdministratorWorkspace(client, input.actorUserId)) !== input.cliWorkspaceId
      )
        throw new AgentDefinitionAccessError();
      const token = await client.query(
        `SELECT 1 FROM admin_access_tokens token
         JOIN admin_access_token_lifetimes lifetime USING (id)
         WHERE token.id=$1 AND created_by=$2 AND workspace_id=$3
         AND revoked_at IS NULL AND lifetime.expires_at > statement_timestamp() AND 'agent-config:write'=ANY(scopes)
         FOR SHARE OF token`,
        [tokenId, input.actorUserId, input.cliWorkspaceId],
      );
      if (token.rowCount !== 1) throw new AgentDefinitionAccessError();
      const replay = await lockIdempotency(client, input.idempotencyKey, input);
      const row = await readDefinition(client, input.definitionId, true);
      await requireCliAgentWorkspace(client, input.definitionId, input.cliWorkspaceId);
      if (replay !== undefined) return replay as CliPublishAgentResult;
      const { revision } = await lockRevisionCommand(client, input, "publish");
      const userAppGeneration = await readEnabledUserAppGeneration(client, input.definitionId);
      let result: CliPublishAgentResult;
      if (userAppGeneration === undefined) {
        result = await applyAgentPublication(client, input, revision, false);
      } else {
        if (row?.current_revision_id == null)
          throw new PersistenceError("CONFLICT", "用户端当前 Agent 版本不可用");
        const id = randomUUID();
        await client.query(
          `INSERT INTO agent_cli_publish_requests
           (id,token_id,actor_user_id,workspace_id,definition_id,current_revision_id,target_revision_id,
            expected_generation,user_app_generation,expires_at${reason ? ",publication_reason" : ""})
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp()+interval '15 minutes'${reason ? ",$10" : ""})`,
          [
            id,
            tokenId,
            input.actorUserId,
            input.cliWorkspaceId,
            input.definitionId,
            row.current_revision_id,
            input.revisionId,
            input.expectedGeneration,
            userAppGeneration,
            ...(reason ? [reason] : []),
          ],
        );
        result = { status: "pending_confirmation", requestId: id };
      }
      await recordCommand(client, input.idempotencyKey, input, result);
      return result;
    }).catch((error: unknown) => {
      if (error instanceof EvaluationRedesignError) throw error;
      throw mapPersistenceError(error, "从 CLI 发布 Agent Revision");
    });
  }

  /** 只返回本人发起的请求；他人的请求受行级隔离，与不存在一样报 NOT_FOUND。 */
  async inspectCliPublication(actor: string, definitionId: string, requestId: string) {
    return admin(this.pool, actor, async (client) => {
      const workspace = await requireCliAdministratorWorkspace(client, actor);
      const {
        rows: [proposal],
      } = await client.query<CliPublishRow & { expired: boolean; token_active: boolean }>(
        `SELECT p.*, p.expires_at <= clock_timestamp() AS expired, EXISTS (
           SELECT 1 FROM admin_access_tokens token
             JOIN admin_access_token_lifetimes lifetime ON lifetime.id=token.id
            WHERE token.id=p.token_id AND token.created_by=p.actor_user_id
              AND token.workspace_id=p.workspace_id AND token.revoked_at IS NULL
              AND 'agent-config:write'=ANY(token.scopes)
              AND lifetime.expires_at > statement_timestamp()) AS token_active
           FROM agent_cli_publish_requests p
          WHERE p.id=$1 AND p.definition_id=$2 AND p.actor_user_id=$3 AND p.workspace_id=$4`,
        [requestId, definitionId, actor, workspace],
      );
      if (proposal === undefined) throw new EvaluationRedesignError("NOT_FOUND");
      await requireCliAgentWorkspace(client, definitionId, proposal.workspace_id);
      const definition = await readDefinition(client, definitionId);
      const unavailable = proposal.expired
        ? ("expired" as const)
        : !proposal.token_active ||
            definition?.current_revision_id !== proposal.current_revision_id ||
            Number(definition.generation) !== Number(proposal.expected_generation) ||
            (await readEnabledUserAppGeneration(client, definitionId)) !==
              proposal.user_app_generation
          ? ("changed" as const)
          : undefined;
      const current = await readRevision(client, proposal.current_revision_id);
      const target = await readRevision(client, proposal.target_revision_id);
      if (!current || !target) throw new EvaluationRedesignError("NOT_FOUND");
      return {
        id: proposal.id,
        definitionId,
        currentVersion: Number(current.revision),
        targetVersion: Number(target.revision),
        displayName: decodeRevisionContent(target).displayName,
        expiresAt: pgTimestamp(proposal.expires_at),
        ...(proposal.publication_reason ? { reason: proposal.publication_reason } : {}),
        ...(unavailable ? { unavailable } : {}),
      };
    });
  }

  async confirmCliPublication(actor: string, definitionId: string, requestId: string) {
    return admin(this.pool, actor, async (client) => {
      const proposal = await readCliPublishRequest(client, actor, definitionId, requestId);
      const input = {
        actorUserId: actor,
        definitionId,
        revisionId: proposal.target_revision_id,
        expectedGeneration: Number(proposal.expected_generation),
        idempotencyKey: `cli-publication:${requestId}`,
        ...(proposal.publication_reason ? { reason: proposal.publication_reason } : {}),
      };
      const command = { ...input, confirmationRequestId: requestId };
      const replay = await lockIdempotency(client, input.idempotencyKey, command);
      await readDefinition(client, definitionId, true);
      await requireCliAgentWorkspace(client, definitionId, proposal.workspace_id);
      if (replay !== undefined) return replay as StoredAgentDefinition;
      const { definition, revision } = await lockRevisionCommand(client, input, "publish");
      if (
        definition.current_revision_id !== proposal.current_revision_id ||
        (await readEnabledUserAppGeneration(client, definitionId)) !== proposal.user_app_generation
      )
        throw new PersistenceError("CONFLICT", "用户端绑定或当前发布版本已变化");
      const result = await applyAgentPublication(client, input, revision, false, true);
      await recordCommand(client, input.idempotencyKey, command, result);
      return result;
    }).catch((error: unknown) => {
      if (error instanceof EvaluationRedesignError) throw error;
      throw mapPersistenceError(error, "确认用户端 Agent 发布");
    });
  }

  async readCliOwnership(actor: string, definitionId: string) {
    return admin(this.pool, actor, async (client) => {
      const workspace = await requireCliAdministratorWorkspace(client, actor);
      const { rows } = await client.query<{ cli_workspace_id: string | null }>(
        "SELECT cli_workspace_id FROM agent_definitions WHERE id=$1",
        [definitionId],
      );
      const row = rows[0];
      if (!row) throw new EvaluationRedesignError("NOT_FOUND");
      const access =
        row.cli_workspace_id === null
          ? "unassigned"
          : row.cli_workspace_id === workspace
            ? "mine"
            : "another";
      return { access } as const;
    });
  }

  async saveCliOwnership(input: AgentDefinitionCommandInput & { assigned: boolean }) {
    return admin(this.pool, input.actorUserId, async (client) => {
      const workspace = await requireCliAdministratorWorkspace(client, input.actorUserId);
      const request = { ...input, action: "change_cli_ownership" };
      const replay = await lockIdempotency(client, input.idempotencyKey, request);
      if (replay !== undefined) return replay as StoredAgentDefinition;
      const current = await readDefinition(client, input.definitionId, true);
      if (current === undefined) throw new EvaluationRedesignError("NOT_FOUND");
      if (Number(current.generation) !== input.expectedGeneration)
        throw new GenerationConflictError(current.generation);
      // 先固定原有公开范围，再更新管理归属，避免收回或交接时改变可见性。
      const {
        rows: [row],
      } = await client.query<DefinitionRow>(
        `UPDATE agent_definitions SET runtime_public=COALESCE(runtime_public, cli_workspace_id IS NULL),
           cli_workspace_id=$2,generation=generation+1,updated_at=clock_timestamp()
         WHERE id=$1 RETURNING id,status,generation::text,current_revision_id,created_at,updated_at`,
        [input.definitionId, input.assigned ? workspace : null],
      );
      if (row === undefined) throw new AgentDefinitionAccessError();
      await client.query(
        `INSERT INTO agent_definition_audits(actor_user_id,definition_id,action,generation,reason)
         VALUES($1,$2,'availability_changed',$3,$4)`,
        [
          input.actorUserId,
          input.definitionId,
          row.generation,
          input.assigned ? "将 Agent 交给当前管理员的 CLI 空间管理" : "收回 Agent 的 CLI 管理归属",
        ],
      );
      const result = mapDefinition(row);
      await recordCommand(client, input.idempotencyKey, request, result);
      return result;
    }).catch((error: unknown) => {
      if (error instanceof EvaluationRedesignError) throw error;
      throw mapPersistenceError(error, "修改 Agent 的 CLI 管理归属");
    });
  }

  async restore(input: PublishAgentRevisionInput): Promise<StoredAgentDefinition> {
    return this.setCurrentRevision(input, "restore");
  }

  private async setCurrentRevision(
    input: PublishAgentRevisionInput,
    action: "publish" | "restore",
  ): Promise<StoredAgentDefinition> {
    const restoring = action === "restore";
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        // 发布保留既有回执摘要；恢复使用独立命令身份，不能跨操作重放。
        const request = restoring ? { ...input, action } : { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        await requireAgentManager(client, input.actorUserId);
        if (replay !== undefined) {
          // 只投影保存的结果，不读取可能已变化的 Agent，也不回放旧发布门槛字段。
          const { id, status, generation, currentRevisionId, createdAt, updatedAt } =
            replay as StoredAgentDefinition;
          return {
            id,
            status,
            generation,
            createdAt,
            updatedAt,
            ...(currentRevisionId === undefined ? {} : { currentRevisionId }),
          };
        }
        const { revision } = await lockRevisionCommand(client, input, action);
        if (input.cliWorkspaceId !== undefined)
          await requireAgentNotBoundToUserApp(client, input.definitionId);
        const result = await applyAgentPublication(client, input, revision, restoring);
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      if (error instanceof EvaluationRedesignError || error instanceof UserAppSettingsError)
        throw error;
      throw mapPersistenceError(error, restoring ? "恢复 Agent" : "发布 Agent Revision");
    }
  }

  async deactivate(input: DeactivateAgentDefinitionInput): Promise<StoredAgentDefinition> {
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
        await requireAgentManager(client, input.actorUserId);
        if (replay !== undefined) return replay as StoredAgentDefinition;
        const { definition: def } = await lockRevisionCommand(client, input, "revoke");
        if (def.current_revision_id === input.revisionId)
          await requireAgentNotBoundToUserApp(client, def.id);
        await client.query("INSERT INTO agent_revision_revocations(revision_id) VALUES($1)", [
          input.revisionId,
        ]);
        const nextStatus = def.current_revision_id === input.revisionId ? "revoked" : def.status;
        await client.query(
          "UPDATE agent_definitions SET status=$2,generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, nextStatus],
        );
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 撤销后记录缺失");
        const result = mapDefinition(row);
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,revision_id,action,generation,reason) VALUES($1,$2,$3,'revoked',$4,$5)",
          [input.actorUserId, input.definitionId, input.revisionId, row.generation, input.reason],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        await requireAgentManager(client, input.actorUserId);
        return result;
      });
    } catch (error) {
      if (error instanceof UserAppSettingsError) throw error;
      throw mapPersistenceError(error, "撤销 Agent Revision");
    }
  }
  private async changeDefinition(
    input: DeactivateAgentDefinitionInput,
    status: "disabled",
    action: "disabled",
    reason: string,
  ): Promise<StoredAgentDefinition> {
    try {
      return await admin(this.pool, input.actorUserId, async (client) => {
        const request = { ...input };
        const replay = await lockIdempotency(client, input.idempotencyKey, request);
        const def = await readDefinition(client, input.definitionId, true);
        // 归属可能在路由授权后被收回，停用和幂等重放均在行锁内复核。
        await requireCliAgentWorkspace(client, input.definitionId, input.cliWorkspaceId);
        if (replay !== undefined) return replay as StoredAgentDefinition;
        if (!def) throw new PersistenceError("CONFLICT", "Agent 不存在");
        if (Number(def.generation) !== input.expectedGeneration)
          throw new GenerationConflictError(def.generation);
        if (def.status !== "published")
          throw new PersistenceError("CONSTRAINT_VIOLATION", "只有已发布 AgentDefinition 可以停用");
        await requireAgentNotBoundToUserApp(client, def.id);
        await client.query(
          "UPDATE agent_definitions SET status=$2,generation=generation+1,updated_at=clock_timestamp() WHERE id=$1",
          [input.definitionId, status],
        );
        const row = await readDefinition(client, input.definitionId);
        if (!row) throw new TypeError("Agent 状态变更后记录缺失");
        const result = mapDefinition(row);
        await client.query(
          "INSERT INTO agent_definition_audits(actor_user_id,definition_id,action,generation,reason) VALUES($1,$2,$3,$4,$5)",
          [input.actorUserId, input.definitionId, action, row.generation, reason],
        );
        await recordCommand(client, input.idempotencyKey, request, result);
        return result;
      });
    } catch (error) {
      if (error instanceof EvaluationRedesignError || error instanceof UserAppSettingsError)
        throw error;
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
          `SELECT id,status,generation::text,current_revision_id,created_at,updated_at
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
          `SELECT d.id,d.status,d.generation::text,d.current_revision_id,d.created_at,d.updated_at FROM agent_definitions d WHERE d.status='published' ORDER BY d.id`,
        );
        const values = [];
        for (const row of result.rows) {
          if (!row.current_revision_id) continue;
          const rev = await readRevision(client, row.current_revision_id);
          if (!rev || (await revocationExists(client, rev.id))) continue;
          values.push(
            Object.freeze({
              definition: mapDefinition(row),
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
        if (await revocationExists(client, revisionId))
          throw new PersistenceError("CONSTRAINT_VIOLATION", "Agent Revision 已撤销");
        return mapRevision(rev, false);
      },
      { readOnly: true },
    );
  }
}
