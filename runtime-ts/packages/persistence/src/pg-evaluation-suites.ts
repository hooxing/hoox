import { createHash, randomUUID } from "node:crypto";
import {
  assertEvaluationArguments,
  type EvaluationCaseFileFormat,
  EvaluationRedesignError,
  evaluationFieldError,
  parseEvaluationCaseFile,
  renderEvaluationCaseFile,
  validateEvaluationAssertions,
  validateEvaluationScoreRubrics,
  validateEvaluationToolResponses,
} from "@hoox/admin-control";
import { digestCanonical } from "@hoox/domain";
import {
  type EvaluationCase,
  type EvaluationPortableCase,
  type EvaluationRedesignRequest,
  type EvaluationRedesignResponse,
  type EvaluationRedesignRoute,
  type EvaluationSuiteDetail,
  type EvaluationSuiteSummary,
  evaluationRedactedImportedCaseName,
} from "@hoox/protocol";
import {
  type CliCaseAccess,
  cliCaseSourcePredicate,
  setCliRunAccess,
} from "./cli-user-app-run-scope.js";
import type { EvaluationAttachmentProxyPort } from "./pg-evaluation-attachment-proxy.js";
import {
  evaluationReplayColumn,
  reclaimReleasedEvaluationBlobs,
  resolveActiveEvaluationContentAccess,
  resolveEvaluationActorRole,
  stageReleasedEvaluationBlobs,
} from "./pg-evaluation-import.js";
import {
  approvedReviewerModel,
  readEvaluationReviewerRubric,
} from "./pg-evaluation-reviewer-config.js";
import { type Pool, type PoolClient, withTransaction } from "./postgres.js";

export type EvaluationData<R extends EvaluationRedesignRoute> =
  EvaluationRedesignResponse<R> extends { data: infer D } ? D : never;
type Request<R extends EvaluationRedesignRoute> = EvaluationRedesignRequest<R>;
type CaseContent = Extract<
  EvaluationData<"listCases">,
  { contentAccess: true }
>["items"][number]["content"];
type Reviewer = Extract<EvaluationSuiteDetail, { contentAccess: true }>["reviewer"];

export async function requireEvaluationRole(client: PoolClient, actor: string, content = false) {
  if (!(await resolveEvaluationActorRole(client, actor)))
    throw new EvaluationRedesignError("FORBIDDEN");
  if (content && !(await resolveActiveEvaluationContentAccess(client, actor)))
    throw new EvaluationRedesignError("FORBIDDEN");
}

export function checkEvaluationVersion(
  suiteId: string,
  currentContentVersion: number,
  expected?: number,
) {
  if (expected !== undefined && currentContentVersion !== expected)
    throw new EvaluationRedesignError("CONFLICT", {
      kind: "content_version",
      suiteId,
      currentContentVersion,
    });
}

export async function lockEvaluationSuite(
  client: PoolClient,
  suiteId: string,
  expected?: number,
  exclusive = true,
  includeArchived = false,
) {
  const row = (
    await client.query<{ content_version: string; archived_at: Date | null }>(
      `SELECT content_version,archived_at FROM agent_evaluation_suites WHERE id=$1 FOR ${exclusive ? "UPDATE" : "SHARE"}`,
      [suiteId],
    )
  ).rows[0];
  if (!row) throw new EvaluationRedesignError("NOT_FOUND");
  const version = Number(row.content_version);
  checkEvaluationVersion(suiteId, version, expected);
  if (!includeArchived && row.archived_at !== null) throw new EvaluationRedesignError("CONFLICT");
  return version;
}

export async function evaluationCommand<T>(
  client: PoolClient,
  actor: string,
  operation: "import_case_file" | "launch_batches",
  key: string,
  digest: string,
  work: () => Promise<T>,
): Promise<T> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    JSON.stringify([actor, operation, key]),
  ]);
  await requireEvaluationRole(client, actor, true);
  const prior = (
    await client.query<{ request_digest: string; response: T }>(
      `SELECT request_digest,response FROM agent_evaluation_commands WHERE actor_user_id=$1 AND operation=$2 AND idempotency_key=$3`,
      [actor, operation, key],
    )
  ).rows[0];
  if (prior) {
    if (prior.request_digest !== digest) throw new EvaluationRedesignError("CONFLICT");
    return prior.response;
  }
  const response = await work();
  await client.query(
    `INSERT INTO agent_evaluation_commands(actor_user_id,operation,idempotency_key,request_digest,response) VALUES($1,$2,$3,$4,$5::jsonb)`,
    [actor, operation, key, digest, JSON.stringify(response)],
  );
  return response;
}

export function evaluationPage(cursor: string | undefined, scope: unknown) {
  const digest = digestCanonical(scope);
  const encode = (id: string) => Buffer.from(JSON.stringify([digest, id])).toString("base64url");
  let after: string | null = null;
  if (cursor !== undefined) {
    try {
      const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (
        !Array.isArray(value) ||
        value.length !== 2 ||
        value[0] !== digest ||
        typeof value[1] !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(value[1]) ||
        encode(value[1]) !== cursor
      )
        throw new Error();
      after = value[1];
    } catch {
      throw new EvaluationRedesignError("INVALID_REQUEST");
    }
  }
  const next = (items: Array<{ id: string }>, limit: number) =>
    items.length > limit ? encode(items[limit - 1]?.id ?? "") : undefined;
  return { after, next, encode };
}

export async function bumpEvaluationVersion(client: PoolClient, suiteId: string): Promise<number> {
  const result = await client.query<{ content_version: string }>(
    "UPDATE agent_evaluation_suites SET content_version=content_version+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING content_version",
    [suiteId],
  );
  const version = result.rows[0]?.content_version;
  if (!version) throw new EvaluationRedesignError("NOT_FOUND");
  return Number(version);
}

interface SuiteRow {
  id: string;
  info: EvaluationSuiteSummary;
}
interface SuiteDetailRow extends SuiteRow {
  allowed: boolean;
  reviewer: Reviewer;
}
// 旧批次把全部无法判定持久化为 failed；读取时保留原始结算并统一批次生命周期语义。
export function evaluationBatchStatusSql(alias: "b" | "run"): string {
  return `CASE WHEN ${alias}.status='failed' AND ${alias}.total_cases>0 AND ${alias}.unknown_cases=${alias}.total_cases THEN 'completed' ELSE ${alias}.status END`;
}
const suiteColumns = `suite.id, jsonb_strip_nulls(jsonb_build_object(
  'suiteId',suite.id,'name',suite.name,'description',suite.description,'contentVersion',suite.content_version,
  'status',CASE WHEN suite.archived_at IS NULL THEN 'active' ELSE 'archived' END,
  'caseCount',(SELECT count(*) FROM agent_evaluation_cases c WHERE c.suite_id=suite.id AND c.removed_at IS NULL),
  'usedDefinitionIds',COALESCE((SELECT jsonb_agg(DISTINCT b.definition_id ORDER BY b.definition_id) FROM agent_evaluation_runs b WHERE b.suite_id=suite.id),'[]'::jsonb),'updatedAt',suite.updated_at
)) || CASE WHEN recent.info IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('recentBatch',recent.info) END AS info`;
const suiteSource = `FROM agent_evaluation_suites suite
LEFT JOIN LATERAL (
 SELECT jsonb_build_object('batchId',b.id,'target',jsonb_build_object('definitionId',b.definition_id,'revisionId',b.revision_id,
 'revisionStatus',CASE WHEN revoked.revision_id IS NOT NULL THEN 'revoked' ELSE r.status END),
 'createdAt',b.created_at,'status',${evaluationBatchStatusSql("b")},
 'passRate',b.passed_cases::numeric/NULLIF(b.passed_cases+b.failed_cases,0),
 'averageScore',(SELECT avg(score) FROM agent_evaluation_results r WHERE r.evaluation_run_id=b.id AND r.suite_id=b.suite_id)) AS info
 FROM agent_evaluation_runs b JOIN agent_revisions r ON r.id=b.revision_id AND r.definition_id=b.definition_id
 LEFT JOIN agent_revision_revocations revoked ON revoked.revision_id=b.revision_id
 WHERE b.suite_id=suite.id ORDER BY b.created_at DESC,b.id DESC LIMIT 1
) recent ON true`;

function toSummary(row: SuiteRow): EvaluationSuiteSummary {
  return {
    ...row.info,
    updatedAt: new Date(row.info.updatedAt).toISOString(),
    ...(row.info.recentBatch
      ? {
          recentBatch: {
            ...row.info.recentBatch,
            createdAt: new Date(row.info.recentBatch.createdAt).toISOString(),
          },
        }
      : {}),
  };
}
async function getSuite(
  client: PoolClient,
  actor: string,
  suiteId: string,
): Promise<EvaluationSuiteDetail> {
  const row = (
    await client.query<SuiteDetailRow>(
      `SELECT ${suiteColumns},access.allowed,CASE WHEN conf.suite_id IS NOT NULL AND access.allowed THEN
       jsonb_strip_nulls(jsonb_build_object('model',conf.reviewer_model,'rubric',NULLIF(conf.reviewer_rubric,''),
         'includeToolResults',conf.include_tool_results)) END AS reviewer
       ${suiteSource}
       CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM platform_control_operators a JOIN user_accounts u USING(user_id)
        WHERE a.user_id=$2 AND a.status='active' AND a.role='admin' AND u.status='active') AS allowed) access
       LEFT JOIN agent_evaluation_review_configs conf ON conf.suite_id=suite.id AND access.allowed WHERE suite.id=$1`,
      [suiteId, actor],
    )
  ).rows[0];
  if (!row) throw new EvaluationRedesignError("NOT_FOUND");
  const info = toSummary(row);
  if (row.allowed) {
    const active = info.status === "active";
    const executor = active
      ? (
          await client.query<{ tenant_id: string }>(
            "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=current_setting('app.user_id',true)",
          )
        ).rows[0]
      : undefined;
    if (executor)
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [executor.tenant_id]);
    const eligible =
      !!executor &&
      !!(
        await client.query(
          "SELECT 1 FROM admin_evaluation_review_executor WHERE user_id=current_setting('app.user_id',true)",
        )
      ).rowCount;
    if (await resolveActiveEvaluationContentAccess(client, actor))
      return {
        ...info,
        contentAccess: true,
        reviewer: row.reviewer,
        permissions: { canWrite: active, canExport: true, canLaunch: eligible },
      };
    await requireEvaluationRole(client, actor);
  }
  return {
    ...info,
    contentAccess: false,
    permissions: { canWrite: false, canExport: false, canLaunch: false },
  };
}
async function saveReviewer(
  client: PoolClient,
  suiteId: string,
  reviewer: Reviewer,
  path?: string,
) {
  if (!reviewer?.rubric?.trim()) {
    const dependent = await client.query(
      `SELECT 1 FROM admin_evaluation_case_projection c
       JOIN agent_evaluation_cases persisted USING(suite_id,id)
       CROSS JOIN LATERAL jsonb_array_elements(c.assertions) assertion
       WHERE c.suite_id=$1 AND persisted.removed_at IS NULL
         AND assertion->>'kind'='model_score' AND COALESCE(btrim(assertion->>'rubric'),'')='' LIMIT 1`,
      [suiteId],
    );
    if (dependent.rowCount)
      throw evaluationFieldError(
        "/changes/reviewer/rubric",
        "REQUIRED",
        "仍有裁判打分检查项使用评测集的裁判说明",
      );
  }
  if (reviewer === null) {
    await client.query("DELETE FROM agent_evaluation_review_configs WHERE suite_id=$1", [suiteId]);
    return;
  }
  const model = await approvedReviewerModel(client, reviewer.model, path);
  await client.query(
    `INSERT INTO agent_evaluation_review_configs(suite_id,reviewer_model,reviewer_rubric,include_tool_results)
      VALUES($1,$2::jsonb,$3,$4) ON CONFLICT(suite_id) DO UPDATE SET reviewer_model=EXCLUDED.reviewer_model,
        reviewer_rubric=EXCLUDED.reviewer_rubric,include_tool_results=EXCLUDED.include_tool_results`,
    [
      suiteId,
      JSON.stringify(model),
      reviewer.rubric?.trim() ? reviewer.rubric : "",
      reviewer.includeToolResults ?? false,
    ],
  );
}

interface CaseRow {
  id: string;
  name: string;
  imported: boolean;
  content: CaseContent | null;
}
interface CaseSelection {
  version: number;
  allowed: boolean;
  rows: CaseRow[];
  nextCursor?: string;
}

async function selectCases(
  client: PoolClient,
  actor: string,
  suiteId: string,
  input: Request<"listCases">["query"] & { caseIds?: string[]; export?: EvaluationCaseFileFormat },
  cli?: CliCaseAccess,
): Promise<CaseSelection> {
  if (cli) await setCliRunAccess(client, { kind: "user-app", tokenId: cli.tokenId });
  const { cursor, limit = 50, contentVersion, caseIds, export: format } = input;
  const page = evaluationPage(cursor, [suiteId, caseIds ?? null, format ?? null]);
  const result = await client.query<{
    version: string;
    allowed: boolean;
    cases: CaseRow[];
    has_more: boolean;
  }>(
    `WITH scope AS MATERIALIZED (
       SELECT suite.content_version, EXISTS (SELECT 1 FROM platform_control_operators a JOIN user_accounts u USING(user_id)
         WHERE a.user_id=$2 AND a.status='active' AND a.role='admin' AND u.status='active') AS allowed
       FROM agent_evaluation_suites suite WHERE suite.id=$1
     ), picked AS MATERIALIZED (
       SELECT c.id,c.created_at FROM agent_evaluation_cases c CROSS JOIN scope
       WHERE c.suite_id=$1 AND c.removed_at IS NULL AND ($3::bigint IS NULL OR scope.content_version=$3)
         AND ($6::text[] IS NULL OR c.id=ANY($6))
         AND ($4::text IS NULL OR (c.created_at,c.id COLLATE "C")>(SELECT prior.created_at,prior.id COLLATE "C"
           FROM agent_evaluation_cases prior WHERE prior.suite_id=$1 AND prior.id=$4))
       ORDER BY c.created_at,c.id COLLATE "C" LIMIT ($5 + 1)
     ), selected AS MATERIALIZED (
       SELECT p.*,dialogue.goal,dialogue.max_turns,responses.tool_responses,${evaluationReplayColumn("p", "prior_turns")} AS replay_turns,
         ${evaluationReplayColumn("p", "judgement")} AS source_judgement FROM (SELECT id FROM picked ORDER BY created_at,id COLLATE "C" LIMIT $5) ids
       JOIN admin_evaluation_case_projection p ON p.id=ids.id AND p.suite_id=$1
       LEFT JOIN admin_evaluation_case_dialogue dialogue ON (dialogue.suite_id,dialogue.id)=(p.suite_id,p.id)
       LEFT JOIN admin_evaluation_case_tool_responses responses ON (responses.suite_id,responses.id)=(p.suite_id,p.id)
     ), access AS MATERIALIZED (
       SELECT scope.allowed${
         cli
           ? ` AND NOT EXISTS (SELECT 1 FROM selected p WHERE p.is_imported
             AND NOT ${cliCaseSourcePredicate("$9", "p.source_tenant_id", "p.source_run_id")})`
           : ""
} AS allowed FROM scope
     ), audited AS (
       INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary,returned_run_count)
       SELECT 'eval_audit_' || gen_random_uuid()::text,$2,p.source_tenant_id,replayed.run_id,
           jsonb_build_object('reason',CASE WHEN $7::text IS NULL THEN '评测正文读取' ELSE '评测用例导出' END,
             'suiteId',$1::text,'caseId',p.id,'threadId',p.source_thread_id,'importAuditId',p.import_audit_id),1
       FROM selected p CROSS JOIN access CROSS JOIN LATERAL (SELECT p.source_run_id AS run_id UNION ALL
         SELECT turn->>'runId' FROM jsonb_array_elements(COALESCE(p.replay_turns,'[]'::jsonb)) turn) replayed
       WHERE access.allowed AND p.is_imported AND p.import_audit_id IS NOT NULL
       RETURNING tenant_id,run_id,query_summary
     ) SELECT scope.content_version AS version,access.allowed,(SELECT count(*)>$5 FROM picked) AS has_more,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'imported',p.is_imported,
         'name',CASE WHEN disclosed.ok THEN p.name ELSE $8 END,
         'content',CASE WHEN access.allowed AND disclosed.ok THEN jsonb_build_object(
           'inputText',p.input_text,'assertions',p.assertions,'attachments',p.attachments
         ) || CASE WHEN p.is_imported THEN jsonb_build_object('source',jsonb_build_object(
           'origin',p.source_origin,'tenantId',p.source_tenant_id,'threadId',p.source_thread_id,'runId',p.source_run_id,
           'importedAt',to_char(p.imported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'importedByUserId',p.imported_by_user_id,'importAuditId',p.import_audit_id
         )) ELSE '{}'::jsonb END
           || CASE WHEN p.replay_turns IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('priorTurns',p.replay_turns) END
           || CASE WHEN p.source_judgement IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('judgement',p.source_judgement) END
           || CASE WHEN p.goal IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('goal',p.goal,'maxTurns',p.max_turns) END
           || CASE WHEN p.tool_responses IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('toolResponses',p.tool_responses) END END) ORDER BY p.created_at,p.id COLLATE "C")
       FROM selected p CROSS JOIN LATERAL (SELECT NOT p.is_imported OR EXISTS (
         SELECT 1 FROM audited a WHERE a.tenant_id=p.source_tenant_id AND a.run_id=p.source_run_id
           AND a.query_summary->>'suiteId'=p.suite_id AND a.query_summary->>'caseId'=p.id
           AND a.query_summary->>'threadId'=p.source_thread_id AND a.query_summary->>'importAuditId'=p.import_audit_id
       ) AS ok) disclosed),'[]'::jsonb) AS cases FROM scope CROSS JOIN access`,
    [
      suiteId,
      actor,
      contentVersion ?? null,
      page.after,
      limit,
      caseIds ?? null,
      format ?? null,
      evaluationRedactedImportedCaseName,
      ...(cli ? [cli.workspaceId] : []),
    ],
  );
  const row = result.rows[0];
  if (!row) {
    await requireEvaluationRole(client, actor, format !== undefined);
    throw new EvaluationRedesignError("NOT_FOUND");
  }
  const version = Number(row.version);
  checkEvaluationVersion(suiteId, version, contentVersion);
  const last = row.cases.at(-1);
  const nextCursor = row.has_more && last ? page.encode(last.id) : undefined;
  return { version, allowed: row.allowed, rows: row.cases, ...(nextCursor ? { nextCursor } : {}) };
}

async function insertCases(
  client: PoolClient,
  suiteId: string,
  values: Array<EvaluationPortableCase & { attachments?: EvaluationCase["attachments"] }>,
): Promise<string[]> {
  const rows = values.map((value, position) => ({
    ...value,
    id: `eval_case_${randomUUID()}`,
    attachments: value.attachments ?? [],
    position,
  }));
  // 用例按 created_at 展示，而默认值是事务时间，同批会并列。起点取一次时钟时间，批内按提交位置递增。
  await client.query(
    `WITH stamped AS MATERIALIZED (SELECT clock_timestamp() AS started)
   INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,attachments,assertions,goal,max_turns,tool_responses,created_at)
   SELECT item.id,$1,item.name,item."inputText",item.attachments,item.assertions,item.goal,COALESCE(item."maxTurns",10),
          NULLIF(item."toolResponses",'[]'::jsonb),
          stamped.started+item.position*interval '1 microsecond'
   FROM stamped,jsonb_to_recordset($2::jsonb)
     AS item(id text,name text,"inputText" text,attachments jsonb,assertions jsonb,goal text,"maxTurns" integer,"toolResponses" jsonb,position integer)`,
    [suiteId, JSON.stringify(rows)],
  );
  return rows.map((row) => row.id);
}

async function releaseCopies(
  client: PoolClient,
  suiteId: string,
  caseId: string | null,
  keep: string[] = [],
) {
  const released = await client.query<{ copy_id: string; physical_object_key: string }>(
    `DELETE FROM agent_evaluation_case_attachments
    WHERE suite_id=$1 AND ($2::text IS NULL OR case_id=$2) AND NOT(copy_id=ANY($3::text[])) RETURNING copy_id,physical_object_key`,
    [suiteId, caseId, keep],
  );
  if (released.rowCount) await stageReleasedEvaluationBlobs(client, released.rows);
  return released.rows.length;
}

export class PgIndependentEvaluationSuites {
  constructor(
    private readonly pool: Pool,
    private readonly proxy?: EvaluationAttachmentProxyPort,
  ) {}

  async listSuites(
    actor: string,
    query: Request<"listSuites">["query"],
    cliWorkspaceId?: string,
  ): Promise<EvaluationData<"listSuites">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      const {
        cursor,
        limit = 50,
        search,
        definitionId,
        includeArchived,
        reviewerConfigured,
      } = query;
      const page = evaluationPage(cursor, [
        search ?? null,
        definitionId ?? null,
        includeArchived ?? false,
        ...(reviewerConfigured ? ["reviewer"] : []),
        ...(cliWorkspaceId ? [cliWorkspaceId] : []),
      ]);
      const rows = (
        await client.query<SuiteRow>(
          `SELECT ${suiteColumns} ${suiteSource}
        WHERE ($1::text IS NULL OR (suite.created_at,suite.id)<(SELECT prior.created_at,prior.id FROM agent_evaluation_suites prior WHERE prior.id=$1))
          AND ($2 OR suite.archived_at IS NULL)
          AND ($3::text IS NULL OR strpos(lower(suite.name),lower($3))>0 OR strpos(lower(suite.description),lower($3))>0)
          AND ($4::text IS NULL OR EXISTS(SELECT 1 FROM agent_evaluation_runs b WHERE b.suite_id=suite.id AND b.definition_id=$4))
          ${reviewerConfigured ? "AND EXISTS(SELECT 1 FROM agent_evaluation_review_configs c WHERE c.suite_id=suite.id)" : ""}
          ${cliWorkspaceId === undefined ? "" : "AND suite.cli_workspace_id=$6"}
        ORDER BY suite.created_at DESC,suite.id DESC LIMIT $5`,
          [
            page.after,
            includeArchived ?? false,
            search ?? null,
            definitionId ?? null,
            limit + 1,
            ...(cliWorkspaceId === undefined ? [] : [cliWorkspaceId]),
          ],
        )
      ).rows;
      const nextCursor = page.next(rows, limit);
      return {
        canCreate: await resolveActiveEvaluationContentAccess(client, actor),
        items: rows.slice(0, limit).map(toSummary),
        ...(nextCursor ? { nextCursor } : {}),
      };
    });
  }

  async getSuite(actor: string, suiteId: string) {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      return getSuite(client, actor, suiteId);
    });
  }

  async createSuite(actor: string, input: Request<"createSuite">["body"], cliWorkspaceId?: string) {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      const suiteId = `eval_suite_${randomUUID()}`;
      await client.query(
        cliWorkspaceId === undefined
          ? "INSERT INTO agent_evaluation_suites(id,name,description,created_by) VALUES($1,$2,$3,$4)"
          : "INSERT INTO agent_evaluation_suites(id,name,description,created_by,cli_workspace_id) VALUES($1,$2,$3,$4,$5)",
        [
          suiteId,
          input.name,
          input.description,
          actor,
          ...(cliWorkspaceId === undefined ? [] : [cliWorkspaceId]),
        ],
      );
      if (input.reviewer) await saveReviewer(client, suiteId, input.reviewer);
      await requireEvaluationRole(client, actor, true);
      return getSuite(client, actor, suiteId);
    });
  }

  async updateSuite(actor: string, suiteId: string, input: Request<"updateSuite">["body"]) {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      await lockEvaluationSuite(client, suiteId, input.expectedContentVersion);
      await requireEvaluationRole(client, actor, true);
      await client.query(
        "UPDATE agent_evaluation_suites SET name=COALESCE($2,name),description=COALESCE($3,description) WHERE id=$1",
        [suiteId, input.changes.name ?? null, input.changes.description ?? null],
      );
      if (input.changes.reviewer !== undefined)
        await saveReviewer(client, suiteId, input.changes.reviewer, "/changes/reviewer/model");
      await bumpEvaluationVersion(client, suiteId);
      await requireEvaluationRole(client, actor, true);
      return getSuite(client, actor, suiteId);
    });
  }

  async archiveSuite(
    actor: string,
    suiteId: string,
    expected: number,
  ): Promise<EvaluationData<"archiveSuite">> {
    const result = await withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      await lockEvaluationSuite(client, suiteId, expected);
      await requireEvaluationRole(client, actor, true);
      await client.query(
        "UPDATE agent_evaluation_suites SET archived_at=clock_timestamp() WHERE id=$1",
        [suiteId],
      );
      const released = await releaseCopies(client, suiteId, null);
      const contentVersion = await bumpEvaluationVersion(client, suiteId);
      await requireEvaluationRole(client, actor, true);
      return { contentVersion, released };
    });
    if (result.released) await this.reclaim();
    return { suiteId, contentVersion: result.contentVersion, status: "archived" };
  }

  async listCases(
    actor: string,
    suiteId: string,
    query: Request<"listCases">["query"],
    cli?: CliCaseAccess,
  ): Promise<EvaluationData<"listCases">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor);
      const page = await selectCases(client, actor, suiteId, query, cli);
      const fields = {
        contentVersion: page.version,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
      if (page.allowed) {
        return {
          ...fields,
          contentAccess: true,
          items: page.rows.map((row) => {
            if (!row.content) throw new EvaluationRedesignError("FORBIDDEN");
            return { caseId: row.id, name: row.name, imported: row.imported, content: row.content };
          }),
        };
      }
      return {
        ...fields,
        contentAccess: false,
        items: page.rows.map((row) =>
          row.imported
            ? { caseId: row.id, name: evaluationRedactedImportedCaseName, imported: true }
            : { caseId: row.id, name: row.name, imported: false },
        ),
      };
    });
  }

  async updateCases(
    actor: string,
    suiteId: string,
    input: Request<"updateCases">["body"],
  ): Promise<EvaluationData<"updateCases">> {
    const result = await withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      await lockEvaluationSuite(client, suiteId, input.expectedContentVersion);
      await requireEvaluationRole(client, actor, true);
      const seen = new Set<string>();
      const reviewerRubric = await readEvaluationReviewerRubric(client, suiteId);
      const changedCaseIds: string[] = [];
      let released = 0;
      for (const [index, op] of input.operations.entries()) {
        if (op.op === "add") {
          assertEvaluationArguments(op.value);
          validateEvaluationAssertions(
            op.value.assertions,
            `/operations/${index}/value/assertions`,
          );
          validateEvaluationScoreRubrics(
            op.value.assertions,
            `/operations/${index}/value/assertions`,
            reviewerRubric,
          );
          validateEvaluationToolResponses(
            op.value.toolResponses,
            `/operations/${index}/value/toolResponses`,
          );
          changedCaseIds.push(...(await insertCases(client, suiteId, [op.value])));
          continue;
        }
        if (seen.has(op.caseId)) throw new EvaluationRedesignError("INVALID_REQUEST");
        seen.add(op.caseId);
        const existing = await client.query(
          "SELECT 1 FROM agent_evaluation_cases WHERE id=$1 AND suite_id=$2 AND removed_at IS NULL",
          [op.caseId, suiteId],
        );
        if (!existing.rowCount) throw new EvaluationRedesignError("NOT_FOUND");
        if (op.op === "retire") {
          await client.query(
            "UPDATE agent_evaluation_cases SET removed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1 AND suite_id=$2",
            [op.caseId, suiteId],
          );
          released += await releaseCopies(client, suiteId, op.caseId);
        } else {
          const { name, inputText, assertions, attachments, toolResponses } = op.changes;
          validateEvaluationToolResponses(
            toolResponses,
            `/operations/${index}/changes/toolResponses`,
          );
          if (assertions) {
            assertEvaluationArguments({ assertions });
            validateEvaluationAssertions(assertions, `/operations/${index}/changes/assertions`);
            validateEvaluationScoreRubrics(
              assertions,
              `/operations/${index}/changes/assertions`,
              reviewerRubric,
            );
          }
          let normalized: EvaluationCase["attachments"] | undefined;
          if (attachments) {
            const keep = attachments.flatMap((item) =>
              item.kind === "protected_copy" ? [item.copyId] : [],
            );
            if (new Set(keep).size !== keep.length)
              throw new EvaluationRedesignError("INVALID_REQUEST");
            const persisted = (
              await client.query<{
                copy_id: string;
                name: string;
                media_type: string;
                size: string;
              }>(
                "SELECT copy_id,name,media_type,size_bytes::text AS size FROM agent_evaluation_case_attachments WHERE suite_id=$1 AND case_id=$2 AND copy_id=ANY($3::text[])",
                [suiteId, op.caseId, keep],
              )
            ).rows;
            const byId = new Map(persisted.map((item) => [item.copy_id, item]));
            normalized = attachments.map((item) => {
              if (item.kind !== "protected_copy") return item;
              const att = byId.get(item.copyId);
              if (!att) throw new EvaluationRedesignError("NOT_FOUND");
              return {
                kind: "protected_copy",
                copyId: att.copy_id,
                name: att.name,
                mediaType: att.media_type,
                sizeBytes: Number(att.size),
              };
            });
            released += await releaseCopies(client, suiteId, op.caseId, keep);
          }
          // 留空的字段不进入 SET，避免为保留旧值读取受列 ACL 保护的基础列。
          const values: (string | number | null)[] = [op.caseId, suiteId];
          const changes = ["updated_at=clock_timestamp()"];
          for (const [column, value, cast] of [
            ["name", name, ""],
            ["goal", op.changes.goal, ""],
            ["max_turns", op.changes.goal === null ? 10 : op.changes.maxTurns, ""],
            ["input_text", inputText, ""],
            [
              "tool_responses",
              toolResponses === undefined ? undefined : JSON.stringify(toolResponses),
              "::jsonb",
            ],
            [
              "assertions",
              assertions === undefined ? undefined : JSON.stringify(assertions),
              "::jsonb",
            ],
            [
              "attachments",
              normalized === undefined ? undefined : JSON.stringify(normalized),
              "::jsonb",
            ],
          ] as const) {
            if (value !== undefined) changes.push(`${column}=$${values.push(value)}${cast}`);
          }
          await client.query(
            `UPDATE agent_evaluation_cases SET ${changes.join(",")} WHERE id=$1 AND suite_id=$2`,
            values,
          );
        }
        changedCaseIds.push(op.caseId);
      }
      const contentVersion = await bumpEvaluationVersion(client, suiteId);
      await requireEvaluationRole(client, actor, true);
      return { contentVersion, changedCaseIds, released };
    });
    if (result.released) await this.reclaim();
    return {
      suiteId,
      contentVersion: result.contentVersion,
      changedCaseIds: result.changedCaseIds,
    };
  }

  async importCaseFile(
    actor: string,
    suiteId: string,
    query: Request<"importCaseFile">["query"],
    key: string | undefined,
    bytes: Uint8Array,
  ): Promise<EvaluationData<"importCaseFile">> {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      if (query.mode === "validate") {
        await lockEvaluationSuite(client, suiteId, undefined, false);
        await requireEvaluationRole(client, actor, true);
        const rubric = await readEvaluationReviewerRubric(client, suiteId);
        return {
          mode: "validate",
          report: parseEvaluationCaseFile(query.format, bytes, rubric).report,
        };
      }
      if (!key) throw new EvaluationRedesignError("INVALID_REQUEST");
      const digest = digestCanonical([
        suiteId,
        // Fastify 的查询参数对象使用自定义原型；摘要只绑定校验后的字段。
        {
          format: query.format,
          mode: query.mode,
          expectedContentVersion: query.expectedContentVersion,
        },
        createHash("sha256").update(bytes).digest("hex"),
      ]);
      return evaluationCommand(client, actor, "import_case_file", key, digest, async () => {
        await lockEvaluationSuite(client, suiteId, query.expectedContentVersion);
        await requireEvaluationRole(client, actor, true);
        const rubric = await readEvaluationReviewerRubric(client, suiteId);
        const parsed = parseEvaluationCaseFile(query.format, bytes, rubric);
        if (!parsed.report.valid)
          throw new EvaluationRedesignError("INVALID_REQUEST", {
            kind: "invalid_case_file",
            report: parsed.report,
          });
        const addedCaseIds = await insertCases(client, suiteId, parsed.cases);
        const contentVersion = await bumpEvaluationVersion(client, suiteId);
        await requireEvaluationRole(client, actor, true);
        return { mode: "commit" as const, suiteId, contentVersion, addedCaseIds };
      });
    });
  }

  async exportCaseFile(actor: string, suiteId: string, query: Request<"exportCaseFile">["query"]) {
    return withTransaction(this.pool, async (client) => {
      await requireEvaluationRole(client, actor, true);
      const caseIds = query.caseIds?.split(",").sort();
      if (caseIds && new Set(caseIds).size !== caseIds.length)
        throw new EvaluationRedesignError("INVALID_REQUEST");
      await lockEvaluationSuite(client, suiteId, query.contentVersion, false, true);
      await requireEvaluationRole(client, actor, true);
      if (caseIds) {
        const found = await client.query(
          "SELECT id FROM agent_evaluation_cases WHERE suite_id=$1 AND id=ANY($2::text[]) AND removed_at IS NULL",
          [suiteId, caseIds],
        );
        if (found.rowCount !== caseIds.length) throw new EvaluationRedesignError("NOT_FOUND");
      }
      const selection = await selectCases(client, actor, suiteId, {
        ...(query.cursor ? { cursor: query.cursor } : {}),
        ...(query.limit ? { limit: query.limit } : {}),
        contentVersion: query.contentVersion,
        ...(caseIds ? { caseIds } : {}),
        export: query.format,
      });
      if (!selection.allowed) throw new EvaluationRedesignError("FORBIDDEN");
      if (query.attachments !== "omit") {
        const affected = (
          await client.query<{ count: string }>(
            `SELECT count(*) FROM admin_evaluation_case_projection p
            JOIN agent_evaluation_cases c ON c.id=p.id AND c.suite_id=p.suite_id
            WHERE p.suite_id=$1 AND c.removed_at IS NULL AND ($2::text[] IS NULL OR p.id=ANY($2))
              AND jsonb_array_length(p.attachments)>0`,
            [suiteId, caseIds ?? null],
          )
        ).rows[0];
        const affectedCaseCount = Number(affected?.count ?? 0);
        if (affectedCaseCount)
          throw new EvaluationRedesignError("CONFLICT", {
            kind: "attachments_require_confirmation",
            affectedCaseCount,
          });
      }
      const file = renderEvaluationCaseFile(
        query.format,
        selection.rows.map((item) => {
          if (!item.content) throw new EvaluationRedesignError("FORBIDDEN");
          return {
            name: item.name,
            inputText: item.content.inputText,
            assertions: item.content.assertions,
            ...(item.content.goal
              ? { goal: item.content.goal, maxTurns: item.content.maxTurns }
              : {}),
            ...(item.content.toolResponses ? { toolResponses: item.content.toolResponses } : {}),
          };
        }),
      );
      if (Buffer.byteLength(file) > 8 * 1024 * 1024)
        throw new EvaluationRedesignError("PAYLOAD_TOO_LARGE");
      await requireEvaluationRole(client, actor, true);
      await client.query(
        `INSERT INTO agent_evaluation_export_audits(actor_user_id,suite_id,content_version,case_ids,format)
        VALUES($1,$2,$3,$4::text[],$5)`,
        [actor, suiteId, selection.version, selection.rows.map((row) => row.id), query.format],
      );
      return { body: file, contentVersion: selection.version, nextCursor: selection.nextCursor };
    });
  }

  private async reclaim() {
    await reclaimReleasedEvaluationBlobs(this.pool, this.proxy).catch(() => 0);
  }
}
