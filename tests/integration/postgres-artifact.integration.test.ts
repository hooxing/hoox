import { randomBytes, randomUUID } from "node:crypto";
import {
  isoTimestamp,
  resourceVersionId,
  runId,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { enqueueThreadFollowUp } from "../../runtime-ts/packages/persistence/src/pg-thread-run-queue.js";
import {
  createPostgresPool,
  type Pool,
  type PoolClient,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import { loadPostgreSqlMigrationContract } from "./postgres-migration-contract.js";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0)
    throw new Error(`Artifact PG 集成测试缺少 ${name}`);
  return value;
}

const bootstrapUrl = required("DATABASE_BOOTSTRAP_URL");
const runtimeUrl = required("DATABASE_URL");
const migrationUrl = new URL(required("MIGRATION_DATABASE_URL"));
const runtimeRole = required("DATABASE_RUNTIME_ROLE");
const configuredMigratorRole = required("DATABASE_MIGRATOR_ROLE");
const databaseName = new URL(bootstrapUrl).pathname.slice(1);
const unique = `${process.pid}_${Date.now().toString(36)}`;
const schema = `it_artifact_${unique}`;
const migratorRole = `it_af_mg_${unique}`;
const migratorPassword = randomBytes(24).toString("hex");
const skillPublisherRole = `it_af_pub_${unique}`;
const skillPublisherPassword = randomBytes(24).toString("hex");
const workerCoordinatorRole = `it_af_coord_${unique}`;
const teamCoordinatorRole = workerCoordinatorRole.replace("_coord_", "_team_");
const adminControlRole = workerCoordinatorRole.replace("_coord_", "_control_");
const workerCoordinatorPassword = randomBytes(24).toString("hex");
const teamCoordinatorPassword = randomBytes(24).toString("hex");
const adminControlPassword = randomBytes(24).toString("hex");
if (migrationUrl.username !== configuredMigratorRole) throw new Error("迁移角色配置不一致");
migrationUrl.username = migratorRole;
migrationUrl.password = migratorPassword;
const migrationSecurity = {
  runtimeRole,
  migratorRole,
  skillPublisherRole,
  workerCoordinatorRole,
  teamCoordinatorRole,
  adminControlRole,
  schema,
} as const;

const ids = {
  tenant: tenantId(`artifact_tenant_${unique}`),
  user: userId(`artifact_user_${unique}`),
  thread: threadId(`artifact_thread_${unique}`),
  run: runId(`artifact_run_${unique}`),
  workspace: workspaceId(`artifact_workspace_${unique}`),
  attempt: `artifact_attempt_${unique}`,
  resource: `artifact_resource_${unique}`,
  version: resourceVersionId(`artifact_version_${unique}`),
};
const other = {
  tenant: tenantId(`artifact_other_tenant_${unique}`),
  user: userId(`artifact_other_user_${unique}`),
};
const expiresAt = isoTimestamp("2099-07-28T01:00:00.000Z");
let admin!: Pool;
let migrator!: Pool;
let runtime!: Pool;
let experienceRepository!: PgRunExperienceReadRepository;

async function seedAdditionalExecution(
  label: string,
  queue = false,
): Promise<{
  run: ReturnType<typeof runId>;
  thread: ReturnType<typeof threadId>;
  workspace: ReturnType<typeof workspaceId>;
  attempt: string;
}> {
  const thread = threadId(`artifact_${label}_thread_${unique}`);
  const run = runId(`artifact_${label}_run_${unique}`);
  const workspace = workspaceId(`artifact_${label}_workspace_${unique}`);
  const attempt = `artifact_${label}_attempt_${unique}`;
  await withTenantTransaction(
    runtime,
    { tenantId: ids.tenant, userId: ids.user },
    async (client) => {
      await client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,'active',clock_timestamp(),clock_timestamp())`,
        [ids.tenant, thread, ids.user, `Artifact ${label}`],
      );
      await client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,clock_timestamp(),clock_timestamp())`,
        [ids.tenant, run, thread, queue ? "queued" : "running"],
      );
      await client.query(
        `INSERT INTO workspaces(tenant_id,id,thread_id,lease_epoch,created_at,updated_at)
         VALUES($1,$2,$3,1,clock_timestamp(),clock_timestamp())`,
        [ids.tenant, workspace, thread],
      );
      if (queue) {
        const digest = "9".repeat(64);
        await enqueueThreadFollowUp(client, {
          tenantId: ids.tenant,
          threadId: thread,
          runId: run,
          clientRequestId: label,
          requestDigest: digest,
          inputText: "artifact-extra",
          inputDigest: digest,
        });
        await client.query("UPDATE runs SET status='running' WHERE tenant_id=$1 AND id=$2", [
          ids.tenant,
          run,
        ]);
      } else {
        await client.query(
          `INSERT INTO run_execution_inputs(
             tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,
             initial_projection,initial_projection_digest
           ) VALUES($1,$2,$3,$4,$2,'artifact-extra','{}',$5)`,
          [ids.tenant, run, thread, workspace, "9".repeat(64)],
        );
      }
      const insertedAttempt = await client.query(
        `INSERT INTO execution_attempts(
           tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,version,
           feature_resource_generation,feature_personalization
         ) SELECT $1,$2,$3,$4,$5,$3,'running','workspace_verified',0,
                  sandbox_resource_generation,personalization FROM user_app_run_effect_gate`,
        [ids.tenant, attempt, run, thread, workspace],
      );
      if (insertedAttempt.rowCount !== 1) throw new Error("测试 Attempt 缺少功能策略快照");
      await client.query(
        `INSERT INTO artifact_deliverable_declarations(
           tenant_id,run_id,deliverable_key,name,requirement
         ) VALUES($1,$2,'report','报告','required')`,
        [ids.tenant, run],
      );
    },
  );
  return { run, thread, workspace, attempt };
}

/** 在 latest Attempt 查询返回后、事件查询开始前提交并发写入，用真实 PG 验证读取快照。 */
function hookAfterLatestAttemptRead(pool: Pool, hook: () => Promise<void>): Pool {
  let triggered = false;
  return {
    connect: async () => {
      const client = await pool.connect();
      const query = client.query.bind(client) as (
        text: string,
        values?: readonly unknown[],
      ) => Promise<unknown>;
      return new Proxy(client, {
        get(target, property, receiver) {
          if (property !== "query") {
            const value = Reflect.get(target, property, receiver) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (text: string, values?: readonly unknown[]) => {
            const result = await query(text, values);
            if (!triggered && text.includes("SELECT attempt_id FROM execution_attempts")) {
              triggered = true;
              await hook();
            }
            return result;
          };
        },
      }) as PoolClient;
    },
  } as unknown as Pool;
}

beforeAll(async () => {
  admin = createPostgresPool({ connectionString: bootstrapUrl, maxConnections: 2 });
  await admin.query(
    `CREATE ROLE "${migratorRole}" LOGIN PASSWORD '${migratorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${skillPublisherRole}" LOGIN PASSWORD '${skillPublisherPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${workerCoordinatorRole}" LOGIN PASSWORD '${workerCoordinatorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${teamCoordinatorRole}" LOGIN PASSWORD '${teamCoordinatorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${adminControlRole}" LOGIN PASSWORD '${adminControlPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     GRANT CONNECT ON DATABASE "${databaseName}"
       TO "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
     CREATE SCHEMA "${schema}" AUTHORIZATION "${migratorRole}"`,
  );
  migrator = createPostgresPool({
    connectionString: migrationUrl.toString(),
    schema,
    maxConnections: 3,
  });
  runtime = createPostgresPool({ connectionString: runtimeUrl, schema, maxConnections: 6 });
  const migrationContract = await loadPostgreSqlMigrationContract();
  expect((await migrateUp(migrator, migrationSecurity)).at(-1)?.version).toBe(
    migrationContract.latestVersion,
  );
  experienceRepository = new PgRunExperienceReadRepository(runtime);

  await withTenantTransaction(
    runtime,
    { tenantId: ids.tenant, userId: ids.user },
    async (client) => {
      await client.query("SET CONSTRAINTS ALL DEFERRED");
      await client.query("INSERT INTO app_users(id,created_at) VALUES($1,clock_timestamp())", [
        ids.user,
      ]);
      await client.query(
        `INSERT INTO tenants(id,kind,owner_user_id,created_at) VALUES($1,'personal',$2,clock_timestamp())`,
        [ids.tenant, ids.user],
      );
      await client.query(
        `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
       VALUES($1,$2,$3,'owner','active',clock_timestamp())`,
        [ids.tenant, `artifact_member_${unique}`, ids.user],
      );
      await client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
       VALUES($1,$2,$3,'Artifact 集成','active',clock_timestamp(),clock_timestamp())`,
        [ids.tenant, ids.thread, ids.user],
      );
      await client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
       VALUES($1,$2,$3,'running',clock_timestamp(),clock_timestamp())`,
        [ids.tenant, ids.run, ids.thread],
      );
      await client.query(
        `INSERT INTO workspaces(tenant_id,id,thread_id,lease_epoch,created_at,updated_at)
       VALUES($1,$2,$3,1,clock_timestamp(),clock_timestamp())`,
        [ids.tenant, ids.workspace, ids.thread],
      );
      await client.query(
        `INSERT INTO workspace_write_leases(tenant_id,workspace_id,thread_id,root_run_id,epoch,expires_at)
       VALUES($1,$2,$3,$4,1,$5)`,
        [ids.tenant, ids.workspace, ids.thread, ids.run, expiresAt],
      );
      await client.query(
        `INSERT INTO run_execution_inputs(
         tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest
       ) VALUES($1,$2,$3,$4,$2,'artifact','{}',$5)`,
        [ids.tenant, ids.run, ids.thread, ids.workspace, "1".repeat(64)],
      );
      await client.query(
        `INSERT INTO execution_attempts(
         tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,version
       ) VALUES($1,$2,$3,$4,$5,$3,'running','workspace_verified',0)`,
        [ids.tenant, ids.attempt, ids.run, ids.thread, ids.workspace],
      );
      await client.query(
        `INSERT INTO execution_workspace_fences(
         tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,lease_epoch,initial_expires_at
       ) VALUES($1,$2,$3,$4,$5,$3,1,$6)`,
        [ids.tenant, ids.attempt, ids.run, ids.thread, ids.workspace, expiresAt],
      );
      await client.query(
        `INSERT INTO run_claims(
         tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,worker_id,
         claim_token,claim_epoch,workspace_lease_epoch,expires_at
       ) VALUES($1,$2,$3,$4,$5,$3,'worker',$6,1,1,$7)`,
        [ids.tenant, ids.attempt, ids.run, ids.thread, ids.workspace, `claim_${unique}`, expiresAt],
      );
      const lifecycle = randomUUID();
      const incarnation = randomUUID();
      const digest = "2".repeat(64);
      const objectKey = `artifact/${unique}/deliverable.txt`;
      await client.query(
        `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
       VALUES($1,$2,'completed',1,'{}')`,
        [ids.tenant, `artifact-op-${unique}`],
      );
      await client.query(
        `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id,generation)
       VALUES($1,$2,'resource',$3,7,'active',$4,1)`,
        [ids.tenant, lifecycle, digest, incarnation],
      );
      await client.query(
        `INSERT INTO blob_incarnations(
         tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state
       ) VALUES($1,$2,'resource',$3,7,$4,$5,'active')`,
        [ids.tenant, lifecycle, digest, incarnation, objectKey],
      );
      await client.query(
        `INSERT INTO blob_references(
         tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
         staging_upload_id,lifecycle_id,incarnation_id,physical_object_key
       ) VALUES($1,$2,$3,'stable','resource',$4,7,'text/plain','staging',$5,$6,$7)`,
        [
          ids.tenant,
          `artifact-ref-${unique}`,
          `artifact-op-${unique}`,
          digest,
          lifecycle,
          incarnation,
          objectKey,
        ],
      );
      await client.query(
        `INSERT INTO resources(
         tenant_id,id,name,normalized_name,origin,visibility,latest_version_number,latest_version_id
       ) VALUES($1,$2,'交付物','交付物','promoted_workspace','searchable',1,$3)`,
        [ids.tenant, ids.resource, ids.version],
      );
      await client.query(
        `INSERT INTO resource_versions(
         tenant_id,resource_id,id,version_number,blob_reference_id,blob_purpose,
         blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size
       ) VALUES($1,$2,$3,1,$4,'resource',$5,$6,$7,$8,'text/plain',7)`,
        [
          ids.tenant,
          ids.resource,
          ids.version,
          `artifact-ref-${unique}`,
          lifecycle,
          incarnation,
          objectKey,
          digest,
        ],
      );
    },
  );
  await withTenantTransaction(
    runtime,
    { tenantId: other.tenant, userId: other.user },
    async (client) => {
      await client.query("INSERT INTO app_users(id,created_at) VALUES($1,clock_timestamp())", [
        other.user,
      ]);
      await client.query(
        `INSERT INTO tenants(id,kind,owner_user_id,created_at) VALUES($1,'personal',$2,clock_timestamp())`,
        [other.tenant, other.user],
      );
      await client.query(
        `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
       VALUES($1,$2,$3,'owner','active',clock_timestamp())`,
        [other.tenant, `artifact_other_member_${unique}`, other.user],
      );
    },
  );
});

afterAll(async () => {
  if (runtime !== undefined) await runtime.end();
  if (migrator !== undefined) {
    await migrateDown(migrator, {
      ...migrationSecurity,
      allowDestructive: true,
      environment: "test",
      targetVersion: 0,
    });
    await migrator.end();
  }
  if (admin !== undefined) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.query(
      `REVOKE CONNECT ON DATABASE "${databaseName}"
         FROM "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
       DROP ROLE IF EXISTS "${adminControlRole}";
       DROP ROLE IF EXISTS "${teamCoordinatorRole}";
       DROP ROLE IF EXISTS "${workerCoordinatorRole}";
       DROP ROLE IF EXISTS "${skillPublisherRole}";
       DROP ROLE IF EXISTS "${migratorRole}"`,
    );
    await admin.end();
  }
});

describe("Artifact PostgreSQL 持久化", () => {
  it("SSE 在领取前不返回 Attempt，领取后空页保留 Attempt 身份", async () => {
    const pending = runId(`artifact_pending_${unique}`);
    const scope = { tenantId: ids.tenant, userId: ids.user };
    await withTenantTransaction(runtime, scope, (client) =>
      client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
         VALUES($1,$2,$3,'queued',clock_timestamp(),clock_timestamp())`,
        [ids.tenant, pending, ids.thread],
      ),
    );
    const page = { scope, threadId: ids.thread, after: -1, limit: 1 };
    const queued = await experienceRepository.readEventStreamPage({ ...page, runId: pending });
    expect(queued).toMatchObject({ outcome: "found", events: [], hasMore: false });
    expect(queued).not.toHaveProperty("attemptId");
    expect(
      await experienceRepository.readEventStreamPage({ ...page, runId: ids.run }),
    ).toMatchObject({
      outcome: "found",
      attemptId: ids.attempt,
      events: [],
      hasMore: false,
    });
  });

  it("事件读取在 Attempt 切换期间固定快照，并准确维持 limit 与 hasMore", async () => {
    const execution = await seedAdditionalExecution("event_snapshot");
    await withTenantTransaction(runtime, { tenantId: ids.tenant }, (client) =>
      client.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
         VALUES($1,$2,0,1,'agent_event','{"type":"message.delta","delta":"旧-0"}'),
               ($1,$2,1,1,'agent_event','{"type":"message.delta","delta":"旧-1"}')`,
        [ids.tenant, execution.attempt],
      ),
    );
    const stream = {
      scope: { tenantId: ids.tenant, userId: ids.user },
      threadId: execution.thread,
      runId: execution.run,
      after: -1,
      limit: 2,
    };
    expect(await experienceRepository.readEventStreamPage(stream)).toMatchObject({
      outcome: "found",
      attemptId: execution.attempt,
      hasMore: false,
      events: [{ sequence: 0 }, { sequence: 1 }],
    });
    expect(
      await experienceRepository.readEventStreamPage({ ...stream, threadId: ids.thread }),
    ).toEqual({ outcome: "not_found" });
    expect(
      await experienceRepository.readEventStreamPage({
        ...stream,
        scope: { tenantId: other.tenant, userId: other.user },
      }),
    ).toEqual({ outcome: "not_found" });
    const nextAttempt = `artifact_event_snapshot_next_attempt_${unique}`;
    const switchingRepository = new PgRunExperienceReadRepository(
      hookAfterLatestAttemptRead(runtime, async () => {
        await withTenantTransaction(runtime, { tenantId: ids.tenant }, async (client) => {
          // 旧 Attempt 的追加与新 Attempt 的创建都发生在 reader 已选定 Attempt 之后。
          await client.query(
            `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
             VALUES($1,$2,2,1,'agent_event','{"type":"message.delta","delta":"旧-迟到"}')`,
            [ids.tenant, execution.attempt],
          );
          await client.query(
            `UPDATE execution_attempts
                SET status='abandoned',stage='finished',finished_at=clock_timestamp(),
                    updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND attempt_id=$2`,
            [ids.tenant, execution.attempt],
          );
          await client.query(
            `INSERT INTO execution_attempts(
               tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,version,
               created_at,updated_at
             ) VALUES($1,$2,$3,$4,$5,$3,'running','workspace_verified',0,
                      clock_timestamp()+interval '1 second',clock_timestamp()+interval '1 second')`,
            [ids.tenant, nextAttempt, execution.run, execution.thread, execution.workspace],
          );
          await client.query(
            `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
             VALUES($1,$2,0,1,'agent_event','{"type":"message.delta","delta":"新-0"}'),
                   ($1,$2,1,1,'agent_event','{"type":"message.delta","delta":"新-1"}'),
                   ($1,$2,2,1,'agent_event','{"type":"message.delta","delta":"新-2"}')`,
            [ids.tenant, nextAttempt],
          );
        });
      }),
    );

    const duringSwitch = await switchingRepository.listEvents({
      scope: { tenantId: ids.tenant, userId: ids.user },
      runId: execution.run,
      after: -1,
      limit: 2,
    });
    expect(duringSwitch).toMatchObject({
      outcome: "found",
      attemptId: execution.attempt,
      hasMore: false,
      events: [{ sequence: 0 }, { sequence: 1 }],
    });

    const latest = await experienceRepository.listEvents({
      scope: { tenantId: ids.tenant, userId: ids.user },
      runId: execution.run,
      after: -1,
      limit: 2,
    });
    expect(latest).toMatchObject({
      outcome: "found",
      attemptId: nextAttempt,
      hasMore: true,
      events: [{ sequence: 0 }, { sequence: 1 }],
    });
    expect(await experienceRepository.readEventStreamPage(stream)).toMatchObject(latest);
    expect(await experienceRepository.readEventStreamPage({ ...stream, after: 2 })).toMatchObject({
      outcome: "found",
      attemptId: nextAttempt,
      hasMore: false,
      events: [],
    });
    const tail = await experienceRepository.listEvents({
      scope: { tenantId: ids.tenant, userId: ids.user },
      runId: execution.run,
      after: 1,
      limit: 1,
    });
    expect(tail).toMatchObject({
      outcome: "found",
      attemptId: nextAttempt,
      hasMore: false,
      events: [{ sequence: 2 }],
    });
  });
});
