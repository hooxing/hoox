import { createHash, randomUUID } from "node:crypto";
import {
  assertEvaluationArguments,
  type CliRunAccess,
  EvaluationRedesignError,
  evaluationCaseJudgement,
  evaluationFieldError,
  judgementHasIssue,
  priorTurnsUnavailableMessage,
  validateEvaluationAssertions,
  validateEvaluationScoreRubrics,
} from "@hoox/admin-control";
import {
  type EvaluationAssertion,
  type EvaluationCase,
  type EvaluationCaseJudgement,
  type EvaluationCaseSource,
  type EvaluationCaseSourceOrigin,
  type EvaluationImportAttachmentPreview,
  type EvaluationImportCaseRequest,
  type EvaluationImportCaseResult,
  type EvaluationImportFailure,
  type EvaluationImportPreview,
  type EvaluationImportSourceRunItem,
  type EvaluationImportSourceRunPage,
  type EvaluationImportSourceRunsQuery,
  type EvaluationImportTurnItem,
  type EvaluationPriorTurn,
  type EvaluationProtectedCopyAttachment,
  type EvaluationRedesignAssertion,
  type EvaluationRedesignRequest,
  evaluationPriorTurnLimits,
  type RunScreeningDetail,
} from "@hoox/protocol";
import { readFileReferences } from "@hoox/protocol/file-references";
import {
  attachmentReferencesFromUserPrompt,
  stripAttachmentsFromUserFacingPrompt,
} from "@hoox/resource";
import type { QueryResultRow } from "pg";
import { cliRunAccessPredicate, setCliRunAccess } from "./cli-user-app-run-scope.js";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { evaluationProtectedCopyObjectKey } from "./evaluation-attachment-store.js";
import type { EvaluationAttachmentProxyPort } from "./pg-evaluation-attachment-proxy.js";
import { readEvaluationReviewerRubric } from "./pg-evaluation-reviewer-config.js";
import { projectRunScreening } from "./pg-run-screening.js";
import {
  type Pool,
  type PoolClient,
  TransactionCommitUnknownError,
  withTransaction,
} from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

const maximumAssistantSnippetLength = 200;
const defaultSourceLimit = 25;
const maximumSourceLimit = 100;
const maximumImportAttachments = 20;
export const DEFAULT_IMPORTED_CASE_NAME = "真实对话导入用例";

interface RunDirectoryRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly run_id: string;
  readonly thread_id: string;
  readonly thread_title: string | null;
  readonly user_input: string | null;
  readonly status: string;
  readonly created_at: Date | string;
  readonly agent_definition_id: string | null;
  readonly agent_revision_id: string | null;
  readonly origin: string | null;
  readonly latest_attempt_id: string | null;
}

interface ImportAttachmentRow extends QueryResultRow {
  readonly resource_id: string;
  readonly resource_version_id: string;
  readonly name: string;
  readonly media_type: string;
  readonly size_bytes: string;
  readonly sha256: string;
  readonly incarnation_id: string;
  readonly physical_object_key: string;
  readonly attachment_ordinal: string | null;
}

interface EventContentRow extends QueryResultRow {
  readonly kind: string;
  readonly payload: unknown;
}

export interface PreparedProtectedAttachmentCopy {
  readonly commandId: string;
  readonly commandToken: string;
  readonly copyId: string;
  readonly incarnationId: string;
  readonly physicalObjectKey: string;
  readonly sourceResourceId: string;
  readonly sourceVersionId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly sourceRunId: string;
  readonly sourceAuditId: string;
}

export async function requireActiveEvaluationAdmin(
  client: PoolClient,
  actorUserId: string,
): Promise<void> {
  if (!(await resolveActiveEvaluationContentAccess(client, actorUserId))) {
    throw new EvaluationImportForbidden(
      "CONSTRAINT_VIOLATION",
      "仅具备 run_content.read 权限的 active admin 可访问真实对话评测导入",
    );
  }
}

export async function resolveEvaluationActorRole(
  client: PoolClient,
  actorUserId: string,
): Promise<"admin" | "operator" | undefined> {
  await client.query("SELECT set_config('app.user_id', $1, true)", [actorUserId]);
  const result = await client.query<{ readonly role: string }>(
    `SELECT role
       FROM platform_control_operators
      WHERE user_id = $1
        AND status = 'active'`,
    [actorUserId],
  );
  const role = result.rows[0]?.role;
  if (role === "admin" || role === "operator") return role;
  return undefined;
}

export class EvaluationImportForbidden extends PersistenceError {}

/** 单条运行无法导入的原因；批量导入逐条返回，单条入口仍按 PersistenceError 处理。 */
export class EvaluationImportItemError extends PersistenceError {
  constructor(
    readonly reason: EvaluationImportFailure,
    message: string,
    code: "CONSTRAINT_VIOLATION" | "UNAVAILABLE" = "CONSTRAINT_VIOLATION",
    readonly errors?: readonly EvaluationImportFieldError[],
  ) {
    super(code, message);
  }
}

export interface EvaluationImportFieldError {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** 要的轮数超过现有轮数时整条失败，并告诉使用者最多能带几轮。 */
export function priorTurnsUnavailable(available: number, locale?: "zh" | "en") {
  const message = priorTurnsUnavailableMessage(available, locale);
  return new EvaluationImportItemError("prior_turns_unavailable", message, undefined, [
    { path: "/priorTurnCount", code: "PRIOR_TURNS_UNAVAILABLE", message },
  ]);
}

/** 同一评测集里已有这条运行；不是失败，批量导入据此跳过。 */
export class EvaluationCaseAlreadyImported extends Error {
  constructor(readonly caseId: string) {
    super("evaluation_case_already_imported");
  }
}

/** 严格要求平台 admin 与其对应的 user_accounts 均为 active，不再把缺失账号视为有效。 */
export async function resolveActiveEvaluationContentAccess(
  client: PoolClient,
  actorUserId: string,
): Promise<boolean> {
  await client.query("SELECT set_config('app.user_id', $1, true)", [actorUserId]);
  const result = await client.query<{ readonly allowed: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM platform_control_operators actor
         JOIN user_accounts account
           ON account.user_id = actor.user_id
          AND account.status = 'active'
        WHERE actor.user_id = $1
          AND actor.status = 'active'
          AND actor.role = 'admin'
     ) AS allowed`,
    [actorUserId],
  );
  return result.rows[0]?.allowed === true;
}

function cleanUserInputText(rawInputText: string): string {
  const withoutAttachments = stripAttachmentsFromUserFacingPrompt(rawInputText);
  return readFileReferences(withoutAttachments).text;
}

function summarizeInputPreview(rawInputText: string | null): string | null {
  if (rawInputText === null) return null;
  const cleaned = cleanUserInputText(rawInputText).trim();
  if (cleaned.length <= 240) return cleaned;
  return `${cleaned.slice(0, 240)}...`;
}

function parseSourceCursor(
  cursor: string | undefined,
): { readonly createdAt: string; readonly runId: string } | undefined {
  if (cursor === undefined) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      readonly createdAt?: unknown;
      readonly runId?: unknown;
    };
    if (
      typeof decoded.createdAt !== "string" ||
      Number.isNaN(Date.parse(decoded.createdAt)) ||
      typeof decoded.runId !== "string" ||
      decoded.runId.length === 0
    ) {
      throw new Error("invalid cursor");
    }
    return { createdAt: decoded.createdAt, runId: decoded.runId };
  } catch {
    throw new PersistenceError("CONSTRAINT_VIOLATION", "真实对话筛选游标无效");
  }
}

function encodeSourceCursor(createdAt: string, runId: string): string {
  return Buffer.from(JSON.stringify({ createdAt, runId }), "utf8").toString("base64url");
}

function assertFormalOrigin(origin: string | null): EvaluationCaseSourceOrigin {
  if (origin === "normal" || origin === "api") return origin;
  throw new PersistenceError(
    "CONSTRAINT_VIOLATION",
    "仅支持从 formal（normal / api）真实对话导入，不得导入 evaluation 或 playground 来源",
  );
}

/** 仅按服务端结构化 receipt 中的 ordinal 排序，绝不采信用户正文里的文件路径顺序或路径本身。 */
function sortStructuredAttachments(
  rows: readonly ImportAttachmentRow[],
): readonly ImportAttachmentRow[] {
  return [...rows].sort((left, right) => {
    const leftOrd =
      left.attachment_ordinal === null ? Number.MAX_SAFE_INTEGER : Number(left.attachment_ordinal);
    const rightOrd =
      right.attachment_ordinal === null
        ? Number.MAX_SAFE_INTEGER
        : Number(right.attachment_ordinal);
    if (leftOrd !== rightOrd) return leftOrd - rightOrd;
    const byResource = left.resource_id.localeCompare(right.resource_id);
    return byResource !== 0
      ? byResource
      : left.resource_version_id.localeCompare(right.resource_version_id);
  });
}

function assertPromptAttachmentsMatchStructuredFacts(
  rawInputText: string,
  structuredRows: readonly ImportAttachmentRow[],
): void {
  const promptRefs = attachmentReferencesFromUserPrompt(rawInputText);
  if (promptRefs.length === 0) return;
  const available = new Set(
    structuredRows.map((row) => `${row.resource_id}\0${row.resource_version_id}`),
  );
  for (const ref of promptRefs) {
    if (!available.has(`${ref.resourceId}\0${ref.versionId}`)) {
      throw new EvaluationImportItemError(
        "attachments_unavailable",
        `源对话引用的附件 ${ref.resourceId}/${ref.versionId} 缺少服务端结构化记录或已不可用，无法复制`,
      );
    }
  }
}

function extractAssistantReplyFromEvents(rows: readonly EventContentRow[]): string | undefined {
  let activeDeltas: string[] = [];
  let completedReply = "";
  for (const row of rows) {
    if (row.kind !== "agent_event" || typeof row.payload !== "object" || row.payload === null) {
      continue;
    }
    const payload = row.payload as Readonly<Record<string, unknown>>;
    if (payload.type === "message.delta" && typeof payload.delta === "string") {
      activeDeltas.push(payload.delta);
      continue;
    }
    if (payload.type === "message.completed") {
      const stopReason = payload.stopReason;
      if (stopReason === "toolUse") {
        activeDeltas = [];
        continue;
      }
      if (typeof payload.text === "string" && payload.text.trim().length > 0) {
        completedReply = payload.text;
      } else if (activeDeltas.length > 0) {
        completedReply = activeDeltas.join("");
      }
      activeDeltas = [];
    }
  }
  const finalReply = (completedReply || activeDeltas.join("")).trim();
  if (finalReply.length === 0) return undefined;
  return finalReply.length <= 65_536 ? finalReply : finalReply.slice(0, 65_536);
}

function terminalFailureCode(rows: readonly EventContentRow[]): string | undefined {
  for (const { kind, payload } of [...rows].reverse()) {
    if (kind !== "attempt_state_changed" || typeof payload !== "object" || payload === null)
      continue;
    const { code } = payload as Readonly<Record<string, unknown>>;
    if (typeof code === "string") return code;
  }
  return undefined;
}

async function writeImportAudit(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly tenantId: string | null;
    readonly runId: string | null;
    readonly attemptId: string | null;
    readonly returnedRunCount: number;
    readonly summary: Readonly<Record<string, unknown>>;
  },
): Promise<string> {
  const auditId = `eval_audit_${randomUUID()}`;
  await client.query(
    `INSERT INTO admin_run_content_access_audits(
       audit_id, actor_user_id, tenant_id, run_id, attempt_id, query_summary, returned_run_count
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      auditId,
      input.actorUserId,
      input.tenantId,
      input.runId,
      input.attemptId,
      JSON.stringify(input.summary),
      input.returnedRunCount,
    ],
  );
  return auditId;
}

/** 前文每一轮各是一条真实运行；读取带前文的题目时，每条都要留下审计。 */
export function evaluationAuditSources<
  T extends Pick<EvaluationCaseSource, "tenantId" | "runId" | "threadId">,
>(source: T, priorTurns: readonly Pick<EvaluationPriorTurn, "runId">[] | null | undefined) {
  return [{ source }, ...(priorTurns ?? []).map(({ runId }) => ({ source: { ...source, runId } }))];
}

export async function recordEvaluationContentAudit(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly reason: "评测正文读取" | "评测重放" | "评测附件读取";
    readonly cases: readonly {
      readonly source?: Pick<EvaluationCaseSource, "tenantId" | "runId" | "threadId"> &
        Partial<Pick<EvaluationCaseSource, "importAuditId">>;
    }[];
    readonly definitionId: string;
    readonly suiteId: string;
    readonly evaluationRunId?: string;
    readonly caseId?: string;
    readonly copyId?: string;
  },
): Promise<void> {
  const seen = new Set<string>();
  for (const item of input.cases) {
    if (item.source === undefined) continue;
    const key = JSON.stringify([
      item.source.tenantId,
      item.source.threadId,
      item.source.runId,
      item.source.importAuditId,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    await writeImportAudit(client, {
      actorUserId: input.actorUserId,
      tenantId: item.source.tenantId,
      runId: item.source.runId,
      attemptId: null,
      returnedRunCount: 1,
      summary: {
        reason: input.reason,
        definitionId: input.definitionId,
        suiteId: input.suiteId,
        threadId: item.source.threadId,
        ...(item.source.importAuditId === undefined
          ? {}
          : { importAuditId: item.source.importAuditId }),
        ...(input.evaluationRunId === undefined ? {} : { evaluationRunId: input.evaluationRunId }),
        ...(input.caseId === undefined ? {} : { caseId: input.caseId }),
        ...(input.copyId === undefined ? {} : { copyId: input.copyId }),
      },
    });
  }
}

async function recordReturnedImportSources(
  client: PoolClient,
  input: {
    readonly actorUserId: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly stage: "search_runs" | "list_turns";
    readonly rows: readonly RunDirectoryRow[];
  },
): Promise<void> {
  await writeImportAudit(client, {
    actorUserId: input.actorUserId,
    tenantId: input.tenantId,
    runId: input.runId,
    attemptId: null,
    returnedRunCount: input.rows.length,
    summary: {
      reason: "评测导入",
      stage: input.stage,
      sources: input.rows.map((row) => ({
        tenantId: row.tenant_id,
        threadId: row.thread_id,
        runId: row.run_id,
      })),
    },
  });
}

export async function searchFormalRunsForEvaluationImport(
  pool: Pool,
  actorUserId: string,
  query: EvaluationImportSourceRunsQuery,
): Promise<EvaluationImportSourceRunPage> {
  const limit = Math.min(maximumSourceLimit, Math.max(1, query.limit ?? defaultSourceLimit));
  const cursor = parseSourceCursor(query.cursor);
  if (query.origin !== undefined && query.origin !== "normal" && query.origin !== "api") {
    throw new PersistenceError("CONSTRAINT_VIOLATION", "只允许筛选 normal 或 api 正式来源");
  }
  try {
    return await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const conditions: string[] = ["directory.origin IN ('normal', 'api')"];
      const params: unknown[] = [];
      const push = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };
      if (query.tenantId !== undefined)
        conditions.push(`directory.tenant_id = ${push(query.tenantId)}`);
      if (query.threadId !== undefined)
        conditions.push(`directory.thread_id = ${push(query.threadId)}`);
      if (query.runId !== undefined) conditions.push(`directory.run_id = ${push(query.runId)}`);
      if (query.agentDefinitionId !== undefined) {
        conditions.push(`directory.agent_definition_id = ${push(query.agentDefinitionId)}`);
      }
      if (query.agentRevisionId !== undefined) {
        conditions.push(`directory.agent_revision_id = ${push(query.agentRevisionId)}`);
      }
      if (query.origin !== undefined) conditions.push(`directory.origin = ${push(query.origin)}`);
      if (query.status !== undefined) conditions.push(`directory.status = ${push(query.status)}`);
      if (query.from !== undefined) conditions.push(`directory.created_at >= ${push(query.from)}`);
      if (query.to !== undefined) conditions.push(`directory.created_at < ${push(query.to)}`);
      if (query.search !== undefined && query.search.trim().length > 0) {
        const needle = push(query.search.trim());
        conditions.push(
          `(directory.run_id = ${needle} OR directory.thread_id = ${needle}
            OR position(lower(${needle}) in lower(COALESCE(directory.thread_title, ''))) > 0
            OR position(lower(${needle}) in lower(COALESCE(input_content.input_text, ''))) > 0)`,
        );
      }
      if (cursor !== undefined) {
        const createdAtParam = push(cursor.createdAt);
        const runIdParam = push(cursor.runId);
        conditions.push(
          `(directory.created_at, directory.run_id) < (${createdAtParam}::timestamptz, ${runIdParam})`,
        );
      }
      const limitParam = push(limit + 1);
      // 范围审计先授权正文过滤；返回审计只记录实际页，不含用于分页探测的行。
      const auditId = await writeImportAudit(client, {
        actorUserId,
        tenantId: query.tenantId ?? "*",
        runId: query.runId ?? "*",
        attemptId: null,
        returnedRunCount: 0,
        summary: {
          reason: "评测导入",
          stage: "search_runs_scope",
          ...(query.tenantId === undefined ? {} : { tenantId: query.tenantId }),
          ...(query.threadId === undefined ? {} : { threadId: query.threadId }),
          ...(query.origin === undefined ? {} : { origin: query.origin }),
        },
      });
      await client.query("SELECT set_config('app.run_content_audit_id', $1, true)", [auditId]);
      const result = await client.query<RunDirectoryRow>(
        `SELECT directory.tenant_id, directory.run_id, directory.thread_id, directory.thread_title,
                input_content.input_text AS user_input, directory.status, directory.created_at,
                directory.agent_definition_id, directory.agent_revision_id, directory.origin,
                directory.latest_attempt_id
           FROM admin_run_directory directory
           JOIN admin_run_import_input_content input_content
             ON input_content.tenant_id = directory.tenant_id
            AND input_content.run_id = directory.run_id
            AND input_content.thread_id = directory.thread_id
          WHERE ${conditions.join(" AND ")}
          ORDER BY directory.created_at DESC, directory.run_id DESC
          LIMIT ${limitParam}`,
        params,
      );
      const hasMore = result.rows.length > limit;
      const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
      await recordReturnedImportSources(client, {
        actorUserId,
        tenantId: query.tenantId ?? "*",
        runId: query.runId ?? "*",
        stage: "search_runs",
        rows,
      });
      const items: EvaluationImportSourceRunItem[] = rows.map((row) => ({
        tenantId: row.tenant_id,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        runId: row.run_id,
        origin: assertFormalOrigin(row.origin),
        status: row.status,
        agentDefinitionId: row.agent_definition_id,
        agentRevisionId: row.agent_revision_id,
        userInputPreview: summarizeInputPreview(row.user_input),
        createdAt: pgTimestamp(row.created_at),
        latestAttemptId: row.latest_attempt_id,
      }));
      const last = items.at(-1);
      return {
        items,
        ...(hasMore && last !== undefined
          ? { nextCursor: encodeSourceCursor(last.createdAt, last.runId) }
          : {}),
      };
    });
  } catch (error) {
    throw mapPersistenceError(error, "检索真实对话评测导入来源");
  }
}

export async function listThreadTurnsForEvaluationImport(
  pool: Pool,
  actorUserId: string,
  tenantId: string,
  threadId: string,
): Promise<readonly EvaluationImportTurnItem[] | undefined> {
  try {
    return await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      // 先只读结构字段校验正式来源并写入审计，再读取正文列。
      const structuralRows = await client.query<{
        readonly run_id: string;
        readonly origin: string | null;
      }>(
        `SELECT run_id, origin
           FROM admin_run_directory
          WHERE tenant_id = $1 AND thread_id = $2
          ORDER BY created_at ASC, run_id ASC
          LIMIT 100`,
        [tenantId, threadId],
      );
      if (
        structuralRows.rows.length === 0 ||
        structuralRows.rows.some(({ origin }) => origin !== "normal" && origin !== "api")
      )
        return undefined;
      const auditId = await writeImportAudit(client, {
        actorUserId,
        tenantId,
        runId: "*",
        attemptId: null,
        returnedRunCount: 0,
        summary: {
          reason: "评测导入",
          stage: "list_turns_scope",
          threadId,
          runIds: structuralRows.rows.map((row) => row.run_id),
        },
      });
      await client.query("SELECT set_config('app.run_content_audit_id', $1, true)", [auditId]);
      const rows = await client.query<RunDirectoryRow>(
        `SELECT directory.tenant_id, directory.run_id, directory.thread_id, directory.thread_title,
                input_content.input_text AS user_input, directory.status, directory.created_at,
                directory.agent_definition_id, directory.agent_revision_id, directory.origin,
                directory.latest_attempt_id
           FROM admin_run_directory directory
           JOIN admin_run_import_input_content input_content
             ON input_content.tenant_id = directory.tenant_id
            AND input_content.run_id = directory.run_id
            AND input_content.thread_id = directory.thread_id
          WHERE directory.tenant_id = $1 AND directory.thread_id = $2
            AND directory.run_id = ANY($3::text[])
          ORDER BY directory.created_at ASC, directory.run_id ASC`,
        [tenantId, threadId, structuralRows.rows.map((row) => row.run_id)],
      );
      await recordReturnedImportSources(client, {
        actorUserId,
        tenantId,
        runId: "*",
        stage: "list_turns",
        rows: rows.rows,
      });
      return rows.rows.map((row) => ({
        tenantId: row.tenant_id,
        threadId: row.thread_id,
        threadTitle: row.thread_title,
        runId: row.run_id,
        origin: assertFormalOrigin(row.origin),
        status: row.status,
        agentDefinitionId: row.agent_definition_id,
        agentRevisionId: row.agent_revision_id,
        userInputPreview: summarizeInputPreview(row.user_input),
        attachmentCount:
          row.user_input === null ? 0 : attachmentReferencesFromUserPrompt(row.user_input).length,
        createdAt: pgTimestamp(row.created_at),
        latestAttemptId: row.latest_attempt_id,
      }));
    });
  } catch (error) {
    throw mapPersistenceError(error, "读取真实 Thread 轮次列表");
  }
}

export type LoadedImportTurn = NonNullable<Awaited<ReturnType<typeof loadAuditedTurnForImport>>>;

export async function loadAuditedTurnForImport(
  client: PoolClient,
  input: {
    readonly cliRunAccess?: CliRunAccess | undefined;
    readonly actorUserId: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly includeAssistantReply: boolean;
    readonly textOnly?: boolean;
    readonly stage: "preview" | "import";
    readonly definitionId?: string;
    readonly suiteId?: string;
  },
): Promise<
  | {
      readonly auditId: string;
      readonly run: RunDirectoryRow & { readonly agent_display_name: string | null };
      readonly origin: EvaluationCaseSourceOrigin;
      readonly cleanInputText: string;
      readonly attachments: readonly ImportAttachmentRow[];
      readonly assistantReply?: string;
      /** 失败运行的终态错误码；只在读取事件时给出。 */
      readonly failureCode?: string;
      readonly toolCalls: number;
    }
  | undefined
> {
  await setCliRunAccess(client, input.cliRunAccess);
  const metadataResult = await client.query<{
    readonly tenant_id: string;
    readonly run_id: string;
    readonly thread_id: string;
    readonly thread_title: string;
    readonly status: string;
    readonly created_at: Date | string;
    readonly agent_definition_id: string | null;
    readonly agent_revision_id: string | null;
    readonly origin: string | null;
    readonly latest_attempt_id: string | null;
    readonly agent_display_name: string | null;
    readonly tool_calls: string;
  }>(
    `SELECT tenant_id, run_id, thread_id, thread_title, status, created_at,
            agent_definition_id, agent_revision_id, origin, latest_attempt_id,
            agent_display_name, tool_calls::text
       FROM admin_run_directory
      WHERE tenant_id = $1 AND run_id = $2
        ${cliRunAccessPredicate(input.cliRunAccess, "admin_run_directory.tenant_id", "admin_run_directory.run_id")}`,
    [input.tenantId, input.runId],
  );
  const metadata = metadataResult.rows[0];
  if (metadata?.origin !== "normal" && metadata?.origin !== "api") return undefined;
  const origin = metadata.origin;

  const auditId = await writeImportAudit(client, {
    actorUserId: input.actorUserId,
    tenantId: metadata.tenant_id,
    runId: metadata.run_id,
    attemptId: metadata.latest_attempt_id,
    returnedRunCount: 1,
    summary: {
      reason: "评测导入",
      stage: input.stage,
      tenantId: metadata.tenant_id,
      threadId: metadata.thread_id,
      runId: metadata.run_id,
      includeAssistantReply: input.includeAssistantReply,
      textOnly: input.textOnly === true,
      ...(input.definitionId === undefined ? {} : { definitionId: input.definitionId }),
      ...(input.suiteId === undefined ? {} : { suiteId: input.suiteId }),
    },
  });
  await client.query("SELECT set_config('app.run_content_audit_id', $1, true)", [auditId]);

  const contentResult = await client.query<{ readonly input_text: string }>(
    `SELECT input_text FROM admin_run_import_input_content WHERE tenant_id = $1 AND run_id = $2`,
    [input.tenantId, input.runId],
  );
  const inputText = contentResult.rows[0]?.input_text;
  const run = { ...metadata, user_input: inputText ?? null };
  if (inputText === undefined) {
    throw new EvaluationImportItemError(
      "input_unavailable",
      "该轮对话尚未生成可导入的用户输入正文",
    );
  }
  const cleanInputText = cleanUserInputText(inputText);
  if (cleanInputText.length > 65_536) {
    throw new EvaluationImportItemError("input_too_long", "导入的对话输入超过评测用例长度上限");
  }

  let sortedAttachments: readonly ImportAttachmentRow[] = [];
  if (input.textOnly !== true) {
    const rawAttachments = await client.query<ImportAttachmentRow>(
      `SELECT resource_id, resource_version_id, name, media_type, size_bytes::text,
              sha256, incarnation_id::text, physical_object_key,
              attachment_ordinal::text
         FROM admin_run_import_attachments
        WHERE tenant_id = $1 AND run_id = $2`,
      [metadata.tenant_id, metadata.run_id],
    );
    assertPromptAttachmentsMatchStructuredFacts(inputText, rawAttachments.rows);
    sortedAttachments = sortStructuredAttachments(rawAttachments.rows);
  }
  if (sortedAttachments.length > maximumImportAttachments) {
    throw new EvaluationImportItemError(
      "too_many_attachments",
      `单轮对话附件数量超过评测用例上限（${maximumImportAttachments}）`,
    );
  }

  let assistantReply: string | undefined;
  let failureCode: string | undefined;
  if (input.includeAssistantReply && metadata.latest_attempt_id !== null) {
    const events = await client.query<EventContentRow>(
      `SELECT kind, payload
         FROM admin_run_import_event_content
        WHERE tenant_id = $1 AND run_id = $2 AND attempt_id = $3
        ORDER BY sequence ASC`,
      [metadata.tenant_id, metadata.run_id, metadata.latest_attempt_id],
    );
    assistantReply = extractAssistantReplyFromEvents(events.rows);
    if (metadata.status === "failed") failureCode = terminalFailureCode(events.rows);
  }

  return {
    auditId,
    run,
    origin,
    cleanInputText,
    attachments: sortedAttachments,
    toolCalls: Number(metadata.tool_calls),
    ...(assistantReply === undefined ? {} : { assistantReply }),
    ...(failureCode === undefined ? {} : { failureCode }),
  };
}

/** 回退到 0115 之前的结构时列不存在，按没有前文和判断处理，原有评测仍可读取。 */
export function evaluationReplayColumn(alias: string, column: "prior_turns" | "judgement") {
  return `NULLIF(to_jsonb(${alias})->'${column}','null'::jsonb)`;
}

export async function loadImportJudgement(
  client: PoolClient,
  tenantId: string,
  runId: string,
): Promise<EvaluationCaseJudgement | undefined> {
  return evaluationCaseJudgement(await loadImportScreening(client, tenantId, runId));
}

export async function loadImportScreening(
  client: PoolClient,
  tenantId: string,
  runId: string,
): Promise<RunScreeningDetail | undefined> {
  const available = await client.query<{ readonly present: boolean }>(
    "SELECT to_regclass('run_screening_results') IS NOT NULL AS present",
  );
  if (!available.rows[0]?.present) return undefined;
  await client.query("SELECT set_config('app.run_screening_tenant_id',$1,true)", [tenantId]);
  const result = await client.query<NonNullable<Parameters<typeof projectRunScreening>[0]>>(
    "SELECT state,machine,review FROM run_screening_results WHERE tenant_id=$1 AND run_id=$2",
    [tenantId, runId],
  );
  return projectRunScreening(result.rows[0]);
}

/**
 * 按时间倒序返回同一对话里更早的运行 ID；只读结构字段，不含正文。
 * reachesFirstTurn 表示列表已包含本空间里最早的一轮。
 */
export async function listPriorRunIds(
  client: PoolClient,
  run: { readonly tenantId: string; readonly threadId: string; readonly runId: string },
): Promise<{ readonly runIds: readonly string[]; readonly reachesFirstTurn: boolean }> {
  const { count } = evaluationPriorTurnLimits;
  const result = await client.query<{ readonly run_id: string }>(
    `SELECT prior.run_id FROM admin_run_directory prior
      WHERE prior.tenant_id=$1 AND prior.thread_id=$2 AND prior.origin IN ('normal','api')
        AND (prior.created_at,prior.run_id)<(SELECT source.created_at,source.run_id
          FROM admin_run_directory source WHERE source.tenant_id=$1 AND source.run_id=$3)
      ORDER BY prior.created_at DESC,prior.run_id DESC LIMIT $4`,
    [run.tenantId, run.threadId, run.runId, count + 1],
  );
  return {
    runIds: result.rows.slice(0, count).map((row) => row.run_id),
    reachesFirstTurn: result.rows.length <= count,
  };
}

/** 每一轮各写一条导入审计后才读取正文；返回按时间正序排列的轮次。 */
export async function loadPriorTurnsForImport(
  client: PoolClient,
  input: Omit<Parameters<typeof loadAuditedTurnForImport>[1], "runId" | "includeAssistantReply"> & {
    readonly runIds: readonly string[];
  },
): Promise<readonly LoadedImportTurn[]> {
  const { runIds, ...scope } = input;
  const loaded: LoadedImportTurn[] = [];
  for (const runId of [...runIds].reverse()) {
    const turn = await loadAuditedTurnForImport(client, {
      ...scope,
      runId,
      includeAssistantReply: true,
    });
    // 缺一轮就会改变上下文，不能悄悄跳过。
    if (turn === undefined)
      throw new EvaluationImportItemError("prior_turns_unavailable", "前文中有一轮无法读取");
    loaded.push(turn);
  }
  return loaded;
}

/**
 * 自动带前文：从最近一轮往前读，遇到读不到或放不下的一轮就停。
 * 保留的轮次总是连续的，前文的问题不影响本轮加入。
 */
export async function loadSuggestedPriorTurns(
  client: PoolClient,
  source: LoadedImportTurn,
  input: Parameters<typeof loadPriorTurnsForImport>[1],
): Promise<readonly LoadedImportTurn[]> {
  const { runIds, ...scope } = input;
  let kept: readonly LoadedImportTurn[] = [];
  for (const runId of runIds) {
    const turn = await loadAuditedTurnForImport(client, {
      ...scope,
      runId,
      includeAssistantReply: true,
    }).catch((error: unknown) => {
      if (error instanceof EvaluationImportItemError) return undefined;
      throw error;
    });
    if (turn === undefined) break;
    const next = [turn, ...kept];
    if (!priorTurnsFit(next.map(toPriorTurn)) || !importAttachmentsFit([source, ...next])) break;
    kept = next;
  }
  return kept;
}

export function toPriorTurn(turn: LoadedImportTurn): EvaluationPriorTurn {
  return {
    runId: turn.run.run_id,
    createdAt: pgTimestamp(turn.run.created_at),
    userText: turn.cleanInputText,
    ...(turn.assistantReply === undefined ? {} : { assistantText: turn.assistantReply }),
    attachmentNames: turn.attachments.map((item) => item.name),
  };
}

export function priorTurnsFit(turns: readonly EvaluationPriorTurn[]): boolean {
  const bytes = turns.reduce(
    (sum, turn) =>
      sum + Buffer.byteLength(turn.userText) + Buffer.byteLength(turn.assistantText ?? ""),
    0,
  );
  return bytes <= evaluationPriorTurnLimits.bytes;
}

function importAttachmentsFit(turns: readonly LoadedImportTurn[]): boolean {
  return turns.reduce((sum, turn) => sum + turn.attachments.length, 0) <= maximumImportAttachments;
}

export function assertImportAttachmentCount(turns: readonly LoadedImportTurn[]): void {
  if (!importAttachmentsFit(turns))
    throw new EvaluationImportItemError(
      "too_many_attachments",
      `本轮与前文的附件合计超过 ${maximumImportAttachments} 个`,
    );
}

export async function findImportedCase(
  client: PoolClient,
  suiteId: string,
  source: { readonly tenantId: string; readonly runId: string },
): Promise<string | undefined> {
  const result = await client.query<{ readonly id: string }>(
    `SELECT p.id FROM admin_evaluation_case_projection p
       JOIN agent_evaluation_cases c ON c.id=p.id AND c.suite_id=p.suite_id
      WHERE p.suite_id=$1 AND c.removed_at IS NULL AND p.source_tenant_id=$2 AND p.source_run_id=$3
      ORDER BY p.created_at,p.id LIMIT 1`,
    [suiteId, source.tenantId, source.runId],
  );
  return result.rows[0]?.id;
}

function buildSuggestedAssertions(
  assistantReply: string | undefined,
): readonly EvaluationAssertion[] {
  if (assistantReply === undefined || assistantReply.trim().length === 0) return [];
  const snippet = assistantReply.trim().slice(0, maximumAssistantSnippetLength);
  return [{ kind: "text_contains", value: snippet }];
}

export async function previewRunForEvaluationImport(
  pool: Pool,
  actorUserId: string,
  input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly includeAssistantReply: boolean;
    readonly textOnly?: boolean;
  },
): Promise<EvaluationImportPreview | undefined> {
  try {
    return await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const loaded = await loadAuditedTurnForImport(client, {
        actorUserId,
        tenantId: input.tenantId,
        runId: input.runId,
        includeAssistantReply: input.includeAssistantReply,
        ...(input.textOnly === undefined ? {} : { textOnly: input.textOnly }),
        stage: "preview",
      });
      if (loaded === undefined) return undefined;
      const attachments: EvaluationImportAttachmentPreview[] = loaded.attachments.map((row) => ({
        resourceId: row.resource_id,
        versionId: row.resource_version_id,
        name: row.name,
        mediaType: row.media_type,
        sizeBytes: Number(row.size_bytes),
      }));
      const suggestedAssertions =
        input.includeAssistantReply &&
        !judgementHasIssue(await loadImportJudgement(client, input.tenantId, input.runId))
          ? buildSuggestedAssertions(loaded.assistantReply)
          : [];
      return {
        auditId: loaded.auditId,
        tenantId: loaded.run.tenant_id,
        threadId: loaded.run.thread_id,
        threadTitle: loaded.run.thread_title,
        runId: loaded.run.run_id,
        origin: loaded.origin,
        status: loaded.run.status,
        createdAt: pgTimestamp(loaded.run.created_at),
        inputText: loaded.cleanInputText,
        attachments,
        ...(loaded.assistantReply === undefined ? {} : { assistantReply: loaded.assistantReply }),
        suggestedAssertions: [...suggestedAssertions],
      };
    });
  } catch (error) {
    throw mapPersistenceError(error, "预览真实对话导入内容");
  }
}

type IndependentImport = Omit<
  EvaluationRedesignRequest<"importSourceCase">["body"],
  "expectedContentVersion"
> & {
  readonly expectedContentVersion?: number;
  /** 批量导入：同一评测集里已有这条运行时抛出 EvaluationCaseAlreadyImported。 */
  readonly skipExisting?: boolean;
  readonly priorTurnCount?: number;
  readonly cliRunAccess?: CliRunAccess | undefined;
};
type ImportedCase = Omit<EvaluationImportCaseResult, "testCase"> & {
  testCase: Omit<EvaluationCase, "assertions"> & { assertions: EvaluationRedesignAssertion[] };
};

export function importCaseFromRealRun(
  pool: Pool,
  attachmentProxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  definitionId: string,
  suiteId: string,
  input: EvaluationImportCaseRequest,
): Promise<EvaluationImportCaseResult | undefined>;
export function importCaseFromRealRun(
  pool: Pool,
  attachmentProxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  definitionId: undefined,
  suiteId: string,
  input: IndependentImport,
): Promise<ImportedCase | undefined>;
export async function importCaseFromRealRun(
  pool: Pool,
  attachmentProxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  definitionId: string | undefined,
  suiteId: string,
  input: EvaluationImportCaseRequest | IndependentImport,
): Promise<ImportedCase | undefined> {
  const legacy = definitionId === undefined ? undefined : (input as EvaluationImportCaseRequest);
  const independent = definitionId === undefined ? (input as IndependentImport) : undefined;
  const expected = independent?.expectedContentVersion;
  const priorTurnCount = independent?.priorTurnCount ?? 0;
  if (input.assertions) assertEvaluationArguments({ assertions: input.assertions });
  const lookup = async (client: PoolClient, lock: boolean) => {
    if (
      definitionId !== undefined &&
      !(await client.query("SELECT 1 FROM agent_definitions WHERE id=$1", [definitionId])).rowCount
    )
      return { valid: false, exists: false };
    const row = (
      await client.query<{
        definition_id: string | null;
        content_version: string;
        archived_at: Date | null;
      }>(
        `SELECT definition_id,content_version,archived_at FROM agent_evaluation_suites WHERE id=$1 ${lock ? "FOR UPDATE" : ""}`,
        [suiteId],
      )
    ).rows[0];
    if (definitionId !== undefined && row && row.definition_id !== definitionId)
      throw new PersistenceError("CONSTRAINT_VIOLATION", "目标评测集不属于当前 Agent");
    if (expected !== undefined && row && Number(row.content_version) !== expected)
      throw new EvaluationRedesignError("CONFLICT", {
        kind: "content_version",
        suiteId,
        currentContentVersion: Number(row.content_version),
      });
    if (row && row.archived_at !== null) throw new EvaluationRedesignError("CONFLICT");
    return { valid: !!row || !!legacy?.suiteName?.trim(), exists: !!row };
  };
  const includeAssistantReply = input.includeAssistantReply ?? false;
  // 批量导入不返回原回复，但草稿文件里有；断言可能抄自原回复时仍要读出来核对。
  const checksReply =
    includeAssistantReply ||
    (independent?.skipExisting === true &&
      (input.assertions?.some((item) => item.kind === "text_contains" && !item.negate) ?? false));
  const caseId = legacy?.caseId ?? `eval_case_${randomUUID()}`;
  let loaded: LoadedImportTurn | undefined;
  let priorTurns: EvaluationPriorTurn[] = [];
  let judgement: EvaluationCaseJudgement | undefined;
  let plannedCopies: PreparedProtectedAttachmentCopy[] = [];
  let definitionAndSuiteValid = false;
  let rejected: EvaluationRedesignError | undefined;

  try {
    const firstPhase = await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const { valid } = await lookup(client, false);
      if (valid && input.assertions) {
        validateEvaluationAssertions(input.assertions, "/assertions");
        validateEvaluationScoreRubrics(
          input.assertions,
          "/assertions",
          await readEvaluationReviewerRubric(client, suiteId),
        );
      }
      if (!valid)
        return {
          valid: false as const,
          loaded: undefined,
          copies: [] as PreparedProtectedAttachmentCopy[],
        };
      const scope = {
        actorUserId,
        tenantId: input.tenantId,
        ...(input.textOnly === undefined ? {} : { textOnly: input.textOnly }),
        stage: "import" as const,
        ...(definitionId === undefined ? {} : { definitionId }),
        suiteId,
        cliRunAccess: independent?.cliRunAccess,
      };
      const turn = await loadAuditedTurnForImport(client, {
        ...scope,
        runId: input.runId,
        includeAssistantReply: checksReply,
      });
      if (turn === undefined) {
        return {
          valid: true as const,
          loaded: undefined,
          copies: [] as PreparedProtectedAttachmentCopy[],
        };
      }
      if (independent?.skipExisting) {
        const existing = await findImportedCase(client, suiteId, input);
        if (existing !== undefined) throw new EvaluationCaseAlreadyImported(existing);
      }
      judgement = await loadImportJudgement(client, input.tenantId, input.runId);
      if (checksReply && judgementHasIssue(judgement)) {
        const reply = turn.assistantReply ?? "";
        const index = input.assertions?.findIndex(
          (item) => item.kind === "text_contains" && !item.negate && reply.includes(item.value),
        );
        if (index !== -1) {
          // 拒绝结果取决于原回复，事务须正常提交以保留读取审计，提交后再抛出。
          rejected = evaluationFieldError(
            index === undefined ? "/assertions" : `/assertions/${index}`,
            "ORIGINAL_REPLY_NOT_ALLOWED",
            "筛查判断这条回复有问题，不能把原回复当作通过标准",
          );
          return {
            valid: true as const,
            loaded: undefined,
            copies: [] as PreparedProtectedAttachmentCopy[],
          };
        }
      }
      const priorRunIds =
        priorTurnCount === 0
          ? []
          : (
              await listPriorRunIds(client, {
                tenantId: turn.run.tenant_id,
                threadId: turn.run.thread_id,
                runId: turn.run.run_id,
              })
            ).runIds;
      if (priorRunIds.length < priorTurnCount) throw priorTurnsUnavailable(priorRunIds.length);
      const prior = await loadPriorTurnsForImport(client, {
        ...scope,
        runIds: priorRunIds.slice(0, priorTurnCount),
      });
      priorTurns = prior.map(toPriorTurn);
      if (!priorTurnsFit(priorTurns))
        throw new EvaluationImportItemError("prior_turns_too_long", "所选前文超过长度上限");
      const turns = [turn, ...prior];
      assertImportAttachmentCount(turns);
      if (turns.some((item) => item.attachments.length > 0) && attachmentProxy === undefined) {
        throw new PersistenceError("UNAVAILABLE", "评测受保护附件代理未配置");
      }

      // PUT 前先在数据库签发单次命令与确定目标对象键台账并提交审计。
      const prepared: PreparedProtectedAttachmentCopy[] = [];
      // 每个副本绑定自己那一轮的来源与审计；前文附件不借用本轮的审计。
      for (const { source, attachment } of turns.flatMap((source) =>
        source.attachments.map((attachment) => ({ source, attachment })),
      )) {
        const sizeBytes = Number(attachment.size_bytes);
        const incarnationId = randomUUID();
        const copyId = `eval_copy_${randomUUID()}`;
        const commandId = `eval_cmd_${randomUUID()}`;
        const commandToken = randomUUID();
        const physicalObjectKey = evaluationProtectedCopyObjectKey(
          attachment.sha256,
          incarnationId,
        );
        await client.query(
          `INSERT INTO agent_evaluation_attachment_commands(
             command_id, command_token, action, actor_user_id, audit_id,
             source_tenant_id, source_thread_id, source_run_id,
             source_resource_id, source_version_id, copy_id, incarnation_id,
             sha256, size_bytes, media_type,
             source_physical_object_key, target_physical_object_key,
             status, expires_at
           ) VALUES (
             $1, $2::uuid, 'copy_from_source', $3, $4,
             $5, $6, $7, $8, $9, $10, $11::uuid, $12, $13, $14, $15, $16,
             'issued', clock_timestamp() + interval '60 seconds'
           )`,
          [
            commandId,
            commandToken,
            actorUserId,
            source.auditId,
            source.run.tenant_id,
            source.run.thread_id,
            source.run.run_id,
            attachment.resource_id,
            attachment.resource_version_id,
            copyId,
            incarnationId,
            attachment.sha256,
            sizeBytes,
            attachment.media_type,
            attachment.physical_object_key,
            physicalObjectKey,
          ],
        );
        prepared.push({
          commandId,
          commandToken,
          copyId,
          incarnationId,
          physicalObjectKey,
          sourceResourceId: attachment.resource_id,
          sourceVersionId: attachment.resource_version_id,
          name: attachment.name,
          mediaType: attachment.media_type,
          sizeBytes,
          sha256: attachment.sha256,
          sourceRunId: source.run.run_id,
          sourceAuditId: source.auditId,
        });
      }
      return { valid: true as const, loaded: turn, copies: prepared };
    });
    definitionAndSuiteValid = firstPhase.valid;
    loaded = firstPhase.loaded;
    plannedCopies = firstPhase.copies;
  } catch (error) {
    if (error instanceof EvaluationRedesignError || error instanceof EvaluationCaseAlreadyImported)
      throw error;
    throw mapPersistenceError(error, "准备导入真实对话评测用例");
  }
  if (rejected !== undefined) throw rejected;
  if (!definitionAndSuiteValid || loaded === undefined) return undefined;

  // 绝不从正文、Thread 标题或源 Run ID 派生默认名称，防止高权限正文字段泄露给低权限角色。
  const caseName = (input.caseName?.trim() || DEFAULT_IMPORTED_CASE_NAME).slice(0, 200);
  const caseAttachments: readonly EvaluationProtectedCopyAttachment[] = plannedCopies.map(
    (item) => ({
      kind: "protected_copy",
      copyId: item.copyId,
      name: item.name,
      mediaType: item.mediaType,
      sizeBytes: item.sizeBytes,
    }),
  );
  const assertions =
    input.assertions !== undefined
      ? input.assertions
      : includeAssistantReply
        ? buildSuggestedAssertions(loaded.assistantReply)
        : [];

  if (plannedCopies.length > 0) {
    if (attachmentProxy === undefined) {
      throw new PersistenceError("UNAVAILABLE", "评测受保护附件代理未配置");
    }
    try {
      for (const copy of plannedCopies) {
        await attachmentProxy.copyFromSource({
          token: copy.commandToken,
          commandId: copy.commandId,
        });
      }
    } catch (error) {
      await markAbandonedCopiesForReclaim(pool, actorUserId, plannedCopies).catch(() => undefined);
      await reclaimReleasedEvaluationBlobs(pool, attachmentProxy).catch(() => 0);
      if (error instanceof PersistenceError) throw error;
      throw new EvaluationImportItemError(
        "attachments_unavailable",
        "复制评测受保护附件副本失败",
        "UNAVAILABLE",
      );
    }
  }

  try {
    return await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const { valid, exists } = await lookup(client, true);
      if (!valid) throw new EvaluationRedesignError("NOT_FOUND");
      await requireActiveEvaluationAdmin(client, actorUserId);
      validateEvaluationScoreRubrics(
        assertions,
        "/assertions",
        await readEvaluationReviewerRubric(client, suiteId),
      );
      // 持有评测集锁后再查一次，并发的重复请求只会留下一道题。
      if (independent?.skipExisting) {
        const existing = await findImportedCase(client, suiteId, input);
        if (existing !== undefined) throw new EvaluationCaseAlreadyImported(existing);
      }
      if (!exists) {
        const suiteName = legacy?.suiteName?.trim();
        if (!suiteName || definitionId === undefined)
          throw new EvaluationRedesignError("NOT_FOUND");
        await client.query(
          `INSERT INTO agent_evaluation_suites(id, definition_id, name, description, created_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [suiteId, definitionId, suiteName, legacy?.suiteDescription?.trim() ?? "", actorUserId],
        );
      }

      if (plannedCopies.length > 0) {
        // 与过期对账争用同一命令行：只有已完成且尚未进入回收的固定副本才能绑定。
        const bound = await client.query(
          `UPDATE agent_evaluation_attachment_commands SET status='bound', updated_at=clock_timestamp()
            WHERE command_id=ANY($1::text[]) AND action='copy_from_source' AND status='completed'`,
          [plannedCopies.map((copy) => copy.commandId)],
        );
        if (bound.rowCount !== plannedCopies.length) {
          throw new PersistenceError("UNAVAILABLE", "部分保护副本已不可绑定");
        }
      }

      const replayColumns = [
        ...(priorTurns.length ? [{ column: "prior_turns", value: priorTurns }] : []),
        ...(judgement === undefined ? [] : [{ column: "judgement", value: judgement }]),
      ];
      const insertedCase = await client.query<{ readonly created_at: Date | string }>(
        `WITH stamped AS (SELECT clock_timestamp() AS now_ts)
         INSERT INTO agent_evaluation_cases(
           id, suite_id, name, input_text, attachments, assertions,
           source_origin, source_tenant_id, source_thread_id, source_run_id,
           imported_by_user_id, created_at, updated_at, imported_at, import_audit_id${replayColumns
             .map(({ column }) => `, ${column}`)
             .join("")}
         )
         SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11,
                stamped.now_ts,stamped.now_ts,stamped.now_ts,$12${replayColumns
                  .map((_column, index) => `,$${13 + index}::jsonb`)
                  .join("")}
           FROM stamped
         RETURNING created_at`,
        [
          caseId,
          suiteId,
          caseName,
          loaded.cleanInputText,
          JSON.stringify(caseAttachments),
          JSON.stringify(assertions),
          loaded.origin,
          loaded.run.tenant_id,
          loaded.run.thread_id,
          loaded.run.run_id,
          actorUserId,
          loaded.auditId,
          ...replayColumns.map(({ value }) => JSON.stringify(value)),
        ],
      );

      for (const item of plannedCopies) {
        await client.query(
          `INSERT INTO agent_evaluation_case_attachments(
             copy_id, suite_id, case_id,
             source_tenant_id, source_thread_id, source_run_id,
             source_resource_id, source_version_id,
             name, media_type, size_bytes, sha256, incarnation_id, physical_object_key,
             imported_by_user_id, import_audit_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::uuid,$14,$15,$16)`,
          [
            item.copyId,
            suiteId,
            caseId,
            loaded.run.tenant_id,
            loaded.run.thread_id,
            item.sourceRunId,
            item.sourceResourceId,
            item.sourceVersionId,
            item.name,
            item.mediaType,
            item.sizeBytes,
            item.sha256,
            item.incarnationId,
            item.physicalObjectKey,
            actorUserId,
            item.sourceAuditId,
          ],
        );
      }
      // 同步递增评测集内容版本，使旧评测批次在导入新用例后自动失效、不再满足发布门槛。
      await client.query(
        "UPDATE agent_evaluation_suites SET content_version = content_version + 1, updated_at = clock_timestamp() WHERE id = $1",
        [suiteId],
      );

      const insertedCreatedAt = insertedCase.rows[0]?.created_at;
      if (insertedCreatedAt === undefined) {
        throw new PersistenceError("UNEXPECTED", "未能读取导入评测用例创建时间");
      }
      return buildImportResult({
        suiteId,
        auditId: loaded.auditId,
        caseId,
        caseName,
        cleanInputText: loaded.cleanInputText,
        caseAttachments,
        assertions,
        origin: loaded.origin,
        run: loaded.run,
        actorUserId,
        importedAt: pgTimestamp(insertedCreatedAt),
        includeAssistantReply,
        ...(loaded.assistantReply === undefined ? {} : { assistantReply: loaded.assistantReply }),
      });
    });
  } catch (error) {
    if (error instanceof TransactionCommitUnknownError) {
      // 提交结果未知时绝不能盲目删对象；先回查数据库对账，确认未落库后再安排释放。
      const committedResult = await reconcileUnknownImportCommit(pool, actorUserId, {
        suiteId,
        caseId,
        caseName,
        loaded,
        caseAttachments,
        assertions,
        includeAssistantReply,
      }).catch(() => undefined);
      if (committedResult !== undefined) {
        return committedResult;
      }
    }
    await markAbandonedCopiesForReclaim(pool, actorUserId, plannedCopies).catch(() => undefined);
    await reclaimReleasedEvaluationBlobs(pool, attachmentProxy).catch(() => 0);
    if (error instanceof EvaluationRedesignError || error instanceof EvaluationCaseAlreadyImported)
      throw error;
    throw mapPersistenceError(error, "保存真实对话导入的评测用例");
  }
}

function buildImportResult(input: {
  readonly suiteId: string;
  readonly auditId: string;
  readonly caseId: string;
  readonly caseName: string;
  readonly cleanInputText: string;
  readonly caseAttachments: readonly EvaluationProtectedCopyAttachment[];
  readonly assertions: readonly EvaluationRedesignAssertion[];
  readonly origin: EvaluationCaseSourceOrigin;
  readonly run: RunDirectoryRow;
  readonly actorUserId: string;
  readonly importedAt: string;
  readonly includeAssistantReply: boolean;
  readonly assistantReply?: string;
}): ImportedCase {
  const testCase: ImportedCase["testCase"] = {
    id: input.caseId,
    name: input.caseName,
    inputText: input.cleanInputText,
    attachments: [...input.caseAttachments],
    assertions: [...input.assertions],
    source: {
      origin: input.origin,
      tenantId: input.run.tenant_id,
      threadId: input.run.thread_id,
      runId: input.run.run_id,
      importedAt: input.importedAt,
      importedByUserId: input.actorUserId,
      importAuditId: input.auditId,
    },
  };
  return {
    suiteId: input.suiteId,
    auditId: input.auditId,
    testCase,
    ...(input.includeAssistantReply && input.assistantReply !== undefined
      ? { assistantReplyReference: input.assistantReply }
      : {}),
  };
}

async function reconcileUnknownImportCommit(
  pool: Pool,
  actorUserId: string,
  input: {
    readonly suiteId: string;
    readonly caseId: string;
    readonly caseName: string;
    readonly loaded: LoadedImportTurn;
    readonly caseAttachments: readonly EvaluationProtectedCopyAttachment[];
    readonly assertions: readonly EvaluationRedesignAssertion[];
    readonly includeAssistantReply: boolean;
  },
): Promise<ImportedCase | undefined> {
  return withTransaction(
    pool,
    async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const found = await client.query<{ readonly created_at: Date | string }>(
        `SELECT created_at
           FROM admin_evaluation_case_projection
          WHERE suite_id = $1 AND id = $2 AND import_audit_id = $3`,
        [input.suiteId, input.caseId, input.loaded.auditId],
      );
      const row = found.rows[0];
      if (row === undefined) return undefined;
      return buildImportResult({
        suiteId: input.suiteId,
        auditId: input.loaded.auditId,
        caseId: input.caseId,
        caseName: input.caseName,
        cleanInputText: input.loaded.cleanInputText,
        caseAttachments: input.caseAttachments,
        assertions: input.assertions,
        origin: input.loaded.origin,
        run: input.loaded.run,
        actorUserId,
        importedAt: pgTimestamp(row.created_at),
        includeAssistantReply: input.includeAssistantReply,
        ...(input.loaded.assistantReply === undefined
          ? {}
          : { assistantReply: input.loaded.assistantReply }),
      });
    },
    { readOnly: true },
  );
}

async function markAbandonedCopiesForReclaim(
  pool: Pool,
  actorUserId: string,
  plannedCopies: readonly PreparedProtectedAttachmentCopy[],
): Promise<void> {
  if (plannedCopies.length === 0) return;
  await withTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.user_id', $1, true)", [actorUserId]);
    await client.query(
      `WITH abandoned AS (
         UPDATE agent_evaluation_attachment_commands
            SET status=CASE WHEN status IN ('executing','unknown') THEN 'fencing' ELSE 'releasing' END,
                updated_at=clock_timestamp()
          WHERE command_id=ANY($1::text[]) AND status IN ('issued','executing','completed','unknown','aborted')
          RETURNING copy_id, target_physical_object_key, status
       )
       INSERT INTO agent_evaluation_released_blobs(copy_id, physical_object_key, write_uncertain)
       SELECT copy_id, target_physical_object_key, status='fencing' FROM abandoned
       ON CONFLICT (copy_id) DO NOTHING`,
      [plannedCopies.map((item) => item.commandId)],
    );
  });
}

export async function readProtectedEvaluationAttachment(
  pool: Pool,
  attachmentProxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  input: {
    readonly suiteId: string;
    readonly caseId: string;
    readonly copyId: string;
  },
): Promise<
  | {
      readonly name: string;
      readonly mediaType: string;
      readonly sizeBytes: number;
      readonly body: Uint8Array;
    }
  | undefined
> {
  let command:
    | {
        readonly commandId: string;
        readonly commandToken: string;
        readonly name: string;
        readonly media_type: string;
        readonly size_bytes: string;
        readonly sha256: string;
      }
    | undefined;
  try {
    command = await withTransaction(pool, async (client) => {
      await requireActiveEvaluationAdmin(client, actorUserId);
      const row = (
        await client.query<{
          readonly name: string;
          readonly media_type: string;
          readonly size_bytes: string;
          readonly sha256: string;
          readonly incarnation_id: string;
          readonly physical_object_key: string;
          readonly source_tenant_id: string;
          readonly source_thread_id: string;
          readonly source_run_id: string;
          readonly source_resource_id: string;
          readonly source_version_id: string;
        }>(
          `SELECT att.name, att.media_type, att.size_bytes::text, att.sha256,
                  att.incarnation_id::text, att.physical_object_key,
                  att.source_tenant_id, att.source_thread_id, att.source_run_id,
                  att.source_resource_id, att.source_version_id
             FROM agent_evaluation_case_attachments att
             JOIN agent_evaluation_suites suite ON suite.id = att.suite_id
            WHERE suite.archived_at IS NULL
              AND att.suite_id = $1
              AND att.case_id = $2
              AND att.copy_id = $3`,
          [input.suiteId, input.caseId, input.copyId],
        )
      ).rows[0];
      if (row === undefined) return undefined;
      const auditId = await writeImportAudit(client, {
        actorUserId,
        tenantId: row.source_tenant_id,
        runId: row.source_run_id,
        attemptId: null,
        returnedRunCount: 1,
        summary: {
          reason: "评测附件读取",
          suiteId: input.suiteId,
          caseId: input.caseId,
          copyId: input.copyId,
          threadId: row.source_thread_id,
        },
      });
      const commandId = `eval_cmd_${randomUUID()}`;
      const commandToken = randomUUID();
      await client.query(
        `INSERT INTO agent_evaluation_attachment_commands(
           command_id, command_token, action, actor_user_id, audit_id,
           source_tenant_id, source_thread_id, source_run_id,
           source_resource_id, source_version_id, copy_id, incarnation_id,
           sha256, size_bytes, media_type, target_physical_object_key,
           status, expires_at
         ) VALUES (
           $1, $2::uuid, 'read_protected_copy', $3, $4,
           $5, $6, $7, $8, $9, $10, $11::uuid, $12, $13, $14, $15,
           'issued', clock_timestamp() + interval '60 seconds'
         )`,
        [
          commandId,
          commandToken,
          actorUserId,
          auditId,
          row.source_tenant_id,
          row.source_thread_id,
          row.source_run_id,
          row.source_resource_id,
          row.source_version_id,
          input.copyId,
          row.incarnation_id,
          row.sha256,
          Number(row.size_bytes),
          row.media_type,
          row.physical_object_key,
        ],
      );
      return {
        commandId,
        commandToken,
        name: row.name,
        media_type: row.media_type,
        size_bytes: row.size_bytes,
        sha256: row.sha256,
      };
    });
  } catch (error) {
    throw mapPersistenceError(error, "读取受保护评测附件元数据");
  }
  if (command === undefined) return undefined;
  if (attachmentProxy === undefined) {
    throw new PersistenceError("UNAVAILABLE", "评测受保护附件代理未配置");
  }
  const sizeBytes = Number(command.size_bytes);
  try {
    const body = await attachmentProxy.readProtectedCopy({
      token: command.commandToken,
      commandId: command.commandId,
    });
    if (
      body.byteLength !== sizeBytes ||
      createHash("sha256").update(body).digest("hex") !== command.sha256
    ) {
      throw new Error("保护副本响应完整性校验失败");
    }
    return {
      name: command.name,
      mediaType: command.media_type,
      sizeBytes,
      body,
    };
  } catch {
    throw new PersistenceError("UNAVAILABLE", "读取受保护评测附件正文失败");
  }
}

export async function stageReleasedEvaluationBlobs(
  client: PoolClient,
  rows: readonly { readonly copy_id: string; readonly physical_object_key: string }[],
): Promise<void> {
  if (rows.length === 0) return;
  for (const row of rows) {
    await client.query(
      `INSERT INTO agent_evaluation_released_blobs(copy_id, physical_object_key)
       VALUES ($1, $2)
       ON CONFLICT (copy_id) DO NOTHING`,
      [row.copy_id, row.physical_object_key],
    );
  }
}

export async function reclaimReleasedEvaluationBlobs(
  pool: Pool,
  attachmentProxy: EvaluationAttachmentProxyPort | undefined,
  options: {
    readonly limit?: number;
    readonly includeStagingCleanup?: boolean;
  } = {},
): Promise<number> {
  if (attachmentProxy === undefined) return 0;
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));

  const work = await withTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.user_id', '', true)");
    await client.query(
      `WITH abandoned AS (
         UPDATE agent_evaluation_attachment_commands
            SET status=CASE WHEN status IN ('executing','unknown') THEN 'fencing' ELSE 'releasing' END,
                updated_at=clock_timestamp()
          WHERE action='copy_from_source'
            AND status IN ('issued','executing','completed','unknown','aborted')
            AND expires_at <= statement_timestamp() - interval '60 seconds'
          RETURNING copy_id, target_physical_object_key, status
       )
       INSERT INTO agent_evaluation_released_blobs(copy_id, physical_object_key, write_uncertain)
       SELECT copy_id, target_physical_object_key, status='fencing' FROM abandoned
       ON CONFLICT (copy_id) DO NOTHING`,
    );
    await client.query(
      `UPDATE agent_evaluation_attachment_commands SET status='aborted', updated_at=clock_timestamp()
        WHERE action<>'copy_from_source' AND status IN ('issued','executing','unknown')
          AND expires_at <= statement_timestamp() - CASE WHEN status='executing'
            THEN interval '60 seconds' ELSE interval '0 seconds' END`,
    );

    const candidates = await client.query<{
      readonly copy_id: string;
      readonly physical_object_key: string;
    }>(
      `SELECT copy_id, physical_object_key FROM evaluation_released_attachment_candidates
        ORDER BY released_at, copy_id
        LIMIT $1`,
      [limit],
    );
    const issuedDeletes: Array<{
      readonly copyId: string;
      readonly commandId: string;
      readonly commandToken: string;
    }> = [];
    for (const item of candidates.rows) {
      const commandId = `eval_cmd_${randomUUID()}`;
      const commandToken = randomUUID();
      await client.query(
        `INSERT INTO agent_evaluation_attachment_commands(
           command_id, command_token, action, actor_user_id,
           copy_id, target_physical_object_key, status, expires_at
         ) VALUES (
           $1, $2::uuid, 'delete_released_copy', NULL,
           $3, $4, 'issued', clock_timestamp() + interval '60 seconds'
         )`,
        [commandId, commandToken, item.copy_id, item.physical_object_key],
      );
      issuedDeletes.push({ copyId: item.copy_id, commandId, commandToken });
    }
    let stagingCommand: { readonly commandId: string; readonly commandToken: string } | undefined;
    if (options.includeStagingCleanup === true && attachmentProxy.cleanupStaging !== undefined) {
      const commandId = `eval_cmd_${randomUUID()}`;
      const commandToken = randomUUID();
      await client.query(
        `INSERT INTO agent_evaluation_attachment_commands(
           command_id, command_token, action, actor_user_id, status, expires_at
         ) VALUES (
           $1, $2::uuid, 'cleanup_staging', NULL, 'issued', clock_timestamp() + interval '60 seconds'
         )`,
        [commandId, commandToken],
      );
      stagingCommand = { commandId, commandToken };
    }
    return { issuedDeletes, stagingCommand };
  });

  const deletedCopyIds: string[] = [];
  for (const item of work.issuedDeletes) {
    try {
      await attachmentProxy.deleteReleasedCopy({
        token: item.commandToken,
        commandId: item.commandId,
      });
      deletedCopyIds.push(item.copyId);
    } catch {
      // S3 瞬态失败或仍被在途批次引用，保留待释放记录供后续周期重试。
    }
  }
  if (work.stagingCommand !== undefined && attachmentProxy.cleanupStaging !== undefined) {
    await attachmentProxy
      .cleanupStaging({
        token: work.stagingCommand.commandToken,
        commandId: work.stagingCommand.commandId,
      })
      .catch(() => 0);
  }
  if (deletedCopyIds.length === 0) return 0;
  await withTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.user_id', '', true)");
    await client.query(
      `WITH confirmed AS (DELETE FROM agent_evaluation_released_blobs r
        WHERE r.copy_id = ANY($1::text[])
          AND EXISTS (
            SELECT 1 FROM evaluation_released_attachment_candidates candidate
            WHERE candidate.copy_id=r.copy_id AND candidate.physical_object_key=r.physical_object_key
          ) RETURNING copy_id, physical_object_key, write_uncertain
        )
        UPDATE agent_evaluation_attachment_commands cmd
           SET status=CASE WHEN confirmed.write_uncertain THEN 'fenced' ELSE 'reclaimed' END,
               updated_at=clock_timestamp()
          FROM confirmed
         WHERE cmd.action='copy_from_source' AND cmd.copy_id=confirmed.copy_id
           AND cmd.target_physical_object_key=confirmed.physical_object_key
           AND cmd.status IN ('bound','releasing','fencing')`,
      [deletedCopyIds],
    );
  });
  return deletedCopyIds.length;
}
