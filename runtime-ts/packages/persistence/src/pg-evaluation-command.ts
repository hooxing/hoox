import { createHash } from "node:crypto";
import {
  digestCanonical,
  isoTimestamp,
  resourceId,
  resourceVersionId,
  runId,
  type TenantId,
  tenantId,
  threadId,
  type UserId,
  userId,
} from "@hoox/domain";
import type { EvaluationCase, EvaluationPriorTurn } from "@hoox/protocol";
import {
  appendAttachmentsToLatestUserPrompt,
  evaluationUploadBlobKey,
  type PersistedResourceUpload,
  type ResourceUploadPort,
  type StagedEvaluationBlob,
} from "@hoox/resource";
import { PersistenceError } from "./errors.js";
import type { EvaluationProtectedCopyReader } from "./evaluation-attachment-store.js";
import { setLocalEvaluationRole } from "./evaluation-role.js";
import {
  cleanupStagedMaterializationEntries,
  type EvaluationMaterializationCleanup,
  type StagedMaterializationEntry,
} from "./pg-evaluation-attachment-proxy.js";
import { createRevisionFollowUp, createRevisionRun } from "./pg-playground.js";
import { findFile } from "./pg-resource-filesystem.js";
import { commitUploadOnClient } from "./pg-resource-upload.js";
import { inputDigest } from "./pg-run-dispatch.js";
import { notifyRunCancelled } from "./pg-run-event-wake.js";
import { SkillSnapshotUnavailableError } from "./pg-skill-runtime.js";
import {
  cancelThreadQueuedRun,
  enqueueThreadFollowUp,
  lockThreadExecutionHead,
} from "./pg-thread-run-queue.js";
import { type Pool, type PoolClient, withTenantTransaction } from "./postgres.js";
import { resourceBlobOperationId } from "./resource-blob-persistence-adapter.js";
import { FORK_SNAPSHOT_SOURCE } from "./thread-context.js";

export interface EvaluationProtectedAttachmentMaterializer {
  readProtectedCopy(input: {
    readonly physicalObjectKey: string;
    readonly expectedSha256: string;
    readonly expectedSizeBytes: number;
  }): Promise<Uint8Array>;
  stageBlob(input: {
    readonly scope: { readonly tenantId: TenantId; readonly userId: UserId };
    readonly idempotencyKey: string;
    readonly name: string;
    readonly mediaType: string;
    readonly body: Uint8Array;
  }): Promise<StagedEvaluationBlob>;
  readonly stagingCleanup?: EvaluationMaterializationCleanup;
}

interface ApprovedProtectedCopyRow {
  readonly copy_id: string;
  readonly case_id: string;
  readonly name: string;
  readonly media_type: string;
  readonly size_bytes: string;
  readonly sha256: string;
  readonly incarnation_id: string;
  readonly physical_object_key: string;
}

class MaterializationUnavailableError extends Error {}

interface StagedExecutionCopy extends StagedMaterializationEntry {
  readonly name: string;
  readonly mediaType: string;
  readonly persisted: PersistedResourceUpload;
  readonly resourceId: string;
  readonly versionId: string;
}

function materializeCopyIdempotencyKey(
  plannedRunId: string,
  copyId: string,
  generation: string,
  claimToken: string,
): string {
  const digest = createHash("sha256")
    .update(`${plannedRunId}\0${copyId}\0${generation}\0${claimToken}`, "utf8")
    .digest("hex");
  return `evcp_${digest.slice(0, 48)}`;
}

export function createEvaluationProtectedAttachmentMaterializer(
  store: Pick<EvaluationProtectedCopyReader, "readProtectedCopy">,
  uploads: Pick<ResourceUploadPort, "stageBlobForEvaluation">,
  stagingCleanup?: EvaluationMaterializationCleanup,
): EvaluationProtectedAttachmentMaterializer {
  if (typeof uploads.stageBlobForEvaluation !== "function") {
    throw new TypeError("ResourceUploadPort 缺少 stageBlobForEvaluation");
  }
  const stage = uploads.stageBlobForEvaluation.bind(uploads);
  return {
    readProtectedCopy: (input) => store.readProtectedCopy(input),
    stageBlob: async ({ scope, idempotencyKey, name, mediaType, body }) =>
      stage({ context: scope, idempotencyKey, name, mediaType, body }),
    ...(stagingCleanup === undefined ? {} : { stagingCleanup }),
  };
}

export interface EvaluationCommand {
  readonly batchId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly token: string;
  readonly generation: string;
  readonly plannedRunId: string;
}
export type EvaluationCommandResult =
  | "active"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "not_started"
  | "unavailable"
  | "stale";

export class PgEvaluationCommand {
  constructor(
    private readonly pool: Pool,
    private readonly attachmentMaterializer?: EvaluationProtectedAttachmentMaterializer,
  ) {}

  async execute(command: EvaluationCommand): Promise<EvaluationCommandResult> {
    const scope = { tenantId: tenantId(command.tenantId), userId: userId(command.userId) };
    try {
      const firstPass = await this.executeInTransaction(command, scope, undefined);
      if (firstPass.outcome !== "materialize") return firstPass.outcome;
      if (this.attachmentMaterializer === undefined) return "unavailable";

      const stagedByCopyId = new Map<string, StagedExecutionCopy>();
      const stagedEntries: StagedMaterializationEntry[] = [];
      try {
        for (const copy of firstPass.copies) {
          const body = await this.attachmentMaterializer.readProtectedCopy({
            physicalObjectKey: copy.physical_object_key,
            expectedSha256: copy.sha256,
            expectedSizeBytes: Number(copy.size_bytes),
          });
          const idempotencyKey = materializeCopyIdempotencyKey(
            command.plannedRunId,
            copy.copy_id,
            command.generation,
            command.token,
          );
          const staging: StagedMaterializationEntry = {
            tenantId: scope.tenantId,
            blobOperationId: resourceBlobOperationId(
              scope.tenantId,
              evaluationUploadBlobKey(scope.userId, idempotencyKey),
            ),
          };
          const registered = await withTenantTransaction(this.pool, scope, (client) =>
            client.query(
              `INSERT INTO agent_evaluation_materialization_staging(
                 tenant_id, evaluation_run_id, planned_run_id, case_id, copy_id,
                 generation, claim_token, blob_operation_id, lease_until
               ) VALUES ($1,$2,$3,$4,$5,$6::bigint,$7::uuid,$8,clock_timestamp()+interval '120 seconds')
               ON CONFLICT DO NOTHING`,
              [
                scope.tenantId,
                command.batchId,
                command.plannedRunId,
                copy.case_id,
                copy.copy_id,
                command.generation,
                command.token,
                staging.blobOperationId,
              ],
            ),
          );
          if (registered.rowCount !== 1) throw new MaterializationUnavailableError();
          stagedEntries.push(staging);
          const staged = await this.attachmentMaterializer.stageBlob({
            scope,
            idempotencyKey,
            name: copy.name,
            mediaType: copy.media_type,
            body,
          });
          await withTenantTransaction(this.pool, scope, async (client) => {
            const recorded = await client.query(
              `UPDATE agent_evaluation_materialization_staging stg
                  SET state='staged', updated_at=clock_timestamp(), resource_id=$4, version_id=$5,
                      name=$6, media_type=$7, blob_reference_id=ref.reference_id,
                      blob_lifecycle_id=ref.lifecycle_id, blob_incarnation_id=ref.incarnation_id,
                      physical_object_key=ref.physical_object_key, sha256=ref.sha256, size_bytes=ref.size
                 FROM blob_references ref
                WHERE stg.tenant_id=$1 AND stg.blob_operation_id=$2 AND stg.state='preparing'
                  AND ref.tenant_id=stg.tenant_id AND ref.operation_id=stg.blob_operation_id
                  AND ref.reference_id=$3 AND ref.state='stable' AND ref.purpose='resource'`,
              [
                scope.tenantId,
                staging.blobOperationId,
                staged.persisted.referenceId,
                staged.resourceId,
                staged.versionId,
                staged.name,
                staged.mediaType,
              ],
            );
            if (recorded.rowCount !== 1) throw new MaterializationUnavailableError();
          });
          const entry: StagedExecutionCopy = {
            ...staging,
            name: staged.name,
            mediaType: staged.mediaType,
            persisted: staged.persisted,
            resourceId: staged.resourceId,
            versionId: staged.versionId,
          };
          stagedByCopyId.set(copy.copy_id, entry);
        }
      } catch {
        await cleanupStagedMaterializationEntries(
          this.pool,
          stagedEntries,
          this.attachmentMaterializer.stagingCleanup,
        ).catch(() => 0);
        return "unavailable";
      }

      let acceptedThisAttempt = false;
      try {
        const secondPass = await this.executeInTransaction(command, scope, stagedByCopyId);
        acceptedThisAttempt = secondPass.committedThisAttempt === true;
        return secondPass.outcome === "materialize" ? "unavailable" : secondPass.outcome;
      } finally {
        if (!acceptedThisAttempt) {
          await cleanupStagedMaterializationEntries(
            this.pool,
            stagedEntries,
            this.attachmentMaterializer.stagingCleanup,
          ).catch(() => 0);
        }
      }
    } catch (error) {
      if (
        (error instanceof PersistenceError && error.code === "AGENT_REVISION_UNAVAILABLE") ||
        error instanceof SkillSnapshotUnavailableError ||
        error instanceof MaterializationUnavailableError
      )
        return "unavailable";
      throw error;
    }
  }

  private async executeInTransaction(
    command: EvaluationCommand,
    scope: { readonly tenantId: TenantId; readonly userId: UserId },
    stagedCopies: ReadonlyMap<string, StagedExecutionCopy> | undefined,
  ): Promise<
    | { readonly outcome: EvaluationCommandResult; readonly committedThisAttempt?: boolean }
    | {
        readonly outcome: "materialize";
        readonly copies: readonly ApprovedProtectedCopyRow[];
        readonly committedThisAttempt?: false;
      }
  > {
    return withTenantTransaction(this.pool, scope, async (client) => {
      await setLocalEvaluationRole(client);
      // 丢响应和换代可重放同一命令；锁和预留的 Run ID 跨所有 API 实例生效。
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        `evaluation:${command.plannedRunId}`,
      ]);
      await client.query(
        "SELECT set_config('app.evaluation_token',$1,true),set_config('app.evaluation_generation',$2,true),set_config('app.evaluation_batch',$3,true)",
        [command.token, command.generation, command.batchId],
      );
      const {
        rows: [job],
      } = await client.query<{
        planned_run_id: string;
        run_id: string;
        input: string;
        definition_id: string;
        revision_id: string;
        case_snapshot: (EvaluationCase & { priorTurns?: readonly EvaluationPriorTurn[] }) | null;
        cancel_requested_at: Date | null;
        evaluation_run_id: string;
        member_active: boolean;
        account_active: boolean;
        actor_active: boolean;
      }>(
        `SELECT * FROM evaluation_turn_command
            WHERE planned_run_id=$1 AND evaluation_run_id=$2`,
        [command.plannedRunId, command.batchId],
      );
      if (!job) return { outcome: "stale" };
      const { run_id: id, planned_run_id: thread } = job;
      const {
        rows: [existing],
      } = await client.query<{ status: string }>(
        "SELECT status FROM runs WHERE tenant_id=$1 AND id=$2 AND thread_id=$3 AND origin='evaluation'",
        [scope.tenantId, id, thread],
      );
      if (
        existing?.status === "succeeded" ||
        existing?.status === "failed" ||
        existing?.status === "cancelled"
      )
        return { outcome: existing.status };
      const executorActive = job.member_active && job.account_active && job.actor_active;
      if (job.cancel_requested_at !== null || !executorActive) {
        if (!existing)
          return { outcome: job.cancel_requested_at === null ? "unavailable" : "not_started" };
        const locked = await client.query(
          "SELECT 1 FROM threads WHERE tenant_id=$1 AND id=$2 FOR UPDATE",
          [scope.tenantId, thread],
        );
        if (!locked.rowCount) throw new Error("评测取消需要重试");
        await lockThreadExecutionHead(client, scope.tenantId, thread);
        const cancelled = await client.query(
          `UPDATE runs target
                SET status='cancelled',updated_at=clock_timestamp(),version=version+1
              WHERE target.tenant_id=$1 AND target.id=$2 AND target.thread_id=$4
                AND target.origin='evaluation'
                AND target.status NOT IN ('succeeded','failed','cancelled')
                AND EXISTS (
                  SELECT 1 FROM evaluation_turn_command current_command
                   WHERE current_command.run_id=target.id
                     AND current_command.evaluation_run_id=$3
                     AND (current_command.cancel_requested_at IS NOT NULL
                       OR NOT current_command.member_active
                       OR NOT current_command.account_active
                       OR NOT current_command.actor_active)
                ) RETURNING target.id`,
          [scope.tenantId, id, command.batchId, thread],
        );
        if (!cancelled.rowCount) {
          const latest = await client.query<{ status: string }>(
            "SELECT status FROM runs WHERE tenant_id=$1 AND id=$2 AND thread_id=$3 AND origin='evaluation'",
            [scope.tenantId, id, thread],
          );
          if (latest.rows[0]?.status !== "cancelled") throw new Error("评测取消需要重试");
        } else {
          await notifyRunCancelled(client, scope.tenantId, id);
          await cancelThreadQueuedRun(client, {
            tenantId: scope.tenantId,
            threadId: threadId(thread),
            runId: runId(id),
            evaluationOnly: true,
          });
        }
        return { outcome: "cancelled" };
      }
      if (existing) return { outcome: "active" };
      if (!executorActive || !job.case_snapshot) return { outcome: "unavailable" };

      if (id !== thread) {
        await createRevisionFollowUp(client, {
          ...scope,
          threadId: thread,
          runId: id,
          revisionId: job.revision_id,
          origin: "evaluation",
        });
        const digest = inputDigest(job.input);
        await enqueueThreadFollowUp(client, {
          ...scope,
          evaluationOnly: true,
          threadId: thread,
          runId: id,
          clientRequestId: id,
          inputText: job.input,
          inputDigest: digest,
          requestDigest: digest,
        });
        return { outcome: "active", committedThisAttempt: true };
      }

      const protectedRefs = job.case_snapshot.attachments.filter(
        (ref): ref is Extract<typeof ref, { readonly kind: "protected_copy" }> =>
          ref.kind === "protected_copy",
      );
      if (protectedRefs.length > 0 && stagedCopies === undefined) {
        if (this.attachmentMaterializer === undefined) return { outcome: "unavailable" };
        const approved = await client.query<ApprovedProtectedCopyRow>(
          `SELECT copy_id, case_id, name, media_type, size_bytes::text, sha256,
                    incarnation_id::text, physical_object_key
               FROM evaluation_approved_attachment_copies
              WHERE planned_run_id = $1 AND evaluation_run_id = $2`,
          [command.plannedRunId, command.batchId],
        );
        const approvedById = new Map(approved.rows.map((row) => [row.copy_id, row] as const));
        const needed: ApprovedProtectedCopyRow[] = [];
        const seen = new Set<string>();
        for (const ref of protectedRefs) {
          const matched = approvedById.get(ref.copyId);
          if (
            matched === undefined ||
            matched.name !== ref.name ||
            matched.media_type !== ref.mediaType ||
            Number(matched.size_bytes) !== ref.sizeBytes
          ) {
            return { outcome: "unavailable" };
          }
          if (!seen.has(matched.copy_id)) {
            seen.add(matched.copy_id);
            needed.push(matched);
          }
        }
        return { outcome: "materialize" as const, copies: needed };
      }

      // 先解析所有非 D5 附件并检查数量，任何缺失都发生在发布暂存资源之前。
      const prevalidatedFiles = new Map<string, Awaited<ReturnType<typeof findFile>>>();
      for (const ref of job.case_snapshot.attachments) {
        if (ref.kind === "protected_copy") continue;
        const ids =
          ref.kind === "resource"
            ? ref
            : (
                await client.query<{ resourceId: string; versionId: string }>(
                  `SELECT p.resource_id AS "resourceId",p.resource_version_id AS "versionId"
                     FROM artifact_publications p
                     JOIN artifact_publication_settlements s
                       ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id AND s.target='published'
                    WHERE p.tenant_id=$1 AND p.id=$2`,
                  [scope.tenantId, ref.artifactId],
                )
              ).rows[0];
        const file =
          ids &&
          (await findFile(client, {
            tenantId: scope.tenantId,
            resourceId: resourceId(ids.resourceId),
            versionId: resourceVersionId(ids.versionId),
          }));
        if (!file) throw new MaterializationUnavailableError();
        prevalidatedFiles.set(JSON.stringify(ref), file);
      }
      if (job.case_snapshot.attachments.length > 20) throw new MaterializationUnavailableError();

      const now = isoTimestamp(new Date().toISOString());
      const committedCopies = new Map<
        string,
        { readonly resourceId: string; readonly versionId: string }
      >();
      if (stagedCopies !== undefined) {
        for (const [copyKey, staged] of stagedCopies) {
          const confirmed = await commitUploadOnClient(client, {
            tenantId: scope.tenantId,
            resourceId: resourceId(staged.resourceId),
            versionId: resourceVersionId(staged.versionId),
            name: staged.name,
            mediaType: staged.mediaType,
            persisted: staged.persisted,
            now,
          });
          if (confirmed.outcome !== "committed" && confirmed.outcome !== "replayed") {
            throw new MaterializationUnavailableError();
          }
          const stagingUpdate = await client.query(
            `UPDATE agent_evaluation_materialization_staging
                SET state='committed', updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND planned_run_id=$2 AND copy_id=$3
                AND generation=$4::bigint AND claim_token=$5::uuid AND state='staged'`,
            [scope.tenantId, command.plannedRunId, copyKey, command.generation, command.token],
          );
          if (stagingUpdate.rowCount !== 1) throw new MaterializationUnavailableError();
          committedCopies.set(copyKey, {
            resourceId: confirmed.resource.id,
            versionId: confirmed.version.id,
          });
        }
      }

      const files = [];
      for (const ref of job.case_snapshot.attachments) {
        if (ref.kind !== "protected_copy") {
          const file = prevalidatedFiles.get(JSON.stringify(ref));
          if (!file) throw new MaterializationUnavailableError();
          files.push(file);
          continue;
        }
        const ids = committedCopies.get(ref.copyId);
        const file =
          ids &&
          (await findFile(client, {
            tenantId: scope.tenantId,
            resourceId: resourceId(ids.resourceId),
            versionId: resourceVersionId(ids.versionId),
          }));
        if (!file) throw new MaterializationUnavailableError();
        files.push(file);
      }
      const message = appendAttachmentsToLatestUserPrompt(job.case_snapshot.inputText, files);
      await createRevisionRun(client, {
        ...scope,
        threadId: id,
        runId: id,
        definitionId: job.definition_id,
        revisionId: job.revision_id,
        origin: "evaluation",
      });
      await seedPriorTurns(client, scope.tenantId, id, job.case_snapshot.priorTurns ?? []);
      const digest = inputDigest(message);
      await enqueueThreadFollowUp(client, {
        ...scope,
        evaluationOnly: true,
        threadId: id,
        runId: id,
        clientRequestId: id,
        inputText: message,
        inputDigest: digest,
        requestDigest: digest,
        attachments: files.map((file) => ({
          resourceId: file.resourceId,
          versionId: file.versionId,
        })),
      });
      return { outcome: "active", committedThisAttempt: true };
    });
  }
}

/**
 * 前文按任务分支的快照格式写成评测对话的历史，Worker 沿用同一读取路径；
 * 历史位于系统提示和工具定义之后，不影响它们的字节稳定。
 */
async function seedPriorTurns(
  client: PoolClient,
  tenant: TenantId,
  thread: string,
  turns: readonly EvaluationPriorTurn[],
): Promise<void> {
  const messages = turns.flatMap((turn) => [
    { kind: "user_message", text: turn.userText, createdAt: turn.createdAt },
    ...(turn.assistantText === undefined
      ? []
      : [{ kind: "assistant_message", text: turn.assistantText, createdAt: turn.createdAt }]),
  ]);
  if (messages.length === 0) return;
  await client.query(
    "INSERT INTO thread_context_streams(tenant_id,thread_id,next_sequence) VALUES($1,$2,$3)",
    [tenant, thread, messages.length + 1],
  );
  for (const [index, message] of messages.entries()) {
    const body = { text: message.text, source: FORK_SNAPSHOT_SOURCE };
    await client.query(
      `INSERT INTO thread_context_entries(
         tenant_id,thread_id,sequence,entry_id,kind,body_inline,body_sha256,body_size,occurred_at
       ) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)`,
      [
        tenant,
        thread,
        index + 1,
        `fork:${thread}:${index + 1}`,
        message.kind,
        JSON.stringify(body),
        digestCanonical(body),
        Buffer.byteLength(JSON.stringify(body), "utf8"),
        message.createdAt,
      ],
    );
  }
}
