import { randomBytes } from "node:crypto";
import {
  type HttpToolAdminRepository,
  type HttpTrialCommand,
  type HttpTrialClaim,
  type UnsentHttpTrial,
  type RevokeBatchCommand,
  type HttpDraftCommand,
  httpCandidateId,
  httpDraftVersion,
  type AcceptedMcpProbeTool,
  type AdminExternalToolBatchDto,
  type AdminExternalToolOverview,
  type AdminExternalToolVersionSummary,
  type AdminMcpDraftDto,
  type AdminMcpDraftSettings,
  type ControlOperatorRole,
  ExternalToolAdminError,
  type ExternalToolAdminRepositoryPort,
  type ExternalToolCommandContext,
  externalToolAccess,
} from "@hoox/admin-control";
import {
  bindHttpToolRequest,
  digestCanonical,
  type ExternalToolVersion,
  validateExternalToolVersion,
} from "@hoox/domain";
import type {
  AdminCreateHttpDraft,
  AdminHttpDraftDto,
  AdminHttpTrialResult,
  AdminHttpOverview,
} from "@hoox/protocol";
import type { QueryResultRow } from "pg";
import {
  coercedPgErrorCode,
  GenerationConflictError,
  mapPersistenceError,
  pgUniqueViolationCode,
} from "./errors.js";
import type {
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
} from "./external-tool-credential.js";
import {
  EXTERNAL_TOOL_REVOCATION_LOCK,
  insertExternalToolVersion,
} from "./external-tool-version-write.js";
import type { Pool, PoolClient } from "./postgres.js";
import { TransactionCommitUnknownError, withTransaction } from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

interface DraftRow extends QueryResultRow {
  draft_id: string;
  display_name: string;
  server_name: string;
  endpoint: string;
  timeout_ms: number;
  max_response_bytes: number;
  side_effect: AdminMcpDraftSettings["sideEffect"];
  idempotent: boolean;
  credential_configured: boolean;
  generation: string;
  batch_count: string;
  created_at: Date | string;
  updated_at: Date | string;
}
interface BatchRow extends QueryResultRow {
  batch_id: string;
  draft_id: string;
  sequence: number;
  draft_generation: string;
  display_name: string;
  source: "mcp" | "http";
  server_name: string;
  endpoint: string;
  created_by: string;
  created_at: Date | string;
}
interface VersionRow extends QueryResultRow {
  batch_id: string;
  tool_version_id: string;
  model_tool_name: string;
  remote_tool_name: string | null;
  description: string;
  input_schema_digest: string;
  timeout_ms: number;
  max_response_bytes: number;
  side_effect: AdminMcpDraftSettings["sideEffect"];
  idempotent: boolean;
  credential_configured: boolean;
  revoked_at: Date | string | null;
  revocation_reason: string | null;
}

function generatedId(prefix: "etb" | "etv"): string {
  return `${prefix}_${randomBytes(16).toString("hex")}`;
}

function mapDraft(row: DraftRow): AdminMcpDraftDto {
  return Object.freeze({
    draftId: row.draft_id,
    source: "mcp",
    displayName: row.display_name,
    serverName: row.server_name,
    endpoint: row.endpoint,
    timeoutMs: row.timeout_ms,
    maxResponseBytes: row.max_response_bytes,
    sideEffect: row.side_effect,
    idempotent: row.idempotent,
    credentialConfigured: row.credential_configured,
    generation: Number(row.generation),
    publishedBatchCount: Number(row.batch_count),
    createdAt: pgTimestamp(row.created_at),
    updatedAt: pgTimestamp(row.updated_at),
  });
}

function mapBatch(row: BatchRow, versions: readonly VersionRow[]): AdminExternalToolBatchDto {
  const tools: AdminExternalToolVersionSummary[] = versions.map((version) => ({
    toolVersionId: version.tool_version_id,
    modelToolName: version.model_tool_name,
    remoteToolName: version.remote_tool_name,
    description: version.description,
    inputSchemaDigest: version.input_schema_digest,
    timeoutMs: version.timeout_ms,
    maxResponseBytes: version.max_response_bytes,
    sideEffect: version.side_effect,
    idempotent: version.idempotent,
    credentialConfigured: version.credential_configured,
    revoked: version.revoked_at !== null,
  }));
  const revocation = versions.find((version) => version.revoked_at !== null);
  return Object.freeze({
    batchId: row.batch_id,
    draftId: row.draft_id,
    sequence: row.sequence,
    displayName: row.display_name,
    source: row.source,
    serverName: row.server_name,
    endpoint: row.endpoint,
    draftGeneration: Number(row.draft_generation),
    createdAt: pgTimestamp(row.created_at),
    createdBy: row.created_by,
    // 批次以整体为单位撤销；任一版本撤销都使整批在选择视图中不可见。
    revoked: revocation !== undefined,
    ...(revocation?.revoked_at ? { revokedAt: pgTimestamp(revocation.revoked_at) } : {}),
    ...(revocation?.revocation_reason ? { revocationReason: revocation.revocation_reason } : {}),
    tools,
  });
}

const draftColumns = `d.draft_id,d.display_name,d.server_name,d.endpoint,d.timeout_ms,d.max_response_bytes,
  d.side_effect,d.idempotent,d.credential_configured,d.generation::text,d.created_at,d.updated_at,
  (SELECT count(*) FROM external_tool_publish_batches b WHERE b.draft_id=d.draft_id)::text AS batch_count`;

const versionSelect = `SELECT bv.batch_id,v.tool_version_id,v.model_tool_name,v.remote_tool_name,v.description,
    v.input_schema_digest,v.timeout_ms,v.max_response_bytes,v.side_effect,v.idempotent,v.credential_configured,
    v.http_method AS method,v.http_spec->>'pathTemplate' AS path_template,v.http_spec->'resultPaths' AS result_paths,
    r.revoked_at,r.reason AS revocation_reason
  FROM external_tool_publish_batch_versions bv
  JOIN external_tool_versions v USING(tool_version_id)
  LEFT JOIN external_tool_revocations r USING(tool_version_id)`;

async function resolveAdmin(client: PoolClient, actorUserId: string): Promise<void> {
  await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
  const result = await client.query<{ role: ControlOperatorRole }>(
    "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active'",
    [actorUserId],
  );
  if (!externalToolAccess(result.rows[0]?.role).canRegister)
    throw new ExternalToolAdminError("NOT_AUTHORIZED", "外部工具注册与发布仅限平台管理员");
}

function translate(error: unknown, action: string): Error {
  if (error instanceof ExternalToolAdminError) return error;
  if (error instanceof TransactionCommitUnknownError)
    return new ExternalToolAdminError(
      "PUBLISH_RESULT_UNKNOWN",
      "发布结果未知，请先查询操作结果；不要自动重试。",
    );
  const code = coercedPgErrorCode(error);
  if (code === pgUniqueViolationCode)
    return new ExternalToolAdminError("CONFLICT", "对象已存在或已被并发修改");
  if (code === "42501")
    return new ExternalToolAdminError("NOT_AUTHORIZED", "外部工具注册与发布仅限平台管理员");
  return mapPersistenceError(error, action);
}

async function readDraft(
  client: PoolClient,
  draftId: string,
  lock = false,
): Promise<DraftRow | undefined> {
  if (lock)
    await client.query(
      "SELECT draft_id FROM external_tool_registration_drafts WHERE draft_id=$1 AND source='mcp' FOR UPDATE",
      [draftId],
    );
  const result = await client.query<DraftRow>(
    `SELECT ${draftColumns} FROM external_tool_registration_drafts d WHERE d.draft_id=$1 AND d.source='mcp'`,
    [draftId],
  );
  return result.rows[0];
}

async function requireDraft(
  client: PoolClient,
  draftId: string,
  expectedGeneration: number,
  lock: boolean,
): Promise<DraftRow> {
  const draft = await readDraft(client, draftId, lock);
  if (!draft) throw new ExternalToolAdminError("NOT_FOUND", "外部工具草稿不存在");
  if (Number(draft.generation) !== expectedGeneration)
    throw new GenerationConflictError(draft.generation);
  return draft;
}

async function readBatch(
  client: PoolClient,
  batchId: string,
): Promise<AdminExternalToolBatchDto | undefined> {
  const batch = await client.query<BatchRow>(
    "SELECT batch_id,draft_id,sequence,draft_generation::text,display_name,source,server_name,endpoint,created_by,created_at FROM external_tool_publish_batches WHERE batch_id=$1",
    [batchId],
  );
  const row = batch.rows[0];
  if (!row) return undefined;
  const versions = await client.query<VersionRow>(
    `${versionSelect} WHERE bv.batch_id=$1 ORDER BY v.model_tool_name`,
    [batchId],
  );
  return mapBatch(row, versions.rows);
}

function requireBatchSession(batch: AdminExternalToolBatchDto, input: RevokeBatchCommand) {
  if (batch.source === "http" && !input.adminSession)
    throw new ExternalToolAdminError("NOT_AUTHORIZED", "请在后台网页管理 HTTP 工具");
}

interface HttpRow extends DraftRow {
  http_spec: AdminHttpDraftDto["httpSpec"];
  side_effect: AdminHttpDraftDto["sideEffect"];
}
const httpColumns = `draft_id,display_name,server_name,endpoint,timeout_ms,max_response_bytes,side_effect,credential_configured,generation::text,http_spec`;
function mapHttp(row: HttpRow): AdminHttpDraftDto {
  const generation = Number(row.generation);
  return {
    draftId: row.draft_id,
    generation,
    displayName: row.display_name,
    serverName: row.server_name,
    endpoint: row.endpoint,
    timeoutMs: row.timeout_ms,
    maxResponseBytes: row.max_response_bytes,
    sideEffect: row.side_effect,
    httpSpec: row.http_spec,
    credentialConfigured: row.credential_configured,
    candidateVersionId: httpCandidateId(row.draft_id, generation),
  };
}
function fixedHttpPathValues(spec: AdminHttpDraftDto["httpSpec"]) {
  return Object.fromEntries(
    spec.parameters.flatMap((parameter) =>
      parameter.location === "path" && parameter.source === "fixed"
        ? [[parameter.name, String(parameter.value)]]
        : [],
    ),
  );
}

async function requireHttpDraft(client: PoolClient, input: HttpDraftCommand, lock = true) {
  const { rows } = await client.query<HttpRow>(
    `SELECT ${httpColumns} FROM external_tool_registration_drafts WHERE source='http' AND draft_id=$1 ${lock ? "FOR UPDATE" : ""}`,
    [input.draftId],
  );
  const row = rows[0];
  if (!row) throw new ExternalToolAdminError("NOT_FOUND", "找不到 HTTP 草稿");
  if (Number(row.generation) !== input.expectedGeneration)
    throw new GenerationConflictError(row.generation);
  return mapHttp(row);
}
function httpPublishRequest(input: HttpDraftCommand) {
  return {
    operation: "http_publish",
    draftId: input.draftId,
    generation: input.expectedGeneration,
  };
}
async function resolveHttpPublish(client: PoolClient, input: HttpDraftCommand) {
  const request = httpPublishRequest(input);
  const replay = (await lockCommand(client, input, request)) as
    | AdminExternalToolBatchDto
    | undefined;
  if (replay) {
    const batch = await readBatch(client, replay.batchId);
    if (!batch) throw new Error("HTTP 发布批次缺失");
    return batch;
  }
  const draft = await requireHttpDraft(client, input);
  const { rows } = await client.query<{ batch_id: string }>(
    "SELECT batch_id FROM external_tool_publish_batches WHERE source='http' AND NOT legacy_batch AND draft_id=$1 AND draft_generation=$2",
    [input.draftId, input.expectedGeneration],
  );
  if (rows[0]) {
    const existing = await readBatch(client, rows[0].batch_id);
    if (!existing) throw new Error("HTTP 发布批次缺失");
    if (existing.revoked) throw new ExternalToolAdminError("CONFLICT", "版本已撤销，请先更新草稿");
    await recordCommand(client, input, request, existing);
    return existing;
  }
  if (draft.httpSpec.auth.kind !== "none" && !draft.credentialConfigured)
    throw new ExternalToolAdminError("INVALID", "请先填写密钥");
  return draft;
}

async function lockCommand(
  client: PoolClient,
  context: ExternalToolCommandContext,
  request: unknown,
): Promise<unknown | undefined> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
    `external-tool-admin:${context.actorUserId}:${context.idempotencyKey}`,
  ]);
  return readCommand(client, context, request);
}

async function readCommand(
  client: PoolClient,
  context: ExternalToolCommandContext,
  request: unknown,
): Promise<unknown | undefined> {
  const found = await client.query<{ request_digest: string; response: unknown }>(
    "SELECT request_digest,response FROM external_tool_admin_commands WHERE actor_user_id=$1 AND idempotency_key=$2",
    [context.actorUserId, context.idempotencyKey],
  );
  const prior = found.rows[0];
  if (prior === undefined) {
    const claim = await client.query<{ request_digest: string }>(
      "SELECT request_digest FROM external_tool_admin_publish_claims WHERE actor_user_id=$1 AND idempotency_key=$2",
      [context.actorUserId, context.idempotencyKey],
    );
    if (claim.rows[0] !== undefined && claim.rows[0].request_digest !== digestCanonical(request))
      throw new ExternalToolAdminError("CONFLICT", "幂等键已用于不同请求");
    return undefined;
  }
  if (prior.request_digest !== digestCanonical(request))
    throw new ExternalToolAdminError("CONFLICT", "幂等键已用于不同请求");
  return prior.response;
}

async function recordCommand(
  client: PoolClient,
  context: ExternalToolCommandContext,
  request: unknown,
  response: unknown,
): Promise<void> {
  await client.query(
    "INSERT INTO external_tool_admin_commands(actor_user_id,idempotency_key,request_digest,response) VALUES($1,$2,$3,$4)",
    [
      context.actorUserId,
      context.idempotencyKey,
      digestCanonical(request),
      JSON.stringify(response),
    ],
  );
}

async function audit(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly action:
      | "draft_saved"
      | "credential_changed"
      | "probed"
      | "published"
      | "revoked"
      | "test_started"
      | "test_finished";
    readonly objectId: string;
    readonly outcome: "succeeded" | "rejected" | "failed";
    readonly reason: string;
  },
): Promise<void> {
  await client.query(
    "INSERT INTO external_tool_admin_audits(actor_user_id,action,object_id,outcome,reason) VALUES($1,$2,$3,$4,$5)",
    [input.actorUserId, input.action, input.objectId, input.outcome, input.reason.slice(0, 500)],
  );
}

function batchDisplayName(displayName: string, sequence: number): string {
  const suffix = ` v${sequence}`;
  let base = displayName;
  while (Buffer.byteLength(base + suffix, "utf8") > 200) base = base.slice(0, -1);
  return base + suffix;
}

/**
 * 外部工具管理面写路径。凭据明文只在加解密边界短暂出现：投影、幂等响应、审计与错误只含
 * credentialConfigured；幂等摘要以带密钥指纹代替凭据。
 */
export class PgExternalToolAdminRepository
  implements ExternalToolAdminRepositoryPort, HttpToolAdminRepository
{
  private readonly pool: Pool;
  private readonly versionCipher: ExternalToolCredentialCipher;
  private readonly draftCipher: ExternalToolDraftCredentialCipher;

  constructor(
    pool: Pool,
    versionCipher: ExternalToolCredentialCipher,
    draftCipher: ExternalToolDraftCredentialCipher,
  ) {
    this.pool = pool;
    this.versionCipher = versionCipher;
    this.draftCipher = draftCipher;
  }

  private async admin<T>(
    actorUserId: string,
    action: string,
    run: (client: PoolClient) => Promise<T>,
    readOnly = false,
  ): Promise<T> {
    try {
      return await withTransaction(
        this.pool,
        async (client) => {
          await resolveAdmin(client, actorUserId);
          return run(client);
        },
        readOnly ? { readOnly: true, isolationLevel: "REPEATABLE READ" } : {},
      );
    } catch (error) {
      throw translate(error, action);
    }
  }

  async requireAdmin(actorUserId: string): Promise<void> {
    await this.admin(actorUserId, "校验外部工具管理权限", async () => undefined, true);
  }

  async overview(actorUserId: string, includeHttp = false): Promise<AdminExternalToolOverview> {
    return this.admin(
      actorUserId,
      "读取外部工具注册",
      async (client) => {
        const drafts = await client.query<DraftRow>(
          `SELECT ${draftColumns} FROM external_tool_registration_drafts d WHERE d.source='mcp' ORDER BY d.updated_at DESC, d.draft_id`,
        );
        const httpDrafts = includeHttp
          ? await client.query<
              Pick<DraftRow, "draft_id" | "display_name" | "generation" | "credential_configured">
            >(
              `SELECT draft_id,display_name,generation::text,credential_configured FROM external_tool_registration_drafts WHERE source='http' ORDER BY updated_at DESC,draft_id`,
            )
          : undefined;
        const batches = await client.query<BatchRow & { legacy_batch: boolean }>(
          "SELECT batch_id,draft_id,sequence,draft_generation::text,display_name,source,server_name,endpoint,created_by,created_at,legacy_batch FROM external_tool_publish_batches ORDER BY created_at DESC, batch_id",
        );
        const versions = await client.query<VersionRow>(
          `${versionSelect} WHERE v.http_spec IS NULL OR $1::boolean ORDER BY v.model_tool_name`,
          [includeHttp],
        );
        const byBatch = new Map<string, VersionRow[]>();
        for (const row of versions.rows) {
          const list = byBatch.get(row.batch_id) ?? [];
          list.push(row);
          byBatch.set(row.batch_id, list);
        }
        return {
          drafts: drafts.rows.map(mapDraft),
          ...(httpDrafts && {
            httpDrafts: httpDrafts.rows.map((row) => ({
              draftId: row.draft_id,
              displayName: row.display_name,
              generation: Number(row.generation),
              credentialConfigured: row.credential_configured,
            })),
          }),
          batches: batches.rows
            .filter((row) => row.source === "mcp" || row.legacy_batch || byBatch.has(row.batch_id))
            .map((row) => mapBatch(row, byBatch.get(row.batch_id) ?? [])),
        };
      },
      true,
    );
  }

  async httpOverview(actorUserId: string): Promise<AdminHttpOverview> {
    return this.admin(
      actorUserId,
      "读取 HTTP 工具",
      async (client) => {
        const drafts = await client.query<HttpRow>(
          `SELECT ${httpColumns} FROM external_tool_registration_drafts WHERE source='http' ORDER BY updated_at DESC,draft_id`,
        );
        const batches = await client.query<BatchRow>(
          `SELECT batch_id,draft_id,sequence,draft_generation::text,display_name,source,server_name,endpoint,created_by,created_at FROM external_tool_publish_batches WHERE source='http' ORDER BY created_at DESC,batch_id`,
        );
        type HttpVersion = VersionRow & {
          method: AdminHttpDraftDto["httpSpec"]["method"] | null;
          path_template: string | null;
          result_paths: string[] | null;
        };
        const versions = await client.query<HttpVersion>(
          `${versionSelect} WHERE v.source='http' ORDER BY v.model_tool_name`,
        );
        const byBatch = new Map<string, HttpVersion[]>();
        for (const row of versions.rows) {
          const list = byBatch.get(row.batch_id) ?? [];
          list.push(row);
          byBatch.set(row.batch_id, list);
        }
        return {
          drafts: drafts.rows.map(mapHttp),
          batches: batches.rows.map((row) => {
            const tools = byBatch.get(row.batch_id) ?? [];
            const version = tools[0];
            return {
              ...mapBatch(row, tools),
              ...(version?.method ? { method: version.method } : {}),
              ...(version?.path_template
                ? { pathTemplate: version.path_template, resultPaths: version.result_paths ?? [] }
                : {}),
            };
          }),
        };
      },
      true,
    );
  }

  async saveHttpDraft(input: ExternalToolCommandContext & AdminCreateHttpDraft, create: boolean) {
    const request = {
      operation: create ? "http_create" : "http_update",
      draftId: input.draftId,
      generation: input.expectedGeneration,
      settings: input.settings,
    };
    return this.admin(input.actorUserId, "保存 HTTP 草稿", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminHttpDraftDto;
      const s = input.settings;
      if (!create) {
        const previous = await requireHttpDraft(client, input);
        const before = previous.httpSpec;
        if (
          previous.credentialConfigured &&
          (previous.endpoint !== s.endpoint ||
            before.pathTemplate !== s.httpSpec.pathTemplate ||
            before.method !== s.httpSpec.method ||
            digestCanonical(fixedHttpPathValues(before)) !==
              digestCanonical(fixedHttpPathValues(s.httpSpec)) ||
            digestCanonical(before.auth) !== digestCanonical(s.httpSpec.auth))
        )
          throw new ExternalToolAdminError("CONFLICT", "请先清除草稿密钥，再修改地址、方法或鉴权");
      }
      const sql = create
        ? `INSERT INTO external_tool_registration_drafts(draft_id,source,display_name,server_name,endpoint,timeout_ms,max_response_bytes,side_effect,idempotent,http_spec,created_by,updated_by)
      VALUES($1,'http',$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)`
        : `UPDATE external_tool_registration_drafts SET display_name=$2,server_name=$3,endpoint=$4,timeout_ms=$5,max_response_bytes=$6,side_effect=$7,idempotent=$8,http_spec=$9,updated_by=$10,updated_at=clock_timestamp(),generation=generation+1 WHERE draft_id=$1 AND source='http'`;
      const { rows } = await client.query<HttpRow>(`${sql} RETURNING ${httpColumns}`, [
        input.draftId,
        s.displayName,
        s.serverName,
        s.endpoint,
        s.timeoutMs,
        s.maxResponseBytes,
        s.sideEffect,
        s.sideEffect === "read_only",
        s.httpSpec,
        input.actorUserId,
      ]);
      if (!rows[0]) throw new Error("HTTP 草稿保存失败");
      const draft = mapHttp(rows[0]);
      await audit(client, {
        actorUserId: input.actorUserId,
        objectId: input.draftId,
        action: "draft_saved",
        outcome: "succeeded",
        reason: "保存 HTTP 草稿",
      });
      await recordCommand(client, input, request, draft);
      return draft;
    });
  }

  async setHttpCredential(input: HttpDraftCommand & { credential: string | null }) {
    const request = {
      operation: "http_credential",
      draftId: input.draftId,
      generation: input.expectedGeneration,
      credential:
        input.credential === null
          ? null
          : this.draftCipher.fingerprint(input.draftId, input.credential),
    };
    return this.admin(input.actorUserId, "保存 HTTP 草稿密钥", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminHttpDraftDto;
      const previous = await requireHttpDraft(client, input);
      if (previous.httpSpec.auth.kind === "none" && input.credential !== null)
        throw new ExternalToolAdminError("INVALID", "免鉴权工具不能设置密钥");
      if (previous.httpSpec.auth.kind === "bearer" && input.credential?.includes(" "))
        throw new ExternalToolAdminError("INVALID", "请只填写令牌");
      await client.query("DELETE FROM external_tool_draft_credentials WHERE draft_id=$1", [
        input.draftId,
      ]);
      if (input.credential !== null)
        await this.insertDraftCredential(client, input.draftId, input.credential);
      const { rows } = await client.query<HttpRow>(
        `UPDATE external_tool_registration_drafts SET credential_configured=$2,generation=generation+1,updated_by=$3,updated_at=clock_timestamp() WHERE draft_id=$1 AND source='http' RETURNING ${httpColumns}`,
        [input.draftId, input.credential !== null, input.actorUserId],
      );
      if (!rows[0]) throw new Error("HTTP 密钥更新失败");
      const draft = mapHttp(rows[0]);
      await audit(client, {
        actorUserId: input.actorUserId,
        objectId: input.draftId,
        action: "credential_changed",
        outcome: "succeeded",
        reason: input.credential === null ? "清除 HTTP 草稿密钥" : "设置 HTTP 草稿密钥",
      });
      await recordCommand(client, input, request, draft);
      return draft;
    });
  }

  private async resolveHttpTrial(client: PoolClient, input: HttpTrialCommand, lock: boolean) {
    const request = {
      operation: "http_trial",
      draftId: input.draftId,
      generation: input.expectedGeneration,
      confirmWrite: input.confirmWrite,
      arguments: this.draftCipher.fingerprint(input.draftId, digestCanonical(input.arguments)),
    };
    const read = lock ? lockCommand : readCommand;
    const replay = (await read(client, input, request)) as { trialId: string } | undefined;
    if (replay) {
      const { rows } = await client.query<{ reason: string }>(
        "SELECT reason FROM external_tool_admin_audits WHERE actor_user_id=$1 AND object_id=$2 AND action='test_finished' ORDER BY audit_id DESC LIMIT 1",
        [input.actorUserId, replay.trialId],
      );
      const result: Pick<AdminHttpTrialResult, "status" | "durationMs" | "failure"> = rows[0]
        ? JSON.parse(rows[0].reason)
        : { status: "unknown", durationMs: 0, failure: { code: "EXTERNAL_TOOL_RESULT_UNKNOWN" } };
      return {
        replay: {
          status: result.status,
          durationMs: result.durationMs,
          replayed: true,
          ...(result.failure ? { failure: result.failure } : {}),
        },
      };
    }
    const draft = await requireHttpDraft(client, input, lock);
    if (draft.sideEffect === "write" && input.confirmWrite !== true)
      throw new ExternalToolAdminError("INVALID", "请先确认写入");
    if (draft.httpSpec.auth.kind !== "none" && !draft.credentialConfigured)
      throw new ExternalToolAdminError("INVALID", "请先填写密钥");
    try {
      bindHttpToolRequest(draft.endpoint, draft.httpSpec, input.arguments);
    } catch {
      throw new ExternalToolAdminError("INVALID", "请检查试用参数", {
        path: "arguments",
        code: "EXTERNAL_TOOL_INVALID_ARGUMENTS",
      });
    }
    return { draft, request };
  }

  async prepareHttpTrial(input: HttpTrialCommand) {
    return this.admin(
      input.actorUserId,
      "检查 HTTP 试用",
      async (client) => {
        const state = await this.resolveHttpTrial(client, input, false);
        if (state.replay) return { replay: state.replay };
        const { endpoint, timeoutMs } = state.draft;
        return { endpoint, timeoutMs };
      },
      true,
    );
  }

  async claimHttpTrial(
    input: HttpTrialCommand,
    notSent?: UnsentHttpTrial,
  ): Promise<HttpTrialClaim> {
    return this.admin(input.actorUserId, "开始 HTTP 试用", async (client) => {
      const state = await this.resolveHttpTrial(client, input, true);
      if (state.replay) return { replay: state.replay };
      const { draft, request } = state;
      const trialId = `trial_${randomBytes(16).toString("hex")}`;
      // 先提交唯一回执，再交给唯一的发送者。没有结束审计时只报告未知，永不重新认领。
      await recordCommand(client, input, request, { trialId });
      await audit(client, {
        actorUserId: input.actorUserId,
        objectId: trialId,
        action: "test_started",
        outcome: notSent ? "rejected" : "succeeded",
        reason: `HTTP ${draft.draftId} ${draft.generation}`,
      });
      if (notSent) {
        const result = {
          status: notSent.status,
          durationMs: notSent.durationMs,
          failure: notSent.failure,
        };
        await audit(client, {
          actorUserId: input.actorUserId,
          objectId: trialId,
          action: "test_finished",
          outcome: "rejected",
          reason: JSON.stringify(result),
        });
        return { replay: result };
      }
      const tool = httpDraftVersion(draft.draftId, draft.generation, draft);
      if (draft.httpSpec.auth.kind === "none") return { trialId, tool };
      return { trialId, tool, credential: await this.readDraftCredential(client, input.draftId) };
    });
  }
  async finishHttpTrial(
    actorUserId: string,
    trialId: string,
    status: AdminHttpTrialResult["status"],
    durationMs: number,
    failure?: AdminHttpTrialResult["failure"],
  ) {
    await this.admin(actorUserId, "结束 HTTP 试用", (client) =>
      audit(client, {
        actorUserId,
        objectId: trialId,
        action: "test_finished",
        outcome:
          status === "success" || status === "withheld"
            ? "succeeded"
            : status === "unknown"
              ? "failed"
              : "rejected",
        reason: JSON.stringify({
          status,
          durationMs,
          ...(failure ? { failure: { code: failure.code, httpStatus: failure.httpStatus } } : {}),
        }),
      }),
    );
  }

  async prepareHttpPublish(input: HttpDraftCommand) {
    return this.admin(input.actorUserId, "读取 HTTP 发布配置", (client) =>
      resolveHttpPublish(client, input),
    );
  }
  async publishHttpBatch(input: HttpDraftCommand) {
    const request = httpPublishRequest(input);
    return this.admin(input.actorUserId, "发布 HTTP 工具", async (client) => {
      const draft = await resolveHttpPublish(client, input);
      if ("batchId" in draft) return draft;
      const version = httpDraftVersion(draft.draftId, draft.generation, draft);
      const credential =
        draft.httpSpec.auth.kind === "none"
          ? undefined
          : await this.readDraftCredential(client, draft.draftId);
      const batchId = generatedId("etb");
      const seq = await client.query<{ sequence: number }>(
        "SELECT COALESCE(max(sequence),0)+1 AS sequence FROM external_tool_publish_batches WHERE draft_id=$1",
        [input.draftId],
      );
      const sequence = Number(seq.rows[0]?.sequence ?? 1);
      await client.query(
        `INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by)
        VALUES($1,$2,$3,$4,$5,'http',$6,$7,$8)`,
        [
          batchId,
          input.draftId,
          sequence,
          draft.generation,
          batchDisplayName(draft.displayName, sequence),
          draft.serverName,
          draft.endpoint,
          input.actorUserId,
        ],
      );
      await insertExternalToolVersion(
        client,
        input.actorUserId,
        version,
        credential,
        this.versionCipher,
      );
      await client.query(
        "INSERT INTO external_tool_publish_batch_versions(batch_id,tool_version_id) VALUES($1,$2)",
        [batchId, version.toolVersionId],
      );
      const batch = await readBatch(client, batchId);
      if (!batch) throw new Error("HTTP 发布批次缺失");
      await recordCommand(client, input, request, batch);
      await audit(client, {
        actorUserId: input.actorUserId,
        objectId: batchId,
        action: "published",
        outcome: "succeeded",
        reason: "发布 HTTP 工具",
      });
      return batch;
    });
  }

  async createMcpDraft(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly settings: AdminMcpDraftSettings;
      readonly credential?: string;
    },
  ): Promise<AdminMcpDraftDto> {
    const request = {
      operation: "create_mcp_draft",
      draftId: input.draftId,
      settings: input.settings,
      credential:
        input.credential === undefined
          ? null
          : this.draftCipher.fingerprint(input.draftId, input.credential),
    };
    return this.admin(input.actorUserId, "保存外部工具草稿", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminMcpDraftDto;
      const s = input.settings;
      await client.query(
        `INSERT INTO external_tool_registration_drafts(draft_id,source,display_name,server_name,endpoint,timeout_ms,max_response_bytes,side_effect,idempotent,credential_configured,generation,created_by,updated_by)
         VALUES($1,'mcp',$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$10)`,
        [
          input.draftId,
          s.displayName,
          s.serverName,
          s.endpoint,
          s.timeoutMs,
          s.maxResponseBytes,
          s.sideEffect,
          s.idempotent,
          input.credential !== undefined,
          input.actorUserId,
        ],
      );
      if (input.credential !== undefined) {
        await this.insertDraftCredential(client, input.draftId, input.credential);
        await audit(client, {
          actorUserId: input.actorUserId,
          action: "credential_changed",
          objectId: input.draftId,
          outcome: "succeeded",
          reason: "写入草稿凭据",
        });
      }
      await audit(client, {
        actorUserId: input.actorUserId,
        action: "draft_saved",
        objectId: input.draftId,
        outcome: "succeeded",
        reason: "创建 MCP Server 草稿",
      });
      const row = await readDraft(client, input.draftId);
      if (!row) throw new TypeError("外部工具草稿写入后缺失");
      const result = mapDraft(row);
      await recordCommand(client, input, request, result);
      return result;
    });
  }

  async updateMcpDraft(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly expectedGeneration: number;
      readonly settings: AdminMcpDraftSettings;
    },
  ): Promise<AdminMcpDraftDto> {
    const request = {
      operation: "update_mcp_draft",
      draftId: input.draftId,
      expectedGeneration: input.expectedGeneration,
      settings: input.settings,
    };
    return this.admin(input.actorUserId, "更新外部工具草稿", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminMcpDraftDto;
      const previous = await requireDraft(client, input.draftId, input.expectedGeneration, true);
      const s = input.settings;
      // 探测会随请求发送凭据；改地址前必须先清除旧凭据，不允许跨端点转送。
      if (previous.credential_configured && previous.endpoint !== s.endpoint)
        throw new ExternalToolAdminError("CONFLICT", "请先清除草稿凭据，再修改 MCP Server 地址");
      await client.query(
        `UPDATE external_tool_registration_drafts SET display_name=$2,server_name=$3,endpoint=$4,timeout_ms=$5,
           max_response_bytes=$6,side_effect=$7,idempotent=$8,generation=generation+1,updated_by=$9,updated_at=clock_timestamp()
         WHERE draft_id=$1 AND source='mcp'`,
        [
          input.draftId,
          s.displayName,
          s.serverName,
          s.endpoint,
          s.timeoutMs,
          s.maxResponseBytes,
          s.sideEffect,
          s.idempotent,
          input.actorUserId,
        ],
      );
      await audit(client, {
        actorUserId: input.actorUserId,
        action: "draft_saved",
        objectId: input.draftId,
        outcome: "succeeded",
        reason: "更新 MCP Server 草稿",
      });
      const row = await readDraft(client, input.draftId);
      if (!row) throw new TypeError("外部工具草稿更新后缺失");
      const result = mapDraft(row);
      await recordCommand(client, input, request, result);
      return result;
    });
  }

  async setDraftCredential(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly expectedGeneration: number;
      readonly credential: string | null;
    },
  ): Promise<AdminMcpDraftDto> {
    const request = {
      operation: "set_draft_credential",
      draftId: input.draftId,
      expectedGeneration: input.expectedGeneration,
      credential:
        input.credential === null
          ? null
          : this.draftCipher.fingerprint(input.draftId, input.credential),
    };
    return this.admin(input.actorUserId, "写入外部工具草稿凭据", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminMcpDraftDto;
      await requireDraft(client, input.draftId, input.expectedGeneration, true);
      await client.query("DELETE FROM external_tool_draft_credentials WHERE draft_id=$1", [
        input.draftId,
      ]);
      if (input.credential !== null)
        await this.insertDraftCredential(client, input.draftId, input.credential);
      await client.query(
        "UPDATE external_tool_registration_drafts SET credential_configured=$2,generation=generation+1,updated_by=$3,updated_at=clock_timestamp() WHERE draft_id=$1 AND source='mcp'",
        [input.draftId, input.credential !== null, input.actorUserId],
      );
      await audit(client, {
        actorUserId: input.actorUserId,
        action: "credential_changed",
        objectId: input.draftId,
        outcome: "succeeded",
        reason: input.credential === null ? "清除草稿凭据" : "写入草稿凭据",
      });
      const row = await readDraft(client, input.draftId);
      if (!row) throw new TypeError("外部工具草稿凭据更新后缺失");
      const result = mapDraft(row);
      await recordCommand(client, input, request, result);
      return result;
    });
  }

  async loadDraftForProbe(input: {
    readonly actorUserId: string;
    readonly draftId: string;
    readonly expectedGeneration: number;
  }): Promise<{ readonly draft: AdminMcpDraftDto; readonly credential?: string }> {
    return this.admin(
      input.actorUserId,
      "读取外部工具草稿",
      async (client) => {
        const row = await requireDraft(client, input.draftId, input.expectedGeneration, false);
        const draft = mapDraft(row);
        if (!row.credential_configured) return { draft };
        const credential = await this.readDraftCredential(client, input.draftId);
        return { draft, credential };
      },
      true,
    );
  }

  async withPublishClaim(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly expectedGeneration: number;
    },
    execute: (leaseOwner: string) => Promise<AdminExternalToolBatchDto>,
  ): Promise<AdminExternalToolBatchDto> {
    const request = publishRequest(input);
    const requestDigest = digestCanonical(request);
    const owner = randomBytes(16).toString("hex");
    const waitUntil = Date.now() + 170_000;
    let acquired = false;

    while (!acquired) {
      const claim = await this.admin(input.actorUserId, "协调外部工具发布", async (client) => {
        const replay = await lockCommand(client, input, request);
        if (replay !== undefined)
          return { kind: "completed" as const, result: replay as AdminExternalToolBatchDto };
        const inserted = await client.query(
          `INSERT INTO external_tool_admin_publish_claims
             (actor_user_id,idempotency_key,request_digest,lease_owner,lease_expires_at)
           VALUES($1,$2,$3,$4,clock_timestamp()+interval '150 seconds')
           ON CONFLICT(actor_user_id,idempotency_key) DO NOTHING RETURNING lease_owner`,
          [input.actorUserId, input.idempotencyKey, requestDigest, owner],
        );
        if (inserted.rowCount === 1) return { kind: "acquired" as const };
        const current = await client.query<{
          request_digest: string;
          expired: boolean;
        }>(
          `SELECT request_digest,lease_expires_at <= clock_timestamp() AS expired FROM external_tool_admin_publish_claims
            WHERE actor_user_id=$1 AND idempotency_key=$2 FOR UPDATE`,
          [input.actorUserId, input.idempotencyKey],
        );
        const row = current.rows[0];
        if (!row) return { kind: "retry" as const };
        if (row.request_digest !== requestDigest)
          throw new ExternalToolAdminError("CONFLICT", "幂等键已用于不同请求");
        if (row.expired) {
          await client.query(
            `UPDATE external_tool_admin_publish_claims
                SET lease_owner=$3,lease_expires_at=clock_timestamp()+interval '150 seconds'
              WHERE actor_user_id=$1 AND idempotency_key=$2`,
            [input.actorUserId, input.idempotencyKey, owner],
          );
          return { kind: "acquired" as const };
        }
        return { kind: "waiting" as const };
      });
      if (claim.kind === "completed") return claim.result;
      acquired = claim.kind === "acquired";
      if (!acquired) {
        if (Date.now() >= waitUntil)
          throw new ExternalToolAdminError(
            "PUBLISH_RESULT_UNKNOWN",
            "同一发布请求仍在处理中；请使用相同幂等键查询或重试",
          );
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    let resultUnknown = false;
    try {
      return await execute(owner);
    } catch (error) {
      resultUnknown =
        error instanceof ExternalToolAdminError && error.code === "PUBLISH_RESULT_UNKNOWN";
      throw error;
    } finally {
      // 未知结果保留租约等待对账；明确失败只释放执行权，保留摘要以拒绝异请求复用键。
      try {
        if (!resultUnknown)
          await this.admin(input.actorUserId, "结算外部工具发布协调", async (client) => {
            await client.query(
              `UPDATE external_tool_admin_publish_claims SET lease_expires_at=clock_timestamp()
              WHERE actor_user_id=$1 AND idempotency_key=$2 AND lease_owner=$3`,
              [input.actorUserId, input.idempotencyKey, owner],
            );
          });
      } catch {
        // 保留租约作为崩溃恢复边界。
      }
    }
  }

  async replayPublish(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly expectedGeneration: number;
    },
  ): Promise<AdminExternalToolBatchDto | undefined> {
    return this.admin(
      input.actorUserId,
      "读取外部工具发布结果",
      async (client) =>
        (await readCommand(client, input, publishRequest(input))) as
          | AdminExternalToolBatchDto
          | undefined,
      true,
    );
  }

  async recordProbeAudit(input: {
    readonly actorUserId: string;
    readonly draftId: string;
    readonly action: "probed" | "published";
    readonly outcome: "succeeded" | "rejected" | "failed";
    readonly reason: string;
  }): Promise<void> {
    await this.admin(input.actorUserId, "写入外部工具审计", async (client) => {
      await audit(client, { ...input, objectId: input.draftId });
    });
  }

  async publishMcpBatch(
    input: ExternalToolCommandContext & {
      readonly draftId: string;
      readonly expectedGeneration: number;
      readonly tools: readonly AcceptedMcpProbeTool[];
      readonly leaseOwner: string;
    },
  ): Promise<AdminExternalToolBatchDto> {
    const request = publishRequest(input);
    return this.admin(input.actorUserId, "发布外部工具批次", async (client) => {
      const replay = await lockCommand(client, input, request);
      if (replay !== undefined) return replay as AdminExternalToolBatchDto;
      // 租约被超时接管后，旧执行者不得提交；声明行锁与发布事务一起持有至 COMMIT。
      const claim = await client.query<{ lease_owner: string }>(
        `SELECT lease_owner FROM external_tool_admin_publish_claims
          WHERE actor_user_id=$1 AND idempotency_key=$2 AND request_digest=$3 FOR UPDATE`,
        [input.actorUserId, input.idempotencyKey, digestCanonical(request)],
      );
      if (claim.rows[0]?.lease_owner !== input.leaseOwner)
        throw new ExternalToolAdminError("CONFLICT", "发布已被接管，请使用原幂等键重试");
      // 锁住草稿并复核 generation：探测期间草稿或凭据被修改时整批放弃。
      const draft = await requireDraft(client, input.draftId, input.expectedGeneration, true);
      if (input.tools.length === 0 || input.tools.length > 64)
        throw new ExternalToolAdminError("PUBLISH_REJECTED", "工具数量必须在 1 到 64 之间");
      if (new Set(input.tools.map((tool) => tool.modelToolName)).size !== input.tools.length)
        throw new ExternalToolAdminError("PUBLISH_REJECTED", "多个工具转换后名称冲突，整批未发布");
      const credential = draft.credential_configured
        ? await this.readDraftCredential(client, input.draftId)
        : undefined;
      const batchId = generatedId("etb");
      // 先在内存中完成全部版本校验，任一不合规都不会写入任何行。
      const versions: ExternalToolVersion[] = input.tools.map((tool) => {
        try {
          return validateExternalToolVersion({
            toolVersionId: generatedId("etv"),
            source: "mcp",
            resultPolicy: "content",
            endpoint: draft.endpoint,
            modelToolName: tool.modelToolName,
            remoteToolName: tool.remoteToolName,
            description: tool.description,
            inputSchema: tool.inputSchema,
            inputSchemaDigest: tool.inputSchemaDigest,
            timeoutMs: draft.timeout_ms,
            maxResponseBytes: draft.max_response_bytes,
            sideEffect: draft.side_effect,
            idempotent: draft.idempotent,
            credentialRef: credential === undefined ? null : batchId,
          });
        } catch {
          throw new ExternalToolAdminError(
            "PUBLISH_REJECTED",
            "工具定义未通过平台校验，整批未发布",
          );
        }
      });
      const next = await client.query<{ sequence: number }>(
        "SELECT COALESCE(max(sequence),0)+1 AS sequence FROM external_tool_publish_batches WHERE draft_id=$1",
        [input.draftId],
      );
      const sequence = Number(next.rows[0]?.sequence ?? 1);
      await client.query(
        `INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by)
         VALUES($1,$2,$3,$4,$5,'mcp',$6,$7,$8)`,
        [
          batchId,
          input.draftId,
          sequence,
          draft.generation,
          batchDisplayName(draft.display_name, sequence),
          draft.server_name,
          draft.endpoint,
          input.actorUserId,
        ],
      );
      for (const version of versions) {
        await insertExternalToolVersion(
          client,
          input.actorUserId,
          version,
          credential,
          this.versionCipher,
        );
        await client.query(
          "INSERT INTO external_tool_publish_batch_versions(batch_id,tool_version_id) VALUES($1,$2)",
          [batchId, version.toolVersionId],
        );
      }
      await audit(client, {
        actorUserId: input.actorUserId,
        action: "published",
        objectId: batchId,
        outcome: "succeeded",
        reason: `发布草稿 ${input.draftId} 的 ${versions.length} 个工具`,
      });
      const result = await readBatch(client, batchId);
      if (!result) throw new TypeError("外部工具批次写入后缺失");
      await recordCommand(client, input, request, result);
      return result;
    });
  }

  async revokeBatch(input: RevokeBatchCommand): Promise<AdminExternalToolBatchDto> {
    const request = { operation: "revoke_batch", batchId: input.batchId, reason: input.reason };
    return this.admin(input.actorUserId, "撤销外部工具批次", async (client) => {
      const replay = (await lockCommand(client, input, request)) as
        | AdminExternalToolBatchDto
        | undefined;
      if (replay) {
        requireBatchSession(replay, input);
        return replay;
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        EXTERNAL_TOOL_REVOCATION_LOCK,
      ]);
      const current = await readBatch(client, input.batchId);
      if (!current) throw new ExternalToolAdminError("NOT_FOUND", "外部工具批次不存在");
      requireBatchSession(current, input);
      if (current.revoked) throw new ExternalToolAdminError("CONFLICT", "该批次已撤销");
      await client.query(
        `INSERT INTO external_tool_revocations(tool_version_id,reason,actor_user_id)
         SELECT tool_version_id,$2,$3 FROM external_tool_publish_batch_versions WHERE batch_id=$1`,
        [input.batchId, input.reason, input.actorUserId],
      );
      await audit(client, {
        actorUserId: input.actorUserId,
        action: "revoked",
        objectId: input.batchId,
        outcome: "succeeded",
        reason: input.reason,
      });
      const result = await readBatch(client, input.batchId);
      if (!result) throw new TypeError("外部工具批次撤销后缺失");
      await recordCommand(client, input, request, result);
      return result;
    });
  }

  private async insertDraftCredential(
    client: PoolClient,
    draftId: string,
    credential: string,
  ): Promise<void> {
    const encrypted = this.draftCipher.encrypt(draftId, credential);
    await client.query(
      "INSERT INTO external_tool_draft_credentials(draft_id,cipher_version,nonce,ciphertext,auth_tag) VALUES($1,$2,$3,$4,$5)",
      [draftId, encrypted.version, encrypted.nonce, encrypted.ciphertext, encrypted.authTag],
    );
  }

  private async readDraftCredential(client: PoolClient, draftId: string): Promise<string> {
    const result = await client.query<{
      cipher_version: number;
      nonce: string;
      ciphertext: string;
      auth_tag: string;
    }>(
      "SELECT cipher_version,nonce,ciphertext,auth_tag FROM external_tool_draft_credentials WHERE draft_id=$1",
      [draftId],
    );
    const row = result.rows[0];
    if (!row) throw new ExternalToolAdminError("PROBE_UNAVAILABLE", "草稿凭据缺失，请重新写入凭据");
    try {
      return this.draftCipher.decrypt(draftId, {
        version: row.cipher_version as 1,
        nonce: row.nonce,
        ciphertext: row.ciphertext,
        authTag: row.auth_tag,
      });
    } catch {
      // 解密失败只返回受控文案，不携带密文或底层异常。
      throw new ExternalToolAdminError("PROBE_UNAVAILABLE", "草稿凭据无法解密，请重新写入凭据");
    }
  }
}

function publishRequest(input: {
  readonly draftId: string;
  readonly expectedGeneration: number;
}): unknown {
  return {
    operation: "publish_mcp_batch",
    draftId: input.draftId,
    expectedGeneration: input.expectedGeneration,
  };
}
