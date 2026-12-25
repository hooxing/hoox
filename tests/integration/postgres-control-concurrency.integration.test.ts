import { AdminControlService } from "../../runtime-ts/packages/admin-control/src/index.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import {
  PgAdminControlRepository,
  PgRuntimeControlConfigurationRepository,
} from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import {
  PgSandboxControlRepository,
  PgSandboxConfigurationResolver,
} from "../../runtime-ts/packages/persistence/src/pg-sandbox-configuration.js";
import {
  PgAdminWebToolsConfigurationRepository,
  PgRuntimeWebToolsConfigurationRepository,
} from "../../runtime-ts/packages/persistence/src/pg-web-tools-configuration.js";
import { PgRuntimeConfigTransfer } from "../../runtime-ts/packages/persistence/src/pg-runtime-config-transfer.js";
import { randomBytes } from "node:crypto";
import {
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  isoTimestamp,
  membershipId,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import {
  emptyIdentityConfiguration,
  type IdentityConfiguration,
} from "../../runtime-ts/packages/identity/src/index.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgCoreRepositories } from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgIdentityConfigurationRepository } from "../../runtime-ts/packages/persistence/src/pg-identity-configuration.js";
import { readRunAgentSnapshot } from "../../runtime-ts/packages/persistence/src/pg-run-agent-snapshot.js";
import { PgRunDispatchCreation } from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import {
  PgPublicUserAppRepository,
  PgUserAppRepository,
  UserAppSettingsError,
} from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

const IDENTITY_SECRET = "concurrency-test-identity-secret-32-bytes";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

async function createIsolatedControlDatabase() {
  const bootstrap = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrap) throw new Error("缺少 DATABASE_BOOTSTRAP_URL 测试管理连接");
  const bootstrapUrl = new URL(bootstrap);
  const suffix = randomBytes(6).toString("hex");
  const database = `it_ctrl_race_${suffix}`;
  const schema = `ctrl_race_${suffix}`;
  const password = randomBytes(24).toString("hex");
  const role = (name: string) => `it_cr_${name}_${suffix}`;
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

  const cluster = createPostgresPool({ connectionString: bootstrap, maxConnections: 1 });
  const pools: Pool[] = [];
  let created = false;
  cleanups.push(async () => {
    try {
      await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
      if (created) {
        await cluster.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      }
      await cluster.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
      for (const roleName of Object.values(roles)) {
        await cluster.query(`DROP ROLE IF EXISTS "${roleName}"`);
      }
    } finally {
      await cluster.end().catch(() => undefined);
    }
  });

  const openPool = (login?: string, maxConnections = 2): Pool => {
    const url = new URL(bootstrapUrl);
    url.pathname = `/${database}`;
    if (login !== undefined) {
      url.username = login;
      url.password = password;
    }
    const pool = createPostgresPool({ connectionString: url.href, schema, maxConnections });
    pools.push(pool);
    return pool;
  };

  await cluster.query(`CREATE DATABASE "${database}"`);
  created = true;
  const admin = openPool(undefined, 4);
  const roleOptions =
    "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS";
  await withTransaction(admin, async (client) => {
    await client.query(
      `REVOKE CONNECT, TEMPORARY ON DATABASE "${database}" FROM PUBLIC;
       REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC`,
    );
    for (const roleName of Object.values(roles)) {
      await client.query(
        `CREATE ROLE "${roleName}" ${roleOptions} PASSWORD '${password}';
         GRANT CONNECT ON DATABASE "${database}" TO "${roleName}"`,
      );
    }
    await client.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
    await bootstrapEvaluationRole(client, roles.runtimeRole);
  });

  const migrator = openPool(roles.migratorRole, 1);
  await migrateUp(migrator, { ...roles, schema });
  await migrator.end();

  const runtime = openPool(roles.runtimeRole, 4);
  const control = openPool(roles.adminControlRole, 4);
  const openControlConnection = () => openPool(roles.adminControlRole, 1);

  await admin.query(
    `INSERT INTO app_users(id,created_at) VALUES ('user_admin_a',now()),('user_admin_b',now());
     INSERT INTO platform_control_operators(user_id,role,status)
       VALUES ('user_admin_a','admin','active'),('user_admin_b','admin','active')`,
  );

  return { admin, runtime, control, openControlConnection };
}

async function waitForBlockedWaiters(
  admin: Pool,
  blockerPid: number,
  expectedCount: number,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // 沿 pg_blocking_pids 求传递闭包，覆盖多事务争抢同一行 FOR UPDATE 时的 tuple 锁链式等待。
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
  throw new Error(`等待 ${expectedCount} 个并发事务阻塞在锁屏障超时`);
}

async function withRowLockBarrier<T>(
  admin: Pool,
  lockSql: string,
  params: readonly unknown[],
  expectedWaiters: number,
  launch: () => Promise<T>,
): Promise<T> {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    const pid = (await client.query<{ readonly pid: number }>("SELECT pg_backend_pid() AS pid"))
      .rows[0]?.pid;
    if (pid === undefined) throw new Error("无法获取锁屏障连接 PID");
    await client.query(lockSql, [...params]);
    const inFlight = launch();
    try {
      await waitForBlockedWaiters(admin, pid, expectedWaiters);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      await inFlight.catch(() => undefined);
      throw error;
    }
    await client.query("COMMIT");
    return await inFlight;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function publishAgent(
  repository: PgAgentDefinitionRepository,
  id: string,
  revisionId: string,
  displayName: string,
) {
  const content = {
    displayName,
    description: `${displayName} 说明`,
    suggestedQuestions: [],
    operatorInstructions: `你是${displayName}。`,
    harnessPrompt: "基于事实回答。",
    model: { mode: "platform_default" as const },
    tools: { mode: "platform_default" as const },
    skillVersions: [],
    includeTenantSkills: false,
    sandboxIdleAction: "pause" as const,
    memory: { mode: "platform_default" as const },
  };
  await repository.createDraft({
    actorUserId: "user_admin_a",
    id,
    revisionId,
    expectedGeneration: 0,
    idempotencyKey: `create-${id}-${revisionId}`,
    content,
  });
  await repository.publish({
    actorUserId: "user_admin_a",
    definitionId: id,
    revisionId,
    expectedGeneration: 0,
    idempotencyKey: `publish-${id}-${revisionId}`,
  });
}

function buildOidcConfig(versionToken: number, label: string): IdentityConfiguration {
  return {
    ...emptyIdentityConfiguration(true),
    versionToken,
    customOidc: {
      enabled: true,
      disableBuiltinLogin: true,
      protocol: "oidc",
      issuerUrl: `https://${label}.example.invalid`,
      displayName: `身份源 ${label}`,
      clientId: `client-${label}`,
      scopes: ["openid", "email"],
      secretConfigured: true,
    },
  };
}

describe("真实 PostgreSQL OIDC 配置与用户端 Agent 绑定并发不变量", () => {
  it("OIDC 身份配置在同 versionToken 下并发更新只有一个成功，配置与密文不撕裂且无重复审计", async () => {
    const env = await createIsolatedControlDatabase();
    const repoA = new PgIdentityConfigurationRepository(env.openControlConnection());
    const repoB = new PgIdentityConfigurationRepository(env.openControlConnection());

    // 先写入初始 v1。
    const init = await repoA.save({
      actorUserId: "user_admin_a",
      expectedVersionToken: 0,
      idempotencyKey: "oidc-init-v1",
      requestDigest: sha256Digest("1".repeat(64)),
      reason: "初始化 OIDC",
      configuration: buildOidcConfig(1, "init"),
      secrets: { customOidcSecret: "secret-init-v1", providerSecrets: {} },
      secret: IDENTITY_SECRET,
    });
    expect(init).toBe("saved");

    // 两个独立物理连接同时以 expectedVersionToken = 1 竞争更新为 v2。
    const [outcomeA, outcomeB] = await withRowLockBarrier(
      env.admin,
      "SELECT version_token FROM identity_auth_configuration WHERE singleton='global' FOR UPDATE",
      [],
      2,
      () =>
        Promise.all([
          repoA.save({
            actorUserId: "user_admin_a",
            expectedVersionToken: 1,
            idempotencyKey: "oidc-race-a",
            requestDigest: sha256Digest("a".repeat(64)),
            reason: "管理员 A 切换身份源",
            configuration: buildOidcConfig(2, "alpha"),
            secrets: { customOidcSecret: "secret-alpha-v2", providerSecrets: {} },
            secret: IDENTITY_SECRET,
          }),
          repoB.save({
            actorUserId: "user_admin_b",
            expectedVersionToken: 1,
            idempotencyKey: "oidc-race-b",
            requestDigest: sha256Digest("b".repeat(64)),
            reason: "管理员 B 切换身份源",
            configuration: buildOidcConfig(2, "beta"),
            secrets: { customOidcSecret: "secret-beta-v2", providerSecrets: {} },
            secret: IDENTITY_SECRET,
          }),
        ]),
    );

    expect([outcomeA, outcomeB].sort()).toEqual(["conflict", "saved"]);
    const winner = outcomeA === "saved" ? "alpha" : "beta";
    const winnerActor = outcomeA === "saved" ? "user_admin_a" : "user_admin_b";
    const winnerKey = outcomeA === "saved" ? "oidc-race-a" : "oidc-race-b";

    const persisted = await repoA.read(IDENTITY_SECRET, "user_admin_a");
    expect(persisted?.configuration.versionToken).toBe(2);
    expect(persisted?.configuration.updatedBy).toBe(winnerActor);
    expect(persisted?.configuration.customOidc?.issuerUrl).toBe(
      `https://${winner}.example.invalid`,
    );
    expect(persisted?.secrets.customOidcSecret).toBe(`secret-${winner}-v2`);

    const audits = await env.admin.query<{
      readonly actor_user_id: string;
      readonly version_token: string;
    }>(
      "SELECT actor_user_id, version_token::text FROM identity_auth_audits ORDER BY version_token",
    );
    expect(audits.rows).toEqual([
      { actor_user_id: "user_admin_a", version_token: "1" },
      { actor_user_id: winnerActor, version_token: "2" },
    ]);
    const commands = await env.admin.query<{ readonly idempotency_key: string }>(
      "SELECT idempotency_key FROM identity_auth_commands ORDER BY idempotency_key",
    );
    expect(commands.rows.map((row) => row.idempotency_key)).toEqual(["oidc-init-v1", winnerKey]);

    const sameKeyRequest = {
      actorUserId: "user_admin_a",
      expectedVersionToken: 2,
      idempotencyKey: "oidc-same-key-v3",
      requestDigest: sha256Digest("c".repeat(64)),
      reason: "同键并发重放检查",
      configuration: buildOidcConfig(3, "gamma"),
      secrets: { customOidcSecret: "secret-gamma-v3", providerSecrets: {} },
      secret: IDENTITY_SECRET,
    } as const;
    const [sameA, sameB] = await withRowLockBarrier(
      env.admin,
      "SELECT version_token FROM identity_auth_configuration WHERE singleton='global' FOR UPDATE",
      [],
      2,
      () => Promise.all([repoA.save(sameKeyRequest), repoB.save(sameKeyRequest)]),
    );
    expect([sameA, sameB].sort()).toEqual(["replayed", "saved"]);
    expect(await repoA.save(sameKeyRequest)).toBe("replayed");
    const auditCountV3 = await env.admin.query<{ readonly count: string }>(
      "SELECT count(*)::text AS count FROM identity_auth_audits WHERE version_token=3",
    );
    expect(auditCountV3.rows[0]?.count).toBe("1");
    expect(
      (
        await env.admin.query(
          "SELECT request_digest, response FROM identity_auth_commands WHERE actor_user_id=$1 AND idempotency_key=$2",
          [sameKeyRequest.actorUserId, sameKeyRequest.idempotencyKey],
        )
      ).rows,
    ).toEqual([{ request_digest: sameKeyRequest.requestDigest, response: { versionToken: 3 } }]);

    const divergentA = {
      ...sameKeyRequest,
      expectedVersionToken: 3,
      idempotencyKey: "oidc-same-key-v4",
      requestDigest: sha256Digest("d".repeat(64)),
      configuration: buildOidcConfig(4, "delta"),
    };
    const divergentB = {
      ...divergentA,
      requestDigest: sha256Digest("e".repeat(64)),
      configuration: buildOidcConfig(4, "epsilon"),
    };
    const [resultA, resultB] = await withRowLockBarrier(
      env.admin,
      "SELECT version_token FROM identity_auth_configuration WHERE singleton='global' FOR UPDATE",
      [],
      2,
      () => Promise.all([repoA.save(divergentA), repoB.save(divergentB)]),
    );
    expect([resultA, resultB].sort()).toEqual(["conflict", "saved"]);
    const savedRequest = resultA === "saved" ? divergentA : divergentB;
    expect(
      (
        await env.admin.query(
          "SELECT request_digest, response FROM identity_auth_commands WHERE actor_user_id=$1 AND idempotency_key=$2",
          [savedRequest.actorUserId, savedRequest.idempotencyKey],
        )
      ).rows,
    ).toEqual([{ request_digest: savedRequest.requestDigest, response: { versionToken: 4 } }]);
  });

  it("两个管理员并发使用同一 generation 改绑不同 Agent：恰好一个成功、无重复审计，且老对话归属与快照一致", async () => {
    const env = await createIsolatedControlDatabase();
    const agents = new PgAgentDefinitionRepository(env.control);
    await publishAgent(agents, "agent_alpha", "rev_alpha_1", "阿尔法助手");
    await publishAgent(agents, "agent_beta", "rev_beta_1", "贝塔助手");

    // 改绑前先建立普通用户、老用户端对话、老 API 对话与既有 Run（均在 agent_default 期间创建）。
    const now = isoTimestamp("2026-12-01T10:00:00.000Z");
    const core = new PgCoreRepositories(env.runtime);
    const endUser = createUser(userId("user_end_legacy"), now);
    const personal = createPersonalTenant({
      id: tenantId("tenant_end_legacy"),
      ownerMembershipId: membershipId("membership_end_legacy"),
      owner: endUser,
      createdAt: now,
    });
    await core.tenants.createPersonal({
      user: endUser,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const scope = { tenantId: personal.tenant.id, userId: endUser.id };
    const threadCreation = new PgThreadCreation(env.runtime);
    const dispatchCreation = new PgRunDispatchCreation(env.runtime);

    const oldUserAppThread = createThread({
      id: threadId("thread_old_user_app"),
      tenant: personal.tenant,
      user: endUser,
      membership: personal.ownerMembership,
      title: "改绑前用户端老对话",
      now,
    });
    await expect(
      threadCreation.createThread({
        scope,
        tenant: personal.tenant,
        user: endUser,
        membership: personal.ownerMembership,
        thread: oldUserAppThread,
        workspace: createWorkspace({
          id: workspaceId("ws_old_user_app"),
          thread: oldUserAppThread,
          now,
        }),
        userApp: true,
        idempotency: {
          key: "create-old-user-app-thread",
          requestHash: sha256Digest("1".repeat(64)),
        },
      }),
    ).resolves.toMatchObject({
      outcome: "created",
      entity: { agentDefinitionId: "agent_default" },
    });

    const oldRunBeforeRebind = createRun({
      id: runId("run_before_rebind"),
      thread: oldUserAppThread,
      now,
    });
    await expect(
      dispatchCreation.createQueuedRun({
        scope,
        thread: oldUserAppThread,
        run: oldRunBeforeRebind,
        userApp: true,
        idempotency: { key: "run-before-rebind", requestHash: sha256Digest("2".repeat(64)) },
        inputText: "改绑前的历史消息",
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    // 将历史 Run 置为终态，以便后续在同一老对话继续提交新消息。
    await env.admin.query("UPDATE runs SET status='succeeded' WHERE id=$1", [
      oldRunBeforeRebind.id,
    ]);

    const oldApiThread = createThread({
      id: threadId("thread_old_api"),
      tenant: personal.tenant,
      user: endUser,
      membership: personal.ownerMembership,
      title: "改绑前 API 老对话",
      now,
    });
    await threadCreation.createThread({
      scope,
      tenant: personal.tenant,
      user: endUser,
      membership: personal.ownerMembership,
      thread: oldApiThread,
      workspace: createWorkspace({ id: workspaceId("ws_old_api"), thread: oldApiThread, now }),
      idempotency: { key: "create-old-api-thread", requestHash: sha256Digest("3".repeat(64)) },
    });

    const userAppA = new PgUserAppRepository(env.openControlConnection());
    const userAppB = new PgUserAppRepository(env.openControlConnection());
    const initial = await userAppA.read("user_admin_a");
    expect(initial).toMatchObject({
      enabled: true,
      agentDefinitionId: "agent_default",
      generation: 0,
    });

    const results = await withRowLockBarrier(
      env.admin,
      "SELECT generation FROM user_app_settings FOR UPDATE",
      [],
      2,
      () =>
        Promise.allSettled([
          userAppA.save("user_admin_a", {
            enabled: true,
            agentDefinitionId: "agent_alpha",
            expectedGeneration: initial.generation,
            requestId: "rebind-alpha",
          }),
          userAppB.save("user_admin_b", {
            enabled: true,
            agentDefinitionId: "agent_beta",
            expectedGeneration: initial.generation,
            requestId: "rebind-beta",
          }),
        ]),
    );

    const fulfilled = results.filter(
      (
        result,
      ): result is PromiseFulfilledResult<Awaited<ReturnType<PgUserAppRepository["save"]>>> =>
        result.status === "fulfilled",
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ name: "PersistenceError", code: "CONFLICT" });

    const winner = fulfilled[0]?.value;
    if (winner === undefined) throw new Error("缺少并发改绑胜方结果");
    expect(winner.generation).toBe(1);
    expect(["agent_alpha", "agent_beta"]).toContain(winner.agentDefinitionId);
    const winnerRevisionId =
      winner.agentDefinitionId === "agent_alpha" ? "rev_alpha_1" : "rev_beta_1";

    // 管理端与公开只读视图最终状态完全一致，且仅有一条审计记录。
    expect(await userAppA.read("user_admin_a")).toEqual(winner);
    expect(await new PgPublicUserAppRepository(env.runtime).read()).toMatchObject({
      enabled: true,
      agent: { id: winner.agentDefinitionId },
    });
    const audits = await env.admin.query<{
      readonly request_id: string;
      readonly generation: number;
      readonly agent_definition_id: string;
    }>("SELECT request_id, generation, agent_definition_id FROM user_app_settings_audits");
    expect(audits.rows).toEqual([
      {
        request_id: winner.agentDefinitionId === "agent_alpha" ? "rebind-alpha" : "rebind-beta",
        generation: 1,
        agent_definition_id: winner.agentDefinitionId,
      },
    ]);

    // 核对老对话归属：threads.agent_definition_id 保持不可变，既有 Run 快照不被改写；
    // 老对话上的新用户端 Run 跟随最终胜出 Agent，而 API Run 仍保持原 Thread 绑定。
    const storedThreads = await env.admin.query<{
      readonly id: string;
      readonly agent_definition_id: string;
    }>("SELECT id, agent_definition_id FROM threads ORDER BY id");
    expect(storedThreads.rows).toEqual([
      { id: "thread_old_api", agent_definition_id: "agent_default" },
      { id: "thread_old_user_app", agent_definition_id: "agent_default" },
    ]);
    const defaultRevisionId = (
      await env.admin.query<{ readonly current_revision_id: string }>(
        "SELECT current_revision_id FROM agent_definitions WHERE id='agent_default'",
      )
    ).rows[0]?.current_revision_id;
    if (defaultRevisionId === undefined) throw new Error("缺少默认 Agent 当前版本");
    const oldSnapshot = await withTenantTransaction(env.runtime, scope, (client) =>
      readRunAgentSnapshot(client, {
        ...scope,
        threadId: oldUserAppThread.id,
        runId: oldRunBeforeRebind.id,
      }),
    );
    expect(oldSnapshot).toMatchObject({
      userApp: true,
      definitionId: "agent_default",
      revisionId: defaultRevisionId,
    });

    const newUserAppRunOnOldThread = createRun({
      id: runId("run_after_rebind_user_app"),
      thread: oldUserAppThread,
      now: isoTimestamp("2026-12-01T10:01:00.000Z"),
    });
    await expect(
      dispatchCreation.createQueuedRun({
        scope,
        thread: oldUserAppThread,
        run: newUserAppRunOnOldThread,
        userApp: true,
        idempotency: {
          key: "run-after-rebind-user-app",
          requestHash: sha256Digest("4".repeat(64)),
        },
        inputText: "改绑后在老对话继续发送",
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const newUserAppSnapshot = await withTenantTransaction(env.runtime, scope, (client) =>
      readRunAgentSnapshot(client, {
        ...scope,
        threadId: oldUserAppThread.id,
        runId: newUserAppRunOnOldThread.id,
      }),
    );
    expect(newUserAppSnapshot).toMatchObject({
      userApp: true,
      definitionId: winner.agentDefinitionId,
      revisionId: winnerRevisionId,
    });

    const newApiRunOnOldThread = createRun({
      id: runId("run_after_rebind_api"),
      thread: oldApiThread,
      now: isoTimestamp("2026-12-01T10:01:00.000Z"),
    });
    await expect(
      dispatchCreation.createQueuedRun({
        scope,
        thread: oldApiThread,
        run: newApiRunOnOldThread,
        origin: "api",
        idempotency: { key: "run-after-rebind-api", requestHash: sha256Digest("5".repeat(64)) },
        inputText: "改绑后 API 老对话发送",
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const newApiSnapshot = await withTenantTransaction(env.runtime, scope, (client) =>
      readRunAgentSnapshot(client, {
        ...scope,
        threadId: oldApiThread.id,
        runId: newApiRunOnOldThread.id,
      }),
    );
    expect(newApiSnapshot).toMatchObject({
      definitionId: "agent_default",
      revisionId: defaultRevisionId,
    });
    expect(newApiSnapshot).not.toHaveProperty("userApp");
  });

  it("并发改绑与停用/撤销同一 Agent 相撞时结果严格可线性化，启用状态永不指向已停用或已撤销 Agent", async () => {
    const env = await createIsolatedControlDatabase();
    const agentsA = new PgAgentDefinitionRepository(env.openControlConnection());
    const userAppB = new PgUserAppRepository(env.openControlConnection());
    await publishAgent(agentsA, "agent_deactivate_race", "rev_deact_1", "停用竞态助手");
    await publishAgent(agentsA, "agent_revoke_race", "rev_revk_1", "撤销竞态助手");

    // 场景 1：bind(agent_deactivate_race) 与 deactivate(agent_deactivate_race) 同时在定义行锁相撞。
    const [bindOutcome, deactivateOutcome] = await withRowLockBarrier(
      env.admin,
      "SELECT id FROM agent_definitions WHERE id=$1 FOR UPDATE",
      ["agent_deactivate_race"],
      2,
      () =>
        Promise.allSettled([
          userAppB.save("user_admin_b", {
            enabled: true,
            agentDefinitionId: "agent_deactivate_race",
            expectedGeneration: 0,
            requestId: "race-bind-deact",
          }),
          agentsA.deactivate({
            actorUserId: "user_admin_a",
            definitionId: "agent_deactivate_race",
            expectedGeneration: 1,
            idempotencyKey: "race-deact",
          }),
        ]),
    );

    expect(
      Number(bindOutcome.status === "fulfilled") + Number(deactivateOutcome.status === "fulfilled"),
    ).toBe(1);

    const stateAfterDeact = await userAppB.read("user_admin_b");
    const defAfterDeact = (
      await env.admin.query<{ readonly status: string }>(
        "SELECT status FROM agent_definitions WHERE id='agent_deactivate_race'",
      )
    ).rows[0]?.status;
    const deactAudits = (
      await env.admin.query<{ readonly count: string }>(
        "SELECT count(*)::text AS count FROM agent_definition_audits WHERE definition_id='agent_deactivate_race' AND action='disabled'",
      )
    ).rows[0]?.count;
    const bindAudits = (
      await env.admin.query<{ readonly count: string }>(
        "SELECT count(*)::text AS count FROM user_app_settings_audits WHERE agent_definition_id='agent_deactivate_race'",
      )
    ).rows[0]?.count;

    if (bindOutcome.status === "fulfilled") {
      expect(deactivateOutcome.status).toBe("rejected");
      expect((deactivateOutcome as PromiseRejectedResult).reason).toBeInstanceOf(
        UserAppSettingsError,
      );
      expect((deactivateOutcome as PromiseRejectedResult).reason).toMatchObject({ kind: "bound" });
      expect(stateAfterDeact).toMatchObject({
        enabled: true,
        agentDefinitionId: "agent_deactivate_race",
        generation: 1,
      });
      expect(defAfterDeact).toBe("published");
      expect(bindAudits).toBe("1");
      expect(deactAudits).toBe("0");
    } else {
      expect(bindOutcome.reason).toBeInstanceOf(UserAppSettingsError);
      expect(bindOutcome.reason).toMatchObject({ kind: "invalid_agent" });
      expect(stateAfterDeact).toMatchObject({
        enabled: true,
        agentDefinitionId: "agent_default",
        generation: 0,
      });
      expect(defAfterDeact).toBe("disabled");
      expect(bindAudits).toBe("0");
      expect(deactAudits).toBe("1");
    }

    // 场景 2：bind(agent_revoke_race) 与 revoke(agent_revoke_race, rev_revk_1) 同时在定义行锁相撞。
    const currentGen = stateAfterDeact.generation;
    const [bindRevokeOutcome, revokeOutcome] = await withRowLockBarrier(
      env.admin,
      "SELECT id FROM agent_definitions WHERE id=$1 FOR UPDATE",
      ["agent_revoke_race"],
      2,
      () =>
        Promise.allSettled([
          userAppB.save("user_admin_b", {
            enabled: true,
            agentDefinitionId: "agent_revoke_race",
            expectedGeneration: currentGen,
            requestId: "race-bind-revoke",
          }),
          agentsA.revoke({
            actorUserId: "user_admin_a",
            definitionId: "agent_revoke_race",
            revisionId: "rev_revk_1",
            reason: "并发撤销验证",
            expectedGeneration: 1,
            idempotencyKey: "race-revoke",
          }),
        ]),
    );

    expect(
      Number(bindRevokeOutcome.status === "fulfilled") +
        Number(revokeOutcome.status === "fulfilled"),
    ).toBe(1);

    const finalSettings = await userAppB.read("user_admin_b");
    const revkStatus = (
      await env.admin.query<{ readonly status: string }>(
        "SELECT status FROM agent_definitions WHERE id='agent_revoke_race'",
      )
    ).rows[0]?.status;
    // 核心不变量：只要用户端处于 enabled，其绑定的 Agent 在数据库中必须处于 published 且未撤销。
    const activeBoundRow = (
      await env.admin.query<{ readonly status: string; readonly revoked: boolean }>(
        `SELECT d.status,
                EXISTS (
                  SELECT 1 FROM agent_revision_revocations r WHERE r.revision_id=d.current_revision_id
                ) AS revoked
           FROM user_app_settings s
           JOIN agent_definitions d ON d.id=s.agent_definition_id
          WHERE s.enabled`,
      )
    ).rows[0];
    expect(activeBoundRow).toEqual({ status: "published", revoked: false });

    if (bindRevokeOutcome.status === "fulfilled") {
      expect((revokeOutcome as PromiseRejectedResult).reason).toMatchObject({ kind: "bound" });
      expect(finalSettings.agentDefinitionId).toBe("agent_revoke_race");
      expect(revkStatus).toBe("published");
    } else {
      expect(bindRevokeOutcome.reason).toMatchObject({ kind: "invalid_agent" });
      expect(finalSettings.agentDefinitionId).toBe(stateAfterDeact.agentDefinitionId);
      expect(revkStatus).toBe("revoked");
    }
  });
});

it("运行配置加密往返、预览防篡改、跨管理员隔离、失败回滚与重复导入", async () => {
  const { admin, control, runtime } = await createIsolatedControlDatabase();
  const actor = "user_admin_a";
  const key = () => randomBytes(32).toString("hex");
  const cipher = new ModelProviderCredentialCipher(key());
  const probes = { probeModel: async () => {}, probeMemory: async () => {} };
  const repository = new PgAdminControlRepository(control, cipher);
  const service = new AdminControlService(repository, repository, probes, []);
  const sandbox = new PgSandboxControlRepository(control, cipher);
  const web = new PgAdminWebToolsConfigurationRepository(control, cipher);
  const secrets = { model: key(), title: key(), sandbox: key(), memory: key(), web: key() };
  const transfer = new PgRuntimeConfigTransfer(
    control,
    cipher,
    probes,
    async (_profile, apiKey) => ({ healthy: apiKey === secrets.sandbox }),
  );
  const context = () => ({ actorUserId: actor, idempotencyKey: key(), requestDigest: key() });
  const blank = await transfer.exportFile(actor);
  const provider = {
    providerKey: "openrouter",
    displayName: "OpenRouter · Global supply chain risk and multilingual incident response",
    baseUrl: "https://model.example.invalid/v1",
    protocol: "openai-completions" as const,
    defaultModelId: "main",
    models: [
      {
        id: "main",
        name: "Qwen3 Coder 480B A35B Instruct",
        enabled: true,
        reasoning: false,
        input: ["text" as const],
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  };
  await service.createModelDraft(context(), { ...provider, apiKey: key() });
  const title = await service.createModelDraft(context(), {
    ...provider,
    displayName: "OpenRouter · Conversation titles",
    apiKey: secrets.title,
  });
  await service.saveModelConfiguration(context(), {
    ...provider,
    apiKey: secrets.model,
    expectedGeneration: 0,
  });
  await service.saveMemoryConfiguration(context(), {
    providerKey: "mem0",
    displayName: "Mem0",
    providerKind: "mem0",
    enabled: true,
    baseUrl: "https://memory.example.invalid",
    apiSecretRef: "managed:memory-api",
    scopeSecretRef: "platform:memory-scope",
    requestTimeoutMs: 4000,
    apiKey: secrets.memory,
    expectedGeneration: 1,
  });
  await service.saveRuntimeSettingsConfiguration(context(), {
    expectedGeneration: 2,
    titleGeneration: {
      enabled: true,
      providerKey: "openrouter",
      providerRevision: title.revision,
      modelId: "main",
    },
    workerMaxConcurrentRuns: 16,
    userMaxConcurrentRunsPerTenant: 4,
    compactionSoftLimitPercent: 80,
    compactionTargetPercent: 55,
    compactionRecentUserTokens: 4096,
    compactionMaxOutputTokens: 4096,
    compactionTimeoutMs: 60000,
  });
  await web.save(actor, {
    enabled: true,
    searchProvider: "tavily",
    fetchProvider: "tavily",
    apiKeys: { tavily: secrets.web },
  });
  const profile = {
    providerKey: "e2b" as const,
    displayName: "E2B · Asia Pacific fulfillment and inventory planning",
    endpoint: "sandbox.example.invalid",
    policy: {
      templateId: "base",
      sessionTtlSeconds: 3600,
      operationTimeoutMs: 30000,
      lifecycleTimeoutMs: 15000,
      pausedRetentionSeconds: 3600,
      idleAction: "pause" as const,
    },
  };
  await sandbox.saveProfile(actor, {
    expectedGeneration: 0,
    configuration: profile,
    apiKey: key(),
  });
  await sandbox.saveProfile(actor, {
    expectedGeneration: 1,
    configuration: profile,
    apiKey: secrets.sandbox,
  });
  await sandbox.probeProfile(actor, "e2b", 2, async () => {});
  await sandbox.publishRouting(actor, {
    expectedGeneration: 3,
    configuration: {
      mode: "single",
      targets: [{ providerKey: "e2b", profileRevision: 2, weight: 1 }],
    },
  });
  const blankPreview = await transfer.preview(actor, blank.file);
  expect(blankPreview.items).toEqual([]);
  await transfer.importFile(actor, { file: blank.file, token: blankPreview.token ?? "" });
  expect((await web.resolveKey(actor, "tavily")) === secrets.web).toBe(true);
  const { file } = await transfer.exportFile(actor);
  expect(JSON.parse(file).version).toBe(1);
  expect(Object.values(secrets).some((secret) => file.includes(secret))).toBe(false);
  expect(file.includes(actor)).toBe(false);
  await admin.query(`TRUNCATE admin_control_config_revisions,admin_control_commands,admin_control_audits,admin_control_activation_events,sandbox_provider_profiles,sandbox_routing_revisions,sandbox_control_audits CASCADE;
 UPDATE admin_control_generation SET generation=0;
 INSERT INTO sandbox_control_head(singleton) VALUES(true);
 UPDATE web_tools_configuration SET enabled=false,search_provider=null,fetch_provider=null,credentials='{}',updated_by=null`);
  const counts = async () =>
    (
      await admin.query(`SELECT
 (SELECT count(*) FROM admin_control_config_revisions) revisions,
 (SELECT count(*) FROM admin_control_commands) commands,
 (SELECT count(*) FROM admin_control_audits) audits,
 (SELECT count(*) FROM sandbox_provider_profiles) profiles,
 (SELECT count(*) FROM sandbox_control_audits) sandbox_audits,
 (SELECT generation FROM admin_control_generation) generation,
 (SELECT generation FROM sandbox_control_head) sandbox_generation,
 (SELECT enabled FROM web_tools_configuration) web`)
    ).rows;
  const empty = await counts();
  const preview = await transfer.preview(actor, file);
  expect(preview.items.map((i) => i.kind)).toEqual([
    "model",
    "title",
    "memory",
    "settings",
    "e2b",
    "routing",
    "web",
  ]);
  expect(preview.status).toBe("ready");
  expect(preview.items.every((i) => i.change === "add")).toBe(true);
  expect(Object.values(secrets).some((secret) => JSON.stringify(preview).includes(secret))).toBe(
    false,
  );
  const token = preview.token ?? "";
  const other = new PgRuntimeConfigTransfer(
    control,
    new ModelProviderCredentialCipher(key()),
    probes,
    async () => {},
  );
  const mismatch = await other.preview(actor, file);
  expect(mismatch.status).toBe("keyMismatch");
  expect(mismatch.items.map((i) => i.kind)).toEqual(["model", "title", "memory", "e2b", "tavily"]);
  await expect(other.importFile(actor, { file, token })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  for (const [bad, status] of [
    [file.slice(1), "invalid"],
    [JSON.stringify({ ...JSON.parse(file), version: 9 }), "version"],
    [file.replace("tavily", "baidu"), "invalid"],
  ] as const) {
    expect((await transfer.preview(actor, bad)).status).toBe(status);
    await expect(transfer.importFile(actor, { file: bad, token })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  }
  await expect(transfer.importFile("user_admin_b", { file, token })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(transfer.exportFile("tenant_member")).rejects.toMatchObject({
    code: "NOT_AUTHORIZED",
  });
  const failedProbe = new PgRuntimeConfigTransfer(control, cipher, probes, async () => ({
    healthy: false,
  }));
  await expect(failedProbe.importFile(actor, { file, token })).rejects.toMatchObject({
    code: "PROBE_FAILED",
  });
  expect(await counts()).toEqual(empty);
  await admin.query(
    "ALTER TABLE sandbox_control_audits ADD CONSTRAINT reject_publish CHECK(action<>'publish_routing')",
  );
  await expect(transfer.importFile(actor, { file, token })).rejects.toThrow();
  expect(await counts()).toEqual(empty);
  await admin.query("ALTER TABLE sandbox_control_audits DROP CONSTRAINT reject_publish");
  await transfer.importFile(actor, { file, token });
  const resolver = new PgRuntimeControlConfigurationRepository(runtime, cipher);
  expect((await resolver.resolveActiveModelConfiguration())?.apiKey === secrets.model).toBe(true);
  expect((await resolver.resolveTitleModelConfiguration())?.apiKey === secrets.title).toBe(true);
  expect((await resolver.resolveActiveRuntimeSettings())?.workerMaxConcurrentRuns).toBe(16);
  expect((await repository.resolveMemoryCredential(actor, "mem0", 1)) === secrets.memory).toBe(
    true,
  );
  expect(
    (
      await new PgRuntimeWebToolsConfigurationRepository(runtime, cipher).resolveConnection(
        "search",
      )
    ).apiKey === secrets.web,
  ).toBe(true);
  expect(
    (await new PgSandboxConfigurationResolver(runtime, cipher).activeProfiles())?.[0]?.apiKey ===
      secrets.sandbox,
  ).toBe(true);
  expect(
    (await repository.listAudits(actor, 20)).some((event) => event.reason.includes("导入运行配置")),
  ).toBe(true);
  const restored = await counts();
  expect(restored[0]).toMatchObject({ revisions: "4", profiles: "1" });
  const again = await transfer.preview(actor, file);
  expect(again.items.map((item) => item.change)).toEqual(again.items.map(() => "same"));
  await transfer.importFile(actor, { file, token: again.token ?? "" });
  expect(await counts()).toEqual(restored);
  await expect(transfer.importFile(actor, { file, token })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});
