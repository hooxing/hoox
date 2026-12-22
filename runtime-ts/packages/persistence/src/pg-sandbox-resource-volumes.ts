import { randomBytes } from "node:crypto";
import { digestCanonical, tenantId } from "@hoox/domain";
import {
  E2B_RESOURCE_GRANT_NAME_PATTERN,
  SCOPED_RESOURCE_VOLUME_NAME_PATTERN,
  type ScopedResourceVolumeAccess,
} from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { Pool } from "pg";
import { readRunAgentSkillPackages } from "./pg-skill-filesystem.js";
import {
  lockUserAppFeatures,
  readSandboxResourceAccess,
  requireTeamTenantRuntime,
  teamTenantRuntimeEnabled,
} from "./pg-user-app-features.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

export class PgSandboxResourceVolumes {
  constructor(private readonly pool: Pool) {}

  async registerE2BEgress(input: {
    readonly scope: ExecutionScope;
    readonly sessionId: string;
    readonly sandboxId: string;
    readonly historyEnabled: boolean;
  }): Promise<string | undefined> {
    const { scope, sessionId, sandboxId, historyEnabled } = input;
    return withTenantTransaction(this.pool, scope, async (client) => {
      await requireTeamTenantRuntime(client, scope.tenantId, false);
      await lockUserAppFeatures(client, ["teams", "cloudDrive", "skillCenter"], "shared");
      const { generation, cloudDrive, skillCenter } = await readSandboxResourceAccess(client);
      if (!cloudDrive && !skillCenter) return undefined;
      const eligible = await client.query<{ authorized_user_id: string | null }>(
        `SELECT COALESCE(snapshot.user_id,thread.created_by_user_id) AS authorized_user_id
           FROM thread_sandbox_sessions session
         JOIN thread_sandbox_leases lease USING (tenant_id,session_id)
         JOIN threads thread ON thread.tenant_id=session.tenant_id AND thread.id=session.thread_id
         JOIN tenants tenant ON tenant.id=session.tenant_id
         LEFT JOIN run_skill_snapshots snapshot ON snapshot.tenant_id=lease.tenant_id AND snapshot.run_id=lease.run_id
         WHERE session.tenant_id=$1 AND session.thread_id=$2 AND session.workspace_id=$3
           AND session.session_id=$4 AND session.provider_sandbox_id=$5
           AND session.provider_key='e2b' AND session.state='running'
           AND split_part(session.resource_policy_key,':',3)=$6
           AND lease.run_id=$7 AND lease.released_at IS NULL AND lease.expires_at > clock_timestamp()
           AND (tenant.kind<>'team' OR EXISTS (
             SELECT 1 FROM memberships member WHERE member.tenant_id=session.tenant_id
               AND member.user_id=COALESCE(snapshot.user_id,thread.created_by_user_id) AND member.status='active'
           ))`,
        [
          scope.tenantId,
          scope.threadId,
          scope.workspaceId,
          sessionId,
          sandboxId,
          generation,
          scope.runId,
        ],
      );
      const binding = eligible.rows[0];
      if (binding === undefined) return undefined;
      await client.query(
        `INSERT INTO e2b_resourcefs_grants (name,tenant_id,session_id,provider_sandbox_id,generation,history_enabled,authorized_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,session_id) DO NOTHING`,
        [
          `rfs4-${randomBytes(32).toString("hex")}`,
          scope.tenantId,
          sessionId,
          sandboxId,
          generation,
          historyEnabled,
          binding.authorized_user_id,
        ],
      );
      const result = await client.query<{ name: string }>(
        `SELECT name FROM e2b_resourcefs_grants WHERE tenant_id=$1 AND session_id=$2
          AND provider_sandbox_id=$3 AND generation=$4 AND history_enabled=$5
          AND authorized_user_id IS NOT DISTINCT FROM $6 AND revoked_at IS NULL`,
        [
          scope.tenantId,
          sessionId,
          sandboxId,
          generation,
          historyEnabled,
          binding.authorized_user_id,
        ],
      );
      return result.rows[0]?.name;
    });
  }

  async revokeE2BEgress(tenantId: ExecutionScope["tenantId"], sessionId: string): Promise<void> {
    await withTenantTransaction(this.pool, { tenantId }, async (client) => {
      await client.query(
        `UPDATE e2b_resourcefs_grants SET revoked_at=clock_timestamp()
          WHERE tenant_id=$1 AND session_id=$2 AND revoked_at IS NULL`,
        [tenantId, sessionId],
      );
    });
  }

  async resolveE2BEgress(
    name: string,
  ): Promise<(ScopedResourceVolumeAccess & { readonly skillCenter: boolean }) | undefined> {
    if (!E2B_RESOURCE_GRANT_NAME_PATTERN.test(name)) return undefined;
    return withTransaction(
      this.pool,
      async (client) => {
        await lockUserAppFeatures(client, ["teams", "cloudDrive", "skillCenter"], "shared");
        const { generation, cloudDrive, skillCenter } = await readSandboxResourceAccess(client);
        await client.query("SELECT set_config('app.e2b_resourcefs_grant_name',$1,true)", [name]);
        const grant = (
          await client.query<{
            tenant_id: string;
            session_id: string;
            provider_sandbox_id: string;
            history_enabled: boolean;
            authorized_user_id: string | null;
          }>(
            `SELECT tenant_id,session_id,provider_sandbox_id,history_enabled,authorized_user_id FROM e2b_resourcefs_grants
          WHERE name=$1 AND generation=$2 AND revoked_at IS NULL`,
            [name, generation],
          )
        ).rows[0];
        if (grant === undefined) return undefined;
        const tenant = tenantId(grant.tenant_id);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        if (!(await teamTenantRuntimeEnabled(client, tenant, false))) return undefined;
        const session = (
          await client.query<{ thread_id: string }>(
            `SELECT session.thread_id FROM thread_sandbox_sessions session
         JOIN thread_sandbox_leases lease USING (tenant_id,session_id)
         JOIN threads thread ON thread.tenant_id=session.tenant_id AND thread.id=session.thread_id
         JOIN tenants tenant ON tenant.id=session.tenant_id
         LEFT JOIN run_skill_snapshots snapshot ON snapshot.tenant_id=lease.tenant_id AND snapshot.run_id=lease.run_id
         WHERE session.tenant_id=$1 AND session.session_id=$2 AND session.provider_sandbox_id=$3
           AND session.provider_key='e2b' AND session.state='running'
           AND lease.released_at IS NULL AND lease.expires_at > clock_timestamp()
           AND COALESCE(snapshot.user_id,thread.created_by_user_id) IS NOT DISTINCT FROM $4
           AND (tenant.kind<>'team' OR EXISTS (
             SELECT 1 FROM memberships member WHERE member.tenant_id=session.tenant_id
               AND member.user_id=$4 AND member.status='active'
           ))`,
            [tenant, grant.session_id, grant.provider_sandbox_id, grant.authorized_user_id],
          )
        ).rows[0];
        return session === undefined
          ? undefined
          : {
              tenantId: tenant,
              threadId: session.thread_id,
              cloudDrive,
              skillCenter,
              historyEnabled: grant.history_enabled,
            };
      },
      { readOnly: true },
    );
  }

  async register(scope: ExecutionScope, historyEnabled: boolean): Promise<string> {
    return withTenantTransaction(this.pool, scope, async (client) => {
      await requireTeamTenantRuntime(client, scope.tenantId, false);
      await lockUserAppFeatures(client, ["cloudDrive", "skillCenter"], "shared");
      const { generation, skillCenter } = await readSandboxResourceAccess(client);
      const packages = skillCenter ? null : await readRunAgentSkillPackages(client, scope);
      const key = digestCanonical([
        scope.tenantId,
        scope.threadId,
        generation,
        historyEnabled,
        packages,
      ]);
      const name = `rfs3-${key}`;
      const found = await client.query(
        `SELECT 1 FROM run_execution_inputs WHERE tenant_id=$1 AND thread_id=$2 AND run_id=$3
          AND workspace_id=$4 AND root_run_id=$5`,
        [scope.tenantId, scope.threadId, scope.runId, scope.workspaceId, scope.rootRunId],
      );
      if (found.rowCount !== 1) throw new Error("ResourceFS 卷的 Run 范围无效");
      await client.query(
        `INSERT INTO sandbox_resource_volumes
        (name,tenant_id,thread_id,run_id,generation,history_enabled)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (name) DO NOTHING`,
        [name, scope.tenantId, scope.threadId, scope.runId, generation, historyEnabled],
      );
      return name;
    });
  }

  async resolve(name: string): Promise<ScopedResourceVolumeAccess | undefined> {
    if (!SCOPED_RESOURCE_VOLUME_NAME_PATTERN.test(name)) return undefined;
    return withTransaction(
      this.pool,
      async (client) => {
        await lockUserAppFeatures(client, ["teams", "cloudDrive", "skillCenter"], "shared");
        const { generation, cloudDrive, skillCenter } = await readSandboxResourceAccess(client);
        await client.query("SELECT set_config('app.resource_volume_name',$1,true)", [name]);
        const {
          rows: [row],
        } = await client.query<{
          tenant_id: string;
          thread_id: string;
          run_id: string;
          history_enabled: boolean;
        }>(
          `SELECT tenant_id,thread_id,run_id,history_enabled FROM sandbox_resource_volumes
          WHERE name=$1 AND generation=$2`,
          [name, generation],
        );
        if (!row) return undefined;
        const scope = {
          tenantId: tenantId(row.tenant_id),
          threadId: row.thread_id,
          runId: row.run_id,
        };
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [scope.tenantId]);
        await requireTeamTenantRuntime(client, scope.tenantId, false);
        return {
          tenantId: scope.tenantId,
          threadId: scope.threadId,
          cloudDrive,
          historyEnabled: row.history_enabled,
          ...(skillCenter
            ? {}
            : { agentSkillPackages: await readRunAgentSkillPackages(client, scope) }),
        };
      },
      { readOnly: true },
    );
  }
}
