import type {
  AdminUserApp,
  AvailableAgentDto,
  PublicUserApp,
  SaveUserAppRequest,
} from "@hoox/protocol";
import type { Pool, PoolClient } from "pg";
import { GenerationConflictError, mapPersistenceError, PersistenceError } from "./errors.js";
import { withTransaction } from "./postgres.js";

export class UserAppSettingsError extends Error {
  constructor(readonly kind: "forbidden" | "bound" | "invalid_agent" | "disabled") {
    super(kind);
  }
}

export class PgPublicUserAppRepository {
  constructor(private readonly pool: Pool) {}
  async read(): Promise<PublicUserApp | undefined> {
    try {
      const {
        rows: [settings],
      } = await this.pool.query<{ enabled: boolean; agent: AvailableAgentDto | null }>(
        "SELECT enabled,agent FROM public_user_app_settings",
      );
      if (!settings) throw new PersistenceError("UNAVAILABLE", "用户端配置缺失");
      if (!settings.enabled) return undefined;
      if (!settings.agent) throw new PersistenceError("UNAVAILABLE", "用户端绑定 Agent 不可用");
      return { enabled: true, agent: settings.agent };
    } catch (error) {
      throw mapPersistenceError(error, "读取用户端配置");
    }
  }

  /** 绑定 Agent 的当前版本是否并入空间已安装的 Skill；未启用或不可读时为 undefined。 */
  async usesTenantSkills(): Promise<boolean | undefined> {
    try {
      const {
        rows: [row],
      } = await this.pool.query<{ uses: boolean }>(
        `SELECT r.content->'includeTenantSkills' IS DISTINCT FROM 'false'::jsonb AS uses
           FROM public_user_app_settings s
           JOIN agent_definitions d ON d.id=s.agent_definition_id AND d.status='published'
           JOIN agent_revisions r ON r.id=d.current_revision_id AND r.definition_id=d.id
            AND r.status='published'
          WHERE s.enabled`,
      );
      return row?.uses;
    } catch (error) {
      throw mapPersistenceError(error, "读取用户端配置");
    }
  }
}

export class PgUserAppRepository {
  constructor(private readonly pool: Pool) {}
  async read(userId: string): Promise<AdminUserApp> {
    return withTransaction(this.pool, async (client) => {
      await authorize(client, userId);
      return readSettings(client);
    }).catch((error: unknown) => {
      throw mapUserAppError(error, "读取用户端配置");
    });
  }

  async save(userId: string, input: SaveUserAppRequest): Promise<AdminUserApp> {
    return withTransaction(this.pool, async (client) => {
      await authorize(client, userId);
      // 与停用/撤销共用 Agent 行锁；始终先锁 Agent，再锁单例设置。
      const {
        rows: [target],
      } = await client.query<{
        status: string;
        current_revision_id: string | null;
      }>("SELECT status,current_revision_id FROM agent_definitions WHERE id=$1 FOR UPDATE", [
        input.agentDefinitionId,
      ]);
      const previous = await readSettings(client, true);
      const {
        rows: [audit],
      } = await client.query<{
        actor_user_id: string;
        agent_definition_id: string;
        expected_generation: number;
        expected_revision_id: string | null;
        enabled: boolean;
        response: AdminUserApp;
      }>(
        `SELECT actor_user_id,agent_definition_id,expected_generation,enabled,response,
                to_jsonb(audit)->>'expected_revision_id' AS expected_revision_id
            FROM user_app_settings_audits audit WHERE request_id=$1`,
        [input.requestId],
      );
      if (audit) {
        if (
          audit.actor_user_id !== userId ||
          audit.agent_definition_id !== input.agentDefinitionId ||
          audit.expected_generation !== input.expectedGeneration ||
          (audit.expected_revision_id ?? undefined) !== input.expectedRevisionId ||
          audit.enabled !== input.enabled
        )
          throw new PersistenceError("CONFLICT", "请求 ID 已被使用");
        return audit.response;
      }
      if (previous.generation !== input.expectedGeneration)
        throw new GenerationConflictError(previous.generation);
      if (
        input.expectedRevisionId !== undefined &&
        target?.current_revision_id !== input.expectedRevisionId
      )
        throw new PersistenceError("CONFLICT", "目标 Agent 的已发布版本已变化");
      if (input.enabled || previous.agentDefinitionId !== input.agentDefinitionId) {
        if (
          !target ||
          target.status !== "published" ||
          target.current_revision_id === null ||
          !(await readPublishedAgent(client, input.agentDefinitionId))
        )
          throw new UserAppSettingsError("invalid_agent");
      }
      if (input.enabled) {
        await client.query("UPDATE agent_definitions SET runtime_public=true WHERE id=$1", [
          input.agentDefinitionId,
        ]);
      }
      await client.query(
        `UPDATE user_app_settings SET enabled=$1,agent_definition_id=$2,
        generation=generation+1,updated_by=$3,updated_at=clock_timestamp()`,
        [input.enabled, input.agentDefinitionId, userId],
      );
      const result = await readSettings(client);
      const pinned = input.expectedRevisionId !== undefined;
      await client.query(
        `INSERT INTO user_app_settings_audits
        (request_id,actor_user_id,expected_generation,generation,previous_agent_definition_id,
         agent_definition_id,enabled,response${pinned ? ",expected_revision_id" : ""})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8${pinned ? ",$9" : ""})`,
        [
          input.requestId,
          userId,
          input.expectedGeneration,
          result.generation,
          previous.agentDefinitionId,
          input.agentDefinitionId,
          input.enabled,
          result,
          ...(pinned ? [input.expectedRevisionId] : []),
        ],
      );
      return result;
    }).catch((error: unknown) => {
      throw mapUserAppError(error, "保存用户端配置");
    });
  }

  async previewBinding(userId: string, definitionId: string, expectedGeneration: number) {
    return withTransaction(
      this.pool,
      async (client) => {
        await authorize(client, userId);
        const settings = await readSettings(client);
        if (settings.generation !== expectedGeneration)
          throw new GenerationConflictError(settings.generation);
        const {
          rows: [target],
        } = await client.query<{ current_revision_id: string }>(
          "SELECT current_revision_id FROM agent_definitions WHERE id=$1 AND status='published'",
          [definitionId],
        );
        const published = target && (await readPublishedAgent(client, definitionId));
        if (!target?.current_revision_id || !published)
          throw new UserAppSettingsError("invalid_agent");
        return { agent: published.agent, revisionId: target.current_revision_id };
      },
      { readOnly: true, isolationLevel: "REPEATABLE READ" },
    ).catch((error: unknown) => {
      throw mapUserAppError(error, "预览用户端绑定");
    });
  }
}

function mapUserAppError(error: unknown, operation: string): Error {
  if (error instanceof UserAppSettingsError) return error;
  return mapPersistenceError(error, operation);
}

/** 调用方已持有定义行锁，避免与并发启用或改绑交叉。 */
export async function requireAgentNotBoundToUserApp(client: PoolClient, definitionId: string) {
  if ((await readEnabledUserAppGeneration(client, definitionId)) !== undefined)
    throw new UserAppSettingsError("bound");
}

/** 调用方先锁 Agent，再锁用户端设置，防止确认后提交前发生改绑。 */
export async function readEnabledUserAppGeneration(client: PoolClient, definitionId: string) {
  const { rows } = await client.query<{ generation: string }>(
    "SELECT generation::text FROM user_app_settings WHERE enabled AND agent_definition_id=$1 FOR SHARE",
    [definitionId],
  );
  return rows[0]?.generation;
}

async function authorize(client: PoolClient, userId: string) {
  await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
  const result = await client.query(
    `SELECT 1 FROM platform_control_operators WHERE user_id=$1
    AND status='active' AND role IN ('admin','operator')`,
    [userId],
  );
  if (result.rowCount !== 1) throw new UserAppSettingsError("forbidden");
}

async function readSettings(client: PoolClient, lock = false): Promise<AdminUserApp> {
  const {
    rows: [settings],
  } = await client.query<{ enabled: boolean; agent_definition_id: string; generation: number }>(
    `SELECT enabled,agent_definition_id,generation FROM user_app_settings${lock ? " FOR UPDATE" : ""}`,
  );
  if (!settings) throw new PersistenceError("UNAVAILABLE", "用户端配置缺失");
  const published = await readPublishedAgent(client, settings.agent_definition_id);
  return {
    enabled: settings.enabled,
    agentDefinitionId: settings.agent_definition_id,
    generation: settings.generation,
    ...(published
      ? { agent: published.agent, agentUsesTenantSkills: published.usesTenantSkills }
      : {}),
  };
}

async function readPublishedAgent(
  client: PoolClient,
  definitionId: string,
): Promise<{ agent: AvailableAgentDto; usesTenantSkills: boolean } | undefined> {
  const {
    rows: [row],
  } = await client.query<{ agent: AvailableAgentDto; usesTenantSkills: boolean }>(
    `SELECT jsonb_strip_nulls(jsonb_build_object(
      'id',d.id,'displayName',r.content->'displayName','description',r.content->'description',
      'avatarRef',r.content->'avatarRef','welcomeMessage',r.content->'welcomeMessage',
      'suggestedQuestions',r.content->'suggestedQuestions')) AS agent,
      r.content->'includeTenantSkills' IS DISTINCT FROM 'false'::jsonb AS "usesTenantSkills"
    FROM agent_definitions d JOIN agent_revisions r ON r.id=d.current_revision_id AND r.definition_id=d.id
    WHERE d.id=$1 AND d.status='published' AND r.status='published' AND NOT EXISTS
      (SELECT 1 FROM agent_revision_revocations revoked WHERE revoked.revision_id=r.id)`,
    [definitionId],
  );
  return row;
}
