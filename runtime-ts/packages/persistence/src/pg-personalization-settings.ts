import {
  assertRunPersonalizationSnapshot,
  normalizePersonalizationContent,
  type RunPersonalizationSnapshot,
  type UserId,
} from "@hoox/domain";
import type { DisplayPreferences } from "@hoox/protocol";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { lockUserAppFeatures, UserAppFeatureDisabledError } from "./pg-user-app-features.js";
import type {
  DisplayPreferencesPort,
  PersonalizationSettingsPort,
  PersonalizationUpdateResult,
  PersonalPersonalizationView,
  RunPersonalizationReadPort,
  TeamPersonalizationView,
  TenantScope,
} from "./ports.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";
import { pgTimestamp } from "./row-mappers.js";

async function personalizationEnabled(client: PoolClient): Promise<boolean> {
  await lockUserAppFeatures(client, ["personalization"], "shared");
  const {
    rows: [gate],
  } = await client.query<{ enabled: boolean }>("SELECT enabled FROM user_app_personalization_gate");
  if (gate === undefined) throw new PersistenceError("UNAVAILABLE", "个性化功能策略缺失");
  return gate.enabled;
}

async function requirePersonalization(client: PoolClient): Promise<void> {
  if (!(await personalizationEnabled(client)))
    throw new UserAppFeatureDisabledError("personalization");
}

interface PersonalRow extends QueryResultRow {
  readonly content: string;
  readonly apply_to_team_tasks: boolean;
  readonly version: string;
  readonly updated_at: Date | string;
}

interface TeamRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly content: string | null;
  readonly version: string | null;
  readonly updated_at: Date | string | null;
  readonly role: "owner" | "admin" | "member";
}

function safeVersion(value: string): number {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version < 1) throw new Error("个性化版本无效");
  return version;
}

function mapPersonal(row: PersonalRow | undefined): PersonalPersonalizationView {
  if (row === undefined) {
    return Object.freeze({ content: "", applyToTeamTasks: true, version: 0 });
  }
  return Object.freeze({
    content: normalizePersonalizationContent(row.content),
    applyToTeamTasks: row.apply_to_team_tasks,
    version: safeVersion(row.version),
    updatedAt: pgTimestamp(row.updated_at),
  });
}

function mapTeam(row: TeamRow): TeamPersonalizationView {
  const canEdit = row.role === "owner" || row.role === "admin";
  if (row.content === null || row.version === null || row.updated_at === null) {
    return Object.freeze({
      teamId: row.tenant_id as TeamPersonalizationView["teamId"],
      content: "",
      version: 0,
      canEdit,
    });
  }
  return Object.freeze({
    teamId: row.tenant_id as TeamPersonalizationView["teamId"],
    content: normalizePersonalizationContent(row.content),
    version: safeVersion(row.version),
    canEdit,
    updatedAt: pgTimestamp(row.updated_at),
  });
}

/**
 * 个人写入使用普通 Runtime；团队写入使用独立 Team Coordinator 连接。
 * Worker 只调用 resolveForRun，因此即使共享该实现也不会获得设置修改能力。
 */
export class PgPersonalizationSettingsRepository
  implements PersonalizationSettingsPort, RunPersonalizationReadPort, DisplayPreferencesPort
{
  constructor(
    private readonly runtimePool: Pool,
    private readonly teamMutationPool: Pool = runtimePool,
  ) {}

  getDisplayPreferences(userId: UserId): Promise<DisplayPreferences> {
    return this.#withDisplayPreference(
      userId,
      "读取展示偏好",
      async (client) => {
        const {
          rows: [row],
        } = await client.query<{ display_detail: DisplayPreferences["displayDetail"] }>(
          "SELECT display_detail FROM user_display_preferences WHERE user_id=$1",
          [userId],
        );
        return { displayDetail: row?.display_detail ?? "milestones" };
      },
      true,
    );
  }

  updateDisplayPreferences(userId: UserId, value: DisplayPreferences): Promise<DisplayPreferences> {
    return this.#withDisplayPreference(
      userId,
      "更新展示偏好",
      async (client) => {
        await client.query(
          `INSERT INTO user_display_preferences (user_id,display_detail) VALUES ($1,$2)
         ON CONFLICT (user_id) DO UPDATE SET display_detail=excluded.display_detail`,
          [userId, value.displayDetail],
        );
        return value;
      },
      false,
    );
  }

  async #withDisplayPreference(
    userId: UserId,
    operation: string,
    read: (client: PoolClient) => Promise<DisplayPreferences>,
    readOnly: boolean,
  ): Promise<DisplayPreferences> {
    try {
      return await withTransaction(
        this.runtimePool,
        async (client) => {
          await requirePersonalization(client);
          await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
          return read(client);
        },
        { readOnly },
      );
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, operation);
    }
  }

  async getPersonal(input: { readonly scope: TenantScope }): Promise<PersonalPersonalizationView> {
    try {
      return await withTenantTransaction(
        this.runtimePool,
        input.scope,
        async (client) => {
          await requirePersonalization(client);
          const tenant = await client.query(
            `SELECT 1 FROM tenants
              WHERE id=$1 AND kind='personal' AND owner_user_id=$2`,
            [input.scope.tenantId, input.scope.userId],
          );
          if (tenant.rowCount === 0) throw new Error("个人 Tenant 不存在");
          const result = await client.query<PersonalRow>(
            `SELECT content,apply_to_team_tasks,version::text,updated_at
               FROM user_personalization_settings WHERE user_id=$1`,
            [input.scope.userId],
          );
          return mapPersonal(result.rows[0]);
        },
        { readOnly: true },
      );
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "读取个人个性化设置");
    }
  }

  async updatePersonal(
    input: Parameters<PersonalizationSettingsPort["updatePersonal"]>[0],
  ): Promise<PersonalizationUpdateResult<PersonalPersonalizationView>> {
    const content = normalizePersonalizationContent(input.content);
    try {
      return await withTenantTransaction(this.runtimePool, input.scope, async (client) => {
        await requirePersonalization(client);
        // 首次写入与改写分开：INSERT…ON CONFLICT 在版本条件不满足插入时不会走到更新分支。
        const result = await client.query<PersonalRow>(
          input.expectedVersion === 0
            ? `INSERT INTO user_personalization_settings(
                 user_id,content,apply_to_team_tasks,version,updated_at
               )
               SELECT $2,$3,$4,1,clock_timestamp()
                 FROM tenants tenant
                WHERE tenant.id=$1 AND tenant.kind='personal' AND tenant.owner_user_id=$2
               ON CONFLICT(user_id) DO NOTHING
               RETURNING content,apply_to_team_tasks,version::text,updated_at`
            : `UPDATE user_personalization_settings setting SET
                 content=$3,apply_to_team_tasks=$4,version=setting.version+1,
                 updated_at=clock_timestamp()
               FROM tenants tenant
               WHERE tenant.id=$1 AND tenant.kind='personal' AND tenant.owner_user_id=$2
                 AND setting.user_id=$2 AND setting.version=$5::bigint
               RETURNING setting.content,setting.apply_to_team_tasks,setting.version::text,
                 setting.updated_at`,
          [
            input.scope.tenantId,
            input.scope.userId,
            content,
            input.applyToTeamTasks,
            ...(input.expectedVersion === 0 ? [] : [input.expectedVersion]),
          ],
        );
        const row = result.rows[0];
        if (row !== undefined) return { outcome: "succeeded", value: mapPersonal(row) } as const;
        const tenant = await client.query(
          `SELECT 1 FROM tenants
            WHERE id=$1 AND kind='personal' AND owner_user_id=$2`,
          [input.scope.tenantId, input.scope.userId],
        );
        return { outcome: tenant.rowCount === 0 ? "not_found" : "conflict" } as const;
      });
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "更新个人个性化设置");
    }
  }

  async getTeam(input: {
    readonly scope: TenantScope;
  }): Promise<TeamPersonalizationView | undefined> {
    try {
      return await withTenantTransaction(
        this.runtimePool,
        input.scope,
        async (client) => {
          await requirePersonalization(client);
          const result = await client.query<TeamRow>(
            `SELECT tenant.id AS tenant_id,setting.content,setting.version::text,setting.updated_at,
                    actor.role
               FROM tenants tenant
               JOIN memberships actor ON actor.tenant_id=tenant.id
                AND actor.user_id=$2 AND actor.status='active'
               LEFT JOIN team_personalization_settings setting ON setting.tenant_id=tenant.id
              WHERE tenant.id=$1 AND tenant.kind='team'`,
            [input.scope.tenantId, input.scope.userId],
          );
          const row = result.rows[0];
          return row === undefined ? undefined : mapTeam(row);
        },
        { readOnly: true },
      );
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "读取团队个性化设置");
    }
  }

  async updateTeam(
    input: Parameters<PersonalizationSettingsPort["updateTeam"]>[0],
  ): Promise<PersonalizationUpdateResult<TeamPersonalizationView>> {
    const content = normalizePersonalizationContent(input.content);
    try {
      return await withTenantTransaction(this.teamMutationPool, input.scope, async (client) => {
        await requirePersonalization(client);
        const actor = await client.query<{ readonly role: "owner" | "admin" | "member" }>(
          `SELECT membership.role FROM tenants tenant
             JOIN memberships membership ON membership.tenant_id=tenant.id
              AND membership.user_id=$2 AND membership.status='active'
            WHERE tenant.id=$1 AND tenant.kind='team' FOR SHARE OF membership`,
          [input.scope.tenantId, input.scope.userId],
        );
        const role = actor.rows[0]?.role;
        if (role === undefined) return { outcome: "not_found" } as const;
        if (role === "member") return { outcome: "not_authorized" } as const;
        const result = await client.query<TeamRow>(
          input.expectedVersion === 0
            ? `INSERT INTO team_personalization_settings(
                 tenant_id,content,version,updated_by_user_id,updated_at
               ) VALUES ($1,$3,1,$2,clock_timestamp())
               ON CONFLICT(tenant_id) DO NOTHING
               RETURNING tenant_id,content,version::text,updated_at,$4::text AS role`
            : `UPDATE team_personalization_settings SET
                 content=$3,version=version+1,updated_by_user_id=$2,updated_at=clock_timestamp()
               WHERE tenant_id=$1 AND version=$5::bigint
               RETURNING tenant_id,content,version::text,updated_at,$4::text AS role`,
          [
            input.scope.tenantId,
            input.scope.userId,
            content,
            role,
            ...(input.expectedVersion === 0 ? [] : [input.expectedVersion]),
          ],
        );
        const row = result.rows[0];
        return row === undefined
          ? ({ outcome: "conflict" } as const)
          : ({ outcome: "succeeded", value: mapTeam(row) } as const);
      });
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) throw error;
      throw mapPersistenceError(error, "更新团队个性化设置");
    }
  }

  withRunPersonalizationFeature<T>(invoke: () => T): Promise<T> {
    return withTransaction(
      this.runtimePool,
      async (client) => {
        await requirePersonalization(client);
        return invoke();
      },
      { readOnly: true },
    );
  }

  async resolveForRun(input: { readonly scope: TenantScope }): Promise<RunPersonalizationSnapshot> {
    try {
      return await withTenantTransaction(
        this.runtimePool,
        input.scope,
        async (client) => {
          if (!(await personalizationEnabled(client))) return assertRunPersonalizationSnapshot({});
          const tenant = await client.query<{ readonly kind: "personal" | "team" }>(
            `SELECT tenant.kind FROM tenants tenant
               JOIN memberships membership ON membership.tenant_id=tenant.id
                AND membership.user_id=$2 AND membership.status='active'
              WHERE tenant.id=$1`,
            [input.scope.tenantId, input.scope.userId],
          );
          const kind = tenant.rows[0]?.kind;
          if (kind === undefined) throw new Error("Run 个性化作用域不存在");
          // 单个 PostgreSQL Client 上按序查询，避免把同一连接当作并行传输通道。
          const personal = await client.query<PersonalRow>(
            `SELECT content,apply_to_team_tasks,version::text,updated_at
               FROM user_personalization_settings WHERE user_id=$1`,
            [input.scope.userId],
          );
          const team =
            kind === "team"
              ? await client.query<TeamRow>(
                  `SELECT setting.tenant_id,setting.content,setting.version::text,setting.updated_at,
                          membership.role
                     FROM team_personalization_settings setting
                     JOIN memberships membership ON membership.tenant_id=setting.tenant_id
                      AND membership.user_id=$2 AND membership.status='active'
                    WHERE setting.tenant_id=$1`,
                  [input.scope.tenantId, input.scope.userId],
                )
              : { rows: [] as TeamRow[] };
          const personalView = mapPersonal(personal.rows[0]);
          const teamView = team.rows[0] === undefined ? undefined : mapTeam(team.rows[0]);
          return assertRunPersonalizationSnapshot({
            ...(teamView === undefined || teamView.content.length === 0
              ? {}
              : { team: { content: teamView.content, version: teamView.version } }),
            ...(personalView.content.length === 0 ||
            (kind === "team" && !personalView.applyToTeamTasks)
              ? {}
              : { user: { content: personalView.content, version: personalView.version } }),
          });
        },
        { readOnly: true },
      );
    } catch (error) {
      throw mapPersistenceError(error, "读取 Run 个性化快照");
    }
  }
}
