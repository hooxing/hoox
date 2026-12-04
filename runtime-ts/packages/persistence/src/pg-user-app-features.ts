import { createHash } from "node:crypto";
import type {
  AdminUserAppFeatureSettings,
  SaveUserAppFeatureSettingsRequest,
  TeamCreatorSearchItem,
  TeamCreatorSearchQuery,
  TeamPolicy,
  UserAppFeature,
  UserAppFeatures,
} from "@hoox/protocol";
import type { Pool, PoolClient } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

type Settings = Omit<AdminUserAppFeatureSettings, "mail">;

export class UserAppFeatureSettingsError extends Error {
  constructor(readonly kind: "forbidden" | "conflict" | "invalid_creator") {
    super(kind);
    this.name = "UserAppFeatureSettingsError";
  }
}

export class UserAppFeatureDisabledError extends Error {
  constructor(readonly feature: UserAppFeature) {
    super(feature);
    this.name = "UserAppFeatureDisabledError";
  }
}

export function mapFeatureGatedPersistenceError(error: unknown, operation: string) {
  return error instanceof UserAppFeatureDisabledError
    ? error
    : mapPersistenceError(error, operation);
}

const orderedFeatures = [
  "teams",
  "personalization",
  "cloudDrive",
  "scheduledTasks",
  "skillCenter",
] as const satisfies readonly UserAppFeature[];
const featureColumns = "teams,personalization,cloud_drive,scheduled_tasks,skill_center";

/** 必须在 READ COMMITTED 事务中排序取锁，再以独立语句读取策略；锁不刷新旧快照。 */
export async function lockUserAppFeatures(
  client: PoolClient,
  features: readonly UserAppFeature[],
  mode: "shared" | "exclusive",
): Promise<void> {
  const lock = mode === "shared" ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock";
  for (const feature of orderedFeatures) {
    if (features.includes(feature)) {
      await client.query(
        `SELECT ${lock}(hashtextextended(current_schema() || ':hoox:user-app-feature:' || $1, 0))`,
        [feature],
      );
    }
  }
}

interface FeatureRow {
  teams: boolean;
  personalization: boolean;
  cloud_drive: boolean;
  scheduled_tasks: boolean;
  skill_center: boolean;
}

function mapFeatures(row: FeatureRow): UserAppFeatures {
  return {
    teams: row.teams,
    personalization: row.personalization,
    cloudDrive: row.cloud_drive,
    scheduledTasks: row.scheduled_tasks,
    skillCenter: row.skill_center,
  };
}

export async function readUserAppFeatures(
  client: Pick<PoolClient, "query">,
): Promise<UserAppFeatures> {
  const {
    rows: [row],
  } = await client.query<FeatureRow>(`SELECT ${featureColumns} FROM public_user_app_features`);
  if (!row) throw new PersistenceError("UNAVAILABLE", "用户端功能策略缺失");
  return mapFeatures(row);
}

export async function readSandboxResourceAccess(client: Pick<PoolClient, "query">): Promise<{
  readonly generation: string;
  readonly cloudDrive: boolean;
  readonly skillCenter: boolean;
}> {
  const {
    rows: [row],
  } = await client.query<{
    generation: string;
    cloud_drive: boolean;
    skill_center: boolean;
  }>(`SELECT generation::text,cloud_drive,skill_center FROM user_app_sandbox_resource_gate`);
  if (!row) throw new PersistenceError("UNAVAILABLE", "Sandbox 文件策略缺失");
  return { generation: row.generation, cloudDrive: row.cloud_drive, skillCenter: row.skill_center };
}

export async function readSkillCenterGate(client: PoolClient, writes: boolean): Promise<boolean> {
  await lockUserAppFeatures(client, ["skillCenter"], "shared");
  const {
    rows: [gate],
  } = await client.query<{ enabled: boolean }>(
    writes
      ? "SELECT enabled FROM user_app_skill_center_write_gate"
      : "SELECT skill_center AS enabled FROM public_user_app_features",
  );
  if (!gate) throw new PersistenceError("UNAVAILABLE", "技能中心功能策略缺失");
  return gate.enabled;
}

export async function teamRuntimeEnabled(client: PoolClient, writes: boolean): Promise<boolean> {
  await lockUserAppFeatures(client, ["teams"], "shared");
  const {
    rows: [gate],
  } = await client.query<{ enabled: boolean }>(
    writes
      ? "SELECT enabled FROM user_app_teams_runtime_gate"
      : "SELECT teams AS enabled FROM public_user_app_features",
  );
  if (!gate) throw new PersistenceError("UNAVAILABLE", "团队功能策略缺失");
  return gate.enabled;
}

export async function teamTenantRuntimeEnabled(
  client: PoolClient,
  tenantId: string,
  writes: boolean,
): Promise<boolean> {
  const tenant = await client.query<{ kind: string }>("SELECT kind FROM tenants WHERE id=$1", [
    tenantId,
  ]);
  return tenant.rows[0]?.kind !== "team" || (await teamRuntimeEnabled(client, writes));
}

export async function requireTeamTenantRuntime(
  client: PoolClient,
  tenantId: string,
  writes: boolean,
): Promise<void> {
  if (!(await teamTenantRuntimeEnabled(client, tenantId, writes)))
    throw new UserAppFeatureDisabledError("teams");
}

export class PgTeamRuntimeAccess {
  constructor(private readonly pool: Pool) {}

  async requireEnabled(tenantId: string): Promise<void> {
    try {
      await withTenantTransaction(
        this.pool,
        { tenantId },
        (client) => requireTeamTenantRuntime(client, tenantId, false),
        { readOnly: true },
      );
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "检查团队运行时访问策略");
    }
  }
}

export async function readCloudDriveGate(client: PoolClient, writes: boolean): Promise<boolean> {
  await lockUserAppFeatures(client, ["cloudDrive"], "shared");
  const {
    rows: [gate],
  } = await client.query<{ enabled: boolean }>(
    writes
      ? "SELECT enabled FROM user_app_cloud_drive_gate"
      : "SELECT cloud_drive AS enabled FROM public_user_app_features",
  );
  if (!gate) throw new PersistenceError("UNAVAILABLE", "云盘功能策略缺失");
  return gate.enabled;
}

export async function requireCloudDrive(client: PoolClient, writes: boolean): Promise<void> {
  if (!(await readCloudDriveGate(client, writes)))
    throw new UserAppFeatureDisabledError("cloudDrive");
}

export async function readScheduledTasksGate(client: PoolClient, writes: boolean) {
  await lockUserAppFeatures(client, ["scheduledTasks"], "shared");
  const {
    rows: [gate],
  } = await client.query<{ enabled: boolean; resumed_at: Date | null }>(
    writes
      ? "SELECT enabled,resumed_at FROM user_app_scheduled_tasks_gate"
      : "SELECT scheduled_tasks AS enabled,NULL::timestamptz AS resumed_at FROM public_user_app_features",
  );
  if (!gate) throw new PersistenceError("UNAVAILABLE", "定时任务功能策略缺失");
  return gate;
}

export class PgUserAppFeatureSettingsRepository {
  constructor(private readonly pool: Pool) {}

  async read(userId: string): Promise<Settings> {
    return this.asOperator(userId, readSettings, true);
  }

  async isInvitationMailConfigured(userId: string): Promise<boolean> {
    return this.asOperator(
      userId,
      async (client) => {
        const {
          rows: [row],
        } = await client.query<{ readonly configured: boolean }>(
          "SELECT configured FROM feature_team_invitation_mail_configuration",
        );
        return row?.configured === true;
      },
      true,
    );
  }

  async listTeamCreators(
    userId: string,
    query: TeamCreatorSearchQuery,
  ): Promise<TeamCreatorSearchItem[]> {
    return this.asOperator(
      userId,
      async (client) => {
        const { rows } = await client.query<TeamCreatorSearchItem>(
          `SELECT user_id AS "userId", display_name AS "displayName", email
           FROM feature_team_creator_accounts
          WHERE $1::text IS NULL OR strpos(lower(user_id),lower($1))>0
             OR strpos(lower(display_name),lower($1))>0 OR strpos(lower(email),lower($1))>0
          ORDER BY lower(display_name),user_id LIMIT $2`,
          [query.query?.trim() || null, query.limit ?? 50],
        );
        return rows;
      },
      true,
    );
  }

  async save(userId: string, input: SaveUserAppFeatureSettingsRequest): Promise<Settings> {
    const team: TeamPolicy = {
      ...input.team,
      creatorUserIds: [...input.team.creatorUserIds].sort(),
    };
    const values = orderedFeatures.map((feature) => input.features[feature]);
    const requestDigest = createHash("sha256")
      .update(
        JSON.stringify([
          input.expectedGeneration,
          values,
          team.creationMode,
          team.maxTeamsPerCreator,
          team.maxMembersPerTeam,
          team.creatorUserIds,
        ]),
      )
      .digest();
    return this.asOperator(userId, async (client) => {
      await lockUserAppFeatures(client, orderedFeatures, "exclusive");
      const {
        rows: [audit],
      } = await client.query<{ actor_user_id: string; request_digest: Buffer; response: Settings }>(
        "SELECT actor_user_id,request_digest,response FROM user_app_feature_settings_audits WHERE request_id=$1",
        [input.requestId],
      );
      if (audit) {
        if (audit.actor_user_id !== userId || !audit.request_digest.equals(requestDigest))
          throw new UserAppFeatureSettingsError("conflict");
        return audit.response;
      }
      const { rowCount } = await client.query(
        `UPDATE user_app_feature_settings
            SET teams=$1,personalization=$2,cloud_drive=$3,scheduled_tasks=$4,skill_center=$5,
                creation_mode=$6,max_teams_per_creator=$7,max_members_per_team=$8,
                sandbox_resource_generation=sandbox_resource_generation + CASE
                  WHEN cloud_drive IS DISTINCT FROM $3 OR skill_center IS DISTINCT FROM $5 THEN 1
                  ELSE 0 END,
                scheduled_tasks_resumed_at=CASE
                  WHEN $4 AND NOT scheduled_tasks THEN clock_timestamp()
                  ELSE scheduled_tasks_resumed_at END,
                generation=generation+1,updated_by=$9,updated_at=clock_timestamp()
          WHERE generation=$10`,
        [
          ...values,
          team.creationMode,
          team.maxTeamsPerCreator,
          team.maxMembersPerTeam,
          userId,
          input.expectedGeneration,
        ],
      );
      if (rowCount !== 1) throw new UserAppFeatureSettingsError("conflict");
      await replaceAllowlist(client, team.creatorUserIds);
      const setting = await readSettings(client);
      await client.query(
        `INSERT INTO user_app_feature_settings_audits(request_id,actor_user_id,request_digest,generation,response)
         VALUES ($1,$2,$3,$4,$5)`,
        [input.requestId, userId, requestDigest, setting.generation, setting],
      );
      await client.query("SELECT pg_notify('hoox_user_app_feature_settings', $1)", [
        String(setting.generation),
      ]);
      return setting;
    });
  }

  private async asOperator<T>(
    userId: string,
    operation: (client: PoolClient) => Promise<T>,
    readOnly = false,
  ): Promise<T> {
    try {
      return await withTransaction(
        this.pool,
        async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [userId]);
          const authorization = await client.query(
            `SELECT 1 FROM platform_control_operators WHERE user_id=$1 AND status='active' AND role IN ('admin','operator')`,
            [userId],
          );
          if (authorization.rowCount !== 1) throw new UserAppFeatureSettingsError("forbidden");
          return operation(client);
        },
        { readOnly },
      );
    } catch (error) {
      if (error instanceof UserAppFeatureSettingsError) throw error;
      throw mapPersistenceError(error, "访问用户端功能策略");
    }
  }
}

async function readSettings(client: PoolClient): Promise<Settings> {
  const {
    rows: [row],
  } = await client.query<
    FeatureRow & {
      generation: number;
      creation_mode: TeamPolicy["creationMode"];
      max_teams_per_creator: number;
      max_members_per_team: number | null;
      creator_ids: string[];
    }
  >(`SELECT ${featureColumns},generation,creation_mode,max_teams_per_creator,max_members_per_team,
             ARRAY(SELECT user_id FROM team_creator_allowlist ORDER BY user_id COLLATE "C") AS creator_ids
        FROM user_app_feature_settings`);
  if (!row) throw new PersistenceError("UNAVAILABLE", "用户端功能策略缺失");
  return {
    generation: row.generation,
    features: mapFeatures(row),
    team: {
      creationMode: row.creation_mode,
      maxTeamsPerCreator: row.max_teams_per_creator,
      maxMembersPerTeam: row.max_members_per_team,
      creatorUserIds: row.creator_ids,
    },
  };
}

async function replaceAllowlist(client: PoolClient, userIds: readonly string[]): Promise<void> {
  const additions = await client.query<{ user_id: string; eligible: boolean }>(
    `SELECT requested.user_id, (active.user_id IS NOT NULL) AS eligible
       FROM unnest($1::text[]) AS requested(user_id)
       LEFT JOIN feature_team_creator_accounts active USING (user_id)
      WHERE NOT EXISTS (SELECT 1 FROM team_creator_allowlist allowed WHERE allowed.user_id=requested.user_id)`,
    [userIds],
  );
  if (additions.rows.some(({ eligible }) => !eligible))
    throw new UserAppFeatureSettingsError("invalid_creator");
  await client.query("DELETE FROM team_creator_allowlist WHERE NOT (user_id=ANY($1::text[]))", [
    userIds,
  ]);
  await client.query("INSERT INTO team_creator_allowlist(user_id) SELECT unnest($1::text[])", [
    additions.rows.map(({ user_id }) => user_id),
  ]);
}
