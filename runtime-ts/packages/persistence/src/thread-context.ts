import { createHash } from "node:crypto";
import type { TraceBlobPersistencePort } from "@hoox/context-policy";
import {
  assertRunPersonalizationSnapshot,
  assertUserTurnRequestTime,
  digestCanonical,
  type RunPersonalizationSnapshot,
  sha256Digest,
} from "@hoox/domain";
import type {
  ExecutionScope,
  ThreadContextAppendCommandV1,
  ThreadContextBodyPersistencePort,
  ThreadContextBodyV1,
  ThreadContextCompactionCommitPort,
  ThreadContextHistoryPort,
} from "@hoox/run-contracts";
import {
  assertThreadActiveHistory,
  describeErrorForLog,
  MODEL_FAILURE_REPLY,
  type ThreadActiveHistoryV1,
  type ThreadHistoryMessageV1,
  threadActiveHistoryDigest,
} from "@hoox/run-contracts";
import { MILESTONE_MARKER, milestoneId, scanMilestones } from "@hoox/run-contracts/milestone";

import type { Pool, PoolClient } from "pg";
import type { BlobStore, StableBlobRef } from "./blob-store.js";
import type {
  ThreadContextMessageView,
  ThreadContextReadPort,
  ThreadMilestoneView,
} from "./ports.js";
import { withTenantTransaction } from "./postgres.js";
import { projectAgentHandoffHistory } from "./thread-agent-handoff.js";

export interface ThreadContextAppendBinding {
  readonly scope: ExecutionScope;
  readonly attemptId?: string;
}

export interface ThreadContextAppendReceipt {
  readonly schemaVersion: 1;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly entryCount: number;
}

/** 调用方必须先锁定 Thread execution head；本函数只做幂等 append 和 cursor 单调推进。 */
export async function appendThreadContext(
  client: PoolClient,
  binding: ThreadContextAppendBinding,
  command: ThreadContextAppendCommandV1,
  occurredAt: string,
): Promise<ThreadContextAppendReceipt> {
  if (
    command.schemaVersion !== 1 ||
    !bounded(command.idempotencyKey, 512) ||
    command.entries.length < 1 ||
    command.entries.length > 512
  ) {
    throw new TypeError("Thread Context append command 无效");
  }
  const commandDigest = digestCanonical(command);
  const replay = await client.query<{
    command_digest: string;
    first_sequence: string;
    last_sequence: string;
    entry_count: number;
  }>(
    `SELECT command_digest,first_sequence::text,last_sequence::text,entry_count
       FROM thread_context_append_commands
      WHERE tenant_id=$1 AND thread_id=$2 AND idempotency_key=$3`,
    [binding.scope.tenantId, binding.scope.threadId, command.idempotencyKey],
  );
  const existing = replay.rows[0];
  if (existing !== undefined) {
    if (existing.command_digest !== commandDigest) throw new TypeError("Thread Context 幂等冲突");
    return {
      schemaVersion: 1,
      firstSequence: safeSequence(existing.first_sequence),
      lastSequence: safeSequence(existing.last_sequence),
      entryCount: existing.entry_count,
    };
  }
  await client.query(
    `INSERT INTO thread_context_streams(tenant_id,thread_id)
     VALUES ($1,$2) ON CONFLICT (tenant_id,thread_id) DO NOTHING`,
    [binding.scope.tenantId, binding.scope.threadId],
  );
  const stream = await client.query<{ next_sequence: string }>(
    `SELECT next_sequence::text FROM thread_context_streams
      WHERE tenant_id=$1 AND thread_id=$2 FOR UPDATE`,
    [binding.scope.tenantId, binding.scope.threadId],
  );
  const firstSequence = safeSequence(stream.rows[0]?.next_sequence);
  const entryIds = new Set<string>();
  const calls = new Map<string, { readonly sequence: number; readonly name: string }>();
  for (const [index, entry] of command.entries.entries()) {
    if (!bounded(entry.entryId, 512) || entryIds.has(entry.entryId)) {
      throw new TypeError("Thread Context entryId 无效或重复");
    }
    entryIds.add(entry.entryId);
    validateBody(entry.body);
    let stableIdentity: { readonly operationId: string; readonly lifecycleId: string } | undefined;
    if (entry.body.storage === "blob") {
      const stable = await client.query<{ operation_id: string; lifecycle_id: string }>(
        `SELECT operation_id,lifecycle_id::text FROM blob_references
          WHERE tenant_id=$1 AND reference_id=$2 AND state='stable' AND purpose='trace'
            AND sha256=$3 AND size=$4 AND incarnation_id=$5::uuid
            AND physical_object_key=$6`,
        [
          binding.scope.tenantId,
          entry.body.referenceId,
          entry.body.sha256,
          entry.body.size,
          entry.body.incarnationId,
          entry.body.physicalObjectKey,
        ],
      );
      if (stable.rowCount !== 1) throw new TypeError("Thread Context Blob identity 不匹配");
      stableIdentity = {
        operationId: requiredString(stable.rows[0]?.operation_id),
        lifecycleId: requiredString(stable.rows[0]?.lifecycle_id),
      };
    }
    const callId = entry.toolCallId;
    if (entry.kind === "tool_call") {
      if (
        callId === undefined ||
        entry.toolName === undefined ||
        !bounded(callId, 200) ||
        !bounded(entry.toolName, 200) ||
        calls.has(callId)
      ) {
        throw new TypeError("Thread Context tool call 无效或重复");
      }
      calls.set(callId, { sequence: firstSequence + index, name: entry.toolName });
    } else if (entry.kind === "tool_result") {
      if (
        callId === undefined ||
        entry.toolName === undefined ||
        !bounded(callId, 200) ||
        !bounded(entry.toolName, 200)
      ) {
        throw new TypeError("Thread Context tool result 无效");
      }
      if (!calls.has(callId)) {
        const prior = await client.query<{ sequence: string; tool_name: string }>(
          `SELECT call.sequence::text,call.tool_name
             FROM thread_context_entries call
            WHERE call.tenant_id=$1 AND call.thread_id=$2
              AND call.kind='tool_call' AND call.tool_call_id=$3
              AND NOT EXISTS (
                SELECT 1 FROM thread_context_entries result
                 WHERE result.tenant_id=call.tenant_id AND result.thread_id=call.thread_id
                   AND result.kind='tool_result' AND result.tool_call_sequence=call.sequence
              )
            ORDER BY call.sequence DESC LIMIT 1`,
          [binding.scope.tenantId, binding.scope.threadId, callId],
        );
        const priorSequence = prior.rows[0]?.sequence;
        if (priorSequence === undefined) throw new TypeError("Thread Context tool result 无前驱");
        calls.set(callId, {
          sequence: safeSequence(priorSequence),
          name: requiredString(prior.rows[0]?.tool_name),
        });
      }
      if (calls.get(callId)?.name !== entry.toolName) {
        throw new TypeError("Thread Context tool result 名称不匹配");
      }
    } else if (callId !== undefined || entry.toolName !== undefined) {
      throw new TypeError("非工具 Thread Context entry 携带 callId");
    }
    const toolCallSequence =
      entry.kind === "tool_result" && callId !== undefined
        ? calls.get(callId)?.sequence
        : undefined;
    if (entry.kind === "tool_result" && toolCallSequence === undefined) {
      throw new TypeError("Thread Context tool result 无前驱");
    }
    const sequence = firstSequence + index;
    const body = entry.body;
    const inserted = await client.query(
      `INSERT INTO thread_context_entries(
         tenant_id,thread_id,sequence,entry_id,run_id,attempt_id,kind,tool_call_id,tool_name,
         tool_call_sequence,body_inline,body_reference_id,body_operation_id,body_state,body_purpose,
         body_sha256,body_size,body_lifecycle_id,body_incarnation_id,body_physical_object_key,occurred_at
       ) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18::uuid,
                $19::uuid,$20,$21
        WHERE $6::text IS NULL OR EXISTS (
          SELECT 1 FROM execution_attempts attempt
           WHERE attempt.tenant_id=$1 AND attempt.attempt_id=$6
             AND attempt.run_id=$5 AND attempt.thread_id=$2
        )`,
      [
        binding.scope.tenantId,
        binding.scope.threadId,
        sequence,
        entry.entryId,
        binding.scope.runId,
        binding.attemptId ?? null,
        entry.kind,
        callId ?? null,
        entry.toolName ?? null,
        toolCallSequence ?? null,
        body.storage === "inline" ? JSON.stringify(body.value) : null,
        body.storage === "blob" ? body.referenceId : null,
        stableIdentity?.operationId ?? null,
        body.storage === "blob" ? "stable" : null,
        body.storage === "blob" ? "trace" : null,
        body.sha256,
        body.size,
        stableIdentity?.lifecycleId ?? null,
        body.storage === "blob" ? body.incarnationId : null,
        body.storage === "blob" ? body.physicalObjectKey : null,
        occurredAt,
      ],
    );
    if (inserted.rowCount !== 1) throw new TypeError("Thread Context scope 不匹配");
  }
  const lastSequence = firstSequence + command.entries.length - 1;
  await client.query(
    `UPDATE thread_context_streams
        SET next_sequence=$3+1,updated_at=$4
      WHERE tenant_id=$1 AND thread_id=$2 AND next_sequence=$5`,
    [binding.scope.tenantId, binding.scope.threadId, lastSequence, occurredAt, firstSequence],
  );
  const head = await client.query(
    `UPDATE thread_execution_heads
        SET context_through_sequence=$3,version=version+1,updated_at=$4
      WHERE tenant_id=$1 AND thread_id=$2
        AND (context_through_sequence IS NULL OR context_through_sequence < $3)`,
    [binding.scope.tenantId, binding.scope.threadId, lastSequence, occurredAt],
  );
  if (head.rowCount !== 1) throw new TypeError("Thread Context head cursor 未推进");
  await client.query(
    `INSERT INTO thread_context_append_commands(
       tenant_id,thread_id,idempotency_key,command_digest,first_sequence,last_sequence,entry_count,appended_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      binding.scope.tenantId,
      binding.scope.threadId,
      command.idempotencyKey,
      commandDigest,
      firstSequence,
      lastSequence,
      command.entries.length,
      occurredAt,
    ],
  );
  return { schemaVersion: 1, firstSequence, lastSequence, entryCount: command.entries.length };
}

export class ThreadContextBodyPersistence implements ThreadContextBodyPersistencePort {
  constructor(
    private readonly traces: TraceBlobPersistencePort,
    private readonly inlineMaxBytes = 16 * 1024,
  ) {
    if (
      !Number.isSafeInteger(inlineMaxBytes) ||
      inlineMaxBytes < 256 ||
      inlineMaxBytes > 1_048_576
    ) {
      throw new TypeError("Thread Context inline 阈值无效");
    }
  }

  async persist(
    input: Parameters<ThreadContextBodyPersistencePort["persist"]>[0],
  ): Promise<ThreadContextBodyV1> {
    const encoded = Buffer.from(JSON.stringify(input.value), "utf8");
    if (encoded.byteLength <= this.inlineMaxBytes) {
      return {
        storage: "inline",
        value: input.value,
        sha256: digestCanonical(input.value),
        size: encoded.byteLength,
      };
    }
    // 外置正文的哈希验证 Blob 实际字节；内联 jsonb 才采用规范摘要。
    const sha256 = createHash("sha256").update(encoded).digest("hex");
    const result = await this.traces.persistTrace({
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      body: encoded,
      sha256,
    });
    if (result.outcome !== "persisted" && result.outcome !== "replayed") {
      throw new Error(`THREAD_CONTEXT_BLOB_${result.outcome.toUpperCase()}`);
    }
    return {
      storage: "blob",
      referenceId: result.referenceId,
      sha256: sha256Digest(result.blob.sha256),
      size: result.blob.size,
      incarnationId: result.blob.incarnationId,
      physicalObjectKey: result.blob.physicalObjectKey,
    };
  }
}

/** 任务分支快照里助手与用户条目的来源标记；读取投影与领取游标都依赖它。 */
export const FORK_SNAPSHOT_SOURCE = "thread_fork_snapshot";

export async function forkSnapshotCursor(
  client: PoolClient,
  scope: ExecutionScope,
): Promise<string | null> {
  const result = await client.query<{ cursor: string | null }>(
    `SELECT max(sequence)::text AS cursor FROM thread_context_entries
      WHERE tenant_id=$1 AND thread_id=$2 AND run_id IS NULL AND body_inline->>'source'=$3`,
    [scope.tenantId, scope.threadId, FORK_SNAPSHOT_SOURCE],
  );
  return result.rows[0]?.cursor ?? null;
}

/** 首次 V2 Context 写入时，只为确实存在的旧 Run 标记无法回填的前缀。 */
export async function recordLegacyThreadContextGap(
  client: PoolClient,
  scope: ExecutionScope,
  occurredAt: string,
): Promise<number | null> {
  const historical = await client.query(
    `SELECT 1 FROM runs run
      WHERE run.tenant_id=$1 AND run.thread_id=$2 AND run.id<>$3
        AND (run.status IN ('succeeded','failed')
          OR (run.status='cancelled' AND EXISTS (
            SELECT 1 FROM execution_attempts attempt
            WHERE attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
          )))
      LIMIT 1`,
    [scope.tenantId, scope.threadId, scope.runId],
  );
  if (historical.rowCount !== 1) return null;
  const body = { reason: "legacy_run_without_context" };
  const marker = await appendThreadContext(
    client,
    { scope },
    {
      schemaVersion: 1,
      idempotencyKey: "legacy-context-gap",
      entries: [
        {
          entryId: "legacy-context-gap",
          kind: "legacy_history_gap",
          body: {
            storage: "inline",
            value: body,
            sha256: digestCanonical(body),
            size: Buffer.byteLength(JSON.stringify(body), "utf8"),
          },
        },
      ],
    },
    occurredAt,
  );
  return marker.lastSequence;
}

const legacyHistoryGapText =
  "旧 Thread 历史不完整；只可依赖其后明确列出的可验证事实，不得推断缺失对话。";

export class PgThreadContextHistoryRepository implements ThreadContextHistoryPort {
  constructor(
    private readonly pool: Pool,
    private readonly blobs: BlobStore,
  ) {}

  async readActiveHistory(
    input: Parameters<ThreadContextHistoryPort["readActiveHistory"]>[0],
  ): ReturnType<ThreadContextHistoryPort["readActiveHistory"]> {
    if (!Number.isSafeInteger(input.throughSequence) || input.throughSequence < 0) {
      return { outcome: "unsupported" };
    }
    try {
      return await withTenantTransaction(
        this.pool,
        { tenantId: input.scope.tenantId },
        async (client) => {
          const attempt = await client.query(
            `SELECT 1 FROM execution_attempts
              WHERE tenant_id=$1 AND attempt_id=$2 AND run_id=$3 AND thread_id=$4
                AND ($5::bigint=0 OR EXISTS (
                   SELECT 1 FROM thread_context_streams
                    WHERE tenant_id=$1 AND thread_id=$4 AND next_sequence>$5
                ))`,
            [
              input.scope.tenantId,
              input.attemptId,
              input.scope.runId,
              input.scope.threadId,
              input.throughSequence,
            ],
          );
          if (attempt.rowCount !== 1) return { outcome: "unavailable" } as const;
          const history = await readCheckpointAwareHistory(
            client,
            this.blobs,
            input.scope.tenantId,
            input.scope.threadId,
            input.scope.runId,
            input.throughSequence,
            input.compatibilityDigest,
          );
          await client.query(
            `INSERT INTO thread_context_history_audits(
               tenant_id,thread_id,run_id,attempt_id,mode,through_sequence,
               compatibility_digest,history_digest
             ) VALUES ($1,$2,$3,$4,'read',$5,$6,$7)
             ON CONFLICT (
               tenant_id,attempt_id,mode,through_sequence,compatibility_digest,history_digest
             )
             DO NOTHING`,
            [
              input.scope.tenantId,
              input.scope.threadId,
              input.scope.runId,
              input.attemptId,
              input.throughSequence,
              input.compatibilityDigest,
              history.digest,
            ],
          );
          return { outcome: "ready", history } as const;
        },
        { isolationLevel: "REPEATABLE READ" },
      );
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "thread_context.read_failed",
          tenantId: input.scope.tenantId,
          threadId: input.scope.threadId,
          runId: input.scope.runId,
          attemptId: input.attemptId,
          ...describeErrorForLog(error),
        }),
      );
      return { outcome: "unavailable" };
    }
  }
}

/** checkpoint、replacement items、事实 marker 和 stream CAS 在同一 writer 事务提交。 */
export class PgThreadContextCompactionRepository implements ThreadContextCompactionCommitPort {
  constructor(
    private readonly pool: Pool,
    private readonly blobs: BlobStore,
  ) {}

  async commit(
    input: Parameters<ThreadContextCompactionCommitPort["commit"]>[0],
  ): ReturnType<ThreadContextCompactionCommitPort["commit"]> {
    try {
      assertThreadActiveHistory(input.replacement);
      const replacementHandoffs = input.replacement.messages.filter(
        (message) => message.role === "compactionHandoff",
      );
      const replacementHandoff = replacementHandoffs[0];
      if (
        !bounded(input.operationId, 480) ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u.test(input.checkpointId) ||
        !/^[0-9a-f]{64}$/u.test(input.compatibilityDigest) ||
        !/^[0-9a-f]{64}$/u.test(input.policyDigest) ||
        !/^[0-9a-f]{64}$/u.test(input.sourceHistoryDigest) ||
        !bounded(input.tokenizerIdentity, 200) ||
        !positiveSafe(input.tokensBefore) ||
        !positiveSafe(input.tokensAfter) ||
        !positiveSafe(input.sourceFromSequence) ||
        !positiveSafe(input.sourceThroughSequence) ||
        input.sourceThroughSequence > input.replacement.throughSequence ||
        replacementHandoffs.length !== 1 ||
        replacementHandoff?.checkpointId !== input.checkpointId ||
        replacementHandoff.sourceFromSequence !== input.sourceFromSequence ||
        replacementHandoff.sourceThroughSequence !== input.sourceThroughSequence
      ) {
        return { outcome: "conflict" };
      }
      const requestDigest = digestCanonical({
        operationId: input.operationId,
        checkpointId: input.checkpointId,
        compatibilityDigest: input.compatibilityDigest,
        policyDigest: input.policyDigest,
        tokenizerIdentity: input.tokenizerIdentity,
        tokensBefore: input.tokensBefore,
        tokensAfter: input.tokensAfter,
        path: input.path,
        sourceFromSequence: input.sourceFromSequence,
        sourceThroughSequence: input.sourceThroughSequence,
        sourceHistoryDigest: input.sourceHistoryDigest,
        replacementDigest: input.replacement.digest,
      });
      return await withTenantTransaction(
        this.pool,
        { tenantId: input.fence.scope.tenantId },
        async (client) => {
          const replay = await client.query<{
            checkpoint_id: string;
            request_digest: string;
            window_number: string;
            checkpoint_fact_sequence: string;
          }>(
            `SELECT checkpoint_id,request_digest,window_number::text,checkpoint_fact_sequence::text
               FROM thread_context_compaction_checkpoints
              WHERE tenant_id=$1 AND thread_id=$2 AND operation_id=$3`,
            [input.fence.scope.tenantId, input.fence.scope.threadId, input.operationId],
          );
          const prior = replay.rows[0];
          if (prior !== undefined) {
            if (
              prior.request_digest !== requestDigest ||
              prior.checkpoint_id !== input.checkpointId
            ) {
              return { outcome: "conflict" } as const;
            }
            return {
              outcome: "replayed" as const,
              checkpointId: prior.checkpoint_id,
              windowNumber: safeSequence(prior.window_number),
              checkpointFactSequence: safeSequence(prior.checkpoint_fact_sequence),
            };
          }
          const head = await client.query<{
            active_run_id: string | null;
            writer_token: string | null;
            writer_epoch: string;
            context_through_sequence: string | null;
          }>(
            `SELECT active_run_id,writer_token,writer_epoch::text,context_through_sequence::text
               FROM thread_execution_heads
              WHERE tenant_id=$1 AND thread_id=$2 FOR UPDATE`,
            [input.fence.scope.tenantId, input.fence.scope.threadId],
          );
          const h = head.rows[0];
          if (
            h === undefined ||
            h.active_run_id !== input.fence.scope.runId ||
            h.writer_token !== input.fence.runClaim.token ||
            Number(h.writer_epoch) !== input.fence.runClaim.epoch ||
            Number(h.context_through_sequence) < input.replacement.throughSequence
          ) {
            return { outcome: "fence_lost" } as const;
          }
          const fenced = await client.query(
            `SELECT 1
               FROM execution_attempts attempt
               JOIN run_claims claim ON claim.tenant_id=attempt.tenant_id
                AND claim.attempt_id=attempt.attempt_id
               JOIN execution_workspace_fences fence ON fence.tenant_id=attempt.tenant_id
                AND fence.attempt_id=attempt.attempt_id
               JOIN workspace_write_leases lease ON lease.tenant_id=attempt.tenant_id
                AND lease.workspace_id=attempt.workspace_id
              WHERE attempt.tenant_id=$1 AND attempt.attempt_id=$2
                AND attempt.run_id=$3 AND attempt.thread_id=$4
                AND attempt.workspace_id=$5 AND attempt.root_run_id=$6
                AND claim.claim_token=$7 AND claim.claim_epoch=$8
                AND claim.workspace_lease_epoch=$9 AND claim.released_at IS NULL
                AND claim.expires_at > clock_timestamp()
                AND fence.lease_epoch=$9
                AND lease.root_run_id=$6 AND lease.epoch=$9
                AND lease.expires_at > clock_timestamp()`,
            [
              input.fence.scope.tenantId,
              input.attemptId,
              input.fence.scope.runId,
              input.fence.scope.threadId,
              input.fence.scope.workspaceId,
              input.fence.scope.rootRunId,
              input.fence.runClaim.token,
              input.fence.runClaim.epoch,
              input.fence.workspaceLease.epoch,
            ],
          );
          if (fenced.rowCount !== 1) return { outcome: "fence_lost" } as const;
          const current = await readCheckpointAwareHistory(
            client,
            this.blobs,
            input.fence.scope.tenantId,
            input.fence.scope.threadId,
            input.fence.scope.runId,
            input.replacement.throughSequence,
            input.compatibilityDigest,
          );
          if (current.digest !== input.sourceHistoryDigest) {
            return { outcome: "stale" } as const;
          }
          const stream = await client.query<{
            current_window_number: string;
            current_checkpoint_id: string | null;
            checkpoint_through_sequence: string | null;
          }>(
            `SELECT stream.current_window_number::text,stream.current_checkpoint_id,
                    checkpoint.through_sequence::text AS checkpoint_through_sequence
               FROM thread_context_streams stream
               LEFT JOIN thread_context_compaction_checkpoints checkpoint
                 ON checkpoint.tenant_id=stream.tenant_id AND checkpoint.thread_id=stream.thread_id
                AND checkpoint.checkpoint_id=stream.current_checkpoint_id
              WHERE stream.tenant_id=$1 AND stream.thread_id=$2 FOR UPDATE OF stream`,
            [input.fence.scope.tenantId, input.fence.scope.threadId],
          );
          if (
            Number(stream.rows[0]?.checkpoint_through_sequence ?? "0") >
            input.replacement.throughSequence
          ) {
            return { outcome: "stale" } as const;
          }
          const windowNumber = Number(stream.rows[0]?.current_window_number ?? "0") + 1;
          const previousCheckpointId = stream.rows[0]?.current_checkpoint_id ?? null;
          const nowResult = await client.query<{ now: Date }>("SELECT clock_timestamp() AS now");
          const occurredAt = new Date(nowResult.rows[0]?.now ?? Date.now()).toISOString();
          const factValue = {
            checkpointId: input.checkpointId,
            windowNumber,
            sourceFromSequence: input.sourceFromSequence,
            sourcePrefixThroughSequence: input.sourceThroughSequence,
            throughSequence: input.replacement.throughSequence,
            compatibilityDigest: input.compatibilityDigest,
            replacementHistoryDigest: input.replacement.digest,
            path: input.path,
          };
          const encodedFact = Buffer.from(JSON.stringify(factValue), "utf8");
          const fact = await appendThreadContext(
            client,
            { scope: input.fence.scope, attemptId: input.attemptId },
            {
              schemaVersion: 1,
              idempotencyKey: `${input.operationId}/fact`,
              entries: [
                {
                  entryId: `${input.operationId}/fact`,
                  kind: "compaction_checkpoint",
                  body: {
                    storage: "inline",
                    value: factValue,
                    sha256: digestCanonical(factValue),
                    size: encodedFact.byteLength,
                  },
                },
              ],
            },
            occurredAt,
          );
          await client.query(
            `INSERT INTO thread_context_compaction_checkpoints(
               tenant_id,thread_id,checkpoint_id,operation_id,request_digest,window_number,
               previous_checkpoint_id,source_from_sequence,source_prefix_through_sequence,
               through_sequence,checkpoint_fact_sequence,compatibility_digest,policy_digest,
               source_history_digest,replacement_history_digest,tokenizer_identity,tokens_before,
               tokens_after,compaction_path,created_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
            [
              input.fence.scope.tenantId,
              input.fence.scope.threadId,
              input.checkpointId,
              input.operationId,
              requestDigest,
              windowNumber,
              previousCheckpointId,
              input.sourceFromSequence,
              input.sourceThroughSequence,
              input.replacement.throughSequence,
              fact.lastSequence,
              input.compatibilityDigest,
              input.policyDigest,
              input.sourceHistoryDigest,
              input.replacement.digest,
              input.tokenizerIdentity,
              input.tokensBefore,
              input.tokensAfter,
              input.path,
              occurredAt,
            ],
          );
          await insertReplacementItems(
            client,
            input.fence.scope.tenantId,
            input.fence.scope.threadId,
            input.checkpointId,
            input.replacement.messages,
          );
          const advanced = await client.query(
            `UPDATE thread_context_streams
                SET current_window_number=$3,current_checkpoint_id=$4,
                    current_compatibility_digest=$5,updated_at=$6
              WHERE tenant_id=$1 AND thread_id=$2 AND current_window_number=$7`,
            [
              input.fence.scope.tenantId,
              input.fence.scope.threadId,
              windowNumber,
              input.checkpointId,
              input.compatibilityDigest,
              occurredAt,
              windowNumber - 1,
            ],
          );
          if (advanced.rowCount !== 1) return { outcome: "stale" } as const;
          return {
            outcome: "applied" as const,
            checkpointId: input.checkpointId,
            windowNumber,
            checkpointFactSequence: fact.lastSequence,
          };
        },
        { isolationLevel: "SERIALIZABLE" },
      );
    } catch {
      return { outcome: "unavailable" };
    }
  }
}

export class PgThreadContextReadRepository implements ThreadContextReadPort {
  constructor(
    private readonly pool: Pool,
    private readonly blobs: BlobStore,
  ) {}

  async listMessages(
    input: Parameters<ThreadContextReadPort["listMessages"]>[0],
  ): ReturnType<ThreadContextReadPort["listMessages"]> {
    if (
      !Number.isSafeInteger(input.after) ||
      input.after < 0 ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 500
    ) {
      throw new TypeError("Thread Context page 参数无效");
    }
    return await withTenantTransaction(
      this.pool,
      input.scope,
      async (client) => {
        const authorized = await client.query<{ readonly has_client_tool_history: boolean }>(
          `SELECT thread.has_client_tool_history FROM threads thread JOIN memberships membership
             ON membership.tenant_id=thread.tenant_id AND membership.user_id=$2
            AND membership.status='active'
            WHERE thread.tenant_id=$1 AND thread.id=$3`,
          [input.scope.tenantId, input.scope.userId, input.threadId],
        );
        if (authorized.rowCount !== 1) return { outcome: "not_found" } as const;
        const result = await client.query<ContextRow & { run_id: string | null }>(
          `SELECT sequence::text,run_id,kind,tool_call_id,tool_name,body_inline,body_reference_id,
                  body_sha256,body_size::text,body_incarnation_id::text,
                  body_physical_object_key,occurred_at
             FROM thread_context_entries
            WHERE tenant_id=$1 AND thread_id=$2 AND sequence>$3
              AND kind IN (
                'user_message','assistant_message','workspace_unchanged','run_terminal',
                'legacy_history_gap'
              )
            ORDER BY thread_context_entries.sequence LIMIT $4`,
          [input.scope.tenantId, input.threadId, input.after, input.limit + 1],
        );
        const hasMore = result.rows.length > input.limit;
        const items: ThreadContextMessageView[] = [];
        const seenMilestones = new Set<string>();
        for (const row of result.rows.slice(0, input.limit)) {
          const body = await loadBody(input.scope.tenantId, row, this.blobs);
          const sequence = safeSequence(row.sequence);
          const createdAt = new Date(row.occurred_at).toISOString();
          const common = {
            sequence,
            ...(row.run_id === null ? {} : { runId: row.run_id }),
            createdAt,
          };
          if (row.kind === "user_message") {
            const requestTime =
              input.includeRequestTime && body.requestTime !== undefined
                ? assertUserTurnRequestTime(body.requestTime)
                : undefined;
            items.push({
              ...common,
              role: "user",
              text: requiredString(body.text),
              ...(requestTime === undefined ? {} : { requestTime }),
            });
          } else if (row.kind === "assistant_message") {
            const { text, milestones } = assistantProjection(body, row.run_id, seenMilestones);
            const phase = assistantMessagePhase(body.phase);
            if (text.length > 0) {
              items.push({
                ...common,
                role: "assistant",
                text,
                ...(phase === undefined ? {} : { phase }),
                ...(milestones.length === 0 ? {} : { milestones }),
              });
            }
          } else if (row.kind === "workspace_unchanged") {
            items.push({ ...common, role: "runtime", text: "本次运行未产生 Workspace revision。" });
          } else if (row.kind === "legacy_history_gap") {
            items.push({
              ...common,
              role: "runtime",
              text: "旧会话仅恢复了可验证历史；缺失的 Assistant 或工具内容不会被推断或补写。",
            });
          } else {
            const status = requiredString(body.status);
            if (status === "failed" && body.hasFinalReply === true) continue;
            items.push({
              ...common,
              role: "runtime",
              text:
                status === "failed"
                  ? body.userFacingMessage === MODEL_FAILURE_REPLY
                    ? MODEL_FAILURE_REPLY
                    : "运行失败；未提交工作不视为成功。"
                  : status === "cancelled"
                    ? "运行已取消。"
                    : status === "waiting"
                      ? "运行正在等待输入。"
                      : "运行已完成。",
            });
          }
        }
        return {
          outcome: "found",
          items: await withProcessFlag(
            client,
            input.scope.tenantId,
            input.threadId,
            await withMilestoneProcess(client, input.scope.tenantId, items),
          ),
          hasMore,
          hasClientToolHistory: authorized.rows[0]?.has_client_tool_history === true,
        } as const;
      },
      { readOnly: true, isolationLevel: "REPEATABLE READ" },
    );
  }
}

/**
 * 历史正文与在线事件用同一套规则去掉节点标记；回传模型读取的是原始条目，不经过这里。
 * 只有继续调用工具的回复带节点；分支快照沿用复制时保存的节点。
 */
function assistantProjection(
  body: Record<string, unknown>,
  runId: string | null,
  seen: Set<string>,
): { readonly text: string; readonly milestones: readonly ThreadMilestoneView[] } {
  const raw = stringValue(body.text);
  if (body.source === FORK_SNAPSHOT_SOURCE) {
    const copied = Array.isArray(body.milestones) ? (body.milestones as ThreadMilestoneView[]) : [];
    return { text: raw, milestones: copied };
  }
  if (!raw.includes(MILESTONE_MARKER)) return { text: raw, milestones: [] };
  const scan = scanMilestones(raw);
  if (body.stopReason !== "toolUse" || runId === null) return { text: scan.text, milestones: [] };
  const milestones: ThreadMilestoneView[] = [];
  for (const text of scan.milestones) {
    const id = milestoneId(runId, text);
    if (seen.has(id)) continue;
    seen.add(id);
    milestones.push({ id, text });
  }
  return { text: scan.text, milestones };
}

/** 过程定位取自当前可读的最新 Attempt 事件；找不到时只保留节点文字。 */
async function withMilestoneProcess(
  client: PoolClient,
  tenantId: string,
  items: readonly ThreadContextMessageView[],
): Promise<readonly ThreadContextMessageView[]> {
  const runIds = [
    ...new Set(items.flatMap((item) => (item.milestones && item.runId ? [item.runId] : []))),
  ];
  if (runIds.length === 0) return items;
  const events = await client.query<{ payload: ThreadMilestoneView }>(
    `SELECT event.payload
       FROM (
         SELECT DISTINCT ON (run_id) attempt_id FROM execution_attempts
          WHERE tenant_id=$1 AND run_id=ANY($2::text[])
          ORDER BY run_id, updated_at DESC, created_at DESC, attempt_id DESC
       ) latest
       JOIN run_events event ON event.tenant_id=$1 AND event.attempt_id=latest.attempt_id
      WHERE event.kind='agent_event' AND event.payload->>'type'='milestone.recorded'`,
    [tenantId, runIds],
  );
  const ranges = new Map(events.rows.map(({ payload }) => [payload.id, payload.process]));
  return items.map((item) =>
    item.milestones === undefined
      ? item
      : {
          ...item,
          milestones: item.milestones.map((milestone) => {
            const process = ranges.get(milestone.id);
            return process === undefined ? milestone : { ...milestone, process };
          }),
        },
  );
}

/** 收起过程的标志调用不算过程。 */
const PROCESS_MARKER_TOOLS = ["collapse_process_for_final_answer", "begin_final_answer"];

/**
 * 追加输入把一次运行切成几段，每段只看自己的工具调用；一段只有正文时没有过程。
 * 模型不一定调用收起标志，所以还按调用顺序推断最终回复，只认运行的最后一段（被追加输入切开的
 * 前半段不是完整回复）：最后一次工具调用之后的正文；运行成功时再加本段最后一段正文（它后面可能
 * 只剩交付一类调用）。停止、失败或等待中的运行没有前者时不推断，界面照常显示全部正文。
 * 查询覆盖整段条目，结果与分页无关。
 */
async function withProcessFlag(
  client: PoolClient,
  tenantId: string,
  threadId: string,
  items: readonly ThreadContextMessageView[],
): Promise<readonly ThreadContextMessageView[]> {
  const replies = items.filter((item) => item.role === "assistant" && item.runId !== undefined);
  if (replies.length === 0) return items;
  const worked = await client.query<{ sequence: string; final_reply: boolean }>(
    `WITH segment AS (
       SELECT reply.run_id, reply.sequence,
              coalesce((SELECT max(input.sequence) FROM thread_context_entries input
                 WHERE input.tenant_id=$1 AND input.thread_id=$2 AND input.run_id=reply.run_id
                   AND input.kind='user_message' AND input.sequence < reply.sequence), 0) AS lower,
              coalesce((SELECT min(input.sequence) FROM thread_context_entries input
                 WHERE input.tenant_id=$1 AND input.thread_id=$2 AND input.run_id=reply.run_id
                   AND input.kind='user_message' AND input.sequence > reply.sequence),
                9223372036854775807) AS upper
         FROM unnest($3::text[], $4::bigint[]) AS reply(run_id, sequence)
     )
     SELECT segment.sequence::text,
            segment.upper = 9223372036854775807 AND (
              NOT EXISTS (
                SELECT 1 FROM thread_context_entries later
                 WHERE later.tenant_id=$1 AND later.thread_id=$2 AND later.run_id=segment.run_id
                   AND later.sequence > segment.sequence
                   AND later.kind IN ('tool_call','tool_result')
                   AND later.tool_name <> ALL($5::text[])
              ) OR (
                EXISTS (SELECT 1 FROM runs
                         WHERE runs.tenant_id=$1 AND runs.id=segment.run_id
                           AND runs.status='succeeded')
                AND NOT EXISTS (
                  SELECT 1 FROM thread_context_entries later
                   WHERE later.tenant_id=$1 AND later.thread_id=$2 AND later.run_id=segment.run_id
                     AND later.sequence > segment.sequence AND later.kind='assistant_message'
                     AND coalesce(later.body_inline->>'text', '-') <> ''
                )
              )
            ) AS final_reply
       FROM segment
      WHERE EXISTS (
        SELECT 1 FROM thread_context_entries result
         WHERE result.tenant_id=$1 AND result.thread_id=$2 AND result.run_id=segment.run_id
           AND result.sequence > segment.lower AND result.sequence < segment.upper
           AND result.kind='tool_result' AND result.tool_name <> ALL($5::text[])
      )`,
    [
      tenantId,
      threadId,
      replies.map((item) => item.runId),
      replies.map((item) => item.sequence),
      PROCESS_MARKER_TOOLS,
    ],
  );
  const sequences = new Map(
    worked.rows.map((row) => [safeSequence(row.sequence), row.final_reply] as const),
  );
  return items.map((item) => {
    const final = sequences.get(item.sequence);
    if (final === undefined) return item;
    return {
      ...item,
      hasProcess: true,
      ...(final && item.phase === undefined ? { finalReply: true } : {}),
    };
  });
}

interface ContextRow {
  readonly sequence: string;
  readonly kind: string;
  readonly tool_call_id: string | null;
  readonly tool_name: string | null;
  readonly body_inline: Record<string, unknown> | string | null;
  readonly body_reference_id: string | null;
  readonly body_sha256: string;
  readonly body_size: string;
  readonly body_incarnation_id: string | null;
  readonly body_physical_object_key: string | null;
  readonly occurred_at: Date | string;
  readonly derived_input?: {
    memoryPrefix: string;
    explicitSkillText?: string;
    preferenceCleared?: true;
    personalization?: RunPersonalizationSnapshot;
  } | null;
}

interface CompactionCheckpointRow {
  readonly checkpoint_id: string;
  readonly window_number: string;
  readonly previous_checkpoint_id: string | null;
  readonly through_sequence: string;
  readonly replacement_history_digest: string;
}

async function readCheckpointAwareHistory(
  client: PoolClient,
  blobs: BlobStore,
  tenantId: string,
  threadId: string,
  runId: string,
  throughSequence: number,
  compatibilityDigest: string,
): Promise<ThreadActiveHistoryV1> {
  if (!Number.isSafeInteger(throughSequence) || throughSequence < 0) {
    throw new TypeError("Thread Context cursor 无效");
  }
  const selected = await client.query<CompactionCheckpointRow>(
    `SELECT checkpoint_id,window_number::text,previous_checkpoint_id,through_sequence::text,
            replacement_history_digest
       FROM thread_context_compaction_checkpoints cp
      WHERE tenant_id=$1 AND thread_id=$2 AND compatibility_digest=$3
        AND through_sequence <= $4
      AND (NOT EXISTS (SELECT 1 FROM thread_context_entries snap
          WHERE snap.tenant_id=cp.tenant_id AND snap.thread_id=cp.thread_id AND snap.sequence<=cp.through_sequence
            AND snap.kind='run_started' AND snap.body_inline ? 'memoryPrefix')
          OR EXISTS (SELECT 1 FROM thread_context_entries fact
            JOIN run_skill_snapshots author ON author.tenant_id=fact.tenant_id AND author.run_id=fact.run_id
            JOIN run_skill_snapshots reader ON reader.tenant_id=author.tenant_id AND reader.run_id=$5 AND author.user_id=reader.user_id
            JOIN memberships m ON m.tenant_id=reader.tenant_id AND m.user_id=reader.user_id AND m.status='active'
            JOIN execution_attempts writer ON writer.tenant_id=fact.tenant_id AND writer.attempt_id=fact.attempt_id
            CROSS JOIN public_user_app_features features
            WHERE fact.tenant_id=cp.tenant_id AND fact.thread_id=cp.thread_id AND fact.sequence=cp.checkpoint_fact_sequence
              AND coalesce(writer.feature_personalization,true)=features.personalization
              AND (features.skill_center OR NOT EXISTS (SELECT 1 FROM thread_context_entries prior WHERE prior.tenant_id=cp.tenant_id AND prior.thread_id=cp.thread_id AND prior.sequence<=cp.through_sequence AND prior.body_inline->>'tenantSkill'='true'))))
      ORDER BY cp.window_number DESC LIMIT 1`,
    [tenantId, threadId, compatibilityDigest, throughSequence, runId],
  );
  let baseThrough = 0;
  let baseMessages: readonly ThreadHistoryMessageV1[] = [];
  const checkpoint = selected.rows[0];
  if (checkpoint !== undefined) {
    const windowNumber = safeSequence(checkpoint.window_number);
    const chain = await client.query<CompactionCheckpointRow>(
      `SELECT checkpoint_id,window_number::text,previous_checkpoint_id,through_sequence::text,
              replacement_history_digest
         FROM thread_context_compaction_checkpoints
        WHERE tenant_id=$1 AND thread_id=$2 AND window_number <= $3
        ORDER BY thread_context_compaction_checkpoints.window_number`,
      [tenantId, threadId, windowNumber],
    );
    if (chain.rows.length !== windowNumber) throw new TypeError("Context checkpoint 链不完整");
    for (let index = 0; index < chain.rows.length; index += 1) {
      const item = chain.rows[index];
      if (
        item === undefined ||
        Number(item.window_number) !== index + 1 ||
        item.previous_checkpoint_id !== (index === 0 ? null : chain.rows[index - 1]?.checkpoint_id)
      ) {
        throw new TypeError("Context checkpoint 前驱不匹配");
      }
    }
    const items = await client.query<{
      item_ordinal: number;
      history_sequence: string;
      item_kind: string;
      message: unknown;
      message_digest: string;
      tool_call_ids: string[];
      tool_call_id: string | null;
      tool_name: string | null;
      predecessor_ordinal: number | null;
    }>(
      `SELECT item_ordinal,history_sequence::text,item_kind,message,message_digest,
              tool_call_ids,tool_call_id,tool_name,predecessor_ordinal
         FROM thread_context_compaction_replacement_items
        WHERE tenant_id=$1 AND thread_id=$2 AND checkpoint_id=$3
        ORDER BY item_ordinal`,
      [tenantId, threadId, checkpoint.checkpoint_id],
    );
    if (items.rows.length < 1 || items.rows.length > 10_000)
      throw new TypeError("Context checkpoint replacement 无效");
    const messages = items.rows.map((item, ordinal) => {
      const message = typeof item.message === "string" ? JSON.parse(item.message) : item.message;
      if (digestCanonical(message) !== item.message_digest)
        throw new TypeError("replacement item digest 不匹配");
      const typed = message as ThreadHistoryMessageV1;
      if (
        item.item_ordinal !== ordinal ||
        safeSequence(item.history_sequence) !== typed.sequence ||
        item.item_kind !== replacementItemKind(typed)
      ) {
        throw new TypeError("replacement normalized identity 不匹配");
      }
      const callIds =
        typed.role === "assistant"
          ? typed.content.filter((part) => part.type === "toolCall").map((part) => part.id)
          : [];
      if (JSON.stringify(callIds) !== JSON.stringify(item.tool_call_ids)) {
        throw new TypeError("replacement tool call provenance 不匹配");
      }
      if (typed.role === "toolResult") {
        const predecessor =
          item.predecessor_ordinal === null ? undefined : items.rows[item.predecessor_ordinal];
        const predecessorMessage =
          predecessor === undefined
            ? undefined
            : typeof predecessor.message === "string"
              ? JSON.parse(predecessor.message)
              : predecessor.message;
        const typedPredecessor = predecessorMessage as ThreadHistoryMessageV1 | undefined;
        const matchingCall =
          typedPredecessor?.role === "assistant"
            ? typedPredecessor.content.find(
                (part) =>
                  part.type === "toolCall" &&
                  part.id === typed.toolCallId &&
                  part.name === typed.toolName,
              )
            : undefined;
        if (
          item.tool_call_id !== typed.toolCallId ||
          item.tool_name !== typed.toolName ||
          matchingCall === undefined
        ) {
          throw new TypeError("replacement tool result provenance 不匹配");
        }
      } else if (
        item.tool_call_id !== null ||
        item.tool_name !== null ||
        item.predecessor_ordinal !== null
      ) {
        throw new TypeError("replacement 非工具 item 携带 provenance");
      }
      return typed;
    });
    baseThrough = safeSequence(checkpoint.through_sequence);
    const unsigned = {
      schemaVersion: 1 as const,
      projectionSchemaVersion: 1 as const,
      throughSequence: baseThrough,
      messages,
    };
    const base: ThreadActiveHistoryV1 = {
      ...unsigned,
      digest: threadActiveHistoryDigest(unsigned),
    };
    assertThreadActiveHistory(base);
    if (base.digest !== checkpoint.replacement_history_digest)
      throw new TypeError("Context checkpoint digest 不匹配");
    baseMessages = base.messages;
  }
  // 边界取原始历史，而不是 checkpoint 保留的尾部；切回同一 Agent 也不能恢复边界前的协议。
  const rows = await client.query<ContextRow & { handoff: boolean }>(
    `WITH current_agent AS MATERIALIZED (
       SELECT definition_id FROM run_agent_snapshots
        WHERE tenant_id=$1 AND thread_id=$2 AND run_id=$5
     ), last_foreign AS MATERIALIZED (
       SELECT (
         SELECT prior.sequence
           FROM thread_context_entries prior CROSS JOIN current_agent
           LEFT JOIN run_agent_snapshots source_agent ON source_agent.tenant_id=prior.tenant_id
             AND source_agent.thread_id=prior.thread_id AND source_agent.run_id=prior.run_id
          WHERE prior.tenant_id=$1 AND prior.thread_id=$2 AND prior.sequence<=$4
            AND prior.run_id IS NOT NULL
            AND source_agent.definition_id IS DISTINCT FROM current_agent.definition_id
          ORDER BY prior.sequence DESC LIMIT 1
       ) AS sequence
     ), visibility AS MATERIALIZED (
       SELECT CASE WHEN m.status='active' THEN reader.user_id END AS user_id,
              features.personalization, features.skill_center
         FROM public_user_app_features features
         LEFT JOIN run_skill_snapshots reader ON reader.tenant_id=$1 AND reader.run_id=$5
         LEFT JOIN memberships m ON m.tenant_id=reader.tenant_id AND m.user_id=reader.user_id
     )
     SELECT entry.sequence::text,entry.kind,entry.tool_call_id,entry.tool_name,
            entry.body_inline,entry.body_reference_id,entry.body_sha256,entry.body_size::text,
            entry.body_incarnation_id,entry.body_physical_object_key,entry.occurred_at,
            derived.payload AS derived_input,
            COALESCE(entry.sequence<=last_foreign.sequence OR source_run.status='cancelled',false) AS handoff
       FROM thread_context_entries entry CROSS JOIN last_foreign CROSS JOIN visibility
       LEFT JOIN LATERAL (
         SELECT snapshot.body_inline
                  - (CASE WHEN visibility.personalization THEN ARRAY[]::text[] ELSE ARRAY['personalization','preferenceCleared'] END)
                  - (CASE WHEN visibility.skill_center OR snapshot.body_inline->>'tenantSkill' IS DISTINCT FROM 'true' THEN ARRAY[]::text[] ELSE ARRAY['explicitSkillText'] END) AS payload
           FROM thread_context_entries snapshot
           JOIN run_skill_snapshots author ON author.tenant_id=snapshot.tenant_id AND author.run_id=snapshot.run_id
          WHERE visibility.user_id=author.user_id AND entry.kind='user_message' AND entry.entry_id=entry.attempt_id||'/user-message'
            AND (last_foreign.sequence IS NULL OR entry.sequence>last_foreign.sequence)
            AND snapshot.tenant_id=entry.tenant_id AND snapshot.thread_id=entry.thread_id
            AND snapshot.run_id=entry.run_id AND snapshot.sequence<=$4
            AND snapshot.entry_id=entry.attempt_id||'/input-snapshot'
          LIMIT 1
       ) derived ON true
       LEFT JOIN runs source_run ON source_run.tenant_id=entry.tenant_id
         AND source_run.thread_id=entry.thread_id AND source_run.id=entry.run_id
      WHERE entry.tenant_id=$1 AND entry.thread_id=$2 AND entry.sequence<=$4
        AND (entry.sequence>$3 OR entry.sequence=ANY($6::bigint[]))
      ORDER BY entry.sequence`,
    [
      tenantId,
      threadId,
      baseThrough,
      throughSequence,
      runId,
      baseMessages
        .filter((message) => message.role !== "compactionHandoff")
        .map((message) => message.sequence),
    ],
  );
  const tail = rows.rows.filter((row) => Number(row.sequence) > baseThrough);
  let previous = baseThrough;
  let missingThrough = 0;
  let verifiedStart = 0;
  for (const [index, row] of tail.entries()) {
    const sequence = safeSequence(row.sequence);
    if (sequence !== previous + 1) {
      missingThrough = sequence - 1;
      verifiedStart = index;
    }
    previous = sequence;
  }
  if (previous < throughSequence) {
    missingThrough = throughSequence;
    verifiedStart = tail.length;
  }
  // 尾段从完整的 user 边界恢复，避免把缺少前驱的 assistant/tool 协议交给模型。
  if (missingThrough > 0) {
    while (verifiedStart < tail.length && tail[verifiedStart]?.kind !== "user_message") {
      verifiedStart += 1;
    }
    // 缺失序号允许降为提示；已经存在的正文损坏仍是读取故障。
    for (const row of tail.slice(0, verifiedStart)) await loadBody(tenantId, row, blobs);
  }
  const handoffSequences = new Set(
    rows.rows.filter((row) => row.handoff).map((row) => safeSequence(row.sequence)),
  );
  const verifiedTail = tail.slice(verifiedStart);
  const messages: ThreadHistoryMessageV1[] = [...baseMessages];
  if (missingThrough > 0) {
    messages.push({
      sequence: missingThrough,
      role: "runtimeNotice",
      code: "legacy_history_gap",
      text: legacyHistoryGapText,
      timestamp:
        verifiedTail[0] === undefined ? 0 : new Date(verifiedTail[0].occurred_at).getTime(),
    });
  }
  messages.push(...(await projectRows(tenantId, verifiedTail, blobs)));
  const unsigned = {
    schemaVersion: 1 as const,
    projectionSchemaVersion: 1 as const,
    throughSequence,
    messages:
      handoffSequences.size === 0
        ? messages
        : projectAgentHandoffHistory(messages, handoffSequences),
    ...(handoffSequences.size === 0 ? {} : { agentHandoff: true as const }),
  };
  const history: ThreadActiveHistoryV1 = {
    ...unsigned,
    digest: threadActiveHistoryDigest(unsigned),
  };
  assertThreadActiveHistory(history);
  return history;
}

async function insertReplacementItems(
  client: PoolClient,
  tenantId: string,
  threadId: string,
  checkpointId: string,
  messages: readonly ThreadHistoryMessageV1[],
): Promise<void> {
  const callPredecessors = new Map<string, { readonly ordinal: number; readonly name: string }>();
  for (const [ordinal, message] of messages.entries()) {
    const itemKind =
      message.role === "toolResult"
        ? "tool_result"
        : message.role === "runtimeNotice"
          ? "runtime_notice"
          : message.role === "compactionHandoff"
            ? "compaction_handoff"
            : message.role;
    const toolCallIds =
      message.role === "assistant"
        ? message.content.filter((item) => item.type === "toolCall").map((item) => item.id)
        : [];
    if (message.role === "assistant") {
      for (const item of message.content) {
        if (item.type === "toolCall") callPredecessors.set(item.id, { ordinal, name: item.name });
      }
    }
    const predecessor =
      message.role === "toolResult" ? callPredecessors.get(message.toolCallId) : undefined;
    if (
      message.role === "toolResult" &&
      (predecessor === undefined || predecessor.name !== message.toolName)
    ) {
      throw new TypeError("replacement tool provenance 不完整");
    }
    const inserted = await client.query(
      `INSERT INTO thread_context_compaction_replacement_items(
         tenant_id,thread_id,checkpoint_id,item_ordinal,history_sequence,item_kind,message,
         message_digest,tool_call_ids,tool_call_id,tool_name,predecessor_ordinal
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9::text[],$10,$11,$12)`,
      [
        tenantId,
        threadId,
        checkpointId,
        ordinal,
        message.sequence,
        itemKind,
        JSON.stringify(message),
        digestCanonical(message),
        toolCallIds,
        message.role === "toolResult" ? message.toolCallId : null,
        message.role === "toolResult" ? message.toolName : null,
        predecessor?.ordinal ?? null,
      ],
    );
    if (inserted.rowCount !== 1) throw new TypeError("replacement item 未提交");
  }
}

function positiveSafe(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function replacementItemKind(message: ThreadHistoryMessageV1): string {
  if (message.role === "toolResult") return "tool_result";
  if (message.role === "runtimeNotice") return "runtime_notice";
  if (message.role === "compactionHandoff") return "compaction_handoff";
  return message.role;
}

async function projectRows(
  tenantId: string,
  rows: readonly ContextRow[],
  blobs: BlobStore,
): Promise<readonly ThreadHistoryMessageV1[]> {
  const messages: ThreadHistoryMessageV1[] = [];
  let activeAssistant: Extract<ThreadHistoryMessageV1, { role: "assistant" }> | undefined;
  for (const row of rows) {
    const sequence = safeSequence(row.sequence);
    const body = await loadBody(tenantId, row, blobs);
    const occurred = new Date(row.occurred_at).getTime();
    if (row.kind === "run_started" && typeof body.recoveryNotice === "string") {
      messages.push({
        role: "runtimeNotice",
        sequence,
        timestamp: occurred,
        code: "attempt_interrupted",
        text: body.recoveryNotice,
      });
      activeAssistant = undefined;
    } else if (row.kind === "user_message") {
      const requestTime =
        body.requestTime === undefined ? undefined : assertUserTurnRequestTime(body.requestTime);
      messages.push({
        sequence,
        role: "user",
        text: [
          row.derived_input?.preferenceCleared ? "用户已清除此前的个性化偏好，不再适用" : undefined,
          row.derived_input?.explicitSkillText,
          (row.derived_input?.memoryPrefix ?? "") + requiredString(body.text),
        ]
          .filter((text) => text !== undefined)
          .join("\n"),
        ...(row.derived_input?.preferenceCleared ? { preferenceCleared: true as const } : {}),
        ...(row.derived_input?.personalization
          ? { personalization: assertRunPersonalizationSnapshot(row.derived_input.personalization) }
          : {}),
        ...(requestTime === undefined ? {} : { requestTime }),
        timestamp: occurred,
      });
      activeAssistant = undefined;
    } else if (row.kind === "assistant_message") {
      const message = projectAssistantHistoryMessage(sequence, body, occurred);
      messages.push(message);
      activeAssistant = message;
    } else if (row.kind === "tool_call") {
      if (activeAssistant === undefined) throw new TypeError("tool_call 不紧随 assistant");
      const callId = row.tool_call_id;
      if (callId === null || row.tool_name === null) throw new TypeError("tool call 无效");
      const call = {
        type: "toolCall" as const,
        id: callId,
        name: row.tool_name,
        arguments: recordValue(body.arguments),
        ...(body.thoughtSignature === undefined
          ? {}
          : { thoughtSignature: requiredString(body.thoughtSignature) }),
      };
      const replaced = { ...activeAssistant, content: [...activeAssistant.content, call] };
      messages[messages.length - 1] = replaced;
      activeAssistant = replaced;
    } else if (row.kind === "tool_result") {
      const callId = row.tool_call_id;
      if (callId === null) throw new TypeError("tool result 无 callId");
      messages.push({
        sequence,
        role: "toolResult",
        toolCallId: callId,
        toolName: requiredString(row.tool_name),
        text: stringValue(body.text),
        isError: body.isError === true,
        timestamp: numberValue(body.timestamp, occurred),
      });
    } else if (row.kind === "run_terminal") {
      if (body.status === "failed" || body.status === "cancelled") {
        messages.push({
          sequence,
          role: "runtimeNotice",
          code: body.status === "failed" ? "run_failed" : "run_cancelled",
          text:
            body.status === "failed"
              ? "上一运行失败；不得推断其未提交工作已成功。"
              : "上一运行已取消。",
          timestamp: occurred,
        });
      }
      activeAssistant = undefined;
    } else if (row.kind === "workspace_unchanged") {
      messages.push({
        sequence,
        role: "runtimeNotice",
        code: "workspace_unchanged",
        text: "上一运行未产生 Workspace revision。",
        timestamp: occurred,
      });
    } else if (row.kind === "legacy_history_gap") {
      messages.push({
        sequence,
        role: "runtimeNotice",
        code: "legacy_history_gap",
        text: legacyHistoryGapText,
        timestamp: occurred,
      });
    }
  }
  return messages;
}

function assistantMessagePhase(value: unknown): "commentary" | "final_answer" | undefined {
  if (value === undefined) return undefined;
  if (value === "commentary" || value === "final_answer") return value;
  throw new TypeError("assistant message phase 无效");
}

/** 展示 phase 不属于 Provider 历史协议，任何时候都不得进入 Active History。 */
export function projectAssistantHistoryMessage(
  sequence: number,
  body: Readonly<Record<string, unknown>>,
  occurredAt: number,
): Extract<ThreadHistoryMessageV1, { role: "assistant" }> {
  const assistantText = stringValue(body.text);
  // 任务分支与发布到团队只复制可见正文，没有来源模型身份与停止原因；读取时补固定值，
  // 不改写已持久化事实。固定值同时保证历史 digest 与模型前缀可复现。
  if (body.source === FORK_SNAPSHOT_SOURCE) {
    return {
      sequence,
      role: "assistant",
      content: assistantHistoryContent(undefined, assistantText),
      api: FORK_SNAPSHOT_SOURCE,
      provider: FORK_SNAPSHOT_SOURCE,
      model: FORK_SNAPSHOT_SOURCE,
      stopReason: "stop",
      timestamp: occurredAt,
    };
  }
  return {
    sequence,
    role: "assistant",
    content: assistantHistoryContent(body.content, assistantText),
    api: requiredString(body.api),
    provider: requiredString(body.provider),
    model: requiredString(body.model),
    stopReason: stopReason(body.stopReason),
    timestamp: numberValue(body.timestamp, occurredAt),
  };
}

async function loadBody(
  tenantId: string,
  row: ContextRow,
  blobs: BlobStore,
): Promise<Record<string, unknown>> {
  if (row.body_inline !== null) {
    const value =
      typeof row.body_inline === "string" ? JSON.parse(row.body_inline) : row.body_inline;
    return readThreadContextBody(
      tenantId,
      {
        storage: "inline",
        value: recordValue(value),
        sha256: sha256Digest(row.body_sha256),
        size: safeNonnegative(row.body_size),
      },
      blobs,
    );
  }
  if (
    row.body_reference_id === null ||
    row.body_incarnation_id === null ||
    row.body_physical_object_key === null
  ) {
    throw new TypeError("Blob body identity 不完整");
  }
  return readThreadContextBody(
    tenantId,
    {
      storage: "blob",
      referenceId: row.body_reference_id,
      sha256: sha256Digest(row.body_sha256),
      size: safeNonnegative(row.body_size),
      incarnationId: row.body_incarnation_id,
      physicalObjectKey: row.body_physical_object_key,
    },
    blobs,
  );
}

/** 按持久化的 exact Stable Blob identity 恢复正文，并在解析前校验字节级完整性。 */
export async function readThreadContextBody(
  tenantId: string,
  body: ThreadContextBodyV1,
  blobs: BlobStore,
): Promise<Record<string, unknown>> {
  validateBody(body);
  if (body.storage === "inline") return recordValue(body.value);
  const blob: StableBlobRef = {
    kind: "stable",
    tenantId,
    purpose: "trace",
    sha256: body.sha256,
    size: body.size,
    mediaType: "application/json; charset=utf-8",
    incarnationId: body.incarnationId,
    physicalObjectKey: body.physicalObjectKey,
  };
  const bytes = await blobs.getBytes({ tenantId }, blob);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== body.sha256 || bytes.byteLength !== blob.size) {
    throw new TypeError("Blob body 完整性校验失败");
  }
  const value = JSON.parse(Buffer.from(bytes).toString("utf8"));
  return recordValue(value);
}

function validateBody(body: ThreadContextBodyV1): void {
  if (!/^[0-9a-f]{64}$/u.test(body.sha256) || !Number.isSafeInteger(body.size) || body.size < 0) {
    throw new TypeError("Thread Context body identity 无效");
  }
  if (body.storage === "inline") {
    if (digestCanonical(body.value) !== body.sha256 || body.size > 2 * 1_048_576) {
      throw new TypeError("Thread Context inline body 无效");
    }
  } else if (
    !bounded(body.referenceId, 512) ||
    !bounded(body.incarnationId, 200) ||
    !bounded(body.physicalObjectKey, 2_048)
  ) {
    throw new TypeError("Thread Context Blob identity 无效");
  }
}

function bounded(value: string, max: number): boolean {
  return value.trim().length > 0 && Buffer.byteLength(value, "utf8") <= max;
}

function safeSequence(value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new TypeError("Thread sequence 无效");
  return parsed;
}

function safeNonnegative(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new TypeError("Thread body size 无效");
  return parsed;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Thread body 文本无效");
  return value;
}

function stringValue(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("Thread body 文本无效");
  return value;
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Thread body 对象无效");
  }
  return value as Readonly<Record<string, unknown>>;
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function assistantHistoryContent(
  value: unknown,
  fallbackText: string,
): Extract<ThreadHistoryMessageV1, { role: "assistant" }>["content"] {
  if (value === undefined)
    return fallbackText.length === 0 ? [] : [{ type: "text", text: fallbackText }];
  if (!Array.isArray(value)) throw new TypeError("Thread assistant content 无效");
  return value.map((raw) => {
    const item = recordValue(raw);
    if (item.type === "text") return { type: "text" as const, text: requiredString(item.text) };
    if (item.type !== "thinking") throw new TypeError("Thread assistant content 类型无效");
    const thinking = typeof item.thinking === "string" ? item.thinking : undefined;
    if (thinking === undefined) throw new TypeError("Thread thinking 正文无效");
    const redacted = item.redacted === true;
    const signature =
      item.thinkingSignature === undefined ? undefined : requiredString(item.thinkingSignature);
    if (!thinking.trim() && (!redacted || signature === undefined)) {
      throw new TypeError("Thread thinking 正文无效");
    }
    return {
      type: "thinking" as const,
      thinking,
      ...(signature === undefined ? {} : { thinkingSignature: signature }),
      ...(item.redacted === undefined ? {} : { redacted }),
    };
  });
}

function stopReason(value: unknown): "stop" | "length" | "toolUse" {
  if (value !== "stop" && value !== "length" && value !== "toolUse") {
    throw new TypeError("Thread assistant stopReason 无效");
  }
  return value;
}
