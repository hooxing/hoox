import {
  createPersonalTenant,
  createUser,
  isoTimestamp,
  membershipId,
  tenantId,
  userId,
} from "@hoox/domain";
import { createApiPersistenceRuntime, createPostgresPool } from "@hoox/persistence/postgres";
import { createApiKeyToken, hashApiKey } from "../runtime-ts/packages/identity/dist/index.js";
import { bootstrapMissingDatabaseRoles } from "../runtime-ts/packages/persistence/dist/database-role-bootstrap.js";
import { migrateUpWithReport } from "../runtime-ts/packages/persistence/dist/migrations.js";
import {
  withTenantTransaction,
  withTransaction,
} from "../runtime-ts/packages/persistence/dist/postgres.js";
import { bootstrapEvaluationRole } from "../runtime-ts/packages/persistence/dist/role-bootstrap.js";

const roles = [
  ["runtimeRole", "DATABASE_RUNTIME_ROLE", "DATABASE_URL"],
  ["migratorRole", "DATABASE_MIGRATOR_ROLE", "MIGRATION_DATABASE_URL"],
  ["skillPublisherRole", "DATABASE_SKILL_PUBLISHER_ROLE", "SKILL_PUBLISHER_DATABASE_URL"],
  ["workerCoordinatorRole", "DATABASE_WORKER_COORDINATOR_ROLE", "DATABASE_WORKER_COORDINATOR_URL"],
  ["teamCoordinatorRole", "DATABASE_TEAM_COORDINATOR_ROLE", "DATABASE_TEAM_COORDINATOR_URL"],
  [
    "trajectoryDirectoryRole",
    "DATABASE_TRAJECTORY_DIRECTORY_ROLE",
    "DATABASE_TRAJECTORY_DIRECTORY_URL",
  ],
  ["adminControlRole", "DATABASE_ADMIN_CONTROL_ROLE", "ADMIN_CONTROL_DATABASE_URL"],
  ["webhookDispatcherRole", "DATABASE_WEBHOOK_DISPATCHER_ROLE", "WEBHOOK_DISPATCHER_DATABASE_URL"],
];

export const integrationIdentity = { userId: "bench-owner", tenantId: "bench-integrations" };

export function readRunAttempts(pool, run) {
  return withTenantTransaction(pool, { tenantId: run.tenantId }, async (client) => {
    const { rows } = await client.query(
      `SELECT status,created_at FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2
       ORDER BY created_at,attempt_id`,
      [run.tenantId, run.id],
    );
    return rows.map((row) => ({ status: row.status, claimedAt: row.created_at.toISOString() }));
  });
}

export async function bootstrapDatabase(port, adminPassword, secret) {
  const urlFor = (role, password) => `postgresql://${role}:${password}@127.0.0.1:${port}/benchmark`;
  const admin = createPostgresPool({ connectionString: urlFor("benchmark_admin", adminPassword) });
  const security = { schema: "agent_runtime" };
  const credentials = [];
  const environment = { DATABASE_SCHEMA: security.schema };
  for (const [property, roleKey, urlKey] of roles) {
    const role = `bench_${roleKey.toLowerCase().slice(9, -5)}`;
    const password = secret();
    security[property] = role;
    credentials.push({ role, password });
    environment[roleKey] = role;
    environment[urlKey] = urlFor(role, password);
  }
  let pgVersion;
  try {
    ({
      rows: [{ server_version: pgVersion }],
    } = await admin.query("SHOW server_version"));
    if (!pgVersion.startsWith("17.")) throw new Error("基准测试要求 PostgreSQL 17");
    await withTransaction(admin, async (client) => {
      await client.query("REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE benchmark FROM PUBLIC");
      await client.query("REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC");
      await bootstrapMissingDatabaseRoles(client, credentials);
      await bootstrapEvaluationRole(client, security.runtimeRole);
      await client.query("CREATE SCHEMA agent_runtime AUTHORIZATION bench_migrator");
    });
  } finally {
    await admin.end();
  }

  const migrator = createPostgresPool({
    connectionString: environment.MIGRATION_DATABASE_URL,
    schema: security.schema,
  });
  let migrationVersion;
  try {
    const report = await migrateUpWithReport(migrator, security);
    migrationVersion = report.records.at(-1)?.version;
  } finally {
    await migrator.end();
  }

  const persistence = createApiPersistenceRuntime({
    connectionString: environment.DATABASE_URL,
    schema: security.schema,
    applicationName: "hoox-bench-provision",
  });
  try {
    const now = isoTimestamp(new Date().toISOString());
    const user = createUser(userId(integrationIdentity.userId), now);
    const personal = createPersonalTenant({
      id: tenantId(integrationIdentity.tenantId),
      owner: user,
      ownerMembershipId: membershipId("bench-membership"),
      createdAt: now,
    });
    const created = await persistence.repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    if (created.outcome !== "created") throw new Error("基准测试身份初始化失败");
    const apiKey = createApiKeyToken();
    await persistence.apiKeys.create({
      scope: { tenantId: personal.tenant.id, userId: user.id },
      createdBy: user.id,
      keyHash: hashApiKey(apiKey),
      prefix: apiKey.slice(0, 16),
      name: "Benchmark",
      scopes: ["threads:create", "threads:read", "runs:create", "runs:read", "end-users:represent"],
      now,
    });
    return { environment, apiKey, pgVersion, migrationVersion };
  } finally {
    await persistence.close();
  }
}
