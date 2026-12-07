import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { FakeSandboxGateway } from "@hoox/sandbox/testing";
import { expect, it, vi } from "vitest";
import { startSchedulerProcess } from "../../runtime-ts/apps/scheduler/src/process-entry.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import {
  enqueueThreadTitleGeneration,
  PgThreadTitleGenerationStore,
} from "../../runtime-ts/packages/persistence/src/pg-thread-title-generation.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

// 只替换外部 Sandbox SDK；Scheduler 的装配、目录、Runtime 仓储和标题生成器均使用真实实现。
const gateway = new FakeSandboxGateway();
vi.mock("@hoox/sandbox", async (importOriginal) => {
  const { FakeSandboxGateway } = await import("@hoox/sandbox/testing");
  return {
    ...(await importOriginal<typeof import("@hoox/sandbox")>()),
    CubeSandboxGateway: class extends FakeSandboxGateway {
      override readonly sandboxes = gateway.sandboxes;

      async probe() {}
    },
  };
});

const fixtures = [
  { id: "tenant-a-personal", user: "user-a", kind: "personal" },
  { id: "tenant-b-personal", user: "user-b", kind: "personal" },
  { id: "tenant-c-team", user: "user-b", kind: "team" },
] as const;
const generatedTitle = "跨租户会话标题";
const blockedTenant = fixtures[0].id;

async function seed(pool: Pool, fixture: (typeof fixtures)[number]) {
  const { id, user, kind } = fixture;
  const residue = await gateway.create({ templateId: "test-template", ttlSeconds: 120 });
  const reusable = await gateway.create({ templateId: "test-template", ttlSeconds: 120 });
  const digest = "a".repeat(64);
  await withTransaction(pool, async (client) => {
    await client.query(
      "INSERT INTO app_users(id,created_at) VALUES($1,clock_timestamp()) ON CONFLICT DO NOTHING",
      [user],
    );
    await client.query(
      `INSERT INTO tenants(id,kind,owner_user_id,created_by_user_id,display_name,created_at)
       VALUES($1,$2,CASE WHEN $2='personal' THEN $3 END,CASE WHEN $2='team' THEN $3 END,
              CASE WHEN $2='team' THEN '测试团队' END,clock_timestamp())`,
      [id, kind, user],
    );
    // 所有租户复用本地业务 ID，避免用全局唯一夹具掩盖查询遗漏 Tenant 范围。
    await client.query(
      `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
       VALUES($1,'membership',$2,'owner','active',clock_timestamp())`,
      [id, user],
    );
    await client.query(
      `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
       VALUES($1,'thread',$2,'确定性标题','active',clock_timestamp(),clock_timestamp())`,
      [id, user],
    );
    await client.query(
      `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
       VALUES($1,'run','thread','running',clock_timestamp(),clock_timestamp())`,
      [id],
    );
    await client.query(
      `INSERT INTO workspaces(tenant_id,id,thread_id,created_at,updated_at)
       VALUES($1,'workspace','thread',clock_timestamp(),clock_timestamp())`,
      [id],
    );
    await client.query(
      `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,
                                        initial_projection,initial_projection_digest)
       VALUES($1,'run','thread','workspace','run','first input','{}',$2)`,
      [id, digest],
    );
    await client.query(
      `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage)
       VALUES($1,'attempt','run','thread','workspace','run','running','model_execution_started')`,
      [id],
    );
    await client.query(
      `INSERT INTO sandbox_registry(tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,
                                    provider_sandbox_id,request_id,state,actual_ttl_seconds)
       VALUES($1,'registry-cleanup','attempt','run','thread','workspace','run',$2,'request-cleanup','ready',120),
             ($1,'registry-reuse','attempt','run','thread','workspace','run',$3,'request-reuse','ready',120)`,
      [id, residue.id, reusable.id],
    );
    await client.query(
      `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,
                                  state,identity_digest,payload,payload_digest)
       VALUES($1,'attempt','cleanup-key','registry-cleanup',$2,'pending',$3,'{}',$3)`,
      [id, residue.id, digest],
    );
    await client.query(
      `INSERT INTO thread_sandbox_sessions(tenant_id,session_id,thread_id,workspace_id,registry_id,
                                          provider_sandbox_id,generation,state,current_effect_id)
       VALUES($1,'session-reuse','thread','workspace','registry-reuse',$2,1,'pausing','effect-pause')`,
      [id, reusable.id],
    );
    await client.query(
      `INSERT INTO sandbox_lifecycle_effects(tenant_id,effect_id,operation_id,request_digest,session_id,generation,
                                             effect_kind,state,provider_sandbox_id,expected_session_state)
       VALUES($1,'effect-pause','pause-key',$2,'session-reuse',1,'pause','pending',$3,'pausing')`,
      [id, digest, reusable.id],
    );
    await client.query(
      `INSERT INTO thread_input_receipts(tenant_id,thread_id,receipt_id,client_request_id,request_digest,requested_mode,
                                         state,disposition,queued_run_id,queue_sequence,input_sequence,input_text,body_digest,body_size_bytes)
       VALUES($1,'thread','receipt','request-title',$2,'follow_up','pending','queued','run',1,1,'first input',$2,11)`,
      [id, digest],
    );
    await enqueueThreadTitleGeneration(client, {
      tenantId: id,
      threadId: "thread",
      receiptId: "receipt",
    });
  });
  return { ...fixture, residue, reusable };
}

const queues = ["cleanup_outbox", "sandbox_lifecycle_effects", "thread_title_generation_outbox"];

async function readWork(pool: Pool, fixture: (typeof fixtures)[number]) {
  return withTenantTransaction(pool, { tenantId: fixture.id }, async (client) => {
    const result = await client.query(
      `SELECT cleanup.tenant_id, cleanup.state AS cleanup, registry.state AS registry, session.state AS session,
              title.state AS title_job, title.attempt_count AS title_attempts, thread.title_source, thread.title,
              (SELECT state FROM sandbox_lifecycle_effects
                WHERE tenant_id=cleanup.tenant_id AND effect_kind='pause') AS pause,
              (SELECT state FROM sandbox_lifecycle_effects
                WHERE tenant_id=cleanup.tenant_id AND effect_kind='terminate') AS terminate
         FROM cleanup_outbox cleanup
         JOIN sandbox_registry registry USING (tenant_id,registry_id)
         JOIN thread_sandbox_sessions session USING (tenant_id)
         JOIN thread_title_generation_outbox title ON title.tenant_id=session.tenant_id AND title.thread_id=session.thread_id
         JOIN threads thread ON thread.tenant_id=title.tenant_id AND thread.id=title.thread_id`,
    );
    // 查询故意不带 Tenant WHERE，确保 Runtime 的确不能读取其他两个租户。
    return result.rows;
  });
}

it("Scheduler 在 RLS 内轮转两个个人租户和团队租户，隔离单租户故障并回收沙箱与生成标题", async () => {
  const bootstrapUrl = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrapUrl) throw new Error("Scheduler 集成测试缺少 DATABASE_BOOTSTRAP_URL");
  const suffix = `${process.pid}_${randomBytes(5).toString("hex")}`;
  const schema = `it_scheduler_${suffix}`;
  const roles = {
    runtimeRole: `s_rt_${suffix}`,
    migratorRole: `s_mg_${suffix}`,
    skillPublisherRole: `s_pub_${suffix}`,
    workerCoordinatorRole: `s_worker_${suffix}`,
    teamCoordinatorRole: `s_team_${suffix}`,
    adminControlRole: `s_ctl_${suffix}`,
    trajectoryDirectoryRole: `s_dir_${suffix}`,
  };
  const databaseUrl = new URL(bootstrapUrl);
  const database = databaseUrl.pathname.slice(1).replaceAll('"', '""');
  const password = randomBytes(24).toString("hex");
  function roleUrl(role: string) {
    const url = new URL(databaseUrl);
    url.username = role;
    url.password = password;
    return url.toString();
  }
  const admin = createPostgresPool({ connectionString: bootstrapUrl, schema });
  const migrator = createPostgresPool({ connectionString: roleUrl(roles.migratorRole), schema });
  const directory = createPostgresPool({
    connectionString: roleUrl(roles.trajectoryDirectoryRole),
    schema,
  });
  const runtime = createPostgresPool({ connectionString: roleUrl(roles.runtimeRole), schema });
  const model = createServer((request, response) => {
    request.resume();
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ title: generatedTitle }) } }],
      }),
    );
  });
  let service: Awaited<ReturnType<typeof startSchedulerProcess>> | undefined;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let created = false;
  try {
    await withTransaction(admin, async (client) => {
      for (const role of Object.values(roles)) {
        await client.query(
          `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
        );
        await client.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
      }
      await client.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
      await bootstrapEvaluationRole(client, roles.runtimeRole);
    });
    created = true;
    await migrateUp(migrator, { ...roles, schema });
    const [blocked, personal, team] = await Promise.all(
      fixtures.map((fixture) => seed(admin, fixture)),
    );
    if (blocked === undefined || personal === undefined || team === undefined)
      throw new Error("缺少租户夹具");
    await expect(
      directory.query("SELECT tenant_id FROM scheduler_retention_tenants ORDER BY tenant_id"),
    ).resolves.toMatchObject({
      rows: fixtures.map(({ id }) => ({ tenant_id: id })),
    });
    await expect(directory.query("SELECT * FROM cleanup_outbox")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtime.query("SELECT * FROM scheduler_retention_tenants")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtime.query("SELECT * FROM cleanup_outbox")).resolves.toMatchObject({
      rows: [],
    });

    const titles = new PgThreadTitleGenerationStore(runtime);
    const teamTitleClaim = { tenantId: team.id, workerId: "title-guard-test", leaseMs: 60_000 };
    await admin.query("UPDATE user_app_feature_settings SET teams=true");
    await admin.query("UPDATE tenants SET team_dissolved_at=clock_timestamp() WHERE id=$1", [
      team.id,
    ]);
    await expect(titles.claimNext(teamTitleClaim)).resolves.toBeUndefined();
    await admin.query("UPDATE tenants SET team_dissolved_at=NULL WHERE id=$1", [team.id]);
    await admin.query("UPDATE user_app_feature_settings SET teams=false");
    await expect(titles.claimNext(teamTitleClaim)).resolves.toBeUndefined();

    // 用真实数据库事务错误阻断目录首个租户，不修改运行角色授权或其余租户的数据。
    await admin.query(`CREATE FUNCTION reject_scheduler_claim() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.tenant_id = '${blockedTenant}' THEN RAISE EXCEPTION 'synthetic claim failure'; END IF;
        RETURN NEW;
      END $$`);
    for (const queue of queues) {
      await admin.query(`CREATE TRIGGER reject_scheduler_claim BEFORE UPDATE ON ${queue}
        FOR EACH ROW EXECUTE FUNCTION reject_scheduler_claim()`);
    }
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const address = model.address();
    if (address === null || typeof address === "string") throw new Error("标题模型测试端口不可用");
    service = await startSchedulerProcess({
      environment: {
        RUNTIME_ENV: "development",
        DATABASE_URL: roleUrl(roles.runtimeRole),
        DATABASE_SCHEMA: schema,
        DATABASE_RUNTIME_ROLE: roles.runtimeRole,
        DATABASE_TRAJECTORY_DIRECTORY_URL: roleUrl(roles.trajectoryDirectoryRole),
        DATABASE_TRAJECTORY_DIRECTORY_ROLE: roles.trajectoryDirectoryRole,
        S3_ENDPOINT: "http://storage.example.invalid",
        S3_BUCKET: "scheduler-test",
        S3_REGION: "us-east-1",
        S3_ACCESS_KEY_ID: "test-placeholder",
        S3_SECRET_ACCESS_KEY: "test-placeholder",
        S3_FORCE_PATH_STYLE: "true",
        CUBESANDBOX_API_URL: "http://cube.example.invalid",
        SCHEDULER_WORKER_ID: "scheduler-integration",
        CLEANUP_POLL_INTERVAL_MS: "100",
        CLEANUP_LEASE_MS: "210000",
        THREAD_SANDBOX_PAUSED_RETENTION_SECONDS: "3600",
        HISTORY_TITLE_GENERATION_ENABLED: "true",
        HISTORY_TITLE_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        HISTORY_TITLE_MODEL_API_KEY: "test-placeholder",
        HISTORY_TITLE_MODEL_ID: "title-test-model",
        HISTORY_TITLE_POLL_INTERVAL_MS: "100",
        PROCESS_SHUTDOWN_TIMEOUT_MS: "15000",
      },
    });
    const completed = {
      cleanup: "completed",
      registry: "closed",
      session: "paused",
      pause: "succeeded",
      terminate: null,
      title_job: "succeeded",
      title_attempts: 1,
      title_source: "model",
      title: generatedTitle,
    };
    await expect
      .poll(() => readWork(runtime, personal), { timeout: 6_000 })
      .toEqual([{ tenant_id: personal.id, ...completed }]);
    await expect
      .poll(() => readWork(runtime, team), { timeout: 6_000 })
      .toEqual([
        {
          tenant_id: team.id,
          ...completed,
          title_job: "pending",
          title_attempts: 0,
          title_source: "deterministic",
          title: "确定性标题",
        },
      ]);
    for (const fixture of [personal, team]) {
      await expect(gateway.inspect(fixture.residue.id)).resolves.toBe("not_found");
      await expect(gateway.inspect(fixture.reusable.id)).resolves.toBe("paused");
    }
    await admin.query("UPDATE user_app_feature_settings SET teams=true");
    await expect
      .poll(() => readWork(runtime, team), { timeout: 6_000 })
      .toEqual([{ tenant_id: team.id, ...completed }]);
    expect(log).toHaveBeenCalledWith("Sandbox cleanup 轮询失败");
    expect(log).toHaveBeenCalledWith("Thread Sandbox lifecycle 轮询失败");
    expect(log).toHaveBeenCalledWith("Thread 标题生成轮询失败");
    expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic claim failure");
    await expect(readWork(runtime, blocked)).resolves.toEqual([
      {
        tenant_id: blocked.id,
        cleanup: "pending",
        registry: "ready",
        session: "pausing",
        pause: "pending",
        terminate: null,
        title_job: "pending",
        title_attempts: 0,
        title_source: "deterministic",
        title: "确定性标题",
      },
    ]);
    await expect(gateway.inspect(blocked.residue.id)).resolves.toBe("running");
    await expect(gateway.inspect(blocked.reusable.id)).resolves.toBe("running");
    for (const queue of queues)
      await admin.query(`DROP TRIGGER reject_scheduler_claim ON ${queue}`);
    await expect
      .poll(() => readWork(runtime, blocked), { timeout: 6_000 })
      .toEqual([{ tenant_id: blocked.id, ...completed }]);
    await expect(gateway.inspect(blocked.residue.id)).resolves.toBe("not_found");
    await expect(gateway.inspect(blocked.reusable.id)).resolves.toBe("paused");

    // 改写数据库时钟事实触发过期，不等待真实 retention 计时。
    await admin.query(`UPDATE thread_sandbox_sessions SET paused_at=clock_timestamp()-interval '2 hours',
      retention_expires_at=clock_timestamp()-interval '1 hour' WHERE state='paused'`);
    for (const fixture of [blocked, personal, team]) {
      await expect
        .poll(() => readWork(runtime, fixture), { timeout: 6_000 })
        .toEqual([
          {
            tenant_id: fixture.id,
            ...completed,
            session: "terminated",
            terminate: "succeeded",
          },
        ]);
      await expect(gateway.inspect(fixture.reusable.id)).resolves.toBe("not_found");
    }
  } finally {
    try {
      await service?.close();
    } finally {
      try {
        if (model.listening)
          await new Promise<void>((resolve, reject) =>
            model.close((error) => (error ? reject(error) : resolve())),
          );
        await Promise.all([migrator.end(), directory.end(), runtime.end()]);
        if (created) {
          await admin.query(
            `DROP SCHEMA "${schema}" CASCADE; DROP ROLE "${evaluationRoleName(roles.runtimeRole)}"`,
          );
          for (const role of Object.values(roles))
            await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
        }
      } finally {
        log.mockRestore();
        await admin.end();
      }
    }
  }
});
