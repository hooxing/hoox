import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  AcceptTeamInvitationResult,
  CreateTeamLinkInvitationResult,
  TeamInvitationListQuery,
  TeamInvitationPreviewDto,
  TeamInvitationProof,
  TeamInviteRole,
} from "@hoox/protocol";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { lockTeamMembership, requireTeamPolicy } from "./pg-team-collaboration.js";
import { UserAppFeatureDisabledError } from "./pg-user-app-features.js";
import type { TeamInvitationPort, TeamInvitationResult, TenantScope } from "./ports.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

type Invitation = CreateTeamLinkInvitationResult["invitation"];
type Role = "owner" | "admin" | "member";
interface InvitationRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly id: string;
  readonly inviter_user_id: string;
  readonly role: TeamInviteRole;
  readonly created_at: Date;
  readonly expires_at: Date;
  readonly revoked: boolean;
  readonly expired: boolean;
}
interface MemberRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly role: Role;
  readonly status: "active" | "revoked";
  readonly created_at: Date;
}
const projectedInvitation = `tenant_id,id,inviter_user_id,role,created_at,expires_at,
  revoked_at IS NOT NULL AS revoked, expires_at<=statement_timestamp() AS expired`;

function invitationDto(row: InvitationRow): Invitation {
  return {
    kind: "link",
    id: row.id,
    role: row.role,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    status: row.revoked ? "revoked" : row.expired ? "expired" : "active",
  };
}

function permittedRole(actor: Role | undefined, invited: TeamInviteRole) {
  return actor === "owner" || (actor === "admin" && invited === "member");
}
function fail(error: unknown, operation: string): never {
  if (error instanceof UserAppFeatureDisabledError) throw error;
  throw mapPersistenceError(error, operation);
}

function tokenDigest(token: string) {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== token) return undefined;
  return createHash("sha256").update(bytes).digest();
}

async function authorizedManager(
  client: PoolClient,
  scope: TenantScope,
): Promise<Role | undefined> {
  const {
    rows: [actor],
  } = await client.query<{ role: Role }>(
    `SELECT member.role FROM memberships member JOIN tenants team ON team.id=member.tenant_id
      WHERE team.kind='team' AND team.team_dissolved_at IS NULL
        AND member.tenant_id=$1 AND member.user_id=$2 AND member.status='active'
        AND member.role IN ('owner','admin')`,
    [scope.tenantId, scope.userId],
  );
  return actor?.role;
}

async function takeRateQuota(client: PoolClient, userId: string, operation: "generate" | "redeem") {
  const quota = operation === "generate" ? 20 : 60;
  const result = await client.query(
    `INSERT INTO team_invitation_rate_limits(user_id,operation,bucket,hits)
      VALUES ($1,$2,date_trunc('minute',clock_timestamp()),1)
      ON CONFLICT (user_id,operation) DO UPDATE
       SET bucket=EXCLUDED.bucket,
           hits=CASE WHEN team_invitation_rate_limits.bucket=EXCLUDED.bucket THEN team_invitation_rate_limits.hits+1 ELSE 1 END
       WHERE team_invitation_rate_limits.bucket < EXCLUDED.bucket OR
             (team_invitation_rate_limits.bucket=EXCLUDED.bucket AND team_invitation_rate_limits.hits<$3)`,
    [userId, operation, quota],
  );
  return result.rowCount === 1;
}

function acceptedResult(
  teamName: string,
  invite: InvitationRow,
  member: MemberRow,
): AcceptTeamInvitationResult {
  const joinedAt = member.created_at.toISOString();
  return {
    team: { id: invite.tenant_id, displayName: teamName, role: member.role, joinedAt },
    membership: { membershipId: member.id, userId: member.user_id, role: member.role, joinedAt },
  };
}

export class PgTeamLinkInvitationRepository implements TeamInvitationPort {
  constructor(private readonly pool: Pool) {}

  async createLink(
    input: Parameters<TeamInvitationPort["createLink"]>[0],
  ): ReturnType<TeamInvitationPort["createLink"]> {
    try {
      return await withTenantTransaction(this.pool, input.scope, async (client) => {
        await requireTeamPolicy(client);
        const { tenantId, userId } = input.scope;
        await lockTeamMembership(client, tenantId);
        const actor = await authorizedManager(client, input.scope);
        if (!permittedRole(actor, input.role)) return { outcome: "not_found" };
        const replay = await client.query<InvitationRow>(
          `SELECT ${projectedInvitation} FROM team_link_invitations
           WHERE tenant_id=$1 AND inviter_user_id=$2 AND command_id=$3`,
          [tenantId, userId, input.commandId],
        );
        if (replay.rows[0])
          return replay.rows[0].role === input.role
            ? {
                outcome: "replayed",
                value: { invitation: invitationDto(replay.rows[0]), token: null },
              }
            : { outcome: "conflict" };
        if (!(await takeRateQuota(client, userId, "generate"))) return { outcome: "rate_limited" };
        const bytes = randomBytes(32);
        const digest = createHash("sha256").update(bytes).digest();
        const {
          rows: [created],
        } = await client.query<InvitationRow>(
          `INSERT INTO team_link_invitations(tenant_id,id,inviter_user_id,role,command_id,token_digest,created_at,expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,statement_timestamp(),statement_timestamp()+interval '168 hours')
           RETURNING ${projectedInvitation}`,
          [tenantId, `invite-${randomUUID()}`, userId, input.role, input.commandId, digest],
        );
        if (!created) throw new PersistenceError("UNAVAILABLE", "未能保存邀请");
        return {
          outcome: "succeeded",
          value: { invitation: invitationDto(created), token: bytes.toString("base64url") },
        };
      });
    } catch (error) {
      fail(error, "生成团队邀请");
    }
  }

  async list(input: { readonly scope: TenantScope; readonly query: TeamInvitationListQuery }) {
    return this.manage(
      input.scope,
      "读取团队邀请",
      async (
        client,
      ): Promise<TeamInvitationResult<{ items: Invitation[]; nextCursor: string | null }>> => {
        const limit = input.query.limit ?? 50;
        const cursor = input.query.cursor ?? null;
        if (cursor !== null) {
          const authorized = await client.query(
            "SELECT 1 FROM team_link_invitations WHERE tenant_id=$1 AND id=$2",
            [input.scope.tenantId, cursor],
          );
          if (authorized.rowCount !== 1) return { outcome: "bad_request" };
        }
        const result = await client.query<InvitationRow>(
          `SELECT ${projectedInvitation} FROM team_link_invitations invite WHERE tenant_id=$1
          AND ($2::text IS NULL OR (invite.created_at,invite.id)<(
            SELECT cursor.created_at,cursor.id FROM team_link_invitations cursor WHERE cursor.tenant_id=$1 AND cursor.id=$2
          )) ORDER BY created_at DESC,id DESC LIMIT $3`,
          [input.scope.tenantId, cursor, limit + 1],
        );
        const items = result.rows.slice(0, limit).map(invitationDto);
        return {
          outcome: "succeeded",
          value: {
            items,
            nextCursor: result.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  async revoke(input: Parameters<TeamInvitationPort["revoke"]>[0]) {
    return this.manage(
      input.scope,
      "作废团队邀请",
      async (client): Promise<TeamInvitationResult<{ revoked: true }>> => {
        const result = await client.query(
          `UPDATE team_link_invitations SET revoked_at=COALESCE(revoked_at,statement_timestamp())
          WHERE tenant_id=$1 AND id=$2`,
          [input.scope.tenantId, input.invitationId],
        );
        return result.rowCount === 1
          ? { outcome: "succeeded", value: { revoked: true } }
          : { outcome: "not_found" };
      },
    );
  }

  private async manage<T>(
    scope: TenantScope,
    action: string,
    handler: (client: PoolClient) => Promise<TeamInvitationResult<T>>,
  ): Promise<TeamInvitationResult<T>> {
    try {
      return await withTenantTransaction(this.pool, scope, async (client) => {
        await requireTeamPolicy(client);
        await lockTeamMembership(client, scope.tenantId);
        if ((await authorizedManager(client, scope)) === undefined) return { outcome: "not_found" };
        return handler(client);
      });
    } catch (error) {
      fail(error, action);
    }
  }

  async preview(
    input: Parameters<TeamInvitationPort["preview"]>[0],
  ): ReturnType<TeamInvitationPort["preview"]> {
    return this.redeem(
      input,
      "preview",
      async ({ client, invite, teamName, existing, hasSlot }) => {
        const {
          rows: [inviter],
        } = await client.query<{ display_name: string | null }>(
          "SELECT display_name FROM team_link_inviter_display WHERE id=$1",
          [invite.id],
        );
        const role = invite.role;
        const preview: TeamInvitationPreviewDto = {
          teamDisplayName: teamName,
          inviterDisplayName: inviter?.display_name ?? null,
          role,
          expiresAt: invite.expires_at.toISOString(),
          status:
            existing?.status === "active" ? "already_member" : hasSlot ? "can_accept" : "team_full",
        };
        return { outcome: "succeeded", value: preview };
      },
    );
  }

  async accept(
    input: Parameters<TeamInvitationPort["accept"]>[0],
  ): ReturnType<TeamInvitationPort["accept"]> {
    return this.redeem(input, "accept", async ({ client, invite, teamName, existing, hasSlot }) => {
      let member = existing;
      const tenantId = invite.tenant_id;
      if (member?.status !== "active") {
        if (!hasSlot) return { outcome: "team_member_limit_reached" };
        const { rows } = await client.query<MemberRow>(
          `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
           VALUES ($1,$2,$3,$4,'active',statement_timestamp())
           ON CONFLICT (tenant_id,user_id) DO UPDATE SET role=EXCLUDED.role,status='active'
           WHERE memberships.status='revoked'
           RETURNING id,user_id,role,status,created_at`,
          [tenantId, `membership-${randomUUID()}`, input.actorUserId, invite.role],
        );
        member = rows[0];
        if (!member) throw new PersistenceError("CONFLICT", "加入操作遇到成员资格变更");
        await client.query(
          `INSERT INTO team_member_directory(team_id,user_id,display_name,role,status,joined_at,updated_at)
           VALUES ($1,$2,$3,$4,'active',$5,statement_timestamp())
           ON CONFLICT (team_id,user_id) DO UPDATE SET role=EXCLUDED.role,status='active',display_name=EXCLUDED.display_name,
             updated_at=EXCLUDED.updated_at WHERE team_member_directory.status='revoked'`,
          [tenantId, input.actorUserId, teamName, invite.role, member.created_at],
        );
      }
      // 已是成员时确认不升级现有角色，也记录本账号已使用，防止退出后用原链接重新加入。
      await client.query(
        `INSERT INTO team_link_invitation_acceptances(tenant_id,invitation_id,user_id)
         VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [tenantId, invite.id, input.actorUserId],
      );
      return { outcome: "succeeded", value: acceptedResult(teamName, invite, member) };
    });
  }

  private async redeem<T>(
    input: { readonly actorUserId: string; readonly proof: TeamInvitationProof },
    mode: "preview" | "accept",
    handler: (context: {
      client: PoolClient;
      invite: InvitationRow;
      teamName: string;
      existing: MemberRow | undefined;
      hasSlot: boolean;
    }) => Promise<TeamInvitationResult<T>>,
  ): Promise<TeamInvitationResult<T>> {
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [input.actorUserId]);
        const policy = await requireTeamPolicy(client);
        const {
          rows: [personal],
        } = await client.query<{ id: string }>("SELECT id FROM team_actor_personal_tenant");
        if (!personal) return { outcome: "not_found" };
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [personal.id]);
        const identity = await client.query(
          "SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='active' FOR SHARE",
          [personal.id, input.actorUserId],
        );
        if (identity.rowCount !== 1) return { outcome: "not_found" };
        if (!(await takeRateQuota(client, input.actorUserId, "redeem")))
          return { outcome: "rate_limited" };
        const digest = "token" in input.proof ? tokenDigest(input.proof.token) : undefined;
        if (!digest) return { outcome: "not_found" };
        await client.query(
          "SELECT set_config('app.team_link_mode','lookup',true),set_config('app.team_link_digest',$1,true)",
          [digest.toString("hex")],
        );
        const {
          rows: [match],
        } = await client.query<{ tenant_id: string }>(
          "SELECT tenant_id FROM team_link_invitations WHERE token_digest=$1",
          [digest],
        );
        if (!match) return { outcome: "not_found" };
        await lockTeamMembership(client, match.tenant_id);
        await client.query(
          `SELECT set_config('app.tenant_id',$1,true),set_config('app.team_link_mode',$2,true),
          set_config('app.team_link_validated_at',statement_timestamp()::text,true)`,
          [match.tenant_id, mode],
        );
        const {
          rows: [invite],
        } = await client.query<InvitationRow>(
          `SELECT ${projectedInvitation}
             FROM team_link_invitations WHERE token_digest=$1 AND tenant_id=$2${mode === "accept" ? " FOR UPDATE" : ""}`,
          [digest, match.tenant_id],
        );
        if (!invite) return { outcome: "not_found" };
        const {
          rows: [team],
        } = await client.query<{ display_name: string; active: boolean }>(
          "SELECT display_name,team_dissolved_at IS NULL AS active FROM tenants WHERE id=$1 AND kind='team'",
          [invite.tenant_id],
        );
        if (!team) return { outcome: "not_found" };
        const members = await client.query<MemberRow>(
          `SELECT id,user_id,role,status,created_at FROM memberships WHERE tenant_id=$1 AND user_id IN ($2,$3)`,
          [invite.tenant_id, invite.inviter_user_id, input.actorUserId],
        );
        const inviter = members.rows.find((member) => member.user_id === invite.inviter_user_id);
        const existing = members.rows.find((member) => member.user_id === input.actorUserId);
        const prior = await client.query(
          "SELECT 1 FROM team_link_invitation_acceptances WHERE tenant_id=$1 AND invitation_id=$2 AND user_id=$3",
          [invite.tenant_id, invite.id, input.actorUserId],
        );
        if (
          invite.revoked ||
          !team.active ||
          inviter?.status !== "active" ||
          !permittedRole(inviter.role, invite.role) ||
          (prior.rowCount === 1 && existing?.status !== "active")
        )
          return { outcome: "team_invitation_revoked" };
        if (invite.expired) return { outcome: "team_invitation_expired" };
        let hasSlot = true;
        if (existing?.status !== "active" && policy.max_members_per_team !== null) {
          const {
            rows: [capacity],
          } = await client.query<{ member_count: number }>(
            "SELECT member_count FROM team_link_member_totals WHERE tenant_id=$1",
            [invite.tenant_id],
          );
          if (!capacity) throw new PersistenceError("UNAVAILABLE", "无法核验团队可用席位");
          hasSlot = capacity.member_count < policy.max_members_per_team;
        }
        return handler({ client, invite, teamName: team.display_name, existing, hasSlot });
      });
    } catch (error) {
      fail(error, "处理团队邀请");
    }
  }
}
