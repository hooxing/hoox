import type {
  EvaluationCaseResult,
  EvaluationComparison,
  EvaluationImportCaseRequest,
  EvaluationImportCaseResult,
  EvaluationImportPreview,
  EvaluationImportSourceRunPage,
  EvaluationImportSourceRunsQuery,
  EvaluationImportTurnItem,
  EvaluationRunDetail,
  EvaluationRunSummary,
  EvaluationSuite,
} from "@hoox/protocol";
import { PersistenceError } from "./errors.js";
import type { EvaluationAttachmentProxyPort } from "./pg-evaluation-attachment-proxy.js";
import {
  importCaseFromRealRun,
  listThreadTurnsForEvaluationImport,
  previewRunForEvaluationImport,
  readProtectedEvaluationAttachment,
  reclaimReleasedEvaluationBlobs,
  recordEvaluationContentAudit,
  resolveActiveEvaluationContentAccess,
  resolveEvaluationActorRole,
  searchFormalRunsForEvaluationImport,
  stageReleasedEvaluationBlobs,
} from "./pg-evaluation-import.js";
import type { Pool, PoolClient } from "./postgres.js";
import { withTransaction } from "./postgres.js";

const stagingCleanupIntervalMs = 10_000;

async function authorized(client: PoolClient, actorUserId: string): Promise<boolean> {
  const role = await resolveEvaluationActorRole(client, actorUserId);
  if (role === undefined) throw new PersistenceError("CONSTRAINT_VIOLATION", "评测管理权限不足");
  return role === "admin";
}

export class PgEvaluationRepository {
  private lastStagingCleanupAt = 0;

  constructor(
    private readonly pool: Pool,
    private readonly attachmentProxy?: EvaluationAttachmentProxyPort,
  ) {}

  close(): void {
    this.attachmentProxy?.close?.();
  }

  async listSuites(actorUserId: string, definitionId: string): Promise<readonly EvaluationSuite[]> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      // 正文语句必须看到此前已提交的撤权；只解封本语句实际写入审计的来源。
      const result = await client.query<{ suite: EvaluationSuite; content_access: boolean }>(
        `WITH content_access AS MATERIALIZED (
           SELECT EXISTS (
             SELECT 1 FROM platform_control_operators actor
              JOIN user_accounts account ON account.user_id=actor.user_id AND account.status='active'
              WHERE actor.user_id=$2 AND actor.status='active' AND actor.role='admin'
           ) AS allowed
         ), audited AS (
           INSERT INTO admin_run_content_access_audits(
             audit_id, actor_user_id, tenant_id, run_id, query_summary, returned_run_count
           )
           SELECT 'eval_audit_' || gen_random_uuid()::text, $2, test_case.source_tenant_id,
                  test_case.source_run_id, jsonb_build_object(
                    'reason','评测正文读取','definitionId',suite.definition_id,'suiteId',suite.id,
                    'threadId',test_case.source_thread_id,'importAuditId',test_case.import_audit_id
                  ), 1
             FROM admin_evaluation_case_projection test_case
             JOIN agent_evaluation_suites suite ON suite.id=test_case.suite_id
             CROSS JOIN content_access
            WHERE suite.definition_id=$1 AND content_access.allowed AND test_case.is_imported
              AND test_case.import_audit_id IS NOT NULL
           RETURNING tenant_id, run_id, query_summary->>'suiteId' AS suite_id,
                     query_summary->>'threadId' AS thread_id,
                     query_summary->>'importAuditId' AS import_audit_id
         )
         SELECT content_access.allowed AS content_access, jsonb_strip_nulls(jsonb_build_object(
           'id',suite.id,'definitionId',suite.definition_id,'name',suite.name,
           'description',suite.description,
           'reviewerModel',suite.reviewer_model,
           'reviewerRubric',suite.reviewer_rubric,
           'cases',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id',test_case.id,
             'name',CASE WHEN disclosure.audited OR NOT test_case.is_imported THEN test_case.name ELSE '[已脱敏导入用例]' END,
             'inputText',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.input_text ELSE '' END,
             'attachments',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.attachments ELSE '[]'::jsonb END,
             'assertions',CASE WHEN disclosure.audited OR NOT test_case.is_imported THEN test_case.assertions ELSE '[]'::jsonb END,
             'source',CASE WHEN disclosure.audited THEN jsonb_build_object(
               'origin',test_case.source_origin,
               'tenantId',test_case.source_tenant_id,
               'threadId',test_case.source_thread_id,
               'runId',test_case.source_run_id,
               'importedAt',to_char(test_case.imported_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'importedByUserId',test_case.imported_by_user_id,
               'importAuditId',test_case.import_audit_id
             ) ELSE NULL END
           )) ORDER BY test_case.created_at,test_case.id)
             FROM admin_evaluation_case_projection test_case
             CROSS JOIN LATERAL (
               SELECT EXISTS (
                 SELECT 1 FROM audited
                  WHERE audited.suite_id=test_case.suite_id AND audited.tenant_id=test_case.source_tenant_id
                    AND audited.thread_id=test_case.source_thread_id AND audited.run_id=test_case.source_run_id
                    AND audited.import_audit_id=test_case.import_audit_id
               ) AS audited
             ) disclosure
             WHERE test_case.suite_id=suite.id),'[]'::jsonb)
         )) AS suite FROM agent_evaluation_suites suite CROSS JOIN content_access
          WHERE suite.definition_id=$1 ORDER BY suite.created_at,suite.id`,
        [definitionId, actorUserId],
      );
      return result.rows.map((row) => ({ ...row.suite, contentAccess: row.content_access }));
    });
  }

  async saveSuite(actorUserId: string, suite: EvaluationSuite): Promise<void> {
    let hasReleased = false;
    await withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      await client.query(
        `INSERT INTO agent_evaluation_suites(id,definition_id,name,description,reviewer_model,reviewer_rubric,created_by)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)
         ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
           reviewer_model=EXCLUDED.reviewer_model,reviewer_rubric=EXCLUDED.reviewer_rubric,content_version=agent_evaluation_suites.content_version+1,updated_at=clock_timestamp()
         WHERE agent_evaluation_suites.definition_id=EXCLUDED.definition_id`,
        [
          suite.id,
          suite.definitionId,
          suite.name,
          suite.description,
          suite.reviewerModel === undefined ? null : JSON.stringify(suite.reviewerModel),
          suite.reviewerRubric ?? null,
          actorUserId,
        ],
      );
      const exists = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR UPDATE",
        [suite.id, suite.definitionId],
      );
      if (!exists.rowCount)
        throw new PersistenceError("CONSTRAINT_VIOLATION", "评测集不属于指定 Agent");

      const touchesProtected = suite.cases.some(
        (item) =>
          item.source !== undefined ||
          item.attachments.some((attachment) => attachment.kind === "protected_copy"),
      );
      if (touchesProtected && !contentAccess) {
        throw new PersistenceError(
          "CONSTRAINT_VIOLATION",
          "无正文权限不得提交受保护附件或导入用例",
        );
      }

      const existingCaseRows = await client.query<{
        readonly id: string;
        readonly is_imported: boolean;
      }>(`SELECT id, is_imported FROM admin_evaluation_case_projection WHERE suite_id=$1`, [
        suite.id,
      ]);
      const existingImportedIds = new Set(
        existingCaseRows.rows.filter((row) => row.is_imported).map((row) => row.id),
      );

      const caseIds = suite.cases.map((item) => item.id);
      if (!contentAccess) {
        const missingImported = existingCaseRows.rows.some(
          (row) => row.is_imported && !caseIds.includes(row.id),
        );
        const blockingProtected = await client.query<{ readonly id: string }>(
          `SELECT test_case.id
             FROM agent_evaluation_cases test_case
            WHERE test_case.suite_id=$1
              AND NOT(test_case.id=ANY($2::text[]))
              AND EXISTS (
                SELECT 1 FROM agent_evaluation_case_attachments att
                 WHERE att.suite_id=test_case.suite_id AND att.case_id=test_case.id
              )`,
          [suite.id, caseIds],
        );
        if (missingImported || blockingProtected.rowCount) {
          throw new PersistenceError(
            "CONSTRAINT_VIOLATION",
            "无正文权限不得删除导入用例或含受保护副本的用例",
          );
        }
      } else {
        const attachmentRows = await client.query<{
          readonly copy_id: string;
          readonly case_id: string;
          readonly name: string;
          readonly media_type: string;
          readonly size_bytes: string;
        }>(
          `SELECT copy_id,case_id,name,media_type,size_bytes::text
             FROM agent_evaluation_case_attachments
            WHERE suite_id=$1`,
          [suite.id],
        );
        const attachmentMap = new Map(
          attachmentRows.rows.map((row) => [row.copy_id, row] as const),
        );
        const retainedCopyIds: string[] = [];
        for (const item of suite.cases) {
          for (const attachment of item.attachments) {
            if (attachment.kind !== "protected_copy") continue;
            const stored = attachmentMap.get(attachment.copyId);
            if (stored === undefined || stored.case_id !== item.id) {
              throw new PersistenceError(
                "CONSTRAINT_VIOLATION",
                "评测用例受保护附件副本无效或不属于该用例",
              );
            }
            retainedCopyIds.push(stored.copy_id);
          }
        }
        const released = await client.query<{
          readonly copy_id: string;
          readonly physical_object_key: string;
        }>(
          `DELETE FROM agent_evaluation_case_attachments
            WHERE suite_id=$1 AND NOT(copy_id=ANY($2::text[]))
           RETURNING copy_id,physical_object_key`,
          [suite.id, retainedCopyIds],
        );
        if (released.rows.length > 0) {
          await stageReleasedEvaluationBlobs(client, released.rows);
          hasReleased = true;
        }
      }

      await client.query(
        "DELETE FROM agent_evaluation_cases WHERE suite_id=$1 AND NOT(id=ANY($2::text[]))",
        [suite.id, caseIds],
      );

      for (const item of suite.cases) {
        if (item.source !== undefined && !existingImportedIds.has(item.id)) {
          throw new PersistenceError("CONSTRAINT_VIOLATION", "不能通过保存评测集直接伪造导入来源");
        }
        // 低权限保存绝不得覆盖既有导入用例的敏感名称、断言、输入正文或附件副本。
        if (!contentAccess && existingImportedIds.has(item.id)) {
          continue;
        }
        const normalizedAttachments = contentAccess
          ? await (async () => {
              if (!item.attachments.some((att) => att.kind === "protected_copy")) {
                return item.attachments;
              }
              const rows = await client.query<{
                readonly copy_id: string;
                readonly name: string;
                readonly media_type: string;
                readonly size_bytes: string;
              }>(
                `SELECT copy_id,name,media_type,size_bytes::text
                   FROM agent_evaluation_case_attachments
                  WHERE suite_id=$1 AND case_id=$2`,
                [suite.id, item.id],
              );
              const byCopyId = new Map(rows.rows.map((row) => [row.copy_id, row] as const));
              return item.attachments.map((att) => {
                if (att.kind !== "protected_copy") return att;
                const stored = byCopyId.get(att.copyId);
                if (stored === undefined) {
                  throw new PersistenceError(
                    "CONSTRAINT_VIOLATION",
                    "评测用例受保护附件副本不存在",
                  );
                }
                return {
                  kind: "protected_copy" as const,
                  copyId: stored.copy_id,
                  name: stored.name,
                  mediaType: stored.media_type,
                  sizeBytes: Number(stored.size_bytes),
                };
              });
            })()
          : item.attachments;

        await client.query(
          contentAccess
            ? `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,attachments,assertions)
                 VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)
                 ON CONFLICT(id) DO UPDATE SET name=$3,input_text=$4,
                   attachments=$5::jsonb,assertions=$6::jsonb,updated_at=clock_timestamp()
                 WHERE agent_evaluation_cases.suite_id=$2`
            : `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,attachments,assertions)
                 VALUES($1,$2,$3,'','[]'::jsonb,$4::jsonb)
                 ON CONFLICT(id) DO UPDATE SET name=$3,assertions=$4::jsonb,
                   updated_at=clock_timestamp()
                 WHERE agent_evaluation_cases.suite_id=$2`,
          contentAccess
            ? [
                item.id,
                suite.id,
                item.name,
                item.inputText,
                JSON.stringify(normalizedAttachments),
                JSON.stringify(item.assertions),
              ]
            : [item.id, suite.id, item.name, JSON.stringify(item.assertions)],
        );
      }
    });
    if (hasReleased) {
      await reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy).catch(() => 0);
    }
  }

  async deleteSuite(actorUserId: string, definitionId: string, suiteId: string): Promise<boolean> {
    let hasReleased = false;
    const deleted = await withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      const suiteCheck = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR UPDATE",
        [suiteId, definitionId],
      );
      if (!suiteCheck.rowCount) return false;
      if (!contentAccess) {
        const hasProtected = await client.query(
          `SELECT 1 FROM agent_evaluation_cases
            WHERE suite_id=$1
            LIMIT 1`,
          [suiteId],
        );
        if (hasProtected.rowCount) {
          throw new PersistenceError("CONSTRAINT_VIOLATION", "需要正文权限才能删除非空评测集");
        }
      } else {
        const released = await client.query<{
          readonly copy_id: string;
          readonly physical_object_key: string;
        }>(
          `DELETE FROM agent_evaluation_case_attachments
            WHERE suite_id=$1
           RETURNING copy_id,physical_object_key`,
          [suiteId],
        );
        if (released.rows.length > 0) {
          await stageReleasedEvaluationBlobs(client, released.rows);
          hasReleased = true;
        }
      }
      const result = await client.query(
        "DELETE FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2",
        [suiteId, definitionId],
      );
      return Boolean(result.rowCount);
    });
    if (hasReleased) {
      await reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy).catch(() => 0);
    }
    return deleted;
  }

  async checkImportContentAccess(
    actorUserId: string,
  ): Promise<{ readonly contentAccess: boolean }> {
    return withTransaction(
      this.pool,
      async (client) => {
        const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
        return { contentAccess };
      },
      { readOnly: true },
    );
  }

  async searchImportSourceRuns(
    actorUserId: string,
    query: EvaluationImportSourceRunsQuery,
  ): Promise<EvaluationImportSourceRunPage> {
    return searchFormalRunsForEvaluationImport(this.pool, actorUserId, query);
  }

  async listImportThreadTurns(
    actorUserId: string,
    tenantId: string,
    threadId: string,
  ): Promise<readonly EvaluationImportTurnItem[] | undefined> {
    return listThreadTurnsForEvaluationImport(this.pool, actorUserId, tenantId, threadId);
  }

  async previewImportSourceRun(
    actorUserId: string,
    input: {
      readonly tenantId: string;
      readonly runId: string;
      readonly includeAssistantReply: boolean;
      readonly textOnly?: boolean;
    },
  ): Promise<EvaluationImportPreview | undefined> {
    return previewRunForEvaluationImport(this.pool, actorUserId, input);
  }

  async importCaseFromRun(
    actorUserId: string,
    definitionId: string,
    suiteId: string,
    input: EvaluationImportCaseRequest,
  ): Promise<EvaluationImportCaseResult | undefined> {
    return importCaseFromRealRun(
      this.pool,
      this.attachmentProxy,
      actorUserId,
      definitionId,
      suiteId,
      input,
    );
  }

  async readProtectedAttachmentContent(
    actorUserId: string,
    input: {
      readonly definitionId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly copyId: string;
    },
  ) {
    return readProtectedEvaluationAttachment(this.pool, this.attachmentProxy, actorUserId, input);
  }

  async cleanupReleasedAttachments(
    limit = 50,
    options?: { readonly includeStagingCleanup?: boolean },
  ): Promise<number> {
    const now = Date.now();
    const shouldCleanStaging =
      options?.includeStagingCleanup ?? now - this.lastStagingCleanupAt >= stagingCleanupIntervalMs;
    if (shouldCleanStaging) this.lastStagingCleanupAt = now;
    return reclaimReleasedEvaluationBlobs(this.pool, this.attachmentProxy, {
      limit,
      includeStagingCleanup: shouldCleanStaging,
    });
  }

  async startRun(
    actorUserId: string,
    input: {
      readonly id: string;
      readonly definitionId: string;
      readonly suiteId: string;
      readonly revisionId: string;
      readonly maxConcurrency: number;
    },
  ): Promise<EvaluationRunSummary | undefined> {
    return withTransaction(this.pool, async (client) => {
      if (!(await authorized(client, actorUserId)))
        throw new PersistenceError("CONSTRAINT_VIOLATION", "执行评测需要正文权限");
      const executor = await client.query<{ tenant_id: string }>(
        "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=$1",
        [actorUserId],
      );
      const tenantId = executor.rows[0]?.tenant_id;
      if (!tenantId || !(await resolveActiveEvaluationContentAccess(client, actorUserId))) {
        throw new PersistenceError("CONSTRAINT_VIOLATION", "评测执行空间不可用");
      }
      const lockedSuite = await client.query(
        "SELECT id FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR SHARE",
        [input.suiteId, input.definitionId],
      );
      if (!lockedSuite.rowCount) return undefined;
      const target = await client.query<{
        definition_id: string;
        content_version: string;
        total_cases: number;
      }>(
        `SELECT suite.definition_id,suite.content_version,count(test_case.id)::int AS total_cases
           FROM agent_evaluation_suites suite
           JOIN agent_revisions revision ON revision.definition_id=suite.definition_id
             AND revision.id=$3 AND revision.status IN ('draft','published')
           LEFT JOIN agent_evaluation_cases test_case ON test_case.suite_id=suite.id
          WHERE suite.id=$1 AND suite.definition_id=$2
          GROUP BY suite.definition_id,suite.content_version`,
        [input.suiteId, input.definitionId, input.revisionId],
      );
      const row = target.rows[0];
      if (!row) throw new PersistenceError("CONSTRAINT_VIOLATION", "评测集或目标 Revision 不存在");
      const caseSources = await client.query<{
        readonly source: {
          readonly tenantId: string;
          readonly threadId: string;
          readonly runId: string;
        };
      }>(
        `SELECT jsonb_build_object('tenantId',source_tenant_id,'threadId',source_thread_id,'runId',source_run_id) AS source
           FROM admin_evaluation_case_projection WHERE suite_id=$1 AND source_run_id IS NOT NULL`,
        [input.suiteId],
      );
      await recordEvaluationContentAudit(client, {
        actorUserId,
        reason: "评测重放",
        definitionId: input.definitionId,
        suiteId: input.suiteId,
        evaluationRunId: input.id,
        cases: caseSources.rows,
      });
      const executionCases = await client.query<{
        readonly id: string;
        readonly attachments: EvaluationSuite["cases"][number]["attachments"];
      }>(`SELECT id, attachments FROM admin_evaluation_execution_case WHERE suite_id=$1`, [
        input.suiteId,
      ]);
      if (executionCases.rowCount !== row.total_cases) {
        throw new PersistenceError("CONSTRAINT_VIOLATION", "无法读取完整评测用例快照");
      }
      const protectedRows = await client.query<{
        readonly copy_id: string;
        readonly case_id: string;
        readonly name: string;
        readonly media_type: string;
        readonly size_bytes: string;
        readonly sha256: string;
        readonly incarnation_id: string;
        readonly physical_object_key: string;
      }>(
        `SELECT copy_id, case_id, name, media_type, size_bytes::text, sha256,
                incarnation_id::text, physical_object_key
           FROM agent_evaluation_case_attachments
          WHERE suite_id=$1`,
        [input.suiteId],
      );
      const activeCopyById = new Map(
        protectedRows.rows.map((attRow) => [attRow.copy_id, attRow] as const),
      );
      const batchPins: Array<(typeof protectedRows.rows)[number]> = [];
      const seenPins = new Set<string>();
      for (const caseRow of executionCases.rows) {
        for (const attachment of caseRow.attachments) {
          if (attachment.kind !== "protected_copy") continue;
          const stored = activeCopyById.get(attachment.copyId);
          if (stored === undefined || stored.case_id !== caseRow.id) {
            throw new PersistenceError("CONSTRAINT_VIOLATION", "评测受保护附件副本已释放或不可用");
          }
          const pinKey = `${caseRow.id}\0${stored.copy_id}`;
          if (!seenPins.has(pinKey)) {
            seenPins.add(pinKey);
            batchPins.push(stored);
          }
        }
      }
      const inserted = await client.query(
        `INSERT INTO agent_evaluation_runs(
           id,definition_id,suite_id,suite_version,revision_id,tenant_id,status,max_concurrency,total_cases,created_by,finished_at
         ) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $8::integer=0 THEN 'completed' ELSE 'queued' END,$7,$8,$9,CASE WHEN $8=0 THEN clock_timestamp() END)`,
        [
          input.id,
          row.definition_id,
          input.suiteId,
          row.content_version,
          input.revisionId,
          tenantId,
          input.maxConcurrency,
          row.total_cases,
          actorUserId,
        ],
      );
      if (!inserted.rowCount) throw new TypeError("评测运行未写入");
      const insertedJobs = await client.query(
        `INSERT INTO agent_evaluation_case_jobs(
           evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot,is_imported,import_source
         ) SELECT $1,$2,id,'queued',$3,
                  jsonb_build_object('id',id,'name',name,'inputText',input_text,'attachments',attachments,'assertions',assertions),
                  name,assertions,is_imported,source
             FROM admin_evaluation_execution_case WHERE suite_id=$2`,
        [input.id, input.suiteId, tenantId],
      );
      if (
        insertedJobs.rowCount !== row.total_cases ||
        !(await resolveActiveEvaluationContentAccess(client, actorUserId))
      ) {
        throw new PersistenceError("CONSTRAINT_VIOLATION", "无法保存完整评测用例快照");
      }
      for (const pin of batchPins) {
        await client.query(
          `INSERT INTO agent_evaluation_batch_attachments(
             evaluation_run_id, case_id, copy_id, name, media_type, size_bytes,
             sha256, incarnation_id, physical_object_key
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::uuid,$9)`,
          [
            input.id,
            pin.case_id,
            pin.copy_id,
            pin.name,
            pin.media_type,
            Number(pin.size_bytes),
            pin.sha256,
            pin.incarnation_id,
            pin.physical_object_key,
          ],
        );
      }
      const result = await client.query(
        `SELECT id,definition_id,suite_id,revision_id,status,max_concurrency,total_cases,
                passed_cases,failed_cases,unknown_cases,created_at
           FROM agent_evaluation_runs WHERE id=$1`,
        [input.id],
      );
      return this.mapRun(result.rows[0], 0);
    });
  }

  async listRuns(
    actorUserId: string,
    definitionId: string,
  ): Promise<readonly EvaluationRunSummary[]> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const result = await client.query(
        `SELECT run.id,run.definition_id,run.suite_id,run.revision_id,run.status,
                run.max_concurrency,run.total_cases,run.passed_cases,run.failed_cases,
                run.unknown_cases,run.created_at,
                count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_cases
           FROM agent_evaluation_runs run
           LEFT JOIN agent_evaluation_case_jobs job ON job.evaluation_run_id=run.id
          WHERE run.definition_id=$1
          GROUP BY run.id ORDER BY run.created_at DESC,run.id DESC LIMIT 200`,
        [definitionId],
      );
      return result.rows.map((row) => this.mapRun(row, Number(row.cancelled_cases)));
    });
  }

  async readRun(actorUserId: string, runId: string): Promise<EvaluationRunDetail | undefined> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      const runQuery = await client.query(
        `SELECT run.id,run.definition_id,run.suite_id,run.revision_id,run.status,
                run.max_concurrency,run.total_cases,run.passed_cases,run.failed_cases,
                run.unknown_cases,run.created_at,
                count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_cases
           FROM agent_evaluation_runs run
           LEFT JOIN agent_evaluation_case_jobs job ON job.evaluation_run_id=run.id
          WHERE run.id=$1 GROUP BY run.id`,
        [runId],
      );
      const rawRun = runQuery.rows[0];
      if (!rawRun) return undefined;
      if (contentAccess) {
        const sources = await client.query<{
          readonly source: Pick<
            NonNullable<EvaluationSuite["cases"][number]["source"]>,
            "tenantId" | "runId" | "threadId"
          >;
        }>(
          `SELECT source FROM admin_evaluation_job_projection
            WHERE evaluation_run_id=$1 AND is_imported AND source IS NOT NULL`,
          [runId],
        );
        await recordEvaluationContentAudit(client, {
          actorUserId,
          reason: "评测正文读取",
          definitionId: rawRun.definition_id,
          suiteId: rawRun.suite_id,
          evaluationRunId: runId,
          cases: sources.rows,
        });
      }
      const results = await client.query(
        `SELECT job.case_id,
                job.case_name,
                job.is_imported,
                COALESCE(result.outcome,job.status) AS outcome,
                job.run_id,job.tenant_id,result.assertion_results,
                result.score,result.reason
           FROM admin_evaluation_job_projection job
           LEFT JOIN agent_evaluation_results result
             ON result.evaluation_run_id=job.evaluation_run_id AND result.case_id=job.case_id
          WHERE job.evaluation_run_id=$1 ORDER BY job.case_id`,
        [runId],
      );
      return {
        run: this.mapRun(rawRun, Number(rawRun.cancelled_cases)),
        results: results.rows.map((row) => {
          const redactImported = Boolean(row.is_imported) && !contentAccess;
          return {
            caseId: String(row.case_id),
            caseName: redactImported ? "[已脱敏导入用例]" : String(row.case_name),
            outcome: normalizeCaseOutcome(String(row.outcome)),
            ...(row.run_id == null
              ? {}
              : { runId: String(row.run_id), tenantId: String(row.tenant_id) }),
            assertionResults: Array.isArray(row.assertion_results) ? row.assertion_results : [],
            ...(row.score == null ? {} : { score: Number(row.score) }),
            ...(row.reason == null ? {} : { reason: String(row.reason) }),
          };
        }) as EvaluationCaseResult[],
      };
    });
  }

  async cancelRun(actorUserId: string, runId: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const result = await client.query(
        `UPDATE agent_evaluation_runs SET cancel_requested_at=COALESCE(cancel_requested_at,clock_timestamp())
          WHERE id=$1 AND status IN ('queued','running') RETURNING status`,
        [runId],
      );
      if (!result.rowCount) return false;
      await client.query(
        `UPDATE agent_evaluation_case_jobs SET status='cancelled',claim_token=NULL,lease_until=NULL,
                updated_at=clock_timestamp()
          WHERE evaluation_run_id=$1 AND status='queued'`,
        [runId],
      );
      await refreshEvaluationBatch(client, runId);
      return true;
    });
  }

  async compareRuns(
    actorUserId: string,
    leftRunId: string,
    rightRunId: string,
  ): Promise<EvaluationComparison | undefined> {
    const [left, right] = await Promise.all([
      this.readRun(actorUserId, leftRunId),
      this.readRun(actorUserId, rightRunId),
    ]);
    if (!left || !right || left.run.suiteId !== right.run.suiteId) return undefined;
    const leftByCase = new Map(left.results.map((item) => [item.caseId, item]));
    const rightByCase = new Map(right.results.map((item) => [item.caseId, item]));
    const caseIds = [...new Set([...leftByCase.keys(), ...rightByCase.keys()])].sort();
    return {
      suiteId: left.run.suiteId,
      left: left.run,
      right: right.run,
      leftPassRate: left.run.passRate,
      rightPassRate: right.run.passRate,
      cases: caseIds.map((caseId) => {
        const leftResult = leftByCase.get(caseId);
        const rightResult = rightByCase.get(caseId);
        return {
          caseId,
          caseName: leftResult?.caseName ?? rightResult?.caseName ?? caseId,
          ...(leftResult === undefined ? {} : { leftOutcome: leftResult.outcome }),
          ...(rightResult === undefined ? {} : { rightOutcome: rightResult.outcome }),
          changed: leftResult?.outcome !== rightResult?.outcome,
        };
      }),
    };
  }

  private mapRun(row: Record<string, unknown>, cancelledCases: number): EvaluationRunSummary {
    if (!row) throw new TypeError("评测运行不存在");
    const createdAt =
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
    return {
      id: String(row.id),
      definitionId: String(row.definition_id),
      suiteId: String(row.suite_id),
      revisionId: String(row.revision_id),
      status: row.status as EvaluationRunSummary["status"],
      maxConcurrency: Number(row.max_concurrency),
      totalCases: Number(row.total_cases),
      passRate:
        Number(row.total_cases) === 0 ? 0 : Number(row.passed_cases) / Number(row.total_cases),
      passedCases: Number(row.passed_cases),
      failedCases: Number(row.failed_cases),
      unknownCases: Number(row.unknown_cases),
      cancelledCases,
      createdAt,
    };
  }
}

function normalizeCaseOutcome(value: string): EvaluationCaseResult["outcome"] {
  switch (value) {
    case "starting":
      return "running";
    case "passed":
    case "failed":
    case "unknown":
    case "cancelled":
    case "running":
    case "queued":
      return value;
    default:
      throw new TypeError("评测结果状态无效");
  }
}

export async function refreshEvaluationBatch(client: PoolClient, runId: string): Promise<void> {
  await client.query(
    `UPDATE agent_evaluation_runs b SET passed_cases=s.passed,failed_cases=s.failed,unknown_cases=s.unknown,
       status=CASE WHEN s.active=0 THEN CASE WHEN b.cancel_requested_at IS NOT NULL THEN 'cancelled' WHEN s.unknown=s.total THEN 'failed' ELSE 'completed' END ELSE b.status END,
       finished_at=CASE WHEN s.active=0 THEN COALESCE(b.finished_at,clock_timestamp()) ELSE b.finished_at END,
       cancelled_at=CASE WHEN s.active=0 AND b.cancel_requested_at IS NOT NULL THEN COALESCE(b.cancelled_at,clock_timestamp()) ELSE b.cancelled_at END
       FROM (SELECT count(*) AS total,count(*) FILTER (WHERE status IN ('queued','starting','running')) AS active,
       count(*) FILTER (WHERE status='completed') AS passed,count(*) FILTER (WHERE status='failed') AS failed,
       count(*) FILTER (WHERE status='unknown') AS unknown
       FROM agent_evaluation_case_jobs WHERE evaluation_run_id=$1) s WHERE b.id=$1`,
    [runId],
  );
}
