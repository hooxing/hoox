import type { StableBlobGcPort } from "./blob-store.js";
import { setLocalEvaluationRole } from "./evaluation-role.js";
import type { EvaluationAttachmentObjectStore } from "./evaluation-attachment-store.js";
import type { PgBlobLifecycleRepository } from "./pg-blob-lifecycle.js";
import { type Pool, withTenantTransaction, withTransaction } from "./postgres.js";
import type {
  DurableResourceBlobWriter,
  EvaluationStagingUploadState,
} from "./resource-blob-persistence-adapter.js";

export type EvaluationAttachmentCommandAction =
  | "copy_from_source"
  | "read_protected_copy"
  | "delete_released_copy"
  | "cleanup_staging";

export interface EvaluationAttachmentCommandInput {
  readonly token: string;
  readonly commandId: string;
  readonly action: EvaluationAttachmentCommandAction;
}

export type EvaluationAttachmentCommandOutput =
  | { readonly status: "stale" | "unavailable" }
  | {
      readonly status: "completed";
      readonly action: "copy_from_source" | "delete_released_copy";
    }
  | {
      readonly status: "completed";
      readonly action: "cleanup_staging";
      readonly cleaned: number;
    }
  | {
      readonly status: "completed";
      readonly action: "read_protected_copy";
      readonly body: Uint8Array;
      readonly mediaType: string;
    };

export interface EvaluationAttachmentProxyPort {
  copyFromSource(input: { readonly token: string; readonly commandId: string }): Promise<void>;
  readProtectedCopy(input: {
    readonly token: string;
    readonly commandId: string;
  }): Promise<Uint8Array>;
  deleteReleasedCopy(input: { readonly token: string; readonly commandId: string }): Promise<void>;
  cleanupStaging?(input: { readonly token: string; readonly commandId: string }): Promise<number>;
  close?(): void;
}

export interface StagedMaterializationEntry {
  readonly tenantId: string;
  readonly blobOperationId: string;
}

interface ApprovedCommandRow {
  readonly command_id: string;
  readonly action: EvaluationAttachmentCommandAction;
  readonly actor_user_id: string | null;
  readonly audit_id: string | null;
  readonly source_tenant_id: string | null;
  readonly source_thread_id: string | null;
  readonly source_run_id: string | null;
  readonly source_resource_id: string | null;
  readonly source_version_id: string | null;
  readonly copy_id: string | null;
  readonly incarnation_id: string | null;
  readonly sha256: string | null;
  readonly size_bytes: string | null;
  readonly media_type: string | null;
  readonly source_physical_object_key: string | null;
  readonly target_physical_object_key: string | null;
  readonly fence_write: boolean;
}

export interface EvaluationMaterializationCleanup {
  readonly blobLifecycle: Pick<PgBlobLifecycleRepository, "releaseUnattachedResourceReference">;
  readonly blobGc?: StableBlobGcPort;
  readonly blobWriter?: Pick<DurableResourceBlobWriter, "reconcileReleasedEvaluationBlob">;
}

/**
 * 释放并清理尚未提交为 Resource 的租户物化暂存 Blob；
 * 仅按租户作用域与暂存状态推进，不要求原账号或 Membership 仍为 active。
 */
export async function cleanupStagedMaterializationEntries(
  pool: Pool,
  entries: readonly StagedMaterializationEntry[],
  cleanup?: EvaluationMaterializationCleanup,
): Promise<number> {
  if (cleanup?.blobGc === undefined) return 0;
  let cleaned = 0;
  for (const entry of entries) {
    try {
      const scope = { tenantId: entry.tenantId };
      const key = [entry.tenantId, entry.blobOperationId];
      const claimed = await withTenantTransaction(pool, scope, (client) =>
        client.query(
          `UPDATE agent_evaluation_materialization_staging SET state='release_pending', updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND blob_operation_id=$2 AND state IN ('preparing','staged','release_pending')`,
          key,
        ),
      );
      if (claimed.rowCount !== 1) continue;
      const readReference = () =>
        withTenantTransaction(pool, scope, async (client) => {
          const result = await client.query<{
            readonly status: string;
            readonly upload_state: EvaluationStagingUploadState;
            readonly reference_id: string | null;
            readonly incarnation_id: string | null;
            readonly physical_object_key: string | null;
            readonly sha256: string;
            readonly size: string;
            readonly media_type: string;
          }>(
            `SELECT op.status, stg.upload_state, ref.reference_id, ref.incarnation_id::text, ref.physical_object_key,
                  ref.sha256, ref.size::text, ref.media_type
             FROM blob_commits op JOIN agent_evaluation_materialization_staging stg
               ON stg.tenant_id=op.tenant_id AND stg.blob_operation_id=op.operation_id
             LEFT JOIN blob_references ref
               ON ref.tenant_id=op.tenant_id AND ref.operation_id=op.operation_id
                AND ref.purpose='resource' AND ref.state IN ('stable','released')
            WHERE op.tenant_id=$1 AND op.operation_id=$2`,
            key,
          );
          return result.rows[0];
        });
      let reference = await readReference();
      if (
        reference !== undefined &&
        reference.status !== "completed" &&
        reference.status !== "abandoned" &&
        cleanup.blobWriter !== undefined
      ) {
        await cleanup.blobWriter.reconcileReleasedEvaluationBlob(
          scope,
          entry.blobOperationId,
          reference.upload_state,
        );
        reference = await readReference();
      }
      if (
        reference?.status === "abandoned" &&
        (reference.reference_id !== null ||
          reference.upload_state === "admitted" ||
          reference.upload_state === "confirmed")
      )
        continue;
      if (reference !== undefined && reference.status !== "abandoned") {
        // 尚未收敛的 Blob 操作可能仍在写入；不可标记为已释放。
        if (
          reference.status !== "completed" ||
          reference.reference_id === null ||
          reference.incarnation_id === null ||
          reference.physical_object_key === null
        )
          continue;
        const blob = {
          kind: "stable" as const,
          purpose: "resource" as const,
          tenantId: entry.tenantId,
          sha256: reference.sha256,
          size: Number(reference.size),
          mediaType: reference.media_type,
          incarnationId: reference.incarnation_id,
          physicalObjectKey: reference.physical_object_key,
        };
        const refState = await cleanup.blobLifecycle.releaseUnattachedResourceReference({
          scope,
          referenceId: reference.reference_id,
          blob,
        });
        if (
          refState === "released" &&
          (await cleanup.blobGc.collectIfUnreachable(scope, blob)) === "in_progress"
        )
          continue;
      }
      const confirmed = await withTenantTransaction(pool, scope, (client) =>
        client.query(
          `UPDATE agent_evaluation_materialization_staging SET state='released', updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND blob_operation_id=$2 AND state='release_pending'`,
          key,
        ),
      );
      if (confirmed.rowCount === 1) cleaned += 1;
    } catch {
      // 待释放记录跨越引用释放、对象 GC 和终态登记的失败窗口。
    }
  }
  return cleaned;
}

/**
 * 运行在 API 侧的受控评测附件代理：
 * 通过 `_evaluation` 读取经 PostgreSQL 已持久审计、活跃身份、结构化附件事实与精确对象键核验的命令，
 * 确保 Admin Control 进程无需持有任何业务租户 `resource` 或受保护副本目录的 S3 凭据。
 */
export class PgEvaluationAttachmentCommandHandler {
  constructor(
    private readonly pool: Pool,
    private readonly store: EvaluationAttachmentObjectStore,
    private readonly stagingCleanup?: EvaluationMaterializationCleanup,
  ) {}

  close(): void {
    this.store.close?.();
  }

  async execute(
    input: EvaluationAttachmentCommandInput,
  ): Promise<EvaluationAttachmentCommandOutput> {
    const claimed = await withTransaction(this.pool, async (client) => {
      await setLocalEvaluationRole(client);
      await client.query("SELECT set_config('app.evaluation_attachment_token', $1, true)", [
        input.token,
      ]);
      const view = await client.query<ApprovedCommandRow>(
        `SELECT command_id, action, actor_user_id, audit_id,
                source_tenant_id, source_thread_id, source_run_id,
                source_resource_id, source_version_id, copy_id, incarnation_id::text,
                sha256, size_bytes::text, media_type,
                source_physical_object_key, target_physical_object_key, fence_write
           FROM evaluation_attachment_command_view
          WHERE command_id = $1 AND action = $2`,
        [input.commandId, input.action],
      );
      const row = view.rows[0];
      if (row === undefined) return undefined;
      const locked = await client.query(
        `UPDATE agent_evaluation_attachment_commands
            SET status='executing', updated_at=clock_timestamp()
          WHERE command_id=$1
            AND command_token=$2::uuid
            AND status='issued'
            AND expires_at > statement_timestamp()
          RETURNING command_id`,
        [input.commandId, input.token],
      );
      if (locked.rowCount !== 1) return undefined;
      return row;
    });
    if (claimed === undefined) return { status: "stale" };

    switch (claimed.action) {
      case "copy_from_source": {
        if (
          claimed.source_physical_object_key === null ||
          claimed.target_physical_object_key === null ||
          claimed.source_tenant_id === null ||
          claimed.sha256 === null ||
          claimed.size_bytes === null ||
          claimed.media_type === null ||
          claimed.incarnation_id === null
        ) {
          await this.finishCommand(input.token, input.commandId, "aborted");
          return { status: "unavailable" };
        }
        try {
          const copied = await this.store.copyFromSource({
            sourcePhysicalObjectKey: claimed.source_physical_object_key,
            expectedSourceTenantId: claimed.source_tenant_id,
            sha256: claimed.sha256,
            sizeBytes: Number(claimed.size_bytes),
            mediaType: claimed.media_type,
            incarnationId: claimed.incarnation_id,
          });
          if (copied.physicalObjectKey !== claimed.target_physical_object_key) {
            await this.finishCommand(input.token, input.commandId, "unknown");
            return { status: "unavailable" };
          }
          await this.finishCommand(input.token, input.commandId, "completed");
          return { status: "completed", action: "copy_from_source" };
        } catch {
          await this.finishCommand(input.token, input.commandId, "unknown");
          return { status: "unavailable" };
        }
      }
      case "read_protected_copy": {
        if (
          claimed.target_physical_object_key === null ||
          claimed.sha256 === null ||
          claimed.size_bytes === null ||
          claimed.media_type === null
        ) {
          await this.finishCommand(input.token, input.commandId, "aborted");
          return { status: "unavailable" };
        }
        try {
          const body = await this.store.readProtectedCopy({
            physicalObjectKey: claimed.target_physical_object_key,
            expectedSha256: claimed.sha256,
            expectedSizeBytes: Number(claimed.size_bytes),
          });
          await this.finishCommand(input.token, input.commandId, "completed");
          return {
            status: "completed",
            action: "read_protected_copy",
            body,
            mediaType: claimed.media_type,
          };
        } catch {
          await this.finishCommand(input.token, input.commandId, "aborted");
          return { status: "unavailable" };
        }
      }
      case "delete_released_copy": {
        if (claimed.target_physical_object_key === null) {
          await this.finishCommand(input.token, input.commandId, "aborted");
          return { status: "unavailable" };
        }
        try {
          if (claimed.fence_write) {
            await this.store.fenceProtectedCopy(claimed.target_physical_object_key);
          } else {
            await this.store.deleteProtectedCopy(claimed.target_physical_object_key);
          }
          await this.finishCommand(input.token, input.commandId, "completed");
          return { status: "completed", action: "delete_released_copy" };
        } catch {
          await this.finishCommand(input.token, input.commandId, "aborted");
          return { status: "unavailable" };
        }
      }
      case "cleanup_staging": {
        const candidates = await withTransaction(this.pool, async (client) => {
          await setLocalEvaluationRole(client);
          await client.query("SELECT set_config('app.evaluation_attachment_token', $1, true)", [
            input.token,
          ]);
          const result = await client.query<{
            readonly tenant_id: string;
            readonly blob_operation_id: string;
          }>(
            `SELECT tenant_id, blob_operation_id FROM evaluation_staging_cleanup_candidates_view
              ORDER BY updated_at, blob_operation_id
              LIMIT 50`,
          );
          return result.rows.map(
            (row): StagedMaterializationEntry => ({
              tenantId: row.tenant_id,
              blobOperationId: row.blob_operation_id,
            }),
          );
        });
        const cleaned = await cleanupStagedMaterializationEntries(
          this.pool,
          candidates,
          this.stagingCleanup,
        );
        await this.finishCommand(input.token, input.commandId, "completed");
        return { status: "completed", action: "cleanup_staging", cleaned };
      }
    }
  }

  private async finishCommand(
    token: string,
    commandId: string,
    status: "completed" | "unknown" | "aborted",
  ): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await setLocalEvaluationRole(client);
      await client.query("SELECT set_config('app.evaluation_attachment_token', $1, true)", [token]);
      const result = await client.query(
        `UPDATE agent_evaluation_attachment_commands
            SET status=$3, updated_at=clock_timestamp()
          WHERE command_id=$1 AND command_token=$2::uuid AND status='executing'`,
        [commandId, token, status],
      );
      if (result.rowCount !== 1) {
        throw new Error("评测附件命令终态登记未通过 CAS");
      }
    });
  }
}

export function createInProcessEvaluationAttachmentProxy(
  handler: Pick<PgEvaluationAttachmentCommandHandler, "execute" | "close">,
): EvaluationAttachmentProxyPort {
  return {
    async copyFromSource({ token, commandId }) {
      const result = await handler.execute({ token, commandId, action: "copy_from_source" });
      if (result.status !== "completed" || result.action !== "copy_from_source") {
        throw new Error("评测受保护附件复制命令未完成");
      }
    },
    async readProtectedCopy({ token, commandId }) {
      const result = await handler.execute({ token, commandId, action: "read_protected_copy" });
      if (result.status !== "completed" || result.action !== "read_protected_copy") {
        throw new Error("评测受保护附件读取命令未完成");
      }
      return result.body;
    },
    async deleteReleasedCopy({ token, commandId }) {
      const result = await handler.execute({ token, commandId, action: "delete_released_copy" });
      if (result.status !== "completed" || result.action !== "delete_released_copy") {
        throw new Error("评测受保护附件释放命令未完成");
      }
    },
    async cleanupStaging({ token, commandId }) {
      const result = await handler.execute({ token, commandId, action: "cleanup_staging" });
      if (result.status !== "completed" || result.action !== "cleanup_staging") {
        throw new Error("评测暂存物化清理命令未完成");
      }
      return result.cleaned;
    },
    close: () => handler.close(),
  };
}
