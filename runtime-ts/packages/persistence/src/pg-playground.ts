import { createHash, randomUUID } from "node:crypto";
import { digestCanonical } from "@hoox/domain";

import { PersistenceError } from "./errors.js";
import {
  createEvaluationConfigurationSnapshots,
  createPlaygroundConfigurationSnapshots,
  RunAgentUnavailableError,
} from "./pg-run-agent-snapshot.js";
import { inputDigest } from "./pg-run-dispatch.js";
import { enqueueThreadFollowUp, lockThreadExecutionHead } from "./pg-thread-run-queue.js";
import { type Pool, type PoolClient, withTenantTransaction, withTransaction } from "./postgres.js";

interface PlaygroundRequest {
  readonly scope: { readonly tenantId: string; readonly userId: string };
  readonly definitionId: string;
  readonly revisionId: string;
  readonly threadId?: string;
  readonly message: string;
  readonly mocks: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
}

class PlaygroundCliCredentialExpired extends Error {}

export class PgPlaygroundRepository {
  constructor(private readonly pool: Pool) {}

  async accept(input: PlaygroundRequest) {
    return withTenantTransaction(this.pool, input.scope, (client) =>
      this.acceptInTransaction(client, input),
    );
  }

  async acceptCli(token: string, input: Omit<PlaygroundRequest, "scope">) {
    if (!/^hoox_at_[A-Za-z0-9_-]{43}$/u.test(token)) return undefined;
    return withTransaction(this.pool, async (client) => {
      const proof = createHash("sha256").update(token, "utf8").digest("hex");
      await client.query("SELECT set_config('app.cli_playground_proof',$1,true)", [proof]);
      const {
        rows: [principal],
      } = await client.query<{ token_id: string; user_id: string; tenant_id: string }>(
        "SELECT token_id,user_id,tenant_id FROM admin_cli_playground_principal",
      );
      if (!principal) return undefined;
      await client.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.tenant_id',$2,true),set_config('app.playground_acceptance','true',true)",
        [principal.user_id, principal.tenant_id],
      );
      const target = await client.query(
        "SELECT 1 FROM agent_definitions WHERE id=$1 AND cli_workspace_id=$2",
        [input.definitionId, principal.tenant_id],
      );
      if (target.rowCount !== 1) return input.threadId === undefined ? undefined : null;
      const accepted = await this.acceptInTransaction(client, {
        ...input,
        scope: { tenantId: principal.tenant_id, userId: principal.user_id },
      });
      const audited = await client.query(
        `INSERT INTO admin_cli_playground_audit(audit_id,token_id,creator_user_id,route,result,used_at)
         SELECT $1,token_id,user_id,'POST /v1/playground/runs','scope_allowed',
                CASE WHEN $2::boolean THEN statement_timestamp() END
         FROM admin_cli_playground_principal WHERE token_id=$3`,
        [randomUUID(), accepted != null, principal.token_id],
      );
      if (audited.rowCount !== 1) throw new PlaygroundCliCredentialExpired();
      return accepted;
    }).catch((error: unknown) => {
      if (error instanceof PlaygroundCliCredentialExpired) return undefined;
      throw error;
    });
  }

  private async acceptInTransaction(
    client: PoolClient,
    {
      scope,
      definitionId,
      revisionId,
      threadId: existingThreadId,
      message,
      mocks,
      idempotencyKey,
    }: PlaygroundRequest,
  ) {
    const { tenantId, userId } = scope;
    const bodyDigest = inputDigest(message);
    const requestDigest = digestCanonical(
      existingThreadId === undefined
        ? [definitionId, revisionId, message, mocks]
        : [definitionId, revisionId, message, mocks, existingThreadId],
    );
    await client.query("SELECT set_config('app.playground_acceptance','true',true)");
    // 鉴权先于幂等读取，撤销资格后不能用旧键取回 Run。
    const allowed = await client.query("SELECT tenant_id FROM playground_acceptance_scope");
    if (!allowed.rowCount) return undefined;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      JSON.stringify(["playground", tenantId, idempotencyKey]),
    ]);
    if (existingThreadId !== undefined) {
      const target = await client.query(
        `SELECT 1 FROM threads t
          JOIN agent_revisions r ON r.definition_id=t.agent_definition_id AND r.id=$5
          WHERE t.tenant_id=$1 AND t.id=$2 AND t.created_by_user_id=$3
            AND t.agent_definition_id=$4 AND t.is_playground AND t.status='active'
          FOR NO KEY UPDATE OF t`,
        [tenantId, existingThreadId, userId, definitionId, revisionId],
      );
      if (!target.rowCount) return null;
    }
    const prior = await client.query<{
      thread_id: string;
      run_id: string;
      request_digest: string;
    }>(
      `SELECT r.thread_id,m.run_id,m.request_digest FROM run_playground_mocks m
           JOIN runs r ON r.tenant_id=m.tenant_id AND r.id=m.run_id
          WHERE m.tenant_id=$1 AND m.idempotency_key=$2`,
      [tenantId, idempotencyKey],
    );
    const receipt = prior.rows[0];
    if (receipt) {
      if (receipt.request_digest !== requestDigest)
        throw new PersistenceError("CONFLICT", "同一 Playground 幂等键已用于不同请求");
      return { tenantId, threadId: receipt.thread_id, runId: receipt.run_id };
    }
    if (existingThreadId !== undefined) {
      // 取得 Thread 锁后用新快照读队首。上一轮活跃时不等待 Worker 持有的队首锁。
      const active = await client.query(
        `SELECT 1 FROM thread_execution_heads
           WHERE tenant_id=$1 AND thread_id=$2 AND active_run_id IS NOT NULL`,
        [tenantId, existingThreadId],
      );
      if (
        active.rowCount ||
        (await lockThreadExecutionHead(client, tenantId, existingThreadId))?.active_run_id != null
      ) {
        throw new PersistenceError("CONFLICT", "上一轮 Playground 试跑尚未结束");
      }
    }
    const threadId = existingThreadId ?? randomUUID();
    const runId = randomUUID();
    const run = { tenantId, userId, threadId, runId, revisionId, origin: "playground" as const };
    const snapshot =
      existingThreadId === undefined
        ? await createRevisionRun(client, { ...run, definitionId })
        : await createRevisionFollowUp(client, run);
    const allowedMockKeys = new Set(
      snapshot.content.tools.mode === "configured"
        ? [
            ...snapshot.content.tools.externalTools.map((tool) => tool.versionId),
            ...snapshot.content.tools.clientTools.map((tool) => tool.name),
          ]
        : [],
    );
    if (Object.keys(mocks).some((key) => !allowedMockKeys.has(key))) {
      throw new RunAgentUnavailableError();
    }
    await client.query(
      `INSERT INTO run_playground_mocks(tenant_id,run_id,mock_results,idempotency_key,request_digest) VALUES($1,$2,$3::jsonb,$4,$5)`,
      [tenantId, runId, JSON.stringify(mocks), idempotencyKey, requestDigest],
    );
    await enqueueThreadFollowUp(client, {
      tenantId,
      threadId,
      runId,
      clientRequestId: runId,
      requestDigest,
      inputText: message,
      inputDigest: bodyDigest,
    });
    return { tenantId, threadId, runId };
  }
}

export async function createRevisionRun(
  client: PoolClient,
  {
    tenantId,
    userId,
    threadId,
    runId,
    definitionId,
    revisionId,
    origin,
  }: {
    tenantId: string;
    userId: string;
    threadId: string;
    runId: string;
    definitionId: string;
    revisionId: string;
    origin: "playground" | "evaluation";
  },
) {
  const thread = await client.query(
    `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id,is_playground,is_evaluation)
        SELECT $1,$2,$3,$5,'active',now(),now(),d.id,$6,$7 FROM agent_definitions d WHERE d.id=$4`,
    [
      tenantId,
      threadId,
      userId,
      definitionId,
      origin === "evaluation" ? "评测" : "Playground",
      origin === "playground",
      origin === "evaluation",
    ],
  );
  if (!thread.rowCount) throw new RunAgentUnavailableError();
  await client.query(
    `INSERT INTO workspaces(tenant_id,id,thread_id,created_at,updated_at) VALUES($1,$2,$3,now(),now())`,
    [tenantId, randomUUID(), threadId],
  );
  return createRevisionFollowUp(client, { tenantId, userId, threadId, runId, revisionId, origin });
}

export async function createRevisionFollowUp(
  client: PoolClient,
  {
    tenantId,
    userId,
    threadId,
    runId,
    revisionId,
    origin,
  }: Omit<Parameters<typeof createRevisionRun>[1], "definitionId">,
) {
  await client.query(
    `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at,origin) VALUES($1,$2,$3,'queued',now(),now(),$4)`,
    [tenantId, runId, threadId, origin],
  );
  const snapshot = await (origin === "playground"
    ? createPlaygroundConfigurationSnapshots
    : createEvaluationConfigurationSnapshots)(client, {
    tenantId,
    userId,
    threadId,
    runId,
    revisionId,
  });
  return snapshot;
}
