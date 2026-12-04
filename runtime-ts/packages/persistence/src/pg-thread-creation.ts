import { rehydrateThread, type Thread } from "@hoox/domain";
import type { QueryResultRow } from "pg";
import { mapPersistenceError } from "./errors.js";
import { UserAppSettingsError } from "./pg-user-app.js";
import { requireTeamTenantRuntime, UserAppFeatureDisabledError } from "./pg-user-app-features.js";
import type { IdempotentCreateResult, ThreadCreationPort } from "./ports.js";
import {
  type Pool,
  type PoolClient,
  TransactionCommitUnknownError,
  withTenantTransaction,
} from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

function storedTimestamp(value: unknown): string {
  if (value instanceof Date || typeof value === "string") return pgTimestamp(value);
  throw new TypeError("数据库未返回 Thread 时间");
}

/**
 * API 的唯一 Thread 创建能力：Thread、空 Workspace、execution head、幂等记录与成员资格重验共用一个事务。
 * 该实现不复用普通 Repository，避免看似成功但只写入一半父实体。
 */
export interface PgThreadCreationOptions {
  /** 故障测试可模拟 COMMIT 成功但调用方未获得响应；实现必须按幂等键精确读回。 */
  readonly afterCommit?: (operation: "create_thread") => void | Promise<void>;
}

export class PgThreadCreation implements ThreadCreationPort {
  constructor(
    private readonly pool: Pool,
    private readonly options: PgThreadCreationOptions = {},
  ) {}

  async createThread(
    input: Parameters<ThreadCreationPort["createThread"]>[0],
  ): Promise<IdempotentCreateResult<Thread>> {
    if (
      input.scope.tenantId !== input.thread.tenantId ||
      input.scope.userId !== input.thread.createdByUserId ||
      input.workspace.tenantId !== input.scope.tenantId ||
      input.workspace.threadId !== input.thread.id
    ) {
      return { outcome: "not_authorized" };
    }
    let committed = false;
    try {
      const result = await withTenantTransaction(this.pool, input.scope, async (client) => {
        await requireTeamTenantRuntime(client, input.scope.tenantId, false);
        const membership = await client.query<{ readonly status: string }>(
          `SELECT status FROM memberships WHERE tenant_id=$1 AND user_id=$2 FOR SHARE`,
          [input.scope.tenantId, input.scope.userId],
        );
        if (membership.rows[0]?.status !== "active") return { outcome: "not_authorized" } as const;
        const replay = await this.readReplay(client, input);
        if (replay !== undefined) return replay;
        // 幂等表刻意没有 UPDATE 权限；advisory lock 让首个同键请求串行，不扩大最小 ACL。
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `${input.scope.tenantId}\u001f${input.scope.userId}\u001fthread.create\u001f${input.idempotency.key}`,
        ]);
        const afterLockReplay = await this.readReplay(client, input);
        if (afterLockReplay !== undefined) return afterLockReplay;
        const createdThread = await client.query<{ agent_definition_id: string }>(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id)
           ${
             input.userApp
               ? "SELECT $1,$2,$3,$4,$5,$6,$7,agent_definition_id FROM public_user_app_settings WHERE enabled AND agent IS NOT NULL"
               : "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)"
}
           RETURNING agent_definition_id`,
          [
            input.scope.tenantId,
            input.thread.id,
            input.scope.userId,
            input.thread.title,
            input.thread.status,
            input.thread.createdAt,
            input.thread.updatedAt,
            ...(input.userApp ? [] : [input.thread.agentDefinitionId]),
          ],
        );
        const selectedAgent = createdThread.rows[0]?.agent_definition_id;
        if (selectedAgent === undefined) {
          if (input.userApp) throw new UserAppSettingsError("disabled");
          throw new TypeError("创建 Thread 未写入");
        }
        const createdWorkspace = await client.query(
          `INSERT INTO workspaces(
             tenant_id,id,thread_id,current_revision_number,current_revision_id,lease_epoch,created_at,updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            input.scope.tenantId,
            input.workspace.id,
            input.thread.id,
            input.workspace.currentRevisionNumber,
            input.workspace.currentRevisionId ?? null,
            input.workspace.leaseEpoch,
            input.workspace.createdAt,
            input.workspace.updatedAt,
          ],
        );
        if (createdWorkspace.rowCount !== 1) throw new TypeError("创建初始 Workspace 未写入");
        await client.query(
          `INSERT INTO thread_execution_heads(tenant_id,thread_id)
           VALUES ($1,$2)`,
          [input.scope.tenantId, input.thread.id],
        );
        await client.query(
          `INSERT INTO api_thread_idempotency_records(tenant_id,user_id,idempotency_key,request_hash,thread_id)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            input.scope.tenantId,
            input.scope.userId,
            input.idempotency.key,
            input.idempotency.requestHash,
            input.thread.id,
          ],
        );
        return {
          outcome: "created",
          entity:
            selectedAgent === input.thread.agentDefinitionId
              ? input.thread
              : rehydrateThread(
                  { ...input.thread, agentDefinitionId: selectedAgent },
                  input.tenant,
                  input.user,
                  input.membership,
                ),
        } as const;
      });
      committed = true;
      await this.options.afterCommit?.("create_thread");
      return result;
    } catch (error) {
      // COMMIT 响应未知或提交后回调失败时，绝不能尝试再次 INSERT；只按同一 scope+key 精确读回。
      if (error instanceof TransactionCommitUnknownError || committed) {
        try {
          const replay = await this.readReplayAfterCommit(input);
          if (replay !== undefined) return replay;
        } catch (readbackError) {
          // 恢复查询本身也可能断线；仍须收敛为稳定错误，不能泄漏驱动或 SQL 细节。
          throw mapPersistenceError(readbackError, "读取 Thread 创建恢复结果");
        }
      }
      if (error instanceof UserAppSettingsError || error instanceof UserAppFeatureDisabledError)
        throw error;
      throw mapPersistenceError(error, "原子创建 Thread 与 Workspace");
    }
  }

  private async readReplayAfterCommit(
    input: Parameters<ThreadCreationPort["createThread"]>[0],
  ): Promise<IdempotentCreateResult<Thread> | undefined> {
    return withTenantTransaction(this.pool, input.scope, (client) =>
      this.readReplay(client, input),
    );
  }

  private async readReplay(
    client: PoolClient,
    input: Parameters<ThreadCreationPort["createThread"]>[0],
  ): Promise<IdempotentCreateResult<Thread> | undefined> {
    const record = await client.query<{
      readonly request_hash: string;
      readonly thread_id: string;
    }>(
      `SELECT request_hash,thread_id FROM api_thread_idempotency_records
        WHERE tenant_id=$1 AND user_id=$2 AND idempotency_key=$3`,
      [input.scope.tenantId, input.scope.userId, input.idempotency.key],
    );
    const existing = record.rows[0];
    if (existing === undefined) return undefined;
    if (existing.request_hash !== input.idempotency.requestHash) return { outcome: "key_conflict" };
    const thread = await client.query<QueryResultRow>(
      `SELECT id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id
         FROM threads WHERE tenant_id=$1 AND id=$2`,
      [input.scope.tenantId, existing.thread_id],
    );
    const row = thread.rows[0];
    if (row === undefined || row.created_by_user_id !== input.scope.userId) {
      throw new TypeError("Thread 幂等记录缺少实体");
    }
    return {
      outcome: "replayed",
      entity: rehydrateThread(
        {
          id: String(row.id),
          tenantId: input.scope.tenantId,
          createdByUserId: String(row.created_by_user_id),
          agentDefinitionId: String(row.agent_definition_id),
          title: String(row.title),
          status: String(row.status),
          createdAt: storedTimestamp(row.created_at),
          updatedAt: storedTimestamp(row.updated_at),
        },
        input.tenant,
        input.user,
        input.membership,
      ),
    };
  }
}
