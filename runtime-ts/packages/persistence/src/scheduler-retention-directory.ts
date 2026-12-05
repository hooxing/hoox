import { type Pool, withTransaction } from "./postgres.js";

export async function listSchedulerRetentionTenants(directory: Pool): Promise<readonly string[]> {
  const result = await withTransaction(
    directory,
    (client) =>
      client.query<{ readonly tenant_id: string }>(
        "SELECT tenant_id FROM scheduler_retention_tenants ORDER BY tenant_id",
      ),
    { readOnly: true },
  );
  return result.rows.map((row) => row.tenant_id);
}
