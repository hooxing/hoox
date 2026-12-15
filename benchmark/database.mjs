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

export async function bootstrapDatabase(connectionString, secret) {
  const admin = createPostgresPool({ connectionString });
  const security = { schema: "agent_runtime" };
  const credentials = [];
  const environment = { DATABASE_SCHEMA: security.schema };
  for (const [property, roleKey, urlKey] of roles) {
    const role = `bench_${roleKey.toLowerCase().slice(9, -5)}`;
    const password = secret();
    security[property] = role;
    credentials.push({ role, password });
    environment[roleKey] = role;
    const url = new URL(connectionString);
    url.username = role;
    url.password = password;
    environment[urlKey] = url.href;
  }
  let pgVersion;
  let postgresCommitTimestamps;
  try {
    const {
      rows: [settings],
    } = await admin.query(
      `SELECT current_setting('server_version') AS version,
              current_setting('track_commit_timestamp') = 'on' AS "commitTimestamps"`,
    );
    pgVersion = settings.version;
    postgresCommitTimestamps = settings.commitTimestamps;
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
    return { environment, apiKey, pgVersion, migrationVersion, postgresCommitTimestamps };
  } finally {
    await persistence.close();
  }
}

export function createDatabaseObserver(connectionString) {
  const pool = createPostgresPool({
    connectionString,
    schema: "agent_runtime",
    applicationName: "hoox-bench-observer",
    maxConnections: 1,
    statementTimeoutMs: 1000,
  });
  const read = (query, values) =>
    withTransaction(pool, (client) => client.query(query, values), { readOnly: true });
  return {
    async connections() {
      const { rows } = await read(`
        SELECT application_name AS name, count(*)::int AS total,
               count(*) FILTER (WHERE state LIKE 'active%' OR state LIKE 'idle in transaction%')::int AS active,
               count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS "waitingLock"
          FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid()
         GROUP BY application_name ORDER BY application_name`);
      return Object.fromEntries(
        rows.map(({ name, total, active, waitingLock }) => [name, { total, active, waitingLock }]),
      );
    },
    async pgStats() {
      const [locksResult, waitEventsResult, dbResult] = await Promise.all([
        read(`SELECT count(*)::int AS "ungrantedLocks" FROM pg_locks WHERE NOT granted`),
        read(`
          SELECT COALESCE(wait_event, 'unknown') AS event, count(*)::int AS count
            FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'
           GROUP BY wait_event
           ORDER BY wait_event`),
        read(`
          SELECT xact_commit::bigint AS "xactCommit",
                 xact_rollback::bigint AS "xactRollback",
                 blks_read::bigint AS "blksRead",
                 blks_hit::bigint AS "blksHit",
                 deadlocks::bigint AS deadlocks
            FROM pg_stat_database
           WHERE datname = current_database()`),
      ]);
      const db = dbResult.rows[0];
      return {
        ungrantedLocks: Number(locksResult.rows[0]?.ungrantedLocks ?? 0),
        lockWaitEvents: Object.fromEntries(
          waitEventsResult.rows.map(({ event, count }) => [event, Number(count)]),
        ),
        database: db
          ? {
              xactCommit: Number(db.xactCommit),
              xactRollback: Number(db.xactRollback),
              blksRead: Number(db.blksRead),
              blksHit: Number(db.blksHit),
              deadlocks: Number(db.deadlocks),
            }
          : null,
      };
    },
    async snapshot() {
      const before = Date.now();
      const { rows } = await read(`
        SELECT extract(epoch FROM statement_timestamp()) * 1000 AS "atMs",
               (SELECT count(*)::int FROM thread_follow_up_queue WHERE state='queued') AS "threadQueueDepth",
               (SELECT extract(epoch FROM statement_timestamp()-min(created_at))*1000
                  FROM thread_follow_up_queue WHERE state='queued') AS "oldestThreadQueuedMs",
               (SELECT count(*)::int FROM run_dispatch_outbox
                 WHERE state='ready' AND next_attempt_at<=statement_timestamp()) AS "readyDispatchDepth",
               (SELECT extract(epoch FROM statement_timestamp()-min(next_attempt_at))*1000
                  FROM run_dispatch_outbox WHERE state='ready' AND next_attempt_at<=statement_timestamp()) AS "oldestReadyDispatchMs",
               (SELECT count(*)::int FROM run_dispatch_outbox
                 WHERE state='ready' AND next_attempt_at>statement_timestamp()) AS "delayedDispatchDepth",
               (SELECT count(*)::int FROM runs WHERE status='running') AS "runningRuns",
               (SELECT count(*)::int FROM run_claims
                 WHERE released_at IS NULL AND expires_at<=statement_timestamp()) AS "expiredClaims",
               (SELECT extract(epoch FROM min(expires_at)-statement_timestamp())*1000
                  FROM run_claims WHERE released_at IS NULL) AS "minClaimSlackMs",
               (SELECT count(DISTINCT (tenant_id,thread_id))::int FROM runs
                 WHERE status IN ('queued','running','waiting')) AS "activeThreads"`);
      const after = Date.now();
      const sample = Object.fromEntries(
        Object.entries(rows[0]).map(([key, value]) => [key, value === null ? null : Number(value)]),
      );
      return {
        ...sample,
        clockDifferenceBoundMs: Math.max(
          Math.abs(sample.atMs - before),
          Math.abs(after - sample.atMs),
        ),
      };
    },
    async runFacts(targets) {
      if (targets.length === 0) return [];
      const { rows } = await read(
        `SELECT target."runId", run.created_at::text AS "createdAt", queue.created_at::text AS "queuedAt",
                queue.activated_at::text AS "activatedAt", dispatch.created_at::text AS "dispatchReadyAt",
                dispatch.dispatch_attempts AS "dispatchAttempts", dispatch.next_attempt_at::text AS "dispatchLatestReadyAt",
                attempts.items AS attempts,
                CASE WHEN current_setting('track_commit_timestamp') = 'on'
                     THEN pg_xact_commit_timestamp(first_event.xmin)::text END AS "firstEventCommittedAt",
                CASE WHEN current_setting('track_commit_timestamp') = 'on'
                     THEN pg_xact_commit_timestamp(first_text.xmin)::text END AS "firstTextCommittedAt"
           FROM jsonb_to_recordset($1) AS target("runId" text, "firstEventAttempt" text,
                "firstEventSequence" bigint, "firstTextAttempt" text, "firstTextSequence" bigint)
           JOIN runs run ON run.id=target."runId"
           LEFT JOIN thread_follow_up_queue queue ON queue.tenant_id=run.tenant_id AND queue.run_id=run.id
           LEFT JOIN run_dispatch_outbox dispatch ON dispatch.tenant_id=run.tenant_id AND dispatch.run_id=run.id
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_build_object('id',attempt_id,'claimedAt',created_at,
                       'finishedAt',finished_at,'status',status) ORDER BY created_at, attempt_id) AS items
               FROM execution_attempts WHERE tenant_id=run.tenant_id AND run_id=run.id
           ) attempts ON true
           LEFT JOIN run_events first_event ON first_event.tenant_id=run.tenant_id
                AND first_event.attempt_id=target."firstEventAttempt" AND first_event.sequence=target."firstEventSequence"
           LEFT JOIN run_events first_text ON first_text.tenant_id=run.tenant_id
                AND first_text.attempt_id=target."firstTextAttempt" AND first_text.sequence=target."firstTextSequence"`,
        [JSON.stringify(targets)],
      );
      return rows;
    },
    close: () => pool.end(),
  };
}
