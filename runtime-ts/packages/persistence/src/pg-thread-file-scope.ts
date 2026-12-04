import type { PoolClient } from "pg";

/** 当前对话文件的来源只取受理回执和正式发布的交付物，不依赖可停用的历史索引。 */
export const currentThreadFileRefsSql = `
  SELECT item.key AS resource_id, version.key AS version_id
    FROM thread_input_receipts receipt
    CROSS JOIN LATERAL jsonb_each(receipt.input_attachments) item
    CROSS JOIN LATERAL jsonb_object_keys(item.value) version(key)
   WHERE receipt.tenant_id=$1 AND receipt.thread_id=$2 AND receipt.state <> 'rejected'
  UNION
  SELECT publication.resource_id,publication.resource_version_id
    FROM artifact_publications publication
    JOIN artifact_publication_settlements settlement
      ON settlement.tenant_id=publication.tenant_id AND settlement.artifact_id=publication.id
     AND settlement.target='published'
   WHERE publication.tenant_id=$1 AND publication.thread_id=$2 AND publication.purpose='deliverable'`;

const requestedFilesSql = `SELECT item.key AS resource_id, version.key AS version_id
  FROM jsonb_each($3::jsonb) item CROSS JOIN LATERAL jsonb_object_keys(item.value) version(key)`;

export async function hasCurrentThreadInputFiles(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly threadId: string;
    readonly attachmentsJson: string;
    readonly userId: string;
  },
): Promise<boolean> {
  const result = await client.query(
    `WITH wanted AS (${requestedFilesSql}), current_files AS (${currentThreadFileRefsSql})
     SELECT 1 FROM wanted
      WHERE NOT EXISTS (
        SELECT 1 FROM current_files
         WHERE current_files.resource_id=wanted.resource_id AND current_files.version_id=wanted.version_id
      ) AND NOT EXISTS (
        SELECT 1 FROM thread_attachment_uploads upload
         WHERE upload.tenant_id=$1 AND upload.resource_id=wanted.resource_id
           AND upload.version_id=wanted.version_id AND upload.first_thread_id IS NULL
           AND upload.uploaded_by=$4
      ) LIMIT 1`,
    [input.tenantId, input.threadId, input.attachmentsJson, input.userId],
  );
  return result.rowCount === 0;
}

/** 同一 SERIALIZABLE 事务写入回执和首次归属；并发绑定失败后必须用新快照重验。 */
export async function bindDirectAttachmentUploads(
  client: PoolClient,
  input: {
    readonly tenantId: string;
    readonly threadId: string;
    readonly attachmentsJson: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE thread_attachment_uploads upload SET first_thread_id=$2
       FROM (${requestedFilesSql}) wanted
      WHERE upload.tenant_id=$1 AND upload.resource_id=wanted.resource_id
        AND upload.version_id=wanted.version_id AND upload.first_thread_id IS NULL`,
    [input.tenantId, input.threadId, input.attachmentsJson],
  );
}
