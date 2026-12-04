import { digestCanonical, normalizeExternalToolSchema } from "@hoox/domain";
import type { PoolClient } from "pg";

const jsonDigests = [
  ["agent_revisions", "content", "content_digest", digestCanonical],
  ["run_agent_snapshots", "content", "revision_digest", digestCanonical],
  ["external_tool_versions", "input_schema", "input_schema_digest", externalSchemaDigest],
  ["run_execution_inputs", "initial_projection", "initial_projection_digest", digestCanonical],
  ["rollout_projections", "projection", "digest", digestCanonical],
  ["runtime_rollout_entries", "body", "body_digest", digestCanonical],
  ["runtime_rollout_checkpoints", "projection", "projection_digest", digestCanonical],
  ["thread_context_compaction_replacement_items", "message", "message_digest", digestCanonical],
  ["thread_context_entries", "body_inline", "body_sha256", digestCanonical],
] as const;

function externalSchemaDigest(value: unknown): string {
  return normalizeExternalToolSchema(value).digest;
}

interface CheckpointRow {
  readonly tenant_id: string;
  readonly thread_id: string;
  readonly checkpoint_id: string;
  readonly through_sequence: string;
  readonly checkpoint_fact_sequence: string;
  readonly messages: readonly unknown[];
}

/** 仅在 unify_canonical_json 迁移事务内运行；正文与所有引用的摘要一同回填。 */
export async function migrateCanonicalJson(client: PoolClient): Promise<void> {
  const tables = [
    ...jsonDigests.map(([table]) => table),
    "runtime_subagent_conversations",
    "thread_context_compaction_checkpoints",
    "run_playground_mocks",
    "thread_input_receipts",
  ];
  // Migrator 是表所有者；排他表锁确保临时的所有者访问不会泄露到其他事务。
  for (const table of tables)
    await client.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
  for (const [table, body, stored, hash] of jsonDigests) {
    await forEachRow<{ row_id: string; body: unknown; digest: string }>(
      client,
      `SELECT ctid::text AS row_id, ${body} AS body, ${stored} AS digest FROM ${table} WHERE ${body} IS NOT NULL`,
      async (row) => {
        const digest = hash(row.body);
        if (row.digest !== digest) {
          await client.query(`UPDATE ${table} SET ${stored}=$2 WHERE ctid=$1::tid`, [
            row.row_id,
            digest,
          ]);
        }
      },
    );
  }
  await forEachRow<{ row_id: string; history: Record<string, unknown>; history_digest: string }>(
    client,
    `SELECT ctid::text AS row_id, history, history_digest FROM runtime_subagent_conversations WHERE history IS NOT NULL`,
    async ({ row_id, history: { digest: previous, ...body }, history_digest }) => {
      const digest = digestCanonical(body);
      if (digest !== previous || digest !== history_digest) {
        await client.query(
          `UPDATE runtime_subagent_conversations SET history=jsonb_set(history,'{digest}',to_jsonb($2::text)),
                  history_digest=$2 WHERE ctid=$1::tid`,
          [row_id, digest],
        );
      }
    },
  );
  await forEachRow<CheckpointRow>(
    client,
    `SELECT c.tenant_id,c.thread_id,c.checkpoint_id,c.through_sequence,c.checkpoint_fact_sequence,
            (SELECT jsonb_agg(item.message ORDER BY item.item_ordinal)
               FROM thread_context_compaction_replacement_items item
              WHERE (item.tenant_id,item.thread_id,item.checkpoint_id)=(c.tenant_id,c.thread_id,c.checkpoint_id)) AS messages
       FROM thread_context_compaction_checkpoints c`,
    async (row) => {
      const digest = digestCanonical({
        schemaVersion: 1,
        projectionSchemaVersion: 1,
        throughSequence: Number(row.through_sequence),
        messages: row.messages,
      });
      const identity = [row.tenant_id, row.thread_id, row.checkpoint_id];
      await client.query(
        `UPDATE thread_context_compaction_checkpoints SET replacement_history_digest=$4
          WHERE (tenant_id,thread_id,checkpoint_id)=($1,$2,$3)`,
        [...identity, digest],
      );
      const updated = await client.query<{ body_inline: unknown }>(
        `UPDATE thread_context_entries SET body_inline=jsonb_set(body_inline,'{replacementHistoryDigest}',to_jsonb($4::text))
          WHERE (tenant_id,thread_id,sequence)=($1,$2,$3) AND kind='compaction_checkpoint' RETURNING body_inline`,
        [row.tenant_id, row.thread_id, row.checkpoint_fact_sequence, digest],
      );
      if (updated.rows[0] !== undefined) {
        await client.query(
          `UPDATE thread_context_entries SET body_sha256=$4 WHERE (tenant_id,thread_id,sequence)=($1,$2,$3)`,
          [
            row.tenant_id,
            row.thread_id,
            row.checkpoint_fact_sequence,
            digestCanonical(updated.rows[0].body_inline),
          ],
        );
      }
    },
  );
  await forEachRow<{
    tenant_id: string;
    run_id: string;
    definition_id: string;
    revision_id: string;
    input_text: string;
    mock_results: unknown;
  }>(
    client,
    `SELECT m.tenant_id,m.run_id,s.definition_id,s.revision_id,r.input_text,m.mock_results
       FROM run_playground_mocks m
       JOIN run_agent_snapshots s USING (tenant_id,run_id)
       JOIN thread_input_receipts r ON r.tenant_id=m.tenant_id AND r.thread_id=s.thread_id AND r.client_request_id=m.run_id`,
    async (row) => {
      const digest = digestCanonical([
        row.definition_id,
        row.revision_id,
        row.input_text,
        row.mock_results,
      ]);
      const values = [row.tenant_id, row.run_id, digest];
      await client.query(
        `UPDATE run_playground_mocks SET request_digest=$3 WHERE tenant_id=$1 AND run_id=$2`,
        values,
      );
      await client.query(
        `UPDATE thread_input_receipts SET request_digest=$3 WHERE tenant_id=$1 AND client_request_id=$2 AND queued_run_id=$2`,
        values,
      );
    },
  );
  for (const table of tables) await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
}

async function forEachRow<Row extends object>(
  client: PoolClient,
  select: string,
  update: (row: Row) => Promise<void>,
): Promise<void> {
  await client.query(`DECLARE canonical_digest_rows NO SCROLL CURSOR FOR ${select}`);
  for (;;) {
    const { rows } = await client.query<Row>("FETCH 1 FROM canonical_digest_rows");
    const row = rows[0];
    if (row === undefined) break;
    await update(row);
  }
  await client.query("CLOSE canonical_digest_rows");
}

/** 在 0074 的同一事务更新配置与已验证的评审钉选；不把原本不匹配的钉选变成可用。 */
export async function migrateCanonicalCommandDigests(client: PoolClient): Promise<void> {
  const tables = [
    "admin_control_config_revisions",
    "agent_evaluation_review_configs",
    "agent_evaluation_case_jobs",
  ];
  for (const table of tables)
    await client.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
  await forEachRow<{
    object_kind: string;
    object_key: string;
    revision: string;
    configuration: unknown;
    configuration_digest: string;
  }>(
    client,
    `SELECT object_kind,object_key,revision::text,configuration,configuration_digest
      FROM admin_control_config_revisions`,
    async ({ object_kind, object_key, revision, configuration, configuration_digest }) => {
      const digest = digestCanonical(configuration);
      if (digest === configuration_digest) return;
      if (object_kind === "model_provider") {
        for (const table of ["agent_evaluation_review_configs", "agent_evaluation_case_jobs"]) {
          await client.query(
            `UPDATE ${table} SET reviewer_model=jsonb_set(reviewer_model,'{providerDigest}',to_jsonb($4::text))
              WHERE reviewer_model->>'providerKey'=$1 AND reviewer_model->>'providerRevision'=$2
                AND reviewer_model->>'providerDigest'=$3`,
            [object_key, revision, configuration_digest, digest],
          );
        }
      }
      await client.query(
        `UPDATE admin_control_config_revisions SET configuration_digest=$4
          WHERE (object_kind,object_key,revision)=($1,$2,$3)`,
        [object_kind, object_key, revision, digest],
      );
    },
  );
  for (const table of tables) await client.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
}
