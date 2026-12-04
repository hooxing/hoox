import { createHash } from "node:crypto";
import { tenantId } from "@hoox/domain";
import {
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
} from "./pg-user-app-features.js";
import { withTenantTransaction, withTransaction } from "./postgres.js";

export class PgSandboxResourceVolumes {
  constructor(private readonly pool: Pool) {}

  async register(scope: ExecutionScope, historyEnabled: boolean): Promise<string> {
    return withTenantTransaction(this.pool, scope, async (client) => {
      await requireTeamTenantRuntime(client, scope.tenantId, false);
      await lockUserAppFeatures(client, ["cloudDrive", "skillCenter"], "shared");
      const { generation, skillCenter } = await readSandboxResourceAccess(client);
      const packages = skillCenter ? null : await readRunAgentSkillPackages(client, scope);
      const key = createHash("sha256")
        .update(
          JSON.stringify([scope.tenantId, scope.threadId, generation, historyEnabled, packages]),
        )
        .digest("hex");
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
