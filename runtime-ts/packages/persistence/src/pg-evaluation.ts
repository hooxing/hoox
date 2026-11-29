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
  EvaluationReviewerModel,
  EvaluationReviewerModelOption,
  EvaluationReviewerModelOptions,
} from "@hoox/protocol";
import { AdminControlServiceError } from "@hoox/admin-control";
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

async function authorized(client: PoolClient, actorUserId: string): Promise<void> {
  const role = await resolveEvaluationActorRole(client, actorUserId);
  if (role === undefined) throw new AdminControlServiceError("NOT_AUTHORIZED");
}

async function approvedReviewerModel(
  client: PoolClient,
  reference: EvaluationReviewerModel,
  requireDigest: boolean,
): Promise<EvaluationReviewerModel> {
  const result = await client.query<{ configuration: unknown; configuration_digest: string }>(
    `SELECT revision.configuration,revision.configuration_digest
       FROM admin_control_active_configs active
       JOIN admin_control_config_revisions revision
         ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
        AND revision.revision=active.revision
      WHERE active.object_kind='model_provider' AND active.object_key=$1 AND active.revision=$2
      FOR SHARE OF active`,
    [reference.providerKey, reference.providerRevision],
  );
  const row = result.rows[0];
  const config = row?.configuration;
  const models =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>).models
      : undefined;
  const matching = Array.isArray(models)
    ? models.some(
        (model) =>
          typeof model === "object" &&
          model !== null &&
          (model as Record<string, unknown>).id === reference.modelId &&
          (model as Record<string, unknown>).enabled === true,
      )
    : false;
  const credential =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>).credential
      : undefined;
  const hasCredential =
    typeof credential === "object" &&
    credential !== null &&
    (credential as Record<string, unknown>).version === 1 &&
    typeof (credential as Record<string, unknown>).nonce === "string" &&
    typeof (credential as Record<string, unknown>).ciphertext === "string" &&
    typeof (credential as Record<string, unknown>).authTag === "string";
  if (
    !row ||
    !matching ||
    !hasCredential ||
    (requireDigest && reference.providerDigest !== row.configuration_digest)
  )
    throw new PersistenceError("CONSTRAINT_VIOLATION", "评审模型必须引用当前已发布的模型 Revision");
  return { ...reference, providerDigest: row.configuration_digest };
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

  async listReviewerModels(actorUserId: string): Promise<EvaluationReviewerModelOptions> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const contentAccess = await resolveActiveEvaluationContentAccess(client, actorUserId);
      if (!contentAccess) return { contentAccess: false, models: [] };
      const result = await client.query<{
        provider_key: string;
        provider_revision: number;
        provider_digest: string;
        configuration: unknown;
      }>(
        `SELECT active.object_key AS provider_key,active.revision AS provider_revision,
                revision.configuration_digest AS provider_digest,revision.configuration
           FROM admin_control_active_configs active
           JOIN admin_control_config_revisions revision
             ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
            AND revision.revision=active.revision
          WHERE active.object_kind='model_provider'
          ORDER BY active.object_key`,
      );
      const models = result.rows.flatMap((row) => {
        const config = row.configuration;
        if (typeof config !== "object" || config === null) return [];
        const value = config as Record<string, unknown>;
        const credential = value.credential;
        if (typeof credential !== "object" || credential === null) return [];
        const encrypted = credential as Record<string, unknown>;
        if (
          encrypted.version !== 1 ||
          typeof encrypted.nonce !== "string" ||
          typeof encrypted.ciphertext !== "string" ||
          typeof encrypted.authTag !== "string" ||
          !Array.isArray(value.models)
        )
          return [];
        return value.models.flatMap((model): EvaluationReviewerModelOption[] => {
          if (typeof model !== "object" || model === null) return [];
          const candidate = model as Record<string, unknown>;
          return candidate.enabled === true && typeof candidate.id === "string"
            ? [
                {
                  mode: "pinned",
                  providerKey: row.provider_key,
                  providerRevision: Number(row.provider_revision),
                  providerDigest: row.provider_digest,
                  modelId: candidate.id,
                },
              ]
            : [];
        });
      });
      return { contentAccess, models };
    });
  }

  async listSuites(actorUserId: string, definitionId: string): Promise<readonly EvaluationSuite[]> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const account = await client.query(
        "SELECT 1 FROM admin_evaluation_executor_scope WHERE user_id=$1",
        [actorUserId],
      );
      if (!account.rowCount) throw new AdminControlServiceError("NOT_AUTHORIZED");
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
           'reviewerModel',CASE WHEN content_access.allowed THEN config.reviewer_model END,
           'reviewerRubric',CASE WHEN content_access.allowed THEN config.reviewer_rubric END,
           'cases',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id',test_case.id,
             'name',CASE WHEN disclosure.audited OR NOT test_case.is_imported THEN test_case.name ELSE '[已脱敏导入用例]' END,
             'inputText',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.input_text ELSE '' END,
             'attachments',CASE WHEN content_access.allowed AND (NOT test_case.is_imported OR disclosure.audited) THEN test_case.attachments ELSE '[]'::jsonb END,
             'assertions',CASE WHEN content_access.allowed AND (disclosure.audited OR NOT test_case.is_imported) THEN test_case.assertions ELSE '[]'::jsonb END,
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
         LEFT JOIN agent_evaluation_review_configs config ON config.suite_id=suite.id AND content_access.allowed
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
      if (!contentAccess || suite.contentAccess === false)
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      if ((suite.reviewerModel === undefined) !== (suite.reviewerRubric === undefined))
        throw new PersistenceError("CONSTRAINT_VIOLATION", "评审模型与评分标准必须同时配置");
      const reviewerModel =
        suite.reviewerModel === undefined
          ? undefined
          : await approvedReviewerModel(client, suite.reviewerModel, true);
      await client.query(
        `INSERT INTO agent_evaluation_suites(id,definition_id,name,description,created_by)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
           content_version=agent_evaluation_suites.content_version+1,updated_at=clock_timestamp()
         WHERE agent_evaluation_suites.definition_id=EXCLUDED.definition_id`,
        [suite.id, suite.definitionId, suite.name, suite.description, actorUserId],
      );
      const exists = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR UPDATE",
        [suite.id, suite.definitionId],
      );
      if (!exists.rowCount)
        throw new PersistenceError("CONSTRAINT_VIOLATION", "评测集不属于指定 Agent");
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      if (reviewerModel) {
        await client.query(
          `INSERT INTO agent_evaluation_review_configs(suite_id,reviewer_model,reviewer_rubric)
          VALUES($1,$2::jsonb,$3) ON CONFLICT(suite_id) DO UPDATE SET reviewer_model=EXCLUDED.reviewer_model,reviewer_rubric=EXCLUDED.reviewer_rubric`,
          [suite.id, JSON.stringify(reviewerModel), suite.reviewerRubric],
        );
      } else {
        await client.query("DELETE FROM agent_evaluation_review_configs WHERE suite_id=$1", [
          suite.id,
        ]);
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
      const attachmentMap = new Map(attachmentRows.rows.map((row) => [row.copy_id, row] as const));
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

      await client.query(
        "DELETE FROM agent_evaluation_cases WHERE suite_id=$1 AND NOT(id=ANY($2::text[]))",
        [suite.id, caseIds],
      );

      for (const item of suite.cases) {
        if (item.source !== undefined && !existingImportedIds.has(item.id)) {
          throw new PersistenceError("CONSTRAINT_VIOLATION", "不能通过保存评测集直接伪造导入来源");
        }
        const normalizedAttachments = item.attachments.map((attachment) => {
          if (attachment.kind !== "protected_copy") return attachment;
          const stored = attachmentMap.get(attachment.copyId);
          if (stored === undefined || stored.case_id !== item.id) {
            throw new PersistenceError(
              "CONSTRAINT_VIOLATION",
              "评测用例受保护附件副本无效或不属于该用例",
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

        await client.query(
          `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,attachments,assertions)
           VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)
           ON CONFLICT(id) DO UPDATE SET name=$3,input_text=$4,
             attachments=$5::jsonb,assertions=$6::jsonb,updated_at=clock_timestamp()
           WHERE agent_evaluation_cases.suite_id=$2`,
          [
            item.id,
            suite.id,
            item.name,
            item.inputText,
            JSON.stringify(normalizedAttachments),
            JSON.stringify(item.assertions),
          ],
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
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      const suiteCheck = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR UPDATE",
        [suiteId, definitionId],
      );
      if (!suiteCheck.rowCount) return false;
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      await client.query("DELETE FROM agent_evaluation_review_configs WHERE suite_id=$1", [
        suiteId,
      ]);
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
      await authorized(client, actorUserId);
      if (!(await resolveActiveEvaluationContentAccess(client, actorUserId)))
        throw new AdminControlServiceError("NOT_AUTHORIZED");
      const executor = await client.query<{ tenant_id: string }>(
        "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=$1",
        [actorUserId],
      );
      const tenantId = executor.rows[0]?.tenant_id;
      if (!tenantId) throw new AdminControlServiceError("NOT_AUTHORIZED");
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
      // 先等并发保存提交，再读取锁定套件版本的配置。
      const lockedSuite = await client.query(
        "SELECT 1 FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR SHARE",
        [input.suiteId, input.definitionId],
      );
      if (!lockedSuite.rowCount) return undefined;
      const {
        rows: [config],
      } = await client.query<{
        reviewer_model: EvaluationReviewerModel | null;
        reviewer_rubric: string | null;
      }>(
        `SELECT config.reviewer_model,config.reviewer_rubric FROM admin_evaluation_review_executor executor
          LEFT JOIN agent_evaluation_review_configs config ON config.suite_id=$2
         WHERE executor.user_id=$1`,
        [actorUserId, input.suiteId],
      );
      if (!config) throw new AdminControlServiceError("NOT_AUTHORIZED");
      const reviewerModel =
        config.reviewer_model !== null
          ? await approvedReviewerModel(client, config.reviewer_model, true)
          : null;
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
          readonly importAuditId: string;
        };
      }>(
        `SELECT jsonb_build_object('tenantId',source_tenant_id,'threadId',source_thread_id,'runId',source_run_id,'importAuditId',import_audit_id) AS source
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
           evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot,is_imported,import_source,reviewer_model,reviewer_rubric
         ) SELECT $1,$2,id,'queued',$3,
                  jsonb_build_object('id',id,'name',name,'inputText',input_text,'attachments',attachments,'assertions',assertions),
                  name,assertions,is_imported,source,$4::jsonb,$5::text
             FROM admin_evaluation_execution_case WHERE suite_id=$2`,
        [
          input.id,
          input.suiteId,
          tenantId,
          reviewerModel === null ? null : JSON.stringify(reviewerModel),
          config.reviewer_rubric,
        ],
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

  async readRun(
    actorUserId: string,
    definitionId: string,
    runId: string,
  ): Promise<EvaluationRunDetail | undefined> {
    return (await this.readRunDetails(actorUserId, definitionId, [runId], true)).get(runId);
  }

  private async readRunDetails(
    actorUserId: string,
    definitionId: string,
    runIds: readonly string[],
    includeReasons: boolean,
  ): Promise<ReadonlyMap<string, EvaluationRunDetail>> {
    return withTransaction(this.pool, async (client) => {
      await authorized(client, actorUserId);
      const runQuery = await client.query(
        `SELECT run.id,run.definition_id,run.suite_id,run.revision_id,run.status,
                run.max_concurrency,run.total_cases,run.passed_cases,run.failed_cases,
                run.unknown_cases,run.created_at,
                count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_cases
           FROM agent_evaluation_runs run
           LEFT JOIN agent_evaluation_case_jobs job ON job.evaluation_run_id=run.id
          WHERE run.id=ANY($1::text[]) AND run.definition_id=$2 GROUP BY run.id`,
        [runIds, definitionId],
      );
      if (
        runQuery.rows.length !== new Set(runIds).size ||
        new Set(runQuery.rows.map((run) => run.suite_id)).size !== 1
      )
        return new Map();
      if (await resolveActiveEvaluationContentAccess(client, actorUserId))
        for (const rawRun of runQuery.rows) {
          const sources = await client.query<{
            readonly source: Pick<
              NonNullable<EvaluationSuite["cases"][number]["source"]>,
              "tenantId" | "runId" | "threadId" | "importAuditId"
            >;
          }>(
            `SELECT source FROM admin_evaluation_job_projection
            WHERE evaluation_run_id=$1 AND is_imported AND source IS NOT NULL`,
            [rawRun.id],
          );
          await recordEvaluationContentAudit(client, {
            actorUserId,
            reason: "评测正文读取",
            definitionId: rawRun.definition_id,
            suiteId: rawRun.suite_id,
            evaluationRunId: rawRun.id,
            cases: sources.rows,
          });
        }
      const results = await client.query(
        `SELECT job.case_id,
                job.case_name,
                job.evaluation_run_id,job.actor_content_access,
                COALESCE(result.outcome,job.status) AS outcome,
                job.run_id,job.tenant_id,
                merged.assertions AS assertion_results,result.score,
                CASE WHEN $2 AND job.body_access THEN COALESCE(merged.reason,result.reason) END AS reason
           FROM admin_evaluation_job_projection job
           LEFT JOIN agent_evaluation_results result
             ON result.evaluation_run_id=job.evaluation_run_id AND result.case_id=job.case_id
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('passed',item->'passed','score',item->'score',
                       'reason',CASE WHEN $2 AND job.body_access THEN COALESCE(fact.reason,item->>'reason') END)) ORDER BY ordinal) AS assertions,
                    string_agg(COALESCE(fact.reason,item->>'reason'),'；' ORDER BY ordinal) AS reason
             FROM jsonb_array_elements(result.assertion_results) WITH ORDINALITY AS entries(item,ordinal)
             LEFT JOIN agent_evaluation_model_review_results fact ON $2 AND job.body_access AND fact.evaluation_run_id=job.evaluation_run_id
               AND fact.case_id=job.case_id AND fact.assertion_index=ordinal-1 AND fact.generation=job.generation
           ) merged ON true
          WHERE job.evaluation_run_id=ANY($1::text[]) ORDER BY job.case_id`,
        [runIds, includeReasons],
      );
      const finalContentAccess =
        results.rows[0]?.actor_content_access ??
        (await resolveActiveEvaluationContentAccess(client, actorUserId));
      const details = new Map<string, EvaluationRunDetail>();
      for (const rawRun of runQuery.rows) {
        const rows = results.rows.filter((row) => row.evaluation_run_id === rawRun.id);
        details.set(rawRun.id, {
          contentAccess: finalContentAccess,
          run: this.mapRun(rawRun, Number(rawRun.cancelled_cases)),
          results: rows.map((row) => ({
            caseId: String(row.case_id),
            caseName: String(row.case_name),
            outcome: normalizeCaseOutcome(String(row.outcome)),
            ...(row.run_id == null
              ? {}
              : { runId: String(row.run_id), tenantId: String(row.tenant_id) }),
            assertionResults: Array.isArray(row.assertion_results) ? row.assertion_results : [],
            ...(row.score == null ? {} : { score: Number(row.score) }),
            ...(row.reason == null ? {} : { reason: String(row.reason) }),
          })) as EvaluationCaseResult[],
        });
      }
      return details;
    });
  }

  async cancelRun(
    actorUserId: string,
    definitionId: string,
    runId: string,
  ): Promise<boolean | undefined> {
    return withTransaction(this.pool, async (client) => {
      // 取消沿用操作权限；账号或个人 Membership 失效不阻断在途清理。
      await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
      const actor = await client.query(
        "SELECT 1 FROM platform_control_operators WHERE user_id=$1 AND status='active' AND role IN ('admin','operator')",
        [actorUserId],
      );
      if (!actor.rowCount) throw new AdminControlServiceError("NOT_AUTHORIZED");
      const result = await client.query(
        `UPDATE agent_evaluation_runs SET cancel_requested_at=COALESCE(cancel_requested_at,clock_timestamp())
          WHERE id=$1 AND definition_id=$2 AND status IN ('queued','running') RETURNING status`,
        [runId, definitionId],
      );
      if (!result.rowCount) {
        const existing = await client.query(
          "SELECT 1 FROM agent_evaluation_runs WHERE id=$1 AND definition_id=$2",
          [runId, definitionId],
        );
        return existing.rowCount ? false : undefined;
      }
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
    definitionId: string,
    leftRunId: string,
    rightRunId: string,
  ): Promise<EvaluationComparison | undefined> {
    // 对比复用一次最终授权快照，但不读取自由文本理由。
    const details = await this.readRunDetails(
      actorUserId,
      definitionId,
      [leftRunId, rightRunId],
      false,
    );
    const left = details.get(leftRunId);
    const right = details.get(rightRunId);
    if (!left || !right) return undefined;
    const leftByCase = new Map(left.results.map((item) => [item.caseId, item]));
    const rightByCase = new Map(right.results.map((item) => [item.caseId, item]));
    const caseIds = [...new Set([...leftByCase.keys(), ...rightByCase.keys()])].sort();
    return {
      suiteId: left.run.suiteId,
      contentAccess: left.contentAccess === true,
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
