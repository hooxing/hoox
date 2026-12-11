import { randomBytes } from "node:crypto";
import { isoTimestamp } from "@hoox/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AdminControlApiDependencies,
  createAdminControlApiApp,
} from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { createAdminSessionAuthResolver } from "../../runtime-ts/apps/admin-control-api/src/session-auth.js";
import { type ApiDependencies, createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createLocalAccountAuthService } from "../../runtime-ts/apps/api/src/local-account-auth.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgInstallationRepository } from "../../runtime-ts/packages/persistence/src/pg-installation.js";
import { PgLocalAccountRepository } from "../../runtime-ts/packages/persistence/src/pg-local-account.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

const now = isoTimestamp("2026-11-15T08:00:00.000Z");
const SETUP_TOKEN = "setup-token-with-at-least-32-characters-primary";
const RESTART_SETUP_TOKEN = "setup-token-with-at-least-32-characters-restart";

interface IsolatedSetupDatabase {
  readonly database: string;
  readonly schema: string;
  readonly admin: Pool;
  readonly runtime: Pool;
  readonly control: Pool;
  readonly installation: PgInstallationRepository;
  createRuntimePool(maxConnections?: number): Pool;
  close(): Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

function requireBootstrapUrl(): URL {
  const raw = process.env.DATABASE_BOOTSTRAP_URL;
  if (!raw) throw new Error("缺少 DATABASE_BOOTSTRAP_URL 测试管理连接");
  return new URL(raw);
}

async function createIsolatedSetupDatabase(): Promise<IsolatedSetupDatabase> {
  const bootstrapUrl = requireBootstrapUrl();
  const suffix = randomBytes(6).toString("hex");
  const database = `hoox_setup_${suffix}`;
  if (!database.startsWith("hoox_setup_")) {
    throw new Error("安装测试仅允许 hoox_setup_ 临时空数据库");
  }
  const schema = `setup_schema_${suffix}`;
  const password = randomBytes(24).toString("hex");
  const role = (name: string) => `hoox_setup_${name}_${suffix}`;
  const roles = {
    runtimeRole: role("runtime"),
    migratorRole: role("migrator"),
    skillPublisherRole: role("skill"),
    workerCoordinatorRole: role("worker"),
    teamCoordinatorRole: role("team"),
    adminControlRole: role("admin"),
    webhookDispatcherRole: role("webhook"),
    trajectoryDirectoryRole: role("trajectory"),
  } as const;

  const cluster = createPostgresPool({
    connectionString: bootstrapUrl.href,
    maxConnections: 1,
    applicationName: "hoox-installation-cluster",
  });
  const pools: Pool[] = [];
  const openPool = (login?: string, maxConnections = 4): Pool => {
    const url = new URL(bootstrapUrl);
    url.pathname = `/${database}`;
    if (login !== undefined) {
      url.username = login;
      url.password = password;
    }
    const pool = createPostgresPool({
      connectionString: url.href,
      schema,
      maxConnections,
      applicationName: `hoox-installation-${login ?? "admin"}`,
    });
    pools.push(pool);
    return pool;
  };

  let createdDatabase = false;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
      if (createdDatabase) {
        await cluster.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      }
      await cluster.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
      for (const roleName of Object.values(roles)) {
        await cluster.query(`DROP ROLE IF EXISTS "${roleName}"`);
      }
    } finally {
      await cluster.end().catch(() => undefined);
    }
  };
  cleanups.push(close);

  const roleOptions =
    "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS";
  for (const roleName of Object.values(roles)) {
    await cluster.query(`CREATE ROLE "${roleName}" ${roleOptions} PASSWORD '${password}'`);
  }
  await cluster.query(`CREATE DATABASE "${database}"`);
  createdDatabase = true;

  const admin = openPool(undefined, 4);
  await withTransaction(admin, async (client) => {
    await client.query(
      `REVOKE CONNECT, TEMPORARY ON DATABASE "${database}" FROM PUBLIC;
       REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC;
       GRANT CONNECT ON DATABASE "${database}" TO ${Object.values(roles)
         .map((roleName) => `"${roleName}"`)
         .join(", ")};
       CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`,
    );
    await bootstrapEvaluationRole(client, roles.runtimeRole);
  });

  const migrator = openPool(roles.migratorRole, 1);
  await migrateUp(migrator, { ...roles, schema });
  await migrator.end();

  const runtime = openPool(roles.runtimeRole, 4);
  return {
    database,
    schema,
    admin,
    runtime,
    installation: new PgInstallationRepository(runtime),
    control: openPool(roles.adminControlRole, 1),
    createRuntimePool: (maxConnections = 1) => openPool(roles.runtimeRole, maxConnections),
    close,
  };
}

type ApiEnvelope<T = unknown> = {
  readonly data?: T;
  readonly error?: { readonly code: string };
};

async function readEnvelope<T = unknown>(response: Response): Promise<ApiEnvelope<T>> {
  return (await response.json()) as ApiEnvelope<T>;
}

async function startInstallationHttpServer(
  runtimePool: Pool,
  setupToken: string,
): Promise<{ readonly app: ReturnType<typeof createApiApp>; readonly origin: string }> {
  const localAccountRepository = new PgLocalAccountRepository(runtimePool);
  const clock = { now: () => now };
  const localAccounts = createLocalAccountAuthService({
    repository: localAccountRepository,
    clock,
  });
  const administratorAccounts = createLocalAccountAuthService({
    repository: localAccountRepository,
    clock,
    initialAdministrator: true,
  });
  const app = createApiApp(
    {
      auth: localAccounts,
      localAccounts,
      installation: {
        repository: new PgInstallationRepository(runtimePool),
        administratorAccounts,
        runtimeEnvironment: "production",
        setupToken,
      },
      repositories: {} as ApiDependencies["repositories"],
      archiveThread: {
        archiveThread: async () => {
          throw new Error("NOT_USED");
        },
      },
      renamePersonalThread: {
        renamePersonalThread: async () => {
          throw new Error("NOT_USED");
        },
      },
      cursorCodec: {
        encode: () => {
          throw new Error("NOT_USED");
        },
        decode: () => {
          throw new Error("NOT_USED");
        },
      } as unknown as ApiDependencies["cursorCodec"],
      readiness: { probe: async () => undefined },
      clock,
      ids: {} as ApiDependencies["ids"],
    },
    { logger: false },
  );
  cleanups.push(async () => {
    await app.close().catch(() => undefined);
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  return { app, origin };
}

async function readInstallationState(admin: Pool) {
  const tables = [
    "app_users",
    "tenants",
    "memberships",
    "user_accounts",
    "user_sessions",
    "platform_control_operators",
    "platform_skill_operators",
  ] as const;
  const counts: Record<(typeof tables)[number], number> = {
    app_users: 0,
    tenants: 0,
    memberships: 0,
    user_accounts: 0,
    user_sessions: 0,
    platform_control_operators: 0,
    platform_skill_operators: 0,
  };
  for (const table of tables) {
    const result = await admin.query<{ readonly count: string }>(
      `SELECT count(*)::text AS count FROM ${table}`,
    );
    counts[table] = Number(result.rows[0]?.count ?? -1);
  }
  const state = await admin.query<{
    readonly administrator_user_id: string | null;
    readonly initialized_at: Date | null;
  }>("SELECT administrator_user_id, initialized_at FROM installation_state WHERE singleton=true");
  return {
    counts,
    administratorUserId: state.rows[0]?.administrator_user_id ?? null,
    initializedAt: state.rows[0]?.initialized_at ?? null,
  };
}

async function waitForBlockedWaiters(
  admin: Pool,
  blockerPid: number,
  expectedCount: number,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // 两个事务同时争抢同一行 FOR UPDATE 时，第二个会链式阻塞在第一个的 tuple 锁上，
    // 因此沿 pg_blocking_pids 求传递闭包。
    const result = await admin.query<{ readonly count: string }>(
      `WITH RECURSIVE blocked(pid) AS (
         SELECT pid
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND array_position(pg_blocking_pids(pid), $1) IS NOT NULL
         UNION
         SELECT activity.pid
           FROM pg_stat_activity activity
           JOIN blocked ON array_position(pg_blocking_pids(activity.pid), blocked.pid) IS NOT NULL
          WHERE activity.datname = current_database()
       )
       SELECT count(*)::text AS count FROM blocked`,
      [blockerPid],
    );
    if (Number(result.rows[0]?.count ?? 0) >= expectedCount) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待 ${expectedCount} 个并发安装事务进入行锁队列超时`);
}

describe("真实 PostgreSQL 首次管理员初始化（独立临时 hoox_setup_ 库）", () => {
  it("正式 HTTP 入口校验 setup token：无令牌与错误令牌不落库，初始化并重启后不可重开", async () => {
    const env = await createIsolatedSetupDatabase();
    const server = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);

    const initialStatus = await fetch(`${server.origin}/v1/installation`);
    expect(initialStatus.status).toBe(200);
    expect(initialStatus.headers.get("cache-control")).toBe("no-store");
    expect((await readEnvelope(initialStatus)).data).toEqual({
      initialized: false,
      setupTokenRequired: true,
    });

    const payload = JSON.stringify({
      displayName: "初始管理员",
      email: "admin@example.invalid",
      password: "installation-test-password",
    });
    const invalidHeaders: Array<Record<string, string>> = [
      { "content-type": "application/json" },
      { "content-type": "application/json", "x-hoox-setup-token": "" },
      {
        "content-type": "application/json",
        "x-hoox-setup-token": "wrong-setup-token-with-at-least-32-chars",
      },
    ];
    for (const headers of invalidHeaders) {
      const rejected = await fetch(`${server.origin}/v1/installation/administrator`, {
        method: "POST",
        headers,
        body: payload,
      });
      expect(rejected.status).toBe(401);
      expect((await readEnvelope(rejected)).error?.code).toBe("UNAUTHORIZED");
    }

    // 所有拒绝请求不得产生任何账号、租户、成员、会话或操作员残留。
    const afterRejects = await readInstallationState(env.admin);
    expect(afterRejects.counts).toEqual({
      app_users: 0,
      tenants: 0,
      memberships: 0,
      user_accounts: 0,
      user_sessions: 0,
      platform_control_operators: 0,
      platform_skill_operators: 0,
    });
    expect(afterRejects.administratorUserId).toBeNull();
    expect(afterRejects.initializedAt).toBeNull();

    const created = await fetch(`${server.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
      body: payload,
    });
    expect(created.status).toBe(200);
    const createdBody = (
      await readEnvelope<{
        profile: { id: string; email: string; displayName: string };
        accessToken: string;
      }>(created)
    ).data;
    if (createdBody === undefined) throw new Error("缺少初始化响应 data");
    const adminId = createdBody.profile.id;

    const afterInit = await readInstallationState(env.admin);
    expect(afterInit.counts).toEqual({
      app_users: 1,
      tenants: 1,
      memberships: 1,
      user_accounts: 1,
      user_sessions: 1,
      platform_control_operators: 1,
      platform_skill_operators: 1,
    });
    expect(afterInit.administratorUserId).toBe(adminId);
    expect(afterInit.initializedAt).toBeInstanceOf(Date);

    // 关闭原 HTTP 服务并用新 setup token 重建实例，模拟进程重启后不能重新开启安装。
    await server.app.close();
    const restarted = await startInstallationHttpServer(env.runtime, RESTART_SETUP_TOKEN);

    const restartedStatus = await fetch(`${restarted.origin}/v1/installation`);
    expect(restartedStatus.status).toBe(200);
    expect((await readEnvelope(restartedStatus)).data).toEqual({
      initialized: true,
      setupTokenRequired: false,
    });

    const reopenAttempt = await fetch(`${restarted.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hoox-setup-token": RESTART_SETUP_TOKEN,
      },
      body: JSON.stringify({
        displayName: "重启后重开",
        email: "reopen@example.invalid",
        password: "installation-test-password",
      }),
    });
    expect(reopenAttempt.status).toBe(409);
    expect((await readEnvelope(reopenAttempt)).error?.code).toBe("CONFLICT");

    const principal = await fetch(`${restarted.origin}/v1/auth/admin-principal`, {
      headers: { authorization: `Bearer ${createdBody.accessToken}` },
    });
    expect(principal.status).toBe(200);
    expect((await readEnvelope(principal)).data).toEqual({ userId: adminId });

    const afterReopen = await readInstallationState(env.admin);
    expect(afterReopen.counts).toEqual({
      app_users: 1,
      tenants: 1,
      memberships: 1,
      user_accounts: 1,
      user_sessions: 1,
      platform_control_operators: 1,
      platform_skill_operators: 1,
    });
    expect(afterReopen.administratorUserId).toBe(adminId);
  });

  it("受限 Admin Control 角色可为真实管理员会话返回资料，但不能读取邮箱", async () => {
    const env = await createIsolatedSetupDatabase();
    const identity = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);
    try {
      const installed = await fetch(`${identity.origin}/v1/installation/administrator`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
        body: JSON.stringify({
          displayName: "会话管理员",
          email: "session-admin@example.invalid",
          password: "installation-test-password",
        }),
      });
      expect(installed.status).toBe(200);
      const session = (
        await readEnvelope<{ accessToken: string; profile: { id: string } }>(installed)
      ).data;
      if (session === undefined) throw new Error("缺少初始化会话");
      const repository = new PgAdminControlRepository(
        env.control,
        new ModelProviderCredentialCipher(randomBytes(32).toString("hex")),
      );
      const control = createAdminControlApiApp(
        {
          auth: createAdminSessionAuthResolver(identity.origin),
          controlAccess: repository,
          control: {} as AdminControlApiDependencies["control"],
          identity: {} as AdminControlApiDependencies["identity"],
          modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
          skills: {} as AdminControlApiDependencies["skills"],
          readiness: { async probe() {} },
        },
        { logger: false },
      );
      try {
        const access = await control.inject({
          method: "GET",
          url: "/v1/admin/control/access",
          headers: { authorization: `Bearer ${session.accessToken}` },
        });
        expect(access.statusCode).toBe(200);
        expect(access.json().data).toEqual({
          allowed: true,
          actor: { userId: session.profile.id, displayName: "会话管理员" },
        });
        await expect(env.control.query("SELECT email FROM user_accounts")).rejects.toMatchObject({
          code: "42501",
        });
      } finally {
        await control.close();
      }
    } finally {
      await identity.app.close();
    }
  });

  it("正式 HTTP 入口并发初始化只提交一个管理员，败方返回 409 且无账号、Tenant 或 Session 残留", async () => {
    const env = await createIsolatedSetupDatabase();
    const runtimeA = env.createRuntimePool(1);
    const runtimeB = env.createRuntimePool(1);
    const serverA = await startInstallationHttpServer(runtimeA, SETUP_TOKEN);
    const serverB = await startInstallationHttpServer(runtimeB, SETUP_TOKEN);

    // 预先锁住 installation_state 单例行，让两个独立 HTTP 请求在通过 initialized() 检查与 scrypt
    // 后同时阻塞在真实 PostgreSQL 行锁上，再一次性放行制造确定性并发竞争。
    const barrierClient = await env.admin.connect();
    let responses: [Response, Response];
    try {
      await barrierClient.query("BEGIN");
      const pidResult = await barrierClient.query<{ readonly pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const blockerPid = pidResult.rows[0]?.pid;
      if (blockerPid === undefined) throw new Error("无法获取屏障连接 PID");
      await barrierClient.query(
        "SELECT administrator_user_id FROM installation_state WHERE singleton=true FOR UPDATE",
      );

      const first = fetch(`${serverA.origin}/v1/installation/administrator`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
        body: JSON.stringify({
          displayName: "管理员甲",
          email: "first@example.invalid",
          password: "installation-test-password",
        }),
      });
      const second = fetch(`${serverB.origin}/v1/installation/administrator`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
        body: JSON.stringify({
          displayName: "管理员乙",
          email: "second@example.invalid",
          password: "installation-test-password",
        }),
      });

      try {
        await waitForBlockedWaiters(env.admin, blockerPid, 2);
      } catch (error) {
        await barrierClient.query("ROLLBACK").catch(() => undefined);
        await Promise.allSettled([first, second]);
        throw error;
      }
      await barrierClient.query("COMMIT");
      responses = await Promise.all([first, second]);
    } catch (error) {
      await barrierClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      barrierClient.release();
    }

    const parsed = await Promise.all(
      responses.map(async (response) => ({
        status: response.status,
        body: (await response.json()) as {
          data?: { profile: { id: string; email: string }; accessToken: string };
          error?: { code: string };
        },
      })),
    );
    const winners = parsed.filter((entry) => entry.status === 200);
    const losers = parsed.filter((entry) => entry.status === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.body.error?.code).toBe("CONFLICT");

    const winner = winners[0]?.body.data;
    if (winner === undefined) throw new Error("缺少并发初始化胜方响应");
    const loserEmail =
      winner.profile.email === "first@example.invalid"
        ? "second@example.invalid"
        : "first@example.invalid";

    // 直接核对真实数据库各表行数与归属，确认败方事务没有任何残留。
    const state = await readInstallationState(env.admin);
    expect(state.counts).toEqual({
      app_users: 1,
      tenants: 1,
      memberships: 1,
      user_accounts: 1,
      user_sessions: 1,
      platform_control_operators: 1,
      platform_skill_operators: 1,
    });
    expect(state.administratorUserId).toBe(winner.profile.id);
    expect(
      (
        await env.admin.query<{ readonly user_id: string; readonly normalized_email: string }>(
          "SELECT user_id, normalized_email FROM user_accounts",
        )
      ).rows,
    ).toEqual([{ user_id: winner.profile.id, normalized_email: winner.profile.email }]);
    expect(
      (
        await env.admin.query<{ readonly owner_user_id: string }>(
          "SELECT owner_user_id FROM tenants",
        )
      ).rows,
    ).toEqual([{ owner_user_id: winner.profile.id }]);
    expect(
      (await env.admin.query<{ readonly user_id: string }>("SELECT user_id FROM user_sessions"))
        .rows,
    ).toEqual([{ user_id: winner.profile.id }]);

    const winnerPrincipal = await fetch(`${serverA.origin}/v1/auth/admin-principal`, {
      headers: { authorization: `Bearer ${winner.accessToken}` },
    });
    expect(winnerPrincipal.status).toBe(200);
    expect((await readEnvelope(winnerPrincipal)).data).toEqual({ userId: winner.profile.id });

    const loserLogin = await fetch(`${serverB.origin}/v1/installation/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: loserEmail, password: "installation-test-password" }),
    });
    expect(loserLogin.status).toBe(401);
    expect((await readEnvelope(loserLogin)).error?.code).toBe("UNAUTHORIZED");

    const winnerLogin = await fetch(`${serverB.origin}/v1/installation/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: winner.profile.email,
        password: "installation-test-password",
      }),
    });
    expect(winnerLogin.status).toBe(200);
    expect((await readEnvelope<{ profile: { id: string } }>(winnerLogin)).data?.profile.id).toBe(
      winner.profile.id,
    );
  });

  it("迁移后由运维新增的禁用管理员也关闭首次安装且不残留竞争记录", async () => {
    const env = await createIsolatedSetupDatabase();
    const server = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);

    await env.admin.query(
      "INSERT INTO app_users(id,created_at) VALUES('legacy_admin',clock_timestamp())",
    );
    await env.admin.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES('legacy_admin','admin','disabled')",
    );
    expect(await env.installation.initialized()).toBe(true);

    const status = await fetch(`${server.origin}/v1/installation`);
    expect(status.status).toBe(200);
    expect((await readEnvelope(status)).data).toEqual({
      initialized: true,
      setupTokenRequired: false,
    });

    const httpConflict = await fetch(`${server.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
      body: JSON.stringify({
        displayName: "竞争安装",
        email: "legacy-http-race@example.invalid",
        password: "installation-test-password",
      }),
    });
    expect(httpConflict.status).toBe(409);
    expect((await readEnvelope(httpConflict)).error?.code).toBe("CONFLICT");

    const service = createLocalAccountAuthService({
      repository: new PgLocalAccountRepository(env.runtime),
      clock: { now: () => now },
      initialAdministrator: true,
    });
    await expect(
      service.register({
        displayName: "竞争安装",
        email: "legacy-race@example.invalid",
        password: "installation-test-password",
      }),
    ).rejects.toMatchObject({ kind: "conflict" });

    const state = await readInstallationState(env.admin);
    expect(state.counts).toEqual({
      app_users: 1,
      tenants: 0,
      memberships: 0,
      user_accounts: 0,
      user_sessions: 0,
      platform_control_operators: 1,
      platform_skill_operators: 0,
    });
  });

  it("同邮箱本地注册与 Better Auth 交换不能接管本地管理员，返回明确 conflict 分类", async () => {
    const env = await createIsolatedSetupDatabase();
    const server = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);
    const created = await fetch(`${server.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
      body: JSON.stringify({
        displayName: "管理员",
        email: "owner@example.invalid",
        password: "installation-test-password",
      }),
    });
    expect(created.status).toBe(200);
    const administratorId = (await readEnvelope<{ profile: { id: string } }>(created)).data?.profile
      .id;
    if (administratorId === undefined) throw new Error("缺少管理员 ID");

    const repository = new PgLocalAccountRepository(env.runtime);
    const localService = createLocalAccountAuthService({
      repository,
      clock: { now: () => now },
    });
    await expect(
      localService.register({
        displayName: "同邮箱抢注",
        email: "OWNER@example.invalid",
        password: "installation-test-password",
      }),
    ).rejects.toMatchObject({ kind: "conflict" });

    const exchangeResult = await repository.exchangeBetterAuthIdentity({
      userId: "user_attacker",
      personalTenantId: "tenant_attacker",
      membershipId: "membership_attacker",
      email: "owner@example.invalid",
      displayName: "冒名账号",
      betterAuthUserId: "better_auth_attacker",
      createdAt: now,
      sessionExpiresAt: "2026-12-15T08:00:00.000Z",
      sessionTokenDigest: "a".repeat(64),
    });
    expect(exchangeResult).toBe("conflict");
    expect(await env.installation.canAccessControl(administratorId)).toBe(true);
    expect((await readInstallationState(env.admin)).counts).toEqual({
      app_users: 1,
      tenants: 1,
      memberships: 1,
      user_accounts: 1,
      user_sessions: 1,
      platform_control_operators: 1,
      platform_skill_operators: 1,
    });
  });

  it("既有 viewer、operator 与 Skill 管理身份保留权限入口，禁用后拒绝", async () => {
    const env = await createIsolatedSetupDatabase();
    const server = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);
    const created = await fetch(`${server.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
      body: JSON.stringify({
        displayName: "管理员",
        email: "roles@example.invalid",
        password: "installation-test-password",
      }),
    });
    expect(created.status).toBe(200);
    const administratorId = (await readEnvelope<{ profile: { id: string } }>(created)).data?.profile
      .id;
    if (administratorId === undefined) throw new Error("缺少管理员 ID");

    for (const role of ["viewer", "operator"]) {
      const id = `existing_${role}`;
      await env.admin.query("INSERT INTO app_users(id,created_at) VALUES($1,clock_timestamp())", [
        id,
      ]);
      await env.admin.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,$2,'active')",
        [id, role],
      );
      expect(await env.installation.canAccessControl(id)).toBe(true);
      expect(await env.installation.isAdministrator(id)).toBe(false);
      await env.admin.query(
        "UPDATE platform_control_operators SET status='disabled' WHERE user_id=$1",
        [id],
      );
      expect(await env.installation.canAccessControl(id)).toBe(false);
    }
    const skill = await env.admin.query(
      "SELECT role,status FROM platform_skill_operators WHERE user_id=$1",
      [administratorId],
    );
    expect(skill.rows).toEqual([{ role: "admin", status: "active" }]);
  });

  it("Runtime 不能重置安装状态、删除状态或将其他用户提权，并断言明确的 42501 错误分类", async () => {
    const env = await createIsolatedSetupDatabase();
    const server = await startInstallationHttpServer(env.runtime, SETUP_TOKEN);
    const created = await fetch(`${server.origin}/v1/installation/administrator`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hoox-setup-token": SETUP_TOKEN },
      body: JSON.stringify({
        displayName: "管理员",
        email: "rls@example.invalid",
        password: "installation-test-password",
      }),
    });
    expect(created.status).toBe(200);
    const administratorId = (await readEnvelope<{ profile: { id: string } }>(created)).data?.profile
      .id;
    if (administratorId === undefined) throw new Error("缺少管理员 ID");

    // 先插入真实存在的攻击者 app_users 行，确保拒绝来自 RLS/权限（42501）而非外键缺失（23503）。
    await env.admin.query(
      "INSERT INTO app_users(id,created_at) VALUES('user_attacker',clock_timestamp())",
    );

    await expect(env.runtime.query("DELETE FROM installation_state")).rejects.toMatchObject({
      code: "42501",
    });
    const reset = await env.runtime.query(
      "UPDATE installation_state SET administrator_user_id=NULL,initialized_at=NULL WHERE singleton=true",
    );
    expect(reset.rowCount).toBe(0);

    await expect(
      withTenantTransaction(
        env.runtime,
        { tenantId: "tenant_attacker", userId: "user_attacker" },
        async (client) => {
          await client.query(
            "INSERT INTO platform_control_operators(user_id,role,status) VALUES('user_attacker','admin','active')",
          );
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });

    await expect(
      withTenantTransaction(
        env.runtime,
        { tenantId: "tenant_attacker", userId: "user_attacker" },
        async (client) => {
          await client.query(
            "INSERT INTO platform_skill_operators(user_id,role,status) VALUES('user_attacker','admin','active')",
          );
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });

    expect(await env.installation.initialized()).toBe(true);
    expect(await env.installation.isAdministrator("user_attacker")).toBe(false);
    expect(await env.installation.isAdministrator(administratorId)).toBe(true);
    const state = await readInstallationState(env.admin);
    expect(state.counts.platform_control_operators).toBe(1);
    expect(state.counts.platform_skill_operators).toBe(1);
    expect(state.administratorUserId).toBe(administratorId);
  });
});
