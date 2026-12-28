import {
  assertEvaluationArguments,
  type CliRunAccess,
  draftEvaluationCase,
  EvaluationRedesignError,
  evaluationCaseJudgement,
  evaluationDraftName,
  evaluationFieldError,
  evaluationReplayLimitations,
  hasUnfilledPlaceholder,
  suggestedHistoryTurns,
  validateEvaluationAssertions,
} from "@hoox/admin-control";
import type {
  EvaluationCaseDraft,
  EvaluationImportFailure,
  EvaluationRedesignRequest,
} from "@hoox/protocol";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import type { EvaluationAttachmentProxyPort } from "./pg-evaluation-attachment-proxy.js";
import {
  assertImportAttachmentCount,
  EvaluationCaseAlreadyImported,
  EvaluationImportForbidden,
  EvaluationImportItemError,
  findImportedCase,
  importCaseFromRealRun,
  listPriorRunIds,
  loadAuditedTurnForImport,
  loadImportScreening,
  loadPriorTurnsForImport,
  loadSuggestedPriorTurns,
  priorTurnsFit,
  priorTurnsUnavailable,
  requireActiveEvaluationAdmin,
  toPriorTurn,
} from "./pg-evaluation-import.js";
import type { EvaluationData } from "./pg-evaluation-suites.js";
import { DEFAULT_HISTORY_DIRECTORY_TIME_ZONE } from "./pg-personal-history.js";
import { type Pool, type PoolClient, withTransaction } from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

type DraftRequest = EvaluationRedesignRequest<"draftImportCases">["body"];
type ImportRequest = EvaluationRedesignRequest<"importSourceCases">["body"];
type ImportItem = EvaluationData<"importSourceCases">["items"][number];
type SourceRun = { readonly tenantId: string; readonly runId: string };

function failed({ tenantId, runId }: SourceRun, reason: EvaluationImportFailure) {
  return { tenantId, runId, status: "failed" as const, reason };
}

function runFailure(source: SourceRun, error: unknown) {
  const item = failed(source, itemFailure(error));
  return error instanceof EvaluationImportItemError && error.errors !== undefined
    ? { ...item, errors: [...error.errors] }
    : item;
}

/** 断言问题重试不会成功，要指出具体断言；评测集中途归档时，前面已提交的题仍逐条报告。 */
function importFailure(source: SourceRun, error: unknown): ImportItem {
  if (!(error instanceof EvaluationRedesignError)) return runFailure(source, error);
  if (error.code === "INVALID_REQUEST" || error.code === "PAYLOAD_TOO_LARGE")
    return {
      ...failed(source, "assertion_invalid"),
      ...(error.validationErrors === undefined ? {} : { errors: error.validationErrors }),
    };
  if (error.code === "CONFLICT" || error.code === "NOT_FOUND")
    return failed(source, "suite_unavailable");
  throw error;
}

function requireTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    throw evaluationFieldError("/timeZone", "INVALID_VALUE", "须为有效的 IANA 时区");
  }
}

/** 只把单条运行自身的问题转成逐条结果；撤权和未预期错误仍使整个请求失败。 */
function itemFailure(error: unknown): EvaluationImportFailure {
  if (error instanceof EvaluationImportForbidden) throw error;
  if (error instanceof EvaluationImportItemError) return error.reason;
  if (error instanceof PersistenceError && error.code !== "UNEXPECTED") return "unavailable";
  throw error;
}

async function requireOpenSuite(client: PoolClient, actor: string, suiteId: string) {
  await requireActiveEvaluationAdmin(client, actor);
  const { rows } = await client.query<{
    content_version: string;
    archived_at: Date | null;
    reviewer: boolean;
  }>(
    `SELECT suite.content_version,suite.archived_at,
            EXISTS(SELECT 1 FROM agent_evaluation_review_configs c WHERE c.suite_id=suite.id) AS reviewer
       FROM agent_evaluation_suites suite WHERE suite.id=$1`,
    [suiteId],
  );
  const suite = rows[0];
  if (!suite) throw new EvaluationRedesignError("NOT_FOUND");
  if (suite.archived_at !== null) throw new EvaluationRedesignError("CONFLICT");
  return { contentVersion: Number(suite.content_version), reviewerConfigured: suite.reviewer };
}

async function draftRunCase(
  client: PoolClient,
  actorUserId: string,
  item: DraftRequest["items"][number],
  request: DraftRequest & { readonly timeZone: string },
  cliRunAccess: CliRunAccess | undefined,
): Promise<EvaluationCaseDraft | undefined> {
  await requireActiveEvaluationAdmin(client, actorUserId);
  const scope = {
    actorUserId,
    tenantId: item.tenantId,
    stage: "preview" as const,
    cliRunAccess,
    ...(item.textOnly === undefined ? {} : { textOnly: item.textOnly }),
    ...(request.suiteId === undefined ? {} : { suiteId: request.suiteId }),
  };
  const turn = await loadAuditedTurnForImport(client, {
    ...scope,
    runId: item.runId,
    includeAssistantReply: true,
  });
  if (turn === undefined) return undefined;
  const screening = await loadImportScreening(client, item.tenantId, item.runId);
  const judgement = evaluationCaseJudgement(screening);
  const draft = draftEvaluationCase(
    judgement,
    request.locale,
    { screening, failureCode: turn.failureCode },
    request.omitPlaceholders,
  );
  const { runIds: priorRunIds, reachesFirstTurn } = await listPriorRunIds(client, {
    tenantId: turn.run.tenant_id,
    threadId: turn.run.thread_id,
    runId: turn.run.run_id,
  });
  const suggestedPriorTurns = Math.min(suggestedHistoryTurns, priorRunIds.length);
  const automatic = item.priorTurnCount === undefined;
  const requested = item.priorTurnCount ?? suggestedPriorTurns;
  if (requested > priorRunIds.length)
    throw priorTurnsUnavailable(priorRunIds.length, request.locale);
  const priorScope = { ...scope, runIds: priorRunIds.slice(0, requested) };
  // 自动带的前文可以少带；明确指定的轮数不擅自改动，带不了就报错。
  const prior = automatic
    ? await loadSuggestedPriorTurns(client, turn, priorScope)
    : await loadPriorTurnsForImport(client, priorScope);
  const priorTurns = prior.map(toPriorTurn);
  if (!priorTurnsFit(priorTurns))
    throw new EvaluationImportItemError("prior_turns_too_long", "所选前文超过长度上限");
  assertImportAttachmentCount([turn, ...prior]);
  const existingCaseId =
    request.suiteId === undefined
      ? undefined
      : await findImportedCase(client, request.suiteId, item);
  return {
    tenantId: turn.run.tenant_id,
    runId: turn.run.run_id,
    status: "ready",
    threadId: turn.run.thread_id,
    threadTitle: turn.run.thread_title,
    runStatus: turn.run.status,
    createdAt: pgTimestamp(turn.run.created_at),
    agentDefinitionId: turn.run.agent_definition_id,
    agentRevisionId: turn.run.agent_revision_id,
    name: evaluationDraftName(
      draft.title,
      {
        agentName: turn.run.agent_display_name ?? undefined,
        createdAt: new Date(turn.run.created_at),
      },
      { locale: request.locale ?? "zh", timeZone: request.timeZone },
    ),
    inputText: turn.cleanInputText,
    attachments: turn.attachments.map((row) => ({
      resourceId: row.resource_id,
      versionId: row.resource_version_id,
      name: row.name,
      mediaType: row.media_type,
      sizeBytes: Number(row.size_bytes),
    })),
    ...(turn.assistantReply === undefined ? {} : { originalReply: turn.assistantReply }),
    ...(judgement === undefined ? {} : { judgement }),
    assertions: draft.assertions,
    priorTurns,
    availablePriorTurns: priorRunIds.length,
    suggestedPriorTurns,
    limitations: evaluationReplayLimitations({
      judgement,
      priorTurns: prior.map(({ toolCalls, assistantReply }) => ({
        toolCalls,
        assistantText: assistantReply,
      })),
      reachesFirstTurn:
        reachesFirstTurn &&
        (automatic ? draft.needsHistory : requested > 0) &&
        prior.length === priorRunIds.length,
      priorTurnsOmitted: prior.length < requested,
    }),
    ...(existingCaseId === undefined ? {} : { existingCaseId }),
  };
}

export async function draftRunCases(
  pool: Pool,
  actorUserId: string,
  request: DraftRequest,
  cliRunAccess?: CliRunAccess,
): Promise<EvaluationData<"draftImportCases">> {
  const { suiteId } = request;
  const timeZone = requireTimeZone(request.timeZone ?? DEFAULT_HISTORY_DIRECTORY_TIME_ZONE);
  const suite =
    suiteId === undefined
      ? undefined
      : await withTransaction(pool, (client) => requireOpenSuite(client, actorUserId, suiteId));
  const items: EvaluationData<"draftImportCases">["items"] = [];
  for (const item of request.items) {
    try {
      const draft = await withTransaction(pool, (client) =>
        draftRunCase(client, actorUserId, item, { ...request, timeZone }, cliRunAccess),
      ).catch((error: unknown) => {
        throw mapPersistenceError(error, "起草真实对话评测用例");
      });
      items.push(draft ?? failed(item, "not_found"));
    } catch (error) {
      items.push(runFailure(item, error));
    }
  }
  return {
    ...(suite === undefined ? {} : { reviewerConfigured: suite.reviewerConfigured }),
    items,
  };
}

async function importRunCase(
  pool: Pool,
  proxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  suiteId: string,
  item: ImportRequest["items"][number],
  cliRunAccess: CliRunAccess | undefined,
): Promise<ImportItem> {
  const { tenantId, runId, name, assertions, priorTurnCount, textOnly } = item;
  if (hasUnfilledPlaceholder(assertions)) return failed(item, "placeholder_unfilled");
  try {
    assertEvaluationArguments({ assertions });
    validateEvaluationAssertions(assertions, "/assertions");
  } catch (error) {
    return importFailure(item, error);
  }
  try {
    const imported = await importCaseFromRealRun(pool, proxy, actorUserId, undefined, suiteId, {
      tenantId,
      runId,
      assertions,
      skipExisting: true,
      cliRunAccess,
      ...(name === undefined ? {} : { caseName: name }),
      ...(priorTurnCount === undefined ? {} : { priorTurnCount }),
      ...(textOnly === undefined ? {} : { textOnly }),
    });
    if (imported === undefined) return failed(item, "not_found");
    return { tenantId, runId, status: "added", caseId: imported.testCase.id };
  } catch (error) {
    if (error instanceof EvaluationCaseAlreadyImported)
      return { tenantId, runId, status: "existing", caseId: error.caseId };
    return importFailure(item, error);
  }
}

/** 每条运行独立提交；已加入的跳过，失败的不影响其他条，因此同一请求可以安全重试。 */
export async function importRunCases(
  pool: Pool,
  proxy: EvaluationAttachmentProxyPort | undefined,
  actorUserId: string,
  suiteId: string,
  request: ImportRequest,
  cliRunAccess?: CliRunAccess,
): Promise<EvaluationData<"importSourceCases">> {
  await withTransaction(pool, (client) => requireOpenSuite(client, actorUserId, suiteId));
  const items: EvaluationData<"importSourceCases">["items"] = [];
  for (const item of request.items)
    items.push(await importRunCase(pool, proxy, actorUserId, suiteId, item, cliRunAccess));
  const suite = await withTransaction(pool, async (client) => {
    await requireActiveEvaluationAdmin(client, actorUserId);
    const { rows } = await client.query<{ content_version: string; reviewer: boolean }>(
      `SELECT suite.content_version,
              EXISTS(SELECT 1 FROM agent_evaluation_review_configs c WHERE c.suite_id=suite.id) AS reviewer
         FROM agent_evaluation_suites suite WHERE suite.id=$1`,
      [suiteId],
    );
    if (!rows[0]) throw new EvaluationRedesignError("NOT_FOUND");
    return rows[0];
  });
  return {
    suiteId,
    contentVersion: Number(suite.content_version),
    reviewerConfigured: suite.reviewer,
    items,
  };
}
