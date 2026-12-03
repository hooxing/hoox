import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IdentityMailDelivery, TeamInvitationMailSender } from "@hoox/identity";
import type { Pool, PoolClient } from "pg";
import { mapPersistenceError } from "./errors.js";
import { lockTeamMembership, requireTeamPolicy } from "./pg-team-collaboration.js";
import { UserAppFeatureDisabledError } from "./pg-user-app-features.js";
import { withTransaction } from "./postgres.js";

interface MailKey {
  readonly tenant_id: string;
  readonly invitation_id: string;
}
interface PreparedMail extends MailKey {
  readonly leaseId: string;
  readonly token: string;
}

async function selectDeliveryScope(client: PoolClient, key: MailKey, leaseId?: string) {
  await client.query(
    "SELECT set_config('app.team_link_mode','mail_send',true),set_config('app.tenant_id',$1,true),set_config('app.team_mail_delivery_id',$2,true),set_config('app.team_mail_lease_id',$3,true),set_config('app.team_email_scope_digest','',true)",
    [key.tenant_id, key.invitation_id, leaseId ?? ""],
  );
}

async function deliveryDetails(client: PoolClient, key: MailKey) {
  const {
    rows: [scope],
  } = await client.query<{ proof_digest: string }>(
    "SELECT proof_digest FROM team_invitation_mail_delivery_scope",
  );
  if (!scope) return undefined;
  await client.query("SELECT set_config('app.team_email_scope_digest',$1,true)", [
    scope.proof_digest,
  ]);
  const {
    rows: [row],
  } = await client.query<{
    recipient_email: string;
    token_digest: Buffer | null;
    team_name: string;
    display_name: string | null;
  }>(
    `SELECT invite.recipient_email,invite.token_digest,team.display_name AS team_name,profile.display_name
       FROM team_link_invitations invite
       JOIN tenants team ON team.id=invite.tenant_id AND team.kind='team' AND team.team_dissolved_at IS NULL
       JOIN memberships inviter ON inviter.tenant_id=invite.tenant_id AND inviter.user_id=invite.inviter_user_id
         AND inviter.status='active' AND (inviter.role='owner' OR (inviter.role='admin' AND invite.role='member'))
       JOIN team_link_inviter_display profile ON profile.id=invite.id AND profile.inviter_eligible
      WHERE invite.tenant_id=$1 AND invite.id=$2 AND invite.kind='email'
        AND num_nonnulls(invite.revoked_at,invite.accepted_user_id,invite.ignored_at)=0
        AND invite.expires_at>statement_timestamp()`,
    [key.tenant_id, key.invitation_id],
  );
  return row;
}

/** 领取和令牌摘要先提交；只由仍持有内存令牌的本轮发送，租约丢失后不补发。 */
export class PgTeamInvitationMailOutbox {
  constructor(private readonly pool: Pool) {}

  async deliverOne(
    loadSender: () => Promise<TeamInvitationMailSender | undefined>,
  ): Promise<boolean> {
    try {
      if (!(await loadSender())) return false;
      const delivery = await this.prepare();
      if (delivery === undefined) return false;
      if (delivery === "settled") return true;
      const sender = await loadSender();
      if (!sender) {
        await this.deferUnpublished(delivery);
        return false;
      }
      let acceptedEffect: { readonly completion: Promise<IdentityMailDelivery> } | undefined;
      try {
        acceptedEffect = await this.beginSend(delivery, sender);
      } catch (error) {
        if (!(error instanceof UserAppFeatureDisabledError)) throw error;
        await this.deferUnpublished(delivery);
        return false;
      }
      const status = (await acceptedEffect?.completion) ?? "failed";
      await this.settle(delivery, status);
      return true;
    } catch (error) {
      if (error instanceof UserAppFeatureDisabledError) return false;
      throw mapPersistenceError(error, "处理团队邀请投递");
    }
  }

  private prepare(): Promise<PreparedMail | "settled" | undefined> {
    return withTransaction(this.pool, async (client) => {
      await requireTeamPolicy(client);
      await client.query("SELECT set_config('app.team_link_mode','mail_scan',true)");
      const {
        rows: [candidate],
      } = await client.query<MailKey>(
        `SELECT tenant_id,invitation_id FROM team_invitation_mail_delivery_queue
          ORDER BY created_at,tenant_id,invitation_id LIMIT 1`,
      );
      if (!candidate) return undefined;
      await lockTeamMembership(client, candidate.tenant_id);
      await selectDeliveryScope(client, candidate);
      const key = [candidate.tenant_id, candidate.invitation_id];
      const {
        rows: [job],
      } = await client.query<{ status: string; expired: boolean | null }>(
        `SELECT status,lease_until<=statement_timestamp() AS expired
           FROM team_invitation_mail_outbox WHERE tenant_id=$1 AND invitation_id=$2 FOR UPDATE`,
        key,
      );
      if (!job || (job.status !== "queued" && (job.status !== "sending" || !job.expired)))
        return undefined;
      if (job.status === "sending") {
        await client.query(
          `UPDATE team_invitation_mail_outbox SET status='unknown',lease_id=NULL,lease_until=NULL
          WHERE tenant_id=$1 AND invitation_id=$2`,
          key,
        );
        return "settled";
      }
      const raw = randomBytes(32);
      const leaseId = randomUUID();
      await selectDeliveryScope(client, candidate, leaseId);
      const claimed = await client.query(
        `UPDATE team_invitation_mail_outbox SET status='sending',lease_id=$3,lease_until=statement_timestamp()+interval '2 minutes'
          WHERE tenant_id=$1 AND invitation_id=$2 AND status='queued'`,
        [...key, leaseId],
      );
      if (claimed.rowCount !== 1) return undefined;
      const row = await deliveryDetails(client, candidate);
      if (!row || row.token_digest !== null) {
        await client.query(
          `UPDATE team_invitation_mail_outbox SET status=$3,lease_id=NULL,lease_until=NULL WHERE tenant_id=$1 AND invitation_id=$2`,
          [...key, row ? "unknown" : "failed"],
        );
        return "settled";
      }
      const digest = createHash("sha256").update(raw).digest();
      const updated = await client.query(
        "UPDATE team_link_invitations SET token_digest=$3 WHERE tenant_id=$1 AND id=$2 AND token_digest IS NULL",
        [...key, digest],
      );
      if (updated.rowCount !== 1) {
        await client.query(
          `UPDATE team_invitation_mail_outbox SET status='failed',lease_id=NULL,lease_until=NULL WHERE tenant_id=$1 AND invitation_id=$2`,
          key,
        );
        return "settled";
      }
      return { ...candidate, leaseId, token: raw.toString("base64url") };
    });
  }

  private beginSend(delivery: PreparedMail, sender: TeamInvitationMailSender) {
    return withTransaction(this.pool, async (client) => {
      await requireTeamPolicy(client);
      await lockTeamMembership(client, delivery.tenant_id);
      await selectDeliveryScope(client, delivery, delivery.leaseId);
      const lease = await client.query(
        `SELECT 1 FROM team_invitation_mail_outbox WHERE tenant_id=$1 AND invitation_id=$2 AND lease_id=$3
          AND status='sending' AND lease_until>statement_timestamp()`,
        [delivery.tenant_id, delivery.invitation_id, delivery.leaseId],
      );
      if (lease.rowCount !== 1) return undefined;
      const row = await deliveryDetails(client, delivery);
      const digest = createHash("sha256").update(Buffer.from(delivery.token, "base64url")).digest();
      if (row?.token_digest?.equals(digest) !== true) return undefined;
      // 提交摘要后，仍在团队和功能栅栏内开始不可逆动作，不持数据库事务等待 SMTP 结果。
      const completion = sender
        .send({
          recipient: row.recipient_email,
          token: delivery.token,
          teamName: row.team_name,
          inviterName: row.display_name ?? "团队成员",
        })
        .catch(() => "unknown" as const);
      return { completion };
    });
  }

  private async deferUnpublished(delivery: PreparedMail): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await lockTeamMembership(client, delivery.tenant_id);
      await selectDeliveryScope(client, delivery, delivery.leaseId);
      const key = [delivery.tenant_id, delivery.invitation_id, delivery.leaseId];
      const lease = await client.query(
        `SELECT 1 FROM team_invitation_mail_outbox WHERE tenant_id=$1 AND invitation_id=$2 AND lease_id=$3
          AND status='sending' AND lease_until>statement_timestamp() FOR UPDATE`,
        key,
      );
      if (lease.rowCount !== 1) return;
      const row = await deliveryDetails(client, delivery);
      const digest = createHash("sha256").update(Buffer.from(delivery.token, "base64url")).digest();
      if (row?.token_digest?.equals(digest) === true) {
        // 只有仍持有未发布明文与本轮租约的执行者可以抹掉摘要并回队。
        await client.query("SELECT set_config('app.team_mail_unpublished_digest',$1,true)", [
          digest.toString("hex"),
        ]);
        const cleared = await client.query(
          "UPDATE team_link_invitations SET token_digest=NULL WHERE tenant_id=$1 AND id=$2 AND token_digest=$3",
          [delivery.tenant_id, delivery.invitation_id, digest],
        );
        if (cleared.rowCount === 1) {
          const requeued = await client.query(
            `UPDATE team_invitation_mail_outbox SET status='queued',lease_id=NULL,lease_until=NULL
              WHERE tenant_id=$1 AND invitation_id=$2 AND lease_id=$3 AND status='sending'`,
            key,
          );
          if (requeued.rowCount !== 1) throw new Error("团队邀请投递回队丢失租约");
          return;
        }
      }
      await client.query(
        `UPDATE team_invitation_mail_outbox SET status='failed',lease_id=NULL,lease_until=NULL
          WHERE tenant_id=$1 AND invitation_id=$2 AND lease_id=$3 AND status='sending'`,
        key,
      );
    });
  }

  private async settle(delivery: PreparedMail, status: IdentityMailDelivery) {
    await withTransaction(this.pool, async (client) => {
      // 结算不启动新邮件。即使已关停，仍保留此前 SMTP 的确定/未知结果。
      await selectDeliveryScope(client, delivery, delivery.leaseId);
      await client.query(
        `UPDATE team_invitation_mail_outbox SET status=$4,lease_id=NULL,lease_until=NULL
          WHERE tenant_id=$1 AND invitation_id=$2 AND lease_id=$3 AND status='sending'`,
        [delivery.tenant_id, delivery.invitation_id, delivery.leaseId, status],
      );
    });
  }
}
