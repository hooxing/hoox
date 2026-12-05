import type { Pool } from "pg";

export async function listSchedulerRetentionTenants(directory: Pool): Promise<readonly string[]> {
  const result = await directory.query<{ readonly tenant_id: string }>(
    "SELECT tenant_id FROM scheduler_retention_tenants ORDER BY tenant_id",
  );
  return result.rows.map((row) => row.tenant_id);
}
