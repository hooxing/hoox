import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { bytesEqualConstantTime } from "@hoox/domain";
import {
  type AdminCliLoginStatus,
  CLI_DELEGATED_SCOPES,
  type CliDelegatedScope,
} from "@hoox/protocol";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { resolveControlOperatorRole } from "./control-transaction.js";
import { withTransaction } from "./postgres.js";

export type AdminAccessTokenScope = "agent-config:read" | "agent-config:write";

export interface AdminAccessTokenSummary {
  readonly id: string;
  readonly name: string;
  readonly scopes: readonly AdminAccessTokenScope[];
  readonly delegatedScopes?: readonly CliDelegatedScope[];
  readonly createdBy: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  readonly autoRenew: boolean;
  readonly revokedAt: string | null;
  readonly workspaceId?: string;
}

export type AdminAccessTokenStatus = "active" | "expired" | "revoked";

export interface AdminAccessTokenPage {
  readonly items: readonly AdminAccessTokenSummary[];
  readonly nextCursor: string | null;
}

export interface AdminAccessTokenListOptions {
  readonly status?: AdminAccessTokenStatus;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface AdminAccessTokenCredential {
  readonly id: string;
  readonly creatorUserId: string;
  readonly scopes: readonly AdminAccessTokenScope[];
  readonly delegatedScopes?: readonly CliDelegatedScope[];
  readonly auditId: string;
  readonly route: string;
  readonly workspaceId?: string;
}

interface TokenRow extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly scopes: AdminAccessTokenScope[];
  readonly created_by: string;
  readonly created_at: Date | string;
  readonly expires_at: Date | string;
  readonly auto_renew: boolean;
  readonly revoked_at: Date | string | null;
  readonly workspace_id: string | null;
  readonly delegated_scopes?: CliDelegatedScope[];
  readonly last_used_at: Date | string | null;
}

const prefix = "hoox_at_";
const tokenPattern = /^hoox_at_[A-Za-z0-9_-]{43}$/u;
const day = 86_400_000;
const cliRequestLifetimeMs = 10 * 60_000;
const cliCredentialLifetimeMs = 30 * day;
const fixedWorkflowLifetimeMs = 8 * 60 * 60_000;
const cliPollIntervalSeconds = 2;
const cliCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

interface CliLoginRow {
  readonly verification_code: string;
  readonly name: string;
  readonly expires_at: Date | string;
  readonly last_polled_at: Date | string | null;
  readonly approved_by: string | null;
  readonly write_access: boolean | null;
  readonly workspace_id: string | null;
  readonly delegated_scopes: CliDelegatedScope[];
  readonly redeemed_token_id: string | null;
}

function cliProofHash(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}
export class AdminAccessTokenQuotaError extends Error {
  constructor(message = "ADMIN_ACCESS_TOKEN_QUOTA_EXCEEDED") {
    super(message);
  }
}

export interface AdminAccessTokenQuotas {
  readonly perCreator: number;
  readonly global: number;
  readonly listLimit: number;
}

const defaultQuotas: AdminAccessTokenQuotas = { perCreator: 20, global: 1_000, listLimit: 200 };

export class PgAdminAccessTokenRepository {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly quotas: AdminAccessTokenQuotas = defaultQuotas,
  ) {}

  async create(
    creatorUserId: string,
    input: {
      readonly name: string;
      readonly scopes: readonly AdminAccessTokenScope[];
      readonly expiresAt?: string;
      readonly workspaceId?: string;
    },
  ): Promise<{ readonly token: string; readonly accessToken: AdminAccessTokenSummary }> {
    const name = input.name.trim();
    if (name.length < 1 || name.length > 120) throw new TypeError("INVALID_TOKEN_NAME");
    if (input.scopes.length < 1 || input.scopes.length > 2) throw new TypeError("INVALID_SCOPES");
    const scopes = [...new Set(input.scopes)];
    if (scopes.some((scope) => scope !== "agent-config:read" && scope !== "agent-config:write"))
      throw new TypeError("INVALID_SCOPES");
    if (scopes.includes("agent-config:write") && !scopes.includes("agent-config:read"))
      scopes.push("agent-config:read");
    const now = this.now();
    const autoRenew = input.expiresAt === undefined;
    const expiresAt =
      input.expiresAt === undefined
        ? new Date(now.valueOf() + cliCredentialLifetimeMs)
        : new Date(input.expiresAt);
    if (
      Number.isNaN(expiresAt.valueOf()) ||
      expiresAt <= now ||
      expiresAt.valueOf() > now.valueOf() + 365 * day
    ) {
      throw new TypeError("INVALID_TOKEN_EXPIRATION");
    }
    const token = `${prefix}${randomBytes(32).toString("base64url")}`;
    const accessToken = await withTransaction(this.pool, async (client) => {
      if (
        input.workspaceId !== undefined &&
        (!scopes.includes("agent-config:write") ||
          (!autoRenew && expiresAt.valueOf() > now.valueOf() + fixedWorkflowLifetimeMs) ||
          !(await this.checkWorkspace(client, creatorUserId, input.workspaceId)))
      ) {
        throw new TypeError("INVALID_WORKFLOW_WORKSPACE");
      }
      return this.issue(
        client,
        creatorUserId,
        token,
        name,
        scopes,
        now,
        expiresAt,
        autoRenew,
        input.workspaceId,
      );
    });
    return { token, accessToken };
  }

  private async issue(
    client: PoolClient,
    creatorUserId: string,
    token: string,
    name: string,
    scopes: readonly AdminAccessTokenScope[],
    now: Date,
    expiresAt: Date,
    autoRenew: boolean,
    workspaceId?: string,
    delegatedScopes: readonly CliDelegatedScope[] = [],
  ): Promise<AdminAccessTokenSummary> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('hoox_admin_access_token_quota',0))",
    );
    const counts = await client.query<{
      readonly creator_count: string;
      readonly global_count: string;
    }>(
      `SELECT count(*) FILTER (WHERE created_by=$1)::text AS creator_count,
              count(*)::text AS global_count
         FROM admin_access_tokens token
         JOIN admin_access_token_lifetimes lifetime USING (id)
        WHERE token.revoked_at IS NULL AND lifetime.expires_at > $2`,
      [creatorUserId, now],
    );
    if (
      Number(counts.rows[0]?.creator_count ?? 0) >= this.quotas.perCreator ||
      Number(counts.rows[0]?.global_count ?? 0) >= this.quotas.global
    ) {
      throw new AdminAccessTokenQuotaError(
        `最多可为每位创建者保留 ${this.quotas.perCreator} 个有效访问令牌，平台最多保留 ${this.quotas.global} 个。请在后台撤销不用的令牌后重试。`,
      );
    }
    const salt = randomBytes(16);
    const result = await client.query<TokenRow>(
      `INSERT INTO admin_access_tokens
         (id,name,scopes,created_by,token_prefix,token_salt,token_hash,created_at,expires_at,auto_renew,
          workspace_id,workflow_proof_hash,delegated_scopes)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING id,name,scopes,created_by,created_at,expires_at,auto_renew,revoked_at,last_used_at,
         workspace_id,delegated_scopes`,
      [
        randomUUID(),
        name,
        scopes,
        creatorUserId,
        token.slice(0, 16),
        salt,
        hashToken(salt, token),
        now,
        expiresAt,
        autoRenew,
        workspaceId ?? null,
        workspaceId === undefined ? null : cliProofHash(token),
        delegatedScopes,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("ADMIN_ACCESS_TOKEN_CREATE_FAILED");
    return summarize(row);
  }

  async startCliLogin(proofHash: string, name: string) {
    const now = this.now();
    const proof = Buffer.from(proofHash, "hex");
    const expiresAt = new Date(now.valueOf() + cliRequestLifetimeMs);
    return withTransaction(this.pool, async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('hoox_admin_cli_login_quota',0))",
      );
      await client.query("DELETE FROM admin_cli_login_requests WHERE expires_at <= $1", [now]);
      const existing = await client.query<CliLoginRow>(
        "SELECT verification_code,expires_at FROM admin_cli_login_requests WHERE proof_hash=$1",
        [proof],
      );
      let row = existing.rows[0];
      if (!row) {
        const count = await client.query<{ total: string }>(
          "SELECT count(*)::text AS total FROM admin_cli_login_requests",
        );
        if (Number(count.rows[0]?.total) >= 1000) throw new AdminAccessTokenQuotaError();
        const code = Array.from(
          { length: 8 },
          () => cliCodeAlphabet[randomInt(cliCodeAlphabet.length)],
        ).join("");
        const inserted = await client.query<CliLoginRow>(
          `INSERT INTO admin_cli_login_requests(proof_hash,verification_code,name,created_at,expires_at)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT(verification_code) DO NOTHING
            RETURNING verification_code,expires_at`,
          [proof, code, name.trim(), now, expiresAt],
        );
        row = inserted.rows[0];
      }
      if (!row) throw new AdminAccessTokenQuotaError();
      return {
        code: row.verification_code,
        expiresAt: new Date(row.expires_at).toISOString(),
        intervalSeconds: cliPollIntervalSeconds,
      };
    });
  }

  async readCliLogin(code: string) {
    const result = await this.pool.query<CliLoginRow>(
      `SELECT name,expires_at FROM admin_cli_login_requests
        WHERE verification_code=$1 AND expires_at > $2 AND approved_by IS NULL`,
      [code, this.now()],
    );
    const row = result.rows[0];
    return row && { name: row.name, expiresAt: new Date(row.expires_at).toISOString() };
  }

  private async checkWorkspace(client: PoolClient, actor: string, workspaceId: string) {
    if ((await resolveControlOperatorRole(client, actor)) !== "admin") return false;
    return (
      (
        await client.query(
          "SELECT 1 FROM user_accounts WHERE user_id=$1 AND personal_tenant_id=$2 AND status='active'",
          [actor, workspaceId],
        )
      ).rowCount === 1
    );
  }

  personalWorkspace(actor: string) {
    return withTransaction(this.pool, async (client) => {
      if ((await resolveControlOperatorRole(client, actor)) !== "admin") return undefined;
      const result = await client.query<{ tenant_id: string }>(
        "SELECT personal_tenant_id AS tenant_id FROM user_accounts WHERE user_id=$1 AND status='active'",
        [actor],
      );
      return result.rows[0]?.tenant_id;
    });
  }

  async allowsWorkflowObjects(
    actor: string,
    workspaceId: string,
    ids: readonly string[],
    suiteId?: string,
  ) {
    return withTransaction(this.pool, async (client) => {
      if (!(await this.checkWorkspace(client, actor, workspaceId))) return false;
      if (ids.length > 0) {
        const found = await client.query(
          "SELECT id FROM agent_definitions WHERE id=ANY($1::text[]) AND cli_workspace_id=$2",
          [[...new Set(ids)], workspaceId],
        );
        if (found.rowCount !== new Set(ids).size) return false;
      }
      if (suiteId === undefined) return true;
      const suite = await client.query(
        "SELECT id FROM agent_evaluation_suites WHERE id=$1 AND (cli_workspace_id IS NULL OR cli_workspace_id=$2)",
        [suiteId, workspaceId],
      );
      return suite.rowCount === 1;
    });
  }

  async approveCliLogin(
    actor: string,
    code: string,
    writeAccess: boolean,
    workspaceId?: string,
    delegatedScopes: readonly CliDelegatedScope[] = [],
  ) {
    if (
      new Set(delegatedScopes).size !== delegatedScopes.length ||
      delegatedScopes.some((scope) => !CLI_DELEGATED_SCOPES.includes(scope)) ||
      (delegatedScopes.length > 0 && workspaceId === undefined)
    )
      return false;
    const now = this.now();
    return withTransaction(this.pool, async (client) => {
      if ((await resolveControlOperatorRole(client, actor)) !== "admin") return false;
      if (
        workspaceId !== undefined &&
        (!writeAccess || !(await this.checkWorkspace(client, actor, workspaceId)))
      )
        return false;
      const result = await client.query(
        `UPDATE admin_cli_login_requests SET approved_by=$1,approved_at=$3,write_access=$4,workspace_id=$5,delegated_scopes=$6
          WHERE verification_code=$2 AND expires_at > $3 AND approved_by IS NULL`,
        [actor, code, now, writeAccess, workspaceId ?? null, delegatedScopes],
      );
      return result.rowCount === 1;
    });
  }

  async redeemCliLogin(token: string): Promise<AdminCliLoginStatus> {
    return withTransaction(this.pool, async (client) => {
      const now = this.now();
      const proof = cliProofHash(token);
      const result = await client.query<CliLoginRow>(
        `SELECT expires_at,last_polled_at,approved_by,write_access,redeemed_token_id,name,workspace_id,delegated_scopes
          FROM admin_cli_login_requests WHERE proof_hash=$1 FOR UPDATE`,
        [proof],
      );
      const row = result.rows[0];
      if (!row || new Date(row.expires_at) <= now) return { status: "expired" };
      if (
        row.last_polled_at !== null &&
        now.valueOf() - new Date(row.last_polled_at).valueOf() < cliPollIntervalSeconds * 1_000
      ) {
        return { status: "slow_down" };
      }
      await client.query(
        "UPDATE admin_cli_login_requests SET last_polled_at=$2 WHERE proof_hash=$1",
        [proof, now],
      );
      if (!row.approved_by) return { status: "pending" };
      if ((await resolveControlOperatorRole(client, row.approved_by)) !== "admin")
        return { status: "expired" };
      if (row.redeemed_token_id) {
        const previous = await this.readLifetime(row.redeemed_token_id, client);
        return previous ? { status: "authorized", ...previous } : { status: "expired" };
      }
      const expiresAt = new Date(now.valueOf() + cliCredentialLifetimeMs);
      const scopes: AdminAccessTokenScope[] = row.write_access
        ? ["agent-config:read", "agent-config:write"]
        : ["agent-config:read"];
      const credential = await this.issue(
        client,
        row.approved_by,
        token,
        row.name,
        scopes,
        now,
        expiresAt,
        true,
        row.workspace_id ?? undefined,
        row.delegated_scopes,
      );
      await client.query(
        "UPDATE admin_cli_login_requests SET redeemed_token_id=$2 WHERE proof_hash=$1",
        [proof, credential.id],
      );
      await client.query(
        `INSERT INTO admin_access_token_audits(audit_id,token_id,creator_user_id,route,result)
          VALUES($1,$2,$3,'POST /v1/admin/control/cli-login/redeem','scope_allowed')`,
        [randomUUID(), credential.id, row.approved_by],
      );
      return { status: "authorized", expiresAt: credential.expiresAt, autoRenew: true };
    });
  }

  async list(options: AdminAccessTokenListOptions = {}): Promise<AdminAccessTokenPage> {
    const status = options.status ?? "active";
    if (status !== "active" && status !== "expired" && status !== "revoked")
      throw new TypeError("INVALID_TOKEN_STATUS");
    const limit = Math.min(
      Math.max(1, options.limit ?? this.quotas.listLimit),
      this.quotas.listLimit,
      200,
    );
    const cursor = options.cursor === undefined ? undefined : decodeCursor(options.cursor);
    const cursorFilter =
      cursor === undefined ? "" : "AND (created_at,id) < ($4::timestamptz,$5::uuid)";
    const parameters: unknown[] = [status, this.now(), limit + 1];
    if (cursor !== undefined) parameters.push(cursor.createdAt, cursor.id);
    const result = await this.pool.query<TokenRow>(
      `SELECT id,name,scopes,created_by,created_at,lifetime.expires_at,revoked_at,
              lifetime.last_used_at,auto_renew,workspace_id,delegated_scopes
         FROM admin_access_tokens
         JOIN admin_access_token_lifetimes lifetime USING (id)
        WHERE CASE $1::text
          WHEN 'active' THEN revoked_at IS NULL AND lifetime.expires_at > $2
          WHEN 'expired' THEN revoked_at IS NULL AND lifetime.expires_at <= $2
          WHEN 'revoked' THEN revoked_at IS NOT NULL
        END
        ${cursorFilter}
        ORDER BY created_at DESC,id DESC LIMIT $3`,
      parameters,
    );
    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const last = rows.at(-1);
    return {
      items: rows.map(summarize),
      nextCursor: hasMore && last ? encodeCursor(last) : null,
    };
  }

  async revoke(id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE admin_access_tokens SET revoked_at=COALESCE(revoked_at,$2)
        WHERE id=$1 AND revoked_at IS NULL`,
      [id, this.now()],
    );
    return result.rowCount === 1;
  }

  async authenticate(
    token: string,
    route: string,
  ): Promise<AdminAccessTokenCredential | undefined> {
    if (!tokenPattern.test(token)) return undefined;
    return withTransaction(this.pool, async (client) => {
      const row = await this.findByToken(client, token);
      if (!row) return undefined;
      const now = this.now();
      const usable = row.revoked_at === null && new Date(row.expires_at) > now;
      const auditId = randomUUID();
      if (!usable) {
        await client.query(
          `INSERT INTO admin_access_token_audits(audit_id,token_id,creator_user_id,route,result)
           VALUES($1,$2,$3,$4,'credential_rejected')`,
          [auditId, row.id, row.created_by, route.slice(0, 512)],
        );
      }
      if (usable && !row.auto_renew) {
        await client.query(
          `UPDATE admin_access_tokens
              SET last_used_at=$2::timestamptz,last_use_audited_at=$2::timestamptz
            WHERE id=$1 AND revoked_at IS NULL AND expires_at > $2 AND (last_use_audited_at IS NULL OR
              last_use_audited_at < $2::timestamptz - interval '5 minutes')`,
          [row.id, now],
        );
      }
      if (!usable) return undefined;
      return {
        id: row.id,
        creatorUserId: row.created_by,
        scopes: row.scopes,
        ...(row.delegated_scopes?.length ? { delegatedScopes: row.delegated_scopes } : {}),
        auditId,
        ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
        route: route.slice(0, 512),
      };
    });
  }

  private async findByToken(client: PoolClient, token: string) {
    const result = await client.query<
      TokenRow & { readonly token_salt: Buffer; readonly token_hash: Buffer }
    >(
      `SELECT id,scopes,created_by,lifetime.expires_at,revoked_at,auto_renew,workspace_id,
              delegated_scopes,token_salt,token_hash
         FROM admin_access_tokens
         JOIN admin_access_token_lifetimes lifetime USING (id)
        WHERE token_prefix=$1`,
      [token.slice(0, 16)],
    );
    return result.rows.find((candidate) =>
      bytesEqualConstantTime(candidate.token_hash, hashToken(candidate.token_salt, token)),
    );
  }

  /**
   * 凭据撤销自己。目标只由出示的令牌决定；不检查作用域和创建者角色，因为撤销只会收窄权限。
   * 审计记在凭据所属的管理员名下，本来就失效的凭据不改写状态。
   */
  async revokeSelf(token: string, route: string): Promise<"revoked" | "inactive"> {
    if (!tokenPattern.test(token)) return "inactive";
    return withTransaction(this.pool, async (client) => {
      const row = await this.findByToken(client, token);
      if (!row) return "inactive";
      const now = this.now();
      const usable = row.revoked_at === null && new Date(row.expires_at) > now;
      const revoked =
        usable &&
        (
          await client.query(
            "UPDATE admin_access_tokens SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL",
            [row.id, now],
          )
        ).rowCount === 1;
      await client.query(
        `INSERT INTO admin_access_token_audits(audit_id,token_id,creator_user_id,route,result)
          VALUES($1,$2,$3,$4,$5)`,
        [
          randomUUID(),
          row.id,
          row.created_by,
          route.slice(0, 512),
          revoked ? "scope_allowed" : "credential_rejected",
        ],
      );
      return revoked ? "revoked" : "inactive";
    });
  }

  async readLifetime(id: string, database: Pool | PoolClient = this.pool) {
    const result = await database.query<Pick<TokenRow, "expires_at" | "auto_renew">>(
      `SELECT lifetime.expires_at,token.auto_renew FROM admin_access_tokens token
        JOIN admin_access_token_lifetimes lifetime USING (id)
        WHERE token.id=$1 AND token.revoked_at IS NULL AND lifetime.expires_at > $2`,
      [id, this.now()],
    );
    const row = result.rows[0];
    return row && { expiresAt: new Date(row.expires_at).toISOString(), autoRenew: row.auto_renew };
  }

  async finishUse(credential: AdminAccessTokenCredential, scopeAllowed: boolean): Promise<boolean> {
    const result = await this.pool.query<{ usable: boolean }>(
      `WITH active AS (
         SELECT token.auto_renew FROM admin_access_tokens token
         JOIN admin_access_token_lifetimes lifetime USING (id)
         WHERE $5::boolean AND token.id=$2 AND token.revoked_at IS NULL AND lifetime.expires_at > $6
       )
       INSERT INTO admin_access_token_audits(audit_id,token_id,creator_user_id,route,result,used_at)
       VALUES($1,$2,$3,$4,
         CASE WHEN NOT $5 THEN 'scope_denied'
              WHEN EXISTS (SELECT 1 FROM active) THEN 'scope_allowed'
              ELSE 'credential_rejected' END,
         CASE WHEN (SELECT auto_renew FROM active) THEN $6 END)
       RETURNING result='scope_allowed' AS usable`,
      [
        credential.auditId,
        credential.id,
        credential.creatorUserId,
        credential.route,
        scopeAllowed,
        this.now(),
      ],
    );
    return result.rows[0]?.usable === true;
  }
}

export function isAdminAccessToken(value: string): boolean {
  return tokenPattern.test(value);
}

function hashToken(salt: Uint8Array, token: string): Buffer {
  return createHash("sha256").update(salt).update(token, "utf8").digest();
}

function summarize(row: TokenRow): AdminAccessTokenSummary {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes,
    ...(row.delegated_scopes?.length ? { delegatedScopes: row.delegated_scopes } : {}),
    ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: row.last_used_at === null ? null : new Date(row.last_used_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    autoRenew: row.auto_renew,
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  };
}

function encodeCursor(row: Pick<TokenRow, "created_at" | "id">): string {
  return Buffer.from(
    JSON.stringify({ createdAt: new Date(row.created_at).toISOString(), id: row.id }),
  ).toString("base64url");
}

function decodeCursor(value: string): { readonly createdAt: string; readonly id: string } {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (
      typeof decoded === "object" &&
      decoded !== null &&
      "createdAt" in decoded &&
      typeof decoded.createdAt === "string" &&
      Number.isFinite(Date.parse(decoded.createdAt)) &&
      "id" in decoded &&
      typeof decoded.id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(decoded.id)
    ) {
      return { createdAt: new Date(decoded.createdAt).toISOString(), id: decoded.id };
    }
  } catch {
    throw new TypeError("INVALID_TOKEN_CURSOR");
  }
  throw new TypeError("INVALID_TOKEN_CURSOR");
}
