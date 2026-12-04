import { createHash, randomBytes, randomUUID } from "node:crypto";
import { normalizeTeamInvitationEmail } from "@hoox/identity";
import type {
  AcceptTeamInvitationResult,
  CreateTeamLinkInvitationResult,
  PendingTeamEmailInvitationDto,
  TeamInvitationDto,
  TeamInvitationListQuery,
  TeamInvitationPreviewDto,
  TeamInvitationProof,
  TeamInviteRole,
} from "@hoox/protocol";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { lockTeamMembership, requireTeamPolicy } from "./pg-team-collaboration.js";
import { UserAppFeatureDisabledError } from "./pg-user-app-features.js";
import type {
  TeamEmailInvitationPort,
  TeamInvitationPort,
  TeamInvitationResult,
  TenantScope,
} from "./ports.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

type LinkInvitation = CreateTeamLinkInvitationResult["invitation"];
type EmailInvitation = Extract<TeamInvitationDto, { kind: "email" }>;
type Role = "owner" | "admin" | "member";
interface InvitationRow extends QueryResultRow {
  readonly tenant_id: string;
  readonly id: string;
  readonly kind: "link" | "email";
  readonly recipient_email: string | null;
  readonly email_scope_digest: Buffer | null;
  readonly accepted_user_id: string | null;
  readonly ignored: boolean;
  readonly replaces_id: string | null;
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
type RedeemMode = "preview" | "accept" | "ignore";
interface InvitationContext {
  readonly client: PoolClient;
  readonly invite: InvitationRow;
  readonly teamName: string;
  readonly inviterDisplayName: string | null;
  readonly existing: MemberRow | undefined;
  readonly hasSlot: boolean;
}

const projectedInvitation = `tenant_id,id,inviter_user_id,role,created_at,expires_at,kind,recipient_email,email_scope_digest,
  accepted_user_id,replaces_id,ignored_at IS NOT NULL AS ignored,
  revoked_at IS NOT NULL AS revoked, expires_at<=statement_timestamp() AS expired`;

function linkDto(row: InvitationRow): LinkInvitation {
  return {
    kind: "link",
    id: row.id,
    role: row.role,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    status: row.revoked ? "revoked" : row.expired ? "expired" : "active",
  };
}

async function emailDto(client: PoolClient, row: InvitationRow): Promise<EmailInvitation> {
  const {
    rows: [job],
  } = await client.query<{ status: EmailInvitation["deliveryStatus"] }>(
    "SELECT status FROM team_invitation_mail_outbox WHERE tenant_id=$1 AND invitation_id=$2",
    [row.tenant_id, row.id],
  );
  return projectEmail(row, job?.status);
}

function projectEmail(
  row: InvitationRow,
  deliveryStatus: EmailInvitation["deliveryStatus"] | undefined,
): EmailInvitation {
  if (!row.recipient_email || !deliveryStatus)
    throw new PersistenceError("UNAVAILABLE", "无法读取邮箱邀请投递状态");
  const { id, role, createdAt, expiresAt, status } = linkDto(row);
  return {
    kind: "email",
    id,
    role,
    createdAt,
    expiresAt,
    status: row.accepted_user_id !== null ? "accepted" : row.ignored ? "ignored" : status,
    maskedEmail: `${row.recipient_email[0]}***@${row.recipient_email.split("@").at(-1)}`,
    deliveryStatus,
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

async function setInvitationProof(
  client: PoolClient,
  proof: TeamInvitationProof,
  mode: RedeemMode | "lookup",
) {
  const digest = "token" in proof ? tokenDigest(proof.token) : undefined;
  const id = "inviteId" in proof ? proof.inviteId : undefined;
  if (!digest && !id) return undefined;
  await client.query(
    "SELECT set_config('app.team_link_mode',$1,true),set_config('app.team_link_digest',$2,true),set_config('app.team_email_invitation_id',$3,true)",
    [mode, digest?.toString("hex") ?? "", id ?? ""],
  );
  return digest
    ? { predicate: "token_digest=$1", value: digest }
    : { predicate: "kind='email' AND id=$1", value: id };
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

async function takeMailRateQuota(client: PoolClient, tenantId: string, recipient: string) {
  const recipientKey = createHash("sha256").update(recipient).digest("hex");
  await client.query("SELECT set_config('app.team_email_recipient_key',$1,true)", [recipientKey]);
  // 各事务按团队、收件邮箱的顺序更新，避免跨团队发送时交叉加锁。
  for (const [operation, key, quota] of [
    ["team", tenantId, 30],
    ["recipient", recipientKey, 5],
  ] as const) {
    const result = await client.query(
      `INSERT INTO team_invitation_mail_limits(operation,scope_key,bucket,hits)
        VALUES ($1,$2,date_trunc('hour',clock_timestamp()),1)
        ON CONFLICT (operation,scope_key) DO UPDATE SET bucket=EXCLUDED.bucket,
          hits=CASE WHEN team_invitation_mail_limits.bucket=EXCLUDED.bucket THEN team_invitation_mail_limits.hits+1 ELSE 1 END
         WHERE team_invitation_mail_limits.bucket<EXCLUDED.bucket OR
               (team_invitation_mail_limits.bucket=EXCLUDED.bucket AND team_invitation_mail_limits.hits<$3)`,
      [operation, key, quota],
    );
    if (result.rowCount !== 1) return false;
  }
  return true;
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

export class PgTeamLinkInvitationRepository implements TeamInvitationPort, TeamEmailInvitationPort {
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
          return replay.rows[0].kind === "link" && replay.rows[0].role === input.role
            ? {
                outcome: "replayed",
                value: { invitation: linkDto(replay.rows[0]), token: null },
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
          value: { invitation: linkDto(created), token: bytes.toString("base64url") },
        };
      });
    } catch (error) {
      fail(error, "生成团队邀请");
    }
  }

  createEmail(input: Parameters<TeamEmailInvitationPort["createEmail"]>[0]) {
    const recipient = normalizeTeamInvitationEmail(input.email);
    return this.manage<EmailInvitation>(input.scope, "创建邮箱邀请", async (client, actor) => {
      if (!recipient) return { outcome: "bad_request" };
      if (!permittedRole(actor, input.role)) return { outcome: "not_found" };
      return this.queueEmail(client, input.scope, input.commandId, recipient, input.role, null);
    });
  }

  resendEmail(input: Parameters<TeamEmailInvitationPort["resendEmail"]>[0]) {
    return this.manage<EmailInvitation>(input.scope, "重发邮箱邀请", async (client, actor) => {
      const {
        rows: [original],
      } = await client.query<InvitationRow>(
        `SELECT ${projectedInvitation} FROM team_link_invitations
          WHERE tenant_id=$1 AND id=$2 AND kind='email' FOR UPDATE`,
        [input.scope.tenantId, input.invitationId],
      );
      if (!original?.recipient_email || !permittedRole(actor, original.role))
        return { outcome: "not_found" };
      return this.queueEmail(
        client,
        input.scope,
        input.commandId,
        original.recipient_email,
        original.role,
        original,
      );
    });
  }

  private async queueEmail(
    client: PoolClient,
    scope: TenantScope,
    commandId: string,
    recipient: string,
    role: TeamInviteRole,
    original: InvitationRow | null,
  ): Promise<TeamInvitationResult<EmailInvitation>> {
    const { tenantId, userId } = scope;
    const {
      rows: [replay],
    } = await client.query<InvitationRow>(
      `SELECT ${projectedInvitation} FROM team_link_invitations
        WHERE tenant_id=$1 AND inviter_user_id=$2 AND command_id=$3`,
      [tenantId, userId, commandId],
    );
    if (replay) {
      if (
        replay.kind !== "email" ||
        replay.role !== role ||
        replay.recipient_email !== recipient ||
        replay.replaces_id !== (original?.id ?? null)
      )
        return { outcome: "conflict" };
      return { outcome: "succeeded", value: await emailDto(client, replay) };
    }
    if (original && (original.revoked || original.accepted_user_id !== null || original.ignored))
      return { outcome: "team_invitation_revoked" };
    const {
      rows: [pending],
    } = await client.query<{ active_count: number }>(
      "SELECT active_count FROM team_invitation_email_pending_count",
    );
    if (!pending) throw new PersistenceError("UNAVAILABLE", "无法核验团队待处理邮箱邀请");
    const replacesActive = original !== null && !original.expired;
    if (pending.active_count >= 100 && !replacesActive) return { outcome: "rate_limited" };
    if (
      !(await takeRateQuota(client, userId, "generate")) ||
      !(await takeMailRateQuota(client, tenantId, recipient))
    )
      return { outcome: "rate_limited" };
    if (original) {
      await client.query(
        "UPDATE team_link_invitations SET revoked_at=statement_timestamp() WHERE tenant_id=$1 AND id=$2",
        [tenantId, original.id],
      );
    }
    const {
      rows: [created],
    } = await client.query<InvitationRow>(
      `INSERT INTO team_link_invitations(tenant_id,id,inviter_user_id,role,command_id,created_at,expires_at,kind,recipient_email,replaces_id,email_scope_digest)
         VALUES ($1,$2,$3,$4,$5,statement_timestamp(),statement_timestamp()+interval '168 hours','email',$6,$7,$8)
         RETURNING ${projectedInvitation}`,
      [
        tenantId,
        `invite-${randomUUID()}`,
        userId,
        role,
        commandId,
        recipient,
        original?.id ?? null,
        createHash("sha256").update(randomBytes(32)).digest(),
      ],
    );
    if (!created) throw new PersistenceError("UNAVAILABLE", "未能保存邮箱邀请");
    await client.query(
      "INSERT INTO team_invitation_mail_outbox(tenant_id,invitation_id) VALUES ($1,$2)",
      [tenantId, created.id],
    );
    return { outcome: "succeeded", value: projectEmail(created, "queued") };
  }

  async list(input: { readonly scope: TenantScope; readonly query: TeamInvitationListQuery }) {
    return this.manage(
      input.scope,
      "读取团队邀请",
      async (
        client,
      ): Promise<
        TeamInvitationResult<{ items: TeamInvitationDto[]; nextCursor: string | null }>
      > => {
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
        const rows = result.rows.slice(0, limit);
        const jobs = rows.some((row) => row.kind === "email")
          ? await client.query<{
              invitation_id: string;
              status: EmailInvitation["deliveryStatus"];
            }>(
              "SELECT invitation_id,status FROM team_invitation_mail_outbox WHERE tenant_id=$1 AND invitation_id=ANY($2::text[])",
              [input.scope.tenantId, rows.map((row) => row.id)],
            )
          : undefined;
        const statusByInvite = new Map(jobs?.rows.map((job) => [job.invitation_id, job.status]));
        const items = rows.map((row) =>
          row.kind === "email" ? projectEmail(row, statusByInvite.get(row.id)) : linkDto(row),
        );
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
          WHERE tenant_id=$1 AND id=$2 AND accepted_user_id IS NULL AND ignored_at IS NULL`,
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
    handler: (client: PoolClient, actor: Role) => Promise<TeamInvitationResult<T>>,
  ): Promise<TeamInvitationResult<T>> {
    try {
      return await withTenantTransaction(this.pool, scope, async (client) => {
        await requireTeamPolicy(client);
        await lockTeamMembership(client, scope.tenantId);
        const actor = await authorizedManager(client, scope);
        if (actor === undefined) return { outcome: "not_found" };
        return handler(client, actor);
      });
    } catch (error) {
      fail(error, action);
    }
  }

  async listPendingEmail(input: Parameters<TeamEmailInvitationPort["listPendingEmail"]>[0]) {
    try {
      return await withTransaction(
        this.pool,
        async (
          client,
        ): Promise<
          TeamInvitationResult<{
            items: PendingTeamEmailInvitationDto[];
            nextCursor: string | null;
          }>
        > => {
          const policy = await this.personalPolicy(client, input.actorUserId);
          if (!policy) return { outcome: "not_found" };
          if (!(await takeRateQuota(client, input.actorUserId, "redeem")))
            return { outcome: "rate_limited" };
          const {
            rows: [mailbox],
          } = await client.query<{ normalized_email: string }>(
            "SELECT normalized_email FROM team_invitation_verified_mailbox",
          );
          if (!mailbox) return { outcome: "succeeded", value: { items: [], nextCursor: null } };
          await client.query("SELECT set_config('app.team_link_mode','pending',true)");
          const limit = input.query.limit ?? 50;
          const cursor = input.query.cursor ?? null;
          if (
            cursor &&
            (
              await client.query(
                "SELECT 1 FROM team_link_invitations WHERE kind='email' AND id=$1",
                [cursor],
              )
            ).rowCount !== 1
          )
            return { outcome: "bad_request" };
          const page = await client.query<{ id: string; tenant_id: string }>(
            `SELECT tenant_id,id FROM team_link_invitations invite
            WHERE kind='email' AND recipient_email=$3 AND expires_at>statement_timestamp() AND revoked_at IS NULL
              AND accepted_user_id IS NULL AND ignored_at IS NULL
              AND ($1::text IS NULL OR (invite.created_at,invite.id)<(
                SELECT after.created_at,after.id FROM team_link_invitations after WHERE after.kind='email' AND after.id=$1
              )) ORDER BY created_at DESC,id DESC LIMIT $2`,
            [cursor, limit + 1, mailbox.normalized_email],
          );
          const items: PendingTeamEmailInvitationDto[] = [];
          const examined = page.rows.slice(0, limit);
          // 不在跨团队列表中同时持有多把团队锁；点击确认时另开事务重新校验。
          for (const candidate of examined) {
            const result = await this.readInvitation(
              client,
              input.actorUserId,
              candidate.tenant_id,
              { inviteId: candidate.id },
              "preview",
              policy.max_members_per_team,
            );
            if (result.outcome === "succeeded" && result.value.invite.accepted_user_id === null)
              items.push({ id: candidate.id, ...this.previewDto(result.value) });
          }
          return {
            outcome: "succeeded",
            value: {
              items,
              nextCursor: page.rows.length > limit ? (examined.at(-1)?.id ?? null) : null,
            },
          };
        },
      );
    } catch (error) {
      fail(error, "读取邮箱邀请待办");
    }
  }

  async ignoreEmail(input: Parameters<TeamEmailInvitationPort["ignoreEmail"]>[0]) {
    return this.redeem(
      { actorUserId: input.actorUserId, proof: { inviteId: input.invitationId } },
      "ignore",
      async ({ client, invite }): Promise<TeamInvitationResult<{ ignored: true }>> => {
        if (!invite.ignored) {
          const updated = await client.query(
            "UPDATE team_link_invitations SET ignored_at=statement_timestamp() WHERE tenant_id=$1 AND id=$2 AND accepted_user_id IS NULL AND ignored_at IS NULL",
            [invite.tenant_id, invite.id],
          );
          if (updated.rowCount !== 1) return { outcome: "team_invitation_revoked" };
        }
        return { outcome: "succeeded", value: { ignored: true } };
      },
    );
  }

  async preview(input: Parameters<TeamInvitationPort["preview"]>[0]) {
    return this.redeem(input, "preview", async (context) => ({
      outcome: "succeeded",
      value: this.previewDto(context),
    }));
  }

  private previewDto({
    invite,
    teamName,
    inviterDisplayName,
    existing,
    hasSlot,
  }: InvitationContext): TeamInvitationPreviewDto {
    return {
      teamDisplayName: teamName,
      inviterDisplayName,
      role: invite.role,
      expiresAt: invite.expires_at.toISOString(),
      status:
        existing?.status === "active" ? "already_member" : hasSlot ? "can_accept" : "team_full",
    };
  }

  async accept(
    input: Parameters<TeamInvitationPort["accept"]>[0],
  ): ReturnType<TeamInvitationPort["accept"]> {
    return this.redeem(input, "accept", async ({ client, invite, teamName, existing, hasSlot }) => {
      let member = existing;
      const tenantId = invite.tenant_id;
      if (invite.accepted_user_id === input.actorUserId && member?.status === "active")
        return { outcome: "succeeded", value: acceptedResult(teamName, invite, member) };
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
      if (invite.kind === "email") {
        const accepted = await client.query(
          `UPDATE team_link_invitations SET accepted_user_id=$3 WHERE tenant_id=$1 AND id=$2 AND accepted_user_id IS NULL`,
          [tenantId, invite.id, input.actorUserId],
        );
        if (accepted.rowCount !== 1) throw new PersistenceError("CONFLICT", "邮箱邀请已结算");
      }
      return { outcome: "succeeded", value: acceptedResult(teamName, invite, member) };
    });
  }

  private async personalPolicy(client: PoolClient, actorUserId: string) {
    await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
    const policy = await requireTeamPolicy(client);
    const {
      rows: [personal],
    } = await client.query<{ id: string }>("SELECT id FROM team_actor_personal_tenant");
    if (!personal) return undefined;
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [personal.id]);
    const identity = await client.query(
      "SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND status='active' FOR SHARE",
      [personal.id, actorUserId],
    );
    return identity.rowCount === 1 ? policy : undefined;
  }

  private async redeem<T>(
    input: { readonly actorUserId: string; readonly proof: TeamInvitationProof },
    mode: RedeemMode,
    handler: (context: InvitationContext) => Promise<TeamInvitationResult<T>>,
  ): Promise<TeamInvitationResult<T>> {
    try {
      return await withTransaction(this.pool, async (client) => {
        const policy = await this.personalPolicy(client, input.actorUserId);
        if (!policy) return { outcome: "not_found" };
        if (!(await takeRateQuota(client, input.actorUserId, "redeem")))
          return { outcome: "rate_limited" };
        const lookup = await setInvitationProof(client, input.proof, "lookup");
        if (!lookup) return { outcome: "not_found" };
        const {
          rows: [match],
        } = await client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM team_link_invitations WHERE ${lookup.predicate}`,
          [lookup.value],
        );
        if (!match) return { outcome: "not_found" };
        await lockTeamMembership(client, match.tenant_id);
        const result = await this.readInvitation(
          client,
          input.actorUserId,
          match.tenant_id,
          input.proof,
          mode,
          policy.max_members_per_team,
        );
        return result.outcome === "succeeded" ? handler(result.value) : result;
      });
    } catch (error) {
      fail(error, "处理团队邀请");
    }
  }

  private async readInvitation(
    client: PoolClient,
    actorUserId: string,
    teamId: string,
    proof: TeamInvitationProof,
    mode: RedeemMode,
    maxMembers: number | null,
  ): Promise<TeamInvitationResult<InvitationContext>> {
    const lookup = await setInvitationProof(client, proof, mode);
    if (!lookup) return { outcome: "not_found" };
    await client.query(
      "SELECT set_config('app.tenant_id',$1,true),set_config('app.team_link_validated_at',statement_timestamp()::text,true)",
      [teamId],
    );
    const {
      rows: [invite],
    } = await client.query<InvitationRow>(
      `SELECT ${projectedInvitation} FROM team_link_invitations WHERE ${lookup.predicate} AND tenant_id=$2${mode === "preview" ? "" : " FOR UPDATE"}`,
      [lookup.value, teamId],
    );
    if (!invite || (invite.accepted_user_id !== null && invite.accepted_user_id !== actorUserId))
      return { outcome: "not_found" };
    if (invite.kind === "email") {
      await client.query("SELECT set_config('app.team_email_scope_digest',$1,true)", [
        invite.email_scope_digest?.toString("hex") ?? "",
      ]);
    }
    const {
      rows: [team],
    } = await client.query<{ display_name: string; active: boolean }>(
      "SELECT display_name,team_dissolved_at IS NULL AS active FROM tenants WHERE id=$1 AND kind='team'",
      [teamId],
    );
    if (!team) return { outcome: "not_found" };
    const { rows: members } = await client.query<MemberRow>(
      "SELECT id,user_id,role,status,created_at FROM memberships WHERE tenant_id=$1 AND user_id IN ($2,$3)",
      [teamId, invite.inviter_user_id, actorUserId],
    );
    const inviter = members.find((member) => member.user_id === invite.inviter_user_id);
    const existing = members.find((member) => member.user_id === actorUserId);
    const {
      rows: [inviterDetails],
    } = await client.query<{ display_name: string | null; inviter_eligible: boolean }>(
      "SELECT display_name,inviter_eligible FROM team_link_inviter_display WHERE id=$1",
      [invite.id],
    );
    if (!inviterDetails) return { outcome: "not_found" };
    const inviterDisplayName = inviterDetails.display_name;
    if (
      invite.accepted_user_id !== null &&
      existing?.status === "active" &&
      team.active &&
      mode !== "ignore"
    )
      return {
        outcome: "succeeded",
        value: {
          client,
          invite,
          teamName: team.display_name,
          inviterDisplayName,
          existing,
          hasSlot: true,
        },
      };
    const prior =
      invite.kind === "link" &&
      (await client.query(
        "SELECT 1 FROM team_link_invitation_acceptances WHERE tenant_id=$1 AND invitation_id=$2 AND user_id=$3",
        [teamId, invite.id, actorUserId],
      ));
    if (
      invite.revoked ||
      (invite.ignored && mode !== "ignore") ||
      invite.accepted_user_id !== null ||
      !team.active ||
      inviter?.status !== "active" ||
      !permittedRole(inviter.role, invite.role) ||
      !inviterDetails.inviter_eligible ||
      (prior && prior.rowCount === 1 && existing?.status !== "active")
    )
      return { outcome: "team_invitation_revoked" };
    if (invite.expired) return { outcome: "team_invitation_expired" };
    let hasSlot = true;
    if (mode !== "ignore" && existing?.status !== "active" && maxMembers !== null) {
      const {
        rows: [capacity],
      } = await client.query<{ member_count: number }>(
        "SELECT member_count FROM team_link_member_totals WHERE tenant_id=$1",
        [teamId],
      );
      if (!capacity) throw new PersistenceError("UNAVAILABLE", "无法核验团队可用席位");
      hasSlot = capacity.member_count < maxMembers;
    }
    return {
      outcome: "succeeded",
      value: { client, invite, teamName: team.display_name, inviterDisplayName, existing, hasSlot },
    };
  }
}
