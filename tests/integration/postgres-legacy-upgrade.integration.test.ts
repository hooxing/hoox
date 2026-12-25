import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { digestCanonical } from "@hoox/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import {
  loadMigrations,
  migrateDown,
  migrateUp,
} from "../../runtime-ts/packages/persistence/src/migrations.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgAdminAccessTokenRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-access-tokens.js";
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgRunScreeningRepository } from "../../runtime-ts/packages/persistence/src/pg-run-screening.js";
import {
  AgentDefinitionAccessError,
  PgAgentDefinitionRepository,
} from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgUserAppRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import { PgPlaygroundRepository } from "../../runtime-ts/packages/persistence/src/pg-playground.js";
import {
  createPostgresPool,
  type Pool,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { verifyRuntimeAccessOnClient } from "../../runtime-ts/packages/persistence/src/role-bootstrap.js";
import { PgIdentityConfigurationRepository } from "../../runtime-ts/packages/persistence/src/pg-identity-configuration.js";
import { createEmbeddedIdentityAuthService } from "../../runtime-ts/apps/api/src/embedded-identity-auth.js";

const migrationsDir = fileURLToPath(
  new URL("../../runtime-ts/packages/persistence/migrations/", import.meta.url),
);
const postgresInitScript = fileURLToPath(
  new URL("../../deploy/demo/postgres-init.sh", import.meta.url),
);
const migrationCliScript = fileURLToPath(
  new URL("../../runtime-ts/packages/persistence/dist/cli.js", import.meta.url),
);

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

interface UpgradeDatabaseHarness {
  readonly adminUrl: URL;
  readonly database: string;
  readonly schema: string;
  readonly password: string;
  readonly roles: {
    readonly runtimeRole: string;
    readonly migratorRole: string;
    readonly skillPublisherRole: string;
    readonly workerCoordinatorRole: string;
    readonly teamCoordinatorRole: string;
    readonly adminControlRole: string;
    readonly webhookDispatcherRole: string;
    readonly trajectoryDirectoryRole: string;
  };
  readonly admin: Pool;
  readonly scratch: string;
  openPool(login?: string): Pool;
  roleEnv(): NodeJS.ProcessEnv;
  runPostgresInit(): void;
  runMigrateCli(): {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
  };
}

async function createLegacyDatabase(options: {
  readonly maxVersion: number;
  readonly omitTrajectoryRole?: boolean;
}): Promise<UpgradeDatabaseHarness> {
  const bootstrap = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrap) throw new Error("缺少 DATABASE_BOOTSTRAP_URL 测试管理连接");
  const adminUrl = new URL(bootstrap);
  const suffix = randomBytes(6).toString("hex");
  const database = `it_upgrade_${suffix}`;
  const schema = "demo_upgrade_schema";
  const password = randomBytes(24).toString("hex");
  const role = (name: string) => `it_upg_${name}_${suffix}`;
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
  const scratch = await mkdtemp(join(tmpdir(), "hoox-legacy-upgrade-"));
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
      await rm(scratch, { recursive: true, force: true });
    }
  });

  const openPool = (login?: string): Pool => {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    if (login !== undefined) {
      url.username = login;
      url.password = password;
    }
    const pool = createPostgresPool({ connectionString: url.href, schema, maxConnections: 2 });
    pools.push(pool);
    return pool;
  };

  await cluster.query(`CREATE DATABASE "${database}"`);
  created = true;
  const admin = openPool();
  await admin.query(
    `REVOKE ALL ON DATABASE "${database}" FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC`,
  );

  const initialRoles = options.omitTrajectoryRole
    ? Object.entries(roles)
        .filter(([key]) => key !== "trajectoryDirectoryRole")
        .map(([, value]) => value)
    : Object.values(roles);

  for (const roleName of initialRoles) {
    await admin.query(
      `CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${password}';
       GRANT CONNECT ON DATABASE "${database}" TO "${roleName}"`,
    );
  }
  await admin.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
  await withTransaction(admin, (client) => bootstrapEvaluationRole(client, roles.runtimeRole));

  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql"));
  for (const file of files) {
    const version = Number.parseInt(file.slice(0, 4), 10);
    if (version <= options.maxVersion) {
      await copyFile(join(migrationsDir, file), join(scratch, file));
    }
  }
  const migrator = openPool(roles.migratorRole);
  const initialSecurity = options.omitTrajectoryRole
    ? {
        runtimeRole: roles.runtimeRole,
        migratorRole: roles.migratorRole,
        skillPublisherRole: roles.skillPublisherRole,
        workerCoordinatorRole: roles.workerCoordinatorRole,
        teamCoordinatorRole: roles.teamCoordinatorRole,
        adminControlRole: roles.adminControlRole,
        webhookDispatcherRole: roles.webhookDispatcherRole,
      }
    : roles;
  await migrateUp(migrator, { ...initialSecurity, schema, directory: scratch });
  await migrator.end();

  const roleEnv = (): NodeJS.ProcessEnv => {
    const migratorUrl = new URL(adminUrl);
    migratorUrl.pathname = `/${database}`;
    migratorUrl.username = roles.migratorRole;
    migratorUrl.password = password;
    return {
      ...process.env,
      PGHOST: adminUrl.hostname,
      PGPORT: adminUrl.port || "5432",
      PGPASSWORD: decodeURIComponent(adminUrl.password),
      POSTGRES_USER: decodeURIComponent(adminUrl.username),
      POSTGRES_DB: database,
      DATABASE_SCHEMA: schema,
      MIGRATION_DATABASE_URL: migratorUrl.href,
      DATABASE_RUNTIME_ROLE: roles.runtimeRole,
      DATABASE_RUNTIME_PASSWORD: password,
      DATABASE_MIGRATOR_ROLE: roles.migratorRole,
      DATABASE_MIGRATOR_PASSWORD: password,
      DATABASE_SKILL_PUBLISHER_ROLE: roles.skillPublisherRole,
      DATABASE_SKILL_PUBLISHER_PASSWORD: password,
      DATABASE_WORKER_COORDINATOR_ROLE: roles.workerCoordinatorRole,
      DATABASE_WORKER_COORDINATOR_PASSWORD: password,
      DATABASE_TRAJECTORY_DIRECTORY_ROLE: roles.trajectoryDirectoryRole,
      DATABASE_TRAJECTORY_DIRECTORY_PASSWORD: password,
      DATABASE_TEAM_COORDINATOR_ROLE: roles.teamCoordinatorRole,
      DATABASE_TEAM_COORDINATOR_PASSWORD: password,
      DATABASE_WEBHOOK_DISPATCHER_ROLE: roles.webhookDispatcherRole,
      DATABASE_WEBHOOK_DISPATCHER_PASSWORD: password,
      DATABASE_ADMIN_CONTROL_ROLE: roles.adminControlRole,
      DATABASE_ADMIN_CONTROL_PASSWORD: password,
    };
  };

  const runPostgresInit = () => {
    const result = spawnSync("sh", [postgresInitScript], {
      env: roleEnv(),
      encoding: "utf8",
    });
    if (result.status !== 0) {
      throw new Error(`postgres-init.sh 执行失败（exit=${result.status}）：${result.stderr}`);
    }
  };

  const runMigrateCli = () => {
    const result = spawnSync(process.execPath, [migrationCliScript, "up"], {
      env: { ...roleEnv(), RUNTIME_ENV: "development" },
      encoding: "utf8",
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  return {
    adminUrl,
    database,
    schema,
    password,
    roles,
    admin,
    scratch,
    openPool,
    roleEnv,
    runPostgresInit,
    runMigrateCli,
  };
}

async function seedLegacyAccountsAndControlData(admin: Pool) {
  const accounts = [
    {
      id: "user_legacy_admin",
      tenant: "tenant_legacy_admin",
      membership: "membership_legacy_admin",
      email: "legacy-admin@example.invalid",
      displayName: "历史管理员",
      status: "active",
    },
    {
      id: "user_legacy_operator",
      tenant: "tenant_legacy_operator",
      membership: "membership_legacy_operator",
      email: "legacy-operator@example.invalid",
      displayName: "历史运营",
      status: "active",
    },
    {
      id: "user_legacy_viewer",
      tenant: "tenant_legacy_viewer",
      membership: "membership_legacy_viewer",
      email: "legacy-viewer@example.invalid",
      displayName: "历史只读",
      status: "active",
    },
    {
      id: "user_legacy_disabled_admin",
      tenant: "tenant_legacy_disabled_admin",
      membership: "membership_legacy_disabled_admin",
      email: "legacy-disabled@example.invalid",
      displayName: "已停用管理员",
      status: "active",
    },
    {
      id: "user_legacy_member",
      tenant: "tenant_legacy_member",
      membership: "membership_legacy_member",
      email: "legacy-member@example.invalid",
      displayName: "普通用户",
      status: "active",
    },
  ] as const;

  const salt = Buffer.alloc(16, 0x11);
  const hash = Buffer.alloc(32, 0x22);
  for (const account of accounts) {
    await admin.query("INSERT INTO app_users(id,created_at) VALUES($1,now())", [account.id]);
    await admin.query(
      "INSERT INTO tenants(id,kind,owner_user_id,created_at) VALUES($1,'personal',$2,now())",
      [account.tenant, account.id],
    );
    await admin.query(
      `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
       VALUES($1,$2,$3,'owner','active',now())`,
      [account.tenant, account.membership, account.id],
    );
    await admin.query(
      `INSERT INTO user_accounts(
         user_id,personal_tenant_id,email,normalized_email,display_name,status,
         password_algorithm,password_salt,password_hash,created_at,updated_at
       ) VALUES($1,$2,$3,$3,$4,$5,'scrypt-v1',$6,$7,now(),now())`,
      [account.id, account.tenant, account.email, account.displayName, account.status, salt, hash],
    );
  }
  await admin.query(
    `UPDATE installation_state
        SET administrator_user_id='user_legacy_admin', initialized_at=now()
      WHERE singleton=true`,
  );
  await admin.query(
    `INSERT INTO platform_control_operators(user_id,role,status) VALUES
       ('user_legacy_admin','admin','active'),
       ('user_legacy_operator','operator','active'),
       ('user_legacy_viewer','viewer','active'),
       ('user_legacy_disabled_admin','admin','disabled')`,
  );
  await admin.query(
    "INSERT INTO platform_skill_operators(user_id,role,status) VALUES('user_legacy_admin','admin','active')",
  );
}

const legacyAgentContent = {
  displayName: "历史客服助手",
  description: "旧版本创建的已发布 Agent",
  suggestedQuestions: ["如何升级？"],
  operatorInstructions: "使用中文回答。",
  harnessPrompt: "严格基于既有事实回复。",
  model: { mode: "platform_default" as const },
  tools: { mode: "platform_default" as const },
  skillVersions: [],
  includeTenantSkills: false,
  sandboxIdleAction: "pause" as const,
  memory: { mode: "platform_default" as const },
};

describe("旧数据卷真实原位升级与 Admin Control ACL 兼容", () => {
  it("从 0094 升级保留旧批次成员，且新快照只能由 Admin Control 读取和追加", async () => {
    const env = await createLegacyDatabase({ maxVersion: 94 });
    await withTransaction(env.admin, async (client) => {
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO "${env.schema}".run_screening_batch_runs(tenant_id,batch_id,run_id)
          VALUES('tenant_old','batch_old','run_old')`,
      );
    });
    const upgraded = env.runMigrateCli();
    expect(upgraded.status, upgraded.stderr).toBe(0);
    expect(upgraded.stdout).toContain(
      `HOOX_MIGRATIONS_APPLIED=${(await loadMigrations()).filter((migration) => migration.version > 94).length}`,
    );
    expect(
      (
        await env.admin.query(
          `SELECT request_profile,evaluation_generation FROM "${env.schema}".run_screening_batch_runs WHERE batch_id='batch_old'`,
        )
      ).rows,
    ).toEqual([{ request_profile: null, evaluation_generation: null }]);
    const control = env.openPool(env.roles.adminControlRole);
    const runtime = env.openPool(env.roles.runtimeRole);
    expect((await control.query("SELECT * FROM run_screening_decision_snapshots")).rows).toEqual(
      [],
    );
    await expect(
      control.query("UPDATE run_screening_decision_snapshots SET retries=0"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      control.query("DELETE FROM run_screening_decision_snapshots"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("SELECT * FROM run_screening_decision_snapshots"),
    ).rejects.toMatchObject({ code: "42501" });
    expect(env.runMigrateCli().stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");
  });

  it("从 0093 升级后保留筛查配置并仅向 Admin Control 开放受审计证据", async () => {
    const env = await createLegacyDatabase({ maxVersion: 93 });
    await withTransaction(env.admin, async (client) => {
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO "${env.schema}".run_screening_settings(tenant_id,actor_user_id,credential)
          VALUES('tenant_legacy','user_legacy','{"ciphertext":"opaque-fixture"}')`,
      );
    });
    const pending = (await loadMigrations()).filter((migration) => migration.version > 93).length;
    const upgraded = env.runMigrateCli();
    expect(upgraded.status, upgraded.stderr).toBe(0);
    expect(upgraded.stdout).toContain(`HOOX_MIGRATIONS_APPLIED=${pending}`);
    const control = env.openPool(env.roles.adminControlRole);
    expect(
      (
        await env.admin.query(
          `SELECT profiles,rate_scope,credential,credential_binding FROM "${env.schema}".run_screening_shared_settings`,
        )
      ).rows,
    ).toEqual([
      {
        profiles: null,
        rate_scope: null,
        credential: { ciphertext: "opaque-fixture" },
        credential_binding: "run-screening:tenant_legacy",
      },
    ]);
    // 没有操作者身份的控制面会话看不到共用配置。
    expect(
      (await control.query("SELECT profiles,rate_scope FROM run_screening_shared_settings")).rows,
    ).toEqual([]);
    expect((await control.query("SELECT * FROM admin_run_screening_context")).rows).toEqual([]);
    expect((await control.query("SELECT * FROM run_screening_key_rate")).rows).toEqual([]);
    await expect(
      control.query("SELECT * FROM admin_run_screening_list_base"),
    ).rejects.toMatchObject({ code: "42501" });
    const runtime = env.openPool(env.roles.runtimeRole);
    await expect(runtime.query("SELECT * FROM admin_run_screening_context")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtime.query("SELECT * FROM run_screening_key_rate")).rejects.toMatchObject({
      code: "42501",
    });
    expect(env.runMigrateCli().stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");
  });

  it("从 0109 升级沿用唯一旧密钥，不扩大外发范围，并可回退", async () => {
    const env = await createLegacyDatabase({ maxVersion: 109 });
    await seedLegacyAccountsAndControlData(env.admin);
    const cipher = new ModelProviderCredentialCipher("screening-placeholder-encryption-root");
    const full = { default: { mode: "full", redact: true, includeFiles: false }, agents: [] };
    const summary = { mode: "summary", redact: true, includeFiles: false };
    const enabledSince = "2026-01-01T00:00:00.123456Z";
    await withTransaction(env.admin, async (client) => {
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO run_screening_settings(tenant_id,actor_user_id,credential,enabled_since,profiles)
          VALUES('tenant_legacy_admin','user_legacy_admin',$1,$2,$3)`,
        [
          cipher.encrypt("run-screening:tenant_legacy_admin", "example-legacy-key"),
          enabledSince,
          full,
        ],
      );
      // 两个空间各有一条升级前排队的手动记录：只有配过密钥的空间允许交给 Decision API。
      for (const [tenant, run, profile, queuedAt] of [
        ["tenant_legacy_member", "run_keyless", summary, "2026-02-01T00:00:00Z"],
        ["tenant_legacy_admin", "run_keyed", full.default, "2026-02-02T00:00:00Z"],
      ] as const) {
        await client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
            VALUES($1,'thread_legacy','user_legacy_admin','业务办理','active',now(),now())`,
          [tenant],
        );
        await client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
            VALUES($1,$2,'thread_legacy','succeeded','normal','2025-12-01T00:00:00Z','2025-12-01T00:00:01Z')`,
          [tenant, run],
        );
        await client.query(
          `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
            VALUES($1,$2,'thread_legacy','workspace_legacy',$2,'请办理业务','{}'::jsonb,repeat('a',64))`,
          [tenant, run],
        );
        await client.query(
          `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,finished_at)
            VALUES($1,$2||'_attempt',$2,'thread_legacy','workspace_legacy',$2,'succeeded','finished',now())`,
          [tenant, run],
        );
        await client.query(
          `INSERT INTO run_screening_batches(tenant_id,id,actor_user_id,idempotency_key,scope)
            VALUES($1,'batch_queued','user_legacy_admin','queued-before-upgrade','{"tenantId":"x"}')`,
          [tenant],
        );
        await client.query(
          `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id,updated_at)
            VALUES($1,$2,'user_legacy_admin',$3)`,
          [tenant, run, queuedAt],
        );
        await client.query(
          `INSERT INTO run_screening_batch_runs(tenant_id,batch_id,run_id,request_profile,evaluation_generation)
            VALUES($1,'batch_queued',$2,$3,0)`,
          [tenant, run, profile],
        );
      }
    });

    const upgraded = env.runMigrateCli();
    expect(upgraded.status, upgraded.stderr).toBe(0);
    const control = env.openPool(env.roles.adminControlRole);
    // 滚动部署期间旧版后台读取按空间密钥的语句直接失败，事务回滚，没有可用的旧密钥。
    await expect(
      control.query(
        "SELECT credential,enabled_since,agent_definition_ids,profiles,rate_scope FROM run_screening_settings",
      ),
    ).rejects.toMatchObject({ code: "42703" });
    expect(
      (
        await env.admin.query(
          `SELECT relname FROM pg_class WHERE relnamespace=$1::regnamespace AND relforcerowsecurity
            AND relname IN ('run_screening_batch_runs','run_screening_settings','run_screening_shared_settings')
            ORDER BY relname`,
          [env.schema],
        )
      ).rows.map((row) => row.relname),
    ).toEqual([
      "run_screening_batch_runs",
      "run_screening_settings",
      "run_screening_shared_settings",
    ]);

    const decide = vi.fn(async () => ({
      tokens: 3,
      result: {
        status: "completed" as const,
        source: "decision" as const,
        category: "tool" as const,
      },
    }));
    const screening = new PgRunScreeningRepository(control, cipher, decide);
    expect(await screening.settings("user_legacy_admin")).toMatchObject({
      credentialConfigured: true,
      automatic: { enabled: true, allSpaces: false },
      context: full,
    });
    // 原样保存设置不扩大自动筛查范围。
    expect(
      await screening.saveSettings("user_legacy_admin", {
        automatic: { enabled: true, agentDefinitionIds: [] },
      }),
    ).toMatchObject({ automatic: { allSpaces: false } });

    // 升级前排队的记录：无密钥空间只做规则，有密钥空间沿用旧密钥。
    expect(await screening.tick()).toBe(true);
    expect(decide).not.toHaveBeenCalled();
    expect(await screening.tick()).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
    expect((decide.mock.calls[0] as unknown[])[1]).toBe("example-legacy-key");
    expect(
      await screening.listResults("user_legacy_admin", "tenant_legacy_member", "batch_queued", {}),
    ).toMatchObject({ items: [{ screening: { status: "needs_review", source: "rule" } }] });

    // 自动筛查仍只覆盖原空间。
    await env.admin.query(
      "UPDATE runs SET updated_at=clock_timestamp() WHERE id IN ('run_keyless','run_keyed')",
    );
    await env.admin.query("DELETE FROM run_screening_batches");
    await env.admin.query("DELETE FROM run_screening_results");
    // 之前的轮询刚记过时间，清掉轮询间隔。
    await env.admin.query("UPDATE run_screening_settings SET polled_at='-infinity'");
    for (let index = 0; index < 8; index += 1) await screening.discoverAutomatic();
    expect((await env.admin.query("SELECT tenant_id FROM run_screening_results")).rows).toEqual([
      { tenant_id: "tenant_legacy_admin" },
    ]);

    const migrator = env.openPool(env.roles.migratorRole);
    const security = { ...env.roles, schema: env.schema };
    const down = {
      ...security,
      allowDestructive: true as const,
      environment: "test" as const,
      targetVersion: 109,
    };
    await migrateDown(migrator, down);
    expect(
      (
        await env.admin.query(
          "SELECT tenant_id,credential IS NOT NULL AS keyed,enabled_since IS NOT NULL AS automatic FROM run_screening_settings WHERE credential IS NOT NULL OR enabled_since IS NOT NULL",
        )
      ).rows,
    ).toEqual([{ tenant_id: "tenant_legacy_admin", keyed: true, automatic: true }]);
    await migrateUp(migrator, security);
    // 升级后重新保存的密钥无法还原到任何空间，回退明确失败且不丢密钥。
    await screening.saveSettings("user_legacy_admin", { apiKey: "example-new-key" });
    await expect(migrateDown(migrator, down)).rejects.toThrow();
    expect(
      (await env.admin.query("SELECT credential_binding FROM run_screening_shared_settings")).rows,
    ).toEqual([{ credential_binding: "run-screening:platform" }]);
  });

  it("多个空间各有密钥时停止升级，保留原数据与强制 RLS", async () => {
    const env = await createLegacyDatabase({ maxVersion: 109 });
    await withTransaction(env.admin, async (client) => {
      await client.query("SET LOCAL session_replication_role=replica");
      await client.query(
        `INSERT INTO run_screening_settings(tenant_id,actor_user_id,credential)
          VALUES('tenant_one','user_one','{"ciphertext":"one"}'),('tenant_two','user_two','{"ciphertext":"two"}')`,
      );
    });
    const upgraded = env.runMigrateCli();
    expect(upgraded.status).not.toBe(0);
    expect(
      (await env.admin.query("SELECT count(credential)::int AS keys FROM run_screening_settings"))
        .rows,
    ).toEqual([{ keys: 2 }]);
    expect(
      (
        await env.admin.query(
          "SELECT to_regclass('run_screening_shared_settings') IS NULL AS absent",
        )
      ).rows,
    ).toEqual([{ absent: true }]);
  });

  it("从 0091 用正式迁移 CLI 升级时只为 Admin Control 授予筛查配额表读写权限", async () => {
    const env = await createLegacyDatabase({ maxVersion: 91 });
    const pending = (await loadMigrations()).filter((migration) => migration.version > 91).length;
    const upgrade = env.runMigrateCli();
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(upgrade.stdout.split("\n")).toContain(`HOOX_MIGRATIONS_APPLIED=${pending}`);

    const control = env.openPool(env.roles.adminControlRole);
    expect(
      (await control.query("SELECT singleton FROM run_screening_decision_quota")).rows,
    ).toEqual([{ singleton: true }]);
    expect(
      (await control.query("UPDATE run_screening_decision_quota SET available_at=available_at"))
        .rowCount,
    ).toBe(1);
    await expect(
      control.query("INSERT INTO run_screening_decision_quota DEFAULT VALUES"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(control.query("DELETE FROM run_screening_decision_quota")).rejects.toMatchObject({
      code: "42501",
    });
    const runtime = env.openPool(env.roles.runtimeRole);
    await expect(runtime.query("SELECT 1 FROM run_screening_decision_quota")).rejects.toMatchObject(
      {
        code: "42501",
      },
    );

    const replay = env.runMigrateCli();
    expect(replay.status, replay.stderr).toBe(0);
    expect(replay.stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");
  });

  it("从 0046 历史库（缺失 display_name 列授权与新角色）经角色补齐与正式迁移 CLI 升级到最新，权限可用且不扩权", async () => {
    const allMigrations = await loadMigrations();
    const latestVersion = allMigrations.at(-1)?.version;
    if (latestVersion === undefined) throw new Error("缺少迁移定义");
    const expectedApplied = allMigrations.filter((migration) => migration.version > 46).length;

    const env = await createLegacyDatabase({ maxVersion: 46, omitTrajectoryRole: true });
    await seedLegacyAccountsAndControlData(env.admin);

    // 写入 0046 时期（尚无 created_by_display_name 列）的已发布 Agent、访问令牌与历史对话。
    const digest = digestCanonical(legacyAgentContent);
    await env.admin.query(
      `INSERT INTO agent_definitions(id,status,generation,availability_mode,is_builtin,current_revision_id)
       VALUES('agent_legacy_support','published',1,'all_tenants',false,NULL)`,
    );
    await env.admin.query(
      `INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
       VALUES('rev_legacy_1','agent_legacy_support',1,'published',$1::jsonb,$2,'user_legacy_operator')`,
      [JSON.stringify(legacyAgentContent), digest],
    );
    await env.admin.query(
      `UPDATE agent_definitions SET current_revision_id='rev_legacy_1' WHERE id='agent_legacy_support'`,
    );
    await env.admin.query(
      `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,agent_definition_id,created_at,updated_at)
       VALUES('tenant_legacy_member','thread_legacy_1','user_legacy_member','升级前对话','active','agent_legacy_support',now(),now());
       INSERT INTO runs(tenant_id,id,thread_id,status,version,created_at,updated_at)
       VALUES('tenant_legacy_member','run_legacy_1','thread_legacy_1','succeeded',1,now(),now())`,
    );

    const oldCredential = `hoox_at_${randomBytes(32).toString("base64url")}`;
    const oldTokenId = "4696322b-610e-4c49-b4b7-a8bb72efbf00";
    const oldSalt = randomBytes(16);
    const oldExpiry = new Date(Date.now() + 8 * 60 * 60_000);
    await env.admin.query(
      `INSERT INTO admin_access_tokens
        (id,name,scopes,created_by,token_prefix,token_salt,token_hash,expires_at)
       VALUES($1,$6,ARRAY['agent-config:read'],'user_legacy_admin',$2,$3,$4,$5)`,
      [
        oldTokenId,
        oldCredential.slice(0, 16),
        oldSalt,
        createHash("sha256").update(oldSalt).update(oldCredential).digest(),
        oldExpiry,
        "升级前只读令牌",
      ],
    );

    // 还原 0046 真实历史授权状态：撤销 Admin Control 对 user_accounts.display_name 的列级 SELECT。
    await env.admin.query(
      `REVOKE SELECT(display_name) ON TABLE "${env.schema}".user_accounts FROM "${env.roles.adminControlRole}"`,
    );
    const beforeGrant = await env.admin.query<{ readonly allowed: boolean }>(
      `SELECT has_column_privilege($1, format('%I.user_accounts', $2::text), 'display_name', 'SELECT') AS allowed`,
      [env.roles.adminControlRole, env.schema],
    );
    expect(beforeGrant.rows[0]?.allowed).toBe(false);

    // 幂等执行 Demo 角色补齐脚本两次，补出缺失的 trajectory_directory 角色而不改动已有角色。
    env.runPostgresInit();
    env.runPostgresInit();

    // 走正式迁移 CLI 升级到最新版本。
    const firstUpgrade = env.runMigrateCli();
    expect(firstUpgrade.status, firstUpgrade.stderr).toBe(0);
    expect(firstUpgrade.stdout).toContain(`HOOX_MIGRATIONS_APPLIED=${expectedApplied}`);
    expect(firstUpgrade.stdout).toContain(`当前版本：${latestVersion}`);

    // 二次运行迁移 CLI（verify-only 路径）必须报告 0 条待应用且无 ACL 漂移。
    const secondUpgrade = env.runMigrateCli();
    expect(secondUpgrade.status, secondUpgrade.stderr).toBe(0);
    expect(secondUpgrade.stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");

    // 验证历史 Revision 的创建者 display_name 已被 0047 回填，且保留旧 Thread/Run。
    const backfilled = await env.admin.query<{ readonly created_by_display_name: string }>(
      "SELECT created_by_display_name FROM agent_revisions WHERE id='rev_legacy_1'",
    );
    expect(backfilled.rows).toEqual([{ created_by_display_name: "历史运营" }]);
    expect(
      (
        await env.admin.query(
          "SELECT id,agent_definition_id FROM threads WHERE id='thread_legacy_1'",
        )
      ).rows,
    ).toEqual([{ id: "thread_legacy_1", agent_definition_id: "agent_legacy_support" }]);

    // 使用真实受限 Admin Control 角色验证升级后的角色判定、Agent 创建者快照、用户端配置与令牌可用。
    const control = env.openPool(env.roles.adminControlRole);
    const controlRepo = new PgAdminControlRepository(
      control,
      new ModelProviderCredentialCipher(randomBytes(32).toString("hex")),
    );
    expect(await controlRepo.resolveRole("user_legacy_admin")).toBe("admin");
    expect(await controlRepo.resolveRole("user_legacy_operator")).toBe("operator");
    expect(await controlRepo.resolveRole("user_legacy_viewer")).toBe("viewer");
    expect(await controlRepo.resolveRole("user_legacy_disabled_admin")).toBeUndefined();
    expect(await controlRepo.resolveRole("user_legacy_member")).toBeUndefined();

    const agentRepo = new PgAgentDefinitionRepository(control);
    const updatedRevision = await agentRepo.createDraftRevision({
      actorUserId: "user_legacy_operator",
      definitionId: "agent_legacy_support",
      revisionId: "rev_legacy_2",
      expectedGeneration: 1,
      idempotencyKey: "upgrade-draft-revision-2",
      content: { ...legacyAgentContent, description: "升级后新增草稿" },
    });
    expect(updatedRevision.createdByDisplayName).toBe("历史运营");
    await expect(controlRepo.resolveActor("user_legacy_admin")).resolves.toEqual({
      displayName: "历史管理员",
    });
    await expect(
      agentRepo.createDraftRevision({
        actorUserId: "user_legacy_disabled_admin",
        definitionId: "agent_legacy_support",
        revisionId: "rev_legacy_denied",
        expectedGeneration: 1,
        idempotencyKey: "upgrade-draft-disabled-denied",
        content: legacyAgentContent,
      }),
    ).rejects.toBeInstanceOf(AgentDefinitionAccessError);

    const userAppRepo = new PgUserAppRepository(control);
    const currentUserApp = await userAppRepo.read("user_legacy_admin");
    expect(currentUserApp).toMatchObject({
      enabled: true,
      agentDefinitionId: "agent_default",
    });
    expect(
      await userAppRepo.previewBinding(
        "user_legacy_admin",
        "agent_legacy_support",
        currentUserApp.generation,
      ),
    ).toMatchObject({ agent: { id: "agent_legacy_support" }, revisionId: "rev_legacy_1" });
    expect(await userAppRepo.read("user_legacy_admin")).toEqual(currentUserApp);
    await expect(
      userAppRepo.save("user_legacy_admin", {
        agentDefinitionId: "agent_legacy_support",
        expectedGeneration: currentUserApp.generation,
        expectedRevisionId: "rev_stale",
        enabled: true,
        requestId: "stale-binding",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await userAppRepo.read("user_legacy_admin")).toEqual(currentUserApp);

    const offlineModel = {
      providerKey: "civic_provider",
      displayName: "市政咨询模型",
      protocol: "openai-completions" as const,
      baseUrl: "https://models.example.invalid/v1",
      defaultModelId: "civic-model",
      models: [
        {
          id: "civic-model",
          name: "政务助手",
          enabled: true,
          reasoning: false,
          input: ["text"] as const,
          contextWindow: 128_000,
          maxTokens: 2_048,
        },
      ],
    };
    const modelDraft = await controlRepo.createModelDraft({
      actorUserId: "user_legacy_admin",
      idempotencyKey: "civic-draft",
      requestDigest: digestCanonical(offlineModel),
      command: { ...offlineModel, pendingCredential: true, reason: "填写模型密钥" },
    });
    expect(modelDraft).toMatchObject({
      outcome: "applied",
      value: { status: "draft", configuration: { credentialConfigured: false } },
    });
    if (modelDraft.outcome !== "applied") throw new Error("待填写密钥的模型草稿未保存");
    expect(
      await controlRepo.publish({
        actorUserId: "user_legacy_admin",
        idempotencyKey: "civic-publish-without-key",
        requestDigest: digestCanonical(["publish", offlineModel.providerKey]),
        kind: "model_provider",
        objectKey: offlineModel.providerKey,
        revision: modelDraft.value.revision,
        expectedVersionToken: modelDraft.value.versionToken,
        reason: "切换模型",
      }),
    ).toMatchObject({ outcome: "conflict" });
    await expect(userAppRepo.read("user_legacy_viewer")).rejects.toMatchObject({
      kind: "forbidden",
    });

    const tokenRepo = new PgAdminAccessTokenRepository(control);
    const authenticated = await tokenRepo.authenticate(
      oldCredential,
      "GET /v1/admin/control/agent-definitions",
    );
    expect(authenticated).toMatchObject({
      id: oldTokenId,
      creatorUserId: "user_legacy_admin",
      scopes: ["agent-config:read"],
    });
    expect(await tokenRepo.readLifetime(oldTokenId)).toEqual({
      autoRenew: false,
      expiresAt: oldExpiry.toISOString(),
    });
    if (!authenticated) throw new Error("升级后旧令牌无法验证");
    expect(await tokenRepo.finishUse(authenticated, true)).toBe(true);
    expect(await tokenRepo.readLifetime(oldTokenId)).toEqual({
      autoRenew: false,
      expiresAt: oldExpiry.toISOString(),
    });
    expect(authenticated?.delegatedScopes).toBeUndefined();

    const localCredential = `hoox_at_${randomBytes(32).toString("base64url")}`;
    const proofHash = createHash("sha256").update(localCredential, "utf8").digest("hex");
    let cliTime = Date.now();
    const loginRepo = new PgAdminAccessTokenRepository(control, () => new Date(cliTime));
    const loginRequest = await loginRepo.startCliLogin(proofHash, "管理员命令行");
    expect(await loginRepo.redeemCliLogin(localCredential)).toEqual({ status: "pending" });
    expect(await loginRepo.approveCliLogin("user_legacy_viewer", loginRequest.code, true)).toBe(
      false,
    );
    expect(
      await loginRepo.approveCliLogin(
        "user_legacy_admin",
        loginRequest.code,
        true,
        "tenant_legacy_member",
      ),
    ).toBe(false);
    expect(
      await loginRepo.approveCliLogin(
        "user_legacy_admin",
        loginRequest.code,
        true,
        "tenant_legacy_admin",
      ),
    ).toBe(true);
    expect(await loginRepo.approveCliLogin("user_legacy_admin", loginRequest.code, false)).toBe(
      false,
    );
    expect(await loginRepo.redeemCliLogin(localCredential)).toEqual({ status: "slow_down" });
    cliTime += 2_000;
    const granted = await loginRepo.redeemCliLogin(localCredential);
    expect(granted).toMatchObject({ status: "authorized" });
    cliTime += 2_000;
    expect(await loginRepo.redeemCliLogin(localCredential)).toEqual(granted);
    const cliAccess = await loginRepo.authenticate(
      localCredential,
      "GET /v1/admin/control/agent-access",
    );
    expect(cliAccess).toMatchObject({
      creatorUserId: "user_legacy_admin",
      scopes: ["agent-config:read", "agent-config:write"],
      workspaceId: "tenant_legacy_admin",
    });
    if (!cliAccess) throw new Error("命令行授权后未签发凭据");
    expect(cliAccess.delegatedScopes).toBeUndefined();
    const delegatedCredential = `hoox_at_${randomBytes(32).toString("base64url")}`;
    const delegatedRequest = await loginRepo.startCliLogin(
      createHash("sha256").update(delegatedCredential).digest("hex"),
      "领域发布终端",
    );
    expect(
      await loginRepo.approveCliLogin("user_legacy_admin", delegatedRequest.code, true, undefined, [
        "skill:publish",
      ]),
    ).toBe(false);
    expect(
      await loginRepo.approveCliLogin(
        "user_legacy_admin",
        delegatedRequest.code,
        true,
        "tenant_legacy_admin",
        ["skill:publish", "user-app-runs:read", "validation-artifacts:read"],
      ),
    ).toBe(true);
    expect(await loginRepo.redeemCliLogin(delegatedCredential)).toMatchObject({
      status: "authorized",
    });
    const delegatedAccess = await loginRepo.authenticate(
      delegatedCredential,
      "POST /v1/admin/skill-submissions",
    );
    expect(delegatedAccess).toMatchObject({
      delegatedScopes: ["skill:publish", "user-app-runs:read", "validation-artifacts:read"],
      workspaceId: "tenant_legacy_admin",
    });
    if (!delegatedAccess) throw new Error("委托凭据未签发");
    const runtime = env.openPool(env.roles.runtimeRole);
    const playground = new PgPlaygroundRepository(runtime);
    await env.admin.query(
      "UPDATE agent_definitions SET cli_workspace_id=$1 WHERE id='agent_legacy_support'",
      ["tenant_legacy_admin"],
    );
    const trial = {
      definitionId: "agent_legacy_support",
      revisionId: "rev_legacy_1",
      message: "办理事项需要什么材料？",
      mocks: {},
      idempotencyKey: "playground-cli-proof",
    };
    await env.admin.query(
      `UPDATE admin_access_tokens SET expires_at=statement_timestamp()-interval '1 hour' WHERE id=$1`,
      [cliAccess.id],
    );
    await env.admin.query(
      `INSERT INTO admin_access_token_audits(audit_id,token_id,creator_user_id,route,result,used_at)
       VALUES(gen_random_uuid(),$1,$2,'GET /v1/admin/control/agent-access','scope_allowed',
              statement_timestamp()-interval '2 hours')`,
      [cliAccess.id, cliAccess.creatorUserId],
    );
    const priorLifetime = await loginRepo.readLifetime(cliAccess.id);
    expect(await playground.acceptCli(localCredential, trial)).toMatchObject({
      tenantId: "tenant_legacy_admin",
      runId: expect.any(String),
    });
    expect(
      Date.parse((await loginRepo.readLifetime(cliAccess.id))?.expiresAt ?? ""),
    ).toBeGreaterThan(Date.parse(priorLifetime?.expiresAt ?? ""));
    expect(
      (
        await env.admin.query(
          "SELECT 1 FROM admin_access_token_audits WHERE token_id=$1 AND route='POST /v1/playground/runs'",
          [cliAccess.id],
        )
      ).rowCount,
    ).toBe(1);
    expect(
      await withTransaction(runtime, async (client) => {
        await client.query("SELECT set_config('app.tenant_id','tenant_legacy_member',true)");
        return (
          await client.query("SELECT id FROM agent_definitions WHERE id='agent_legacy_support'")
        ).rowCount;
      }),
    ).toBe(0);
    const initialLifetime = await loginRepo.readLifetime(cliAccess.id);
    cliTime += 60_000;
    expect(await loginRepo.finishUse(cliAccess, true)).toBe(true);
    const renewed = await loginRepo.authenticate(localCredential, cliAccess.route);
    expect(renewed?.id).toBe(cliAccess.id);
    expect(renewed?.delegatedScopes).toBeUndefined();
    expect(
      Date.parse((await loginRepo.readLifetime(cliAccess.id))?.expiresAt ?? ""),
    ).toBeGreaterThan(Date.parse(initialLifetime?.expiresAt ?? ""));
    expect(await loginRepo.revoke(cliAccess.id)).toBe(true);
    expect(await playground.acceptCli(localCredential, trial)).toBeUndefined();
    expect(
      await loginRepo.authenticate(localCredential, "GET /v1/admin/control/agent-access"),
    ).toBeUndefined();
    const binding = {
      agentDefinitionId: "agent_legacy_support",
      expectedGeneration: currentUserApp.generation,
      expectedRevisionId: "rev_legacy_1",
      enabled: true,
      requestId: "confirm-civic-binding",
    };
    const confirmed = await userAppRepo.save("user_legacy_admin", binding);
    expect(confirmed).toMatchObject({
      agentDefinitionId: "agent_legacy_support",
      generation: currentUserApp.generation + 1,
    });
    expect(await userAppRepo.save("user_legacy_admin", binding)).toEqual(confirmed);
    const otherDefinition = "agent_default";
    await env.admin.query(
      `INSERT INTO runs(tenant_id,id,thread_id,status,version,created_at,updated_at)
       SELECT 'tenant_legacy_member', run_id, 'thread_legacy_1','succeeded',1,now(),now()
       FROM unnest(ARRAY['run_civic_user_app','run_other_user_app','run_civic_private']) AS run_id;
       INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content,user_app)
       SELECT 'tenant_legacy_member', item.run_id, 'thread_legacy_1',d.id,r.id,r.content_digest,r.content,item.user_app
       FROM (VALUES
        ('run_civic_user_app','agent_legacy_support',true),
        ('run_other_user_app','agent_default',true),
        ('run_civic_private','agent_legacy_support',false)
       ) item(run_id,definition_id,user_app)
       JOIN agent_definitions d ON d.id=item.definition_id
       JOIN agent_revisions r ON r.id=d.current_revision_id`,
    );
    const explorer = new PgAdminRunExplorerRepository(control);
    const screening = new PgRunScreeningRepository(
      control,
      new ModelProviderCredentialCipher("screening-placeholder-encryption-root"),
    );
    const cliRunAccess = { kind: "user-app", tokenId: delegatedAccess.id } as const;
    // 本用例直接验证审计读取 SQL，执行工作区的外键链由 Worker 集成套件覆盖。
    await withTransaction(env.admin, async (client) => {
      await client.query("SET LOCAL session_replication_role='replica'");
      await client.query(
        `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,finished_at)
         VALUES('tenant_legacy_member','attempt_civic_user_app','run_civic_user_app','thread_legacy_1',
           'workspace_civic','run_civic_user_app','succeeded','finished',now());
         INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at)
         VALUES('tenant_legacy_member','attempt_civic_user_app',0,1,'agent_event',
           '{"type":"message.delta","delta":"市民服务窗口答复"}'::jsonb,now())`,
      );
    });
    const liveRun = {
      actorUserId: "user_legacy_admin",
      tenantId: "tenant_legacy_member",
      runId: "run_civic_user_app",
      cliRunAccess,
    };
    const content = await explorer.readContent({
      ...liveRun,
      attemptId: "attempt_civic_user_app",
      auditId: "civic-content-audit",
    });
    expect(content[0]?.payload).toMatchObject({ delta: "市民服务窗口答复" });
    expect(
      (
        await env.admin.query(
          "SELECT run_id FROM admin_run_content_access_audits WHERE audit_id='civic-content-audit'",
        )
      ).rows,
    ).toEqual([{ run_id: "run_civic_user_app" }]);
    const listLive = (access = cliRunAccess) =>
      explorer.listRuns({
        actorUserId: "user_legacy_admin",
        tenantId: "tenant_legacy_member",
        limit: 10,
        cliRunAccess: access,
        audit: { auditId: randomBytes(16).toString("hex"), querySummary: { type: "isolation" } },
      });
    expect((await listLive()).map((run) => run.runId)).toEqual(["run_civic_user_app"]);
    const withoutRunScope = await loginRepo.create("user_legacy_admin", {
      name: "草稿维护终端",
      scopes: ["agent-config:write"],
      workspaceId: "tenant_legacy_admin",
    });
    expect(await listLive({ kind: "user-app", tokenId: withoutRunScope.accessToken.id })).toEqual(
      [],
    );
    expect(
      await explorer.getRun({
        actorUserId: "user_legacy_admin",
        tenantId: "tenant_legacy_member",
        runId: "run_other_user_app",
        cliRunAccess,
      }),
    ).toBeUndefined();
    expect(
      await explorer.getRun({
        actorUserId: "user_legacy_admin",
        tenantId: "tenant_legacy_member",
        runId: "run_civic_user_app",
        cliRunAccess: { kind: "workspace" },
      }),
    ).toBeUndefined();
    const screeningScope = {
      tenantId: "tenant_legacy_member",
      createdFrom: "2026-01-01T00:00:00.000Z",
      createdTo: "2030-01-01T00:00:00.000Z",
      runIds: ["run_civic_user_app"],
      limit: 1,
    };
    expect(
      await screening.preview("user_legacy_admin", screeningScope, cliRunAccess),
    ).toMatchObject({ matchedRuns: 1 });
    await expect(
      screening.preview("user_legacy_admin", { ...screeningScope, limit: 51 }, cliRunAccess),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(
      screening.launch(
        "user_legacy_admin",
        {
          ...screeningScope,
          runIds: ["run_other_user_app"],
          agentDefinitionIds: [otherDefinition],
        },
        "foreign-screening",
        cliRunAccess,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const liveBatch = await screening.launch(
      "user_legacy_admin",
      screeningScope,
      "civic-screening",
      cliRunAccess,
    );
    expect(
      await screening.listResults(
        "user_legacy_admin",
        screeningScope.tenantId,
        liveBatch.id,
        {},
        cliRunAccess,
      ),
    ).toMatchObject({ items: [{ runId: "run_civic_user_app" }] });
    await expect(
      screening.getBatch("user_legacy_admin", screeningScope.tenantId, liveBatch.id, {
        kind: "workspace",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(runtime.query("SELECT * FROM admin_cli_user_app_runs")).rejects.toMatchObject({
      code: "42501",
    });
    expect(
      await loginRepo.allowsWorkflowObjects("user_legacy_admin", "tenant_legacy_admin", [
        binding.agentDefinitionId,
      ]),
    ).toBe(true);
    expect(
      await loginRepo.allowsWorkflowObjects("user_legacy_admin", "tenant_legacy_admin", [
        "agent_default",
      ]),
    ).toBe(false);
    expect(
      await playground.acceptCli(delegatedCredential, {
        ...trial,
        idempotencyKey: "playground-cli-bound",
      }),
    ).toMatchObject({
      tenantId: "tenant_legacy_admin",
      runId: expect.any(String),
    });
    expect(
      await withTransaction(runtime, async (client) => {
        await client.query("SELECT set_config('app.tenant_id','tenant_legacy_member',true)");
        return (
          await client.query("SELECT id FROM agent_definitions WHERE id='agent_legacy_support'")
        ).rowCount;
      }),
    ).toBe(1);
    await expect(runtime.query("SELECT id FROM agent_cli_publish_requests")).rejects.toMatchObject({
      code: "42501",
    });
    const history = await agentRepo.listRevisions("user_legacy_admin", binding.agentDefinitionId);
    if (!history) throw new Error("上线后无 Agent 版本历史");
    const draft = await agentRepo.createDraftRevision({
      actorUserId: "user_legacy_admin",
      cliWorkspaceId: "tenant_legacy_admin",
      definitionId: binding.agentDefinitionId,
      revisionId: "rev_live_cli_draft",
      expectedGeneration: history.definition.generation,
      idempotencyKey: "live-cli-draft",
      content: legacyAgentContent,
    });
    const publish = {
      actorUserId: "user_legacy_admin",
      cliWorkspaceId: "tenant_legacy_admin",
      tokenId: delegatedAccess.id,
      definitionId: binding.agentDefinitionId,
      revisionId: draft.id,
      expectedGeneration: history.definition.generation + 1,
      idempotencyKey: "live-cli-publish",
      reason: "维护恢复测试已通过",
    };
    const decline = { ...publish, idempotencyKey: "live-cli-decline", reason: "等待一项验证" };
    const decision = await agentRepo.decline(decline);
    expect(decision).toMatchObject({ outcome: "not_published", reason: decline.reason });
    expect(await agentRepo.decline(decline)).toEqual(decision);
    expect(
      (await agentRepo.listRevisions("user_legacy_admin", binding.agentDefinitionId))?.items,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: draft.id, isCurrent: false, publicationDecision: decision }),
        expect.objectContaining({ id: "rev_legacy_1", isCurrent: true }),
      ]),
    );
    const pending = await agentRepo.publishCli(publish);
    if (pending.status !== "pending_confirmation") throw new Error("上线发布未要求确认");
    expect(await agentRepo.publishCli(publish)).toEqual(pending);
    expect(
      (await agentRepo.listRevisions("user_legacy_admin", binding.agentDefinitionId))?.definition
        .currentRevisionId,
    ).toBe("rev_legacy_1");
    expect(
      await agentRepo.inspectCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        pending.requestId,
      ),
    ).toMatchObject({ currentVersion: 1, targetVersion: draft.revision, reason: publish.reason });
    await expect(
      agentRepo.confirmCliPublication("user_legacy_admin", "agent_default", pending.requestId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      agentRepo.confirmCliPublication(
        "user_legacy_operator",
        binding.agentDefinitionId,
        pending.requestId,
      ),
    ).rejects.toBeInstanceOf(AgentDefinitionAccessError);
    const live = await agentRepo.confirmCliPublication(
      "user_legacy_admin",
      binding.agentDefinitionId,
      pending.requestId,
    );
    expect(live.currentRevisionId).toBe(draft.id);
    expect(
      await agentRepo.inspectCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        pending.requestId,
      ),
    ).toMatchObject({ unavailable: "changed" });
    expect(
      (await agentRepo.listRevisions("user_legacy_admin", binding.agentDefinitionId))?.items,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: draft.id,
          isCurrent: true,
          publicationDecision: expect.objectContaining({
            outcome: "published",
            reason: publish.reason,
          }),
        }),
      ]),
    );
    expect(
      await agentRepo.confirmCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        pending.requestId,
      ),
    ).toEqual(live);
    const rollbackInput = {
      ...publish,
      revisionId: "rev_legacy_1",
      expectedGeneration: live.generation,
      idempotencyKey: "live-cli-rollback",
      reason: "发现上一版本兼容性回归",
    };
    const staleRollback = await agentRepo.publishCli(rollbackInput);
    if (staleRollback.status !== "pending_confirmation") throw new Error("上线回滚未要求确认");
    await userAppRepo.save("user_legacy_admin", {
      ...binding,
      expectedGeneration: confirmed.generation,
      expectedRevisionId: draft.id,
      requestId: "confirm-civic-binding-again",
    });
    await expect(
      agentRepo.confirmCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        staleRollback.requestId,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const rollback = await agentRepo.publishCli({
      ...rollbackInput,
      idempotencyKey: "live-cli-rollback-again",
    });
    if (rollback.status !== "pending_confirmation") throw new Error("上线回滚未要求确认");
    await env.admin.query(
      "UPDATE platform_control_operators SET role='operator' WHERE user_id='user_legacy_admin'",
    );
    await expect(listLive()).rejects.toThrow();
    await expect(
      agentRepo.confirmCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        rollback.requestId,
      ),
    ).rejects.toBeInstanceOf(AgentDefinitionAccessError);
    await env.admin.query(
      "UPDATE platform_control_operators SET role='admin' WHERE user_id='user_legacy_admin'",
    );
    expect(await loginRepo.revoke(delegatedAccess.id)).toBe(true);
    expect(
      await loginRepo.authenticate(
        delegatedCredential,
        "GET /v1/admin/control/runs/:tenantId/:runId/artifacts/:artifactId/download",
      ),
    ).toBeUndefined();
    expect(await listLive()).toEqual([]);
    await expect(
      agentRepo.confirmCliPublication(
        "user_legacy_admin",
        binding.agentDefinitionId,
        rollback.requestId,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const unassigned = await agentRepo.saveCliOwnership({
      actorUserId: "user_legacy_admin",
      definitionId: binding.agentDefinitionId,
      assigned: false,
      expectedGeneration: live.generation,
      idempotencyKey: "live-cli-unassign",
    });
    const replacementCredential = `hoox_at_${randomBytes(32).toString("base64url")}`;
    const restoredScopeToken = await loginRepo.startCliLogin(
      createHash("sha256").update(replacementCredential).digest("hex"),
      "会话诊断终端",
    );
    expect(
      await loginRepo.approveCliLogin(
        "user_legacy_admin",
        restoredScopeToken.code,
        true,
        "tenant_legacy_admin",
        ["user-app-runs:read"],
      ),
    ).toBe(true);
    expect(await loginRepo.redeemCliLogin(replacementCredential)).toMatchObject({
      status: "authorized",
    });
    const replacement = await loginRepo.authenticate(
      replacementCredential,
      "POST /v1/admin/control/user-app-runs",
    );
    if (!replacement) throw new Error("会话诊断凭据未签发");
    expect(await listLive({ kind: "user-app", tokenId: replacement.id })).toEqual([]);
    expect(
      (await agentRepo.readCliOwnership("user_legacy_admin", binding.agentDefinitionId)).access,
    ).toBe("unassigned");
    expect(
      await loginRepo.allowsWorkflowObjects("user_legacy_admin", "tenant_legacy_admin", [
        binding.agentDefinitionId,
      ]),
    ).toBe(false);
    await agentRepo.saveCliOwnership({
      actorUserId: "user_legacy_admin",
      definitionId: binding.agentDefinitionId,
      assigned: true,
      expectedGeneration: unassigned.generation,
      idempotencyKey: "live-cli-assign",
    });
    expect(
      (await agentRepo.readCliOwnership("user_legacy_admin", binding.agentDefinitionId)).access,
    ).toBe("mine");
    await expect(
      control.query("UPDATE admin_cli_login_requests SET proof_hash=proof_hash"),
    ).rejects.toMatchObject({ code: "42501" });

    // 核对 Admin Control 在 user_accounts 上的精确列级 SELECT 边界：必需列可读、敏感列不可读。
    const allowedColumns = [
      "user_id",
      "display_name",
      "status",
      "better_auth_user_id",
      "personal_tenant_id",
    ];
    const deniedColumns = [
      "email",
      "normalized_email",
      "password_algorithm",
      "password_salt",
      "password_hash",
    ];
    for (const column of allowedColumns) {
      const check = await env.admin.query<{ readonly allowed: boolean }>(
        `SELECT has_column_privilege($1, format('%I.user_accounts', $2::text), $3, 'SELECT') AS allowed`,
        [env.roles.adminControlRole, env.schema, column],
      );
      expect(check.rows[0]?.allowed, `Admin Control 应可读 user_accounts.${column}`).toBe(true);
    }
    for (const column of deniedColumns) {
      const check = await env.admin.query<{ readonly allowed: boolean }>(
        `SELECT has_column_privilege($1, format('%I.user_accounts', $2::text), $3, 'SELECT') AS allowed`,
        [env.roles.adminControlRole, env.schema, column],
      );
      expect(check.rows[0]?.allowed, `Admin Control 不得可读 user_accounts.${column}`).toBe(false);
      await expect(
        control.query(`SELECT ${column} FROM user_accounts LIMIT 1`),
      ).rejects.toMatchObject({ code: "42501" });
    }

    // 核对 Runtime 与 Webhook Dispatcher 角色升级后没有扩权。
    await expect(runtime.query("SELECT enabled FROM user_app_settings")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtime.query("SELECT id FROM admin_access_tokens")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      runtime.query("SELECT verification_code FROM admin_cli_login_requests"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(runtime.query("CREATE TABLE should_fail_ddl(id text)")).rejects.toMatchObject({
      code: "42501",
    });

    // Admin Control 不得读取 Webhook 密文、Run/Thread 底表或 Webhook Outbox。
    await expect(
      control.query("SELECT secret_ciphertext FROM tenant_webhooks"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(control.query("SELECT id FROM runs")).rejects.toMatchObject({ code: "42501" });
    await expect(control.query("SELECT event_id FROM webhook_outbox")).rejects.toMatchObject({
      code: "42501",
    });

    const dispatcher = env.openPool(env.roles.webhookDispatcherRole);
    await expect(dispatcher.query("SELECT user_id FROM user_accounts")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      dispatcher.query("SELECT user_id FROM platform_control_operators"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(dispatcher.query("SELECT id FROM runs")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(dispatcher.query("SELECT id FROM threads")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(dispatcher.query("SELECT id FROM tenants")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(dispatcher.query("SELECT id FROM memberships")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(dispatcher.query("SELECT name FROM tenant_webhooks")).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("12 月 1 日 ACL 漂移定向回归：缺 display_name 时校验失败，自包含 0048 SQL 修复后无需全量收敛即通过", async () => {
    const env = await createLegacyDatabase({ maxVersion: 46, omitTrajectoryRole: false });
    await seedLegacyAccountsAndControlData(env.admin);

    await env.admin.query(
      `REVOKE SELECT(display_name) ON TABLE "${env.schema}".user_accounts FROM "${env.roles.adminControlRole}"`,
    );

    const migrator = env.openPool(env.roles.migratorRole);
    const security = { ...env.roles, schema: env.schema };

    // 仅执行 0047 而未执行 0048 时，verifyRuntimeAccessOnClient 必须报 display_name 白名单偏离。
    const sql0047 = await readFile(
      join(migrationsDir, "0047_agent_revision_creator_names.up.sql"),
      "utf8",
    );
    const sql0048 = await readFile(
      join(migrationsDir, "0048_agent_creator_display_name_acl.up.sql"),
      "utf8",
    );
    await withTransaction(migrator, async (client) => {
      await client.query("SELECT set_config('app.admin_control_role', $1, true)", [
        env.roles.adminControlRole,
      ]);
      await client.query(sql0047);
      await expect(verifyRuntimeAccessOnClient(client, security)).rejects.toMatchObject({
        name: "PersistenceError",
        code: "CONSTRAINT_VIOLATION",
        message: expect.stringContaining("user_accounts.display_name"),
      });
      // 执行自包含的 0048 前向授权迁移后，不调用 bootstrapRuntimeAccessOnClient 也能通过白名单校验。
      await client.query(sql0048);
      await verifyRuntimeAccessOnClient(client, security);
    });
  });

  it("从 v0.1.1 迁移基线（0055）含用户端绑定与权限数据原位升级到最新，二次迁移报零", async () => {
    const allMigrations = await loadMigrations();
    const expectedApplied = allMigrations.filter((migration) => migration.version > 55).length;

    const env = await createLegacyDatabase({ maxVersion: 55, omitTrajectoryRole: true });
    await seedLegacyAccountsAndControlData(env.admin);

    const controlBefore = env.openPool(env.roles.adminControlRole);
    const agentRepoBefore = new PgAgentDefinitionRepository(controlBefore);
    await agentRepoBefore.createDraft({
      actorUserId: "user_legacy_operator",
      id: "agent_v011_bound",
      revisionId: "rev_v011_1",
      expectedGeneration: 0,
      idempotencyKey: "v011-create-agent",
      content: legacyAgentContent,
    });
    await agentRepoBefore.publish({
      actorUserId: "user_legacy_operator",
      definitionId: "agent_v011_bound",
      revisionId: "rev_v011_1",
      expectedGeneration: 0,
      idempotencyKey: "v011-publish-agent",
    });
    await env.admin.query(`UPDATE user_app_settings SET enabled=true,agent_definition_id='agent_v011_bound',
      generation=1,updated_by='user_legacy_admin'`);
    const boundBefore = await new PgUserAppRepository(controlBefore).read("user_legacy_admin");
    expect(boundBefore.generation).toBe(1);

    env.runPostgresInit();
    const upgrade = env.runMigrateCli();
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(upgrade.stdout).toContain(`HOOX_MIGRATIONS_APPLIED=${expectedApplied}`);

    const replay = env.runMigrateCli();
    expect(replay.status, replay.stderr).toBe(0);
    expect(replay.stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");

    const controlAfter = env.openPool(env.roles.adminControlRole);
    const settingsAfter = await new PgUserAppRepository(controlAfter).read("user_legacy_admin");
    expect(settingsAfter).toMatchObject({
      enabled: true,
      agentDefinitionId: "agent_v011_bound",
      generation: 1,
    });
    const historyAfter = await new PgAgentDefinitionRepository(controlAfter).listRevisions(
      "user_legacy_operator",
      "agent_v011_bound",
    );
    expect(historyAfter?.items[0]?.createdByDisplayName).toBe("历史运营");
  });
});

describe("开放注册默认值（0117）", () => {
  async function signUp(db: UpgradeDatabaseHarness, email: string): Promise<number> {
    const runtime = db.openPool(db.roles.runtimeRole);
    const service = createEmbeddedIdentityAuthService({
      database: runtime,
      configurations: new PgIdentityConfigurationRepository(runtime),
      localAccounts: {} as never,
      baseURL: "https://hoox.example.invalid",
      secret: "test-better-auth-secret-at-least-thirty-two-bytes",
    });
    const response = await service.handle({
      method: "POST",
      path: "/api/auth/sign-up/email",
      headers: new Headers({
        "content-type": "application/json",
        origin: "https://hoox.example.invalid",
      }),
      body: JSON.stringify({ name: "新同事", email, password: "legacy-upgrade-password" }),
    });
    return response.status;
  }

  const defaultFor = (db: UpgradeDatabaseHarness, role: string) =>
    new PgIdentityConfigurationRepository(db.openPool(role)).registrationEnabledByDefault();

  const oldDeployments: ReadonlyArray<readonly [string, (admin: Pool) => Promise<unknown>]> = [
    [
      "已有网页账号",
      (admin) =>
        admin.query(
          `INSERT INTO better_auth_users(id,name,email,email_verified,created_at,updated_at)
           VALUES('legacy_web_user','历史成员','legacy-web@example.invalid',true,now(),now())`,
        ),
    ],
    [
      "只有个人空间",
      (admin) =>
        admin.query(
          `INSERT INTO app_users(id,created_at) VALUES('legacy_space_user',now());
           INSERT INTO tenants(id,kind,owner_user_id,created_at)
           VALUES('legacy_space','personal','legacy_space_user',now())`,
        ),
    ],
    [
      "只完成过首次设置",
      (admin) =>
        admin.query(
          `INSERT INTO app_users(id,created_at) VALUES('legacy_setup_user',now());
           UPDATE installation_state
              SET administrator_user_id='legacy_setup_user',initialized_at=now() WHERE singleton`,
        ),
    ],
  ];

  it.each(oldDeployments)("%s的部署没保存过身份设置，升级后仍能注册", async (_name, seed) => {
    const db = await createLegacyDatabase({ maxVersion: 116 });
    await seed(db.admin);
    db.runPostgresInit();
    expect(db.runMigrateCli()).toMatchObject({ status: 0 });
    expect(await defaultFor(db, db.roles.runtimeRole)).toBe(true);
    expect(await defaultFor(db, db.roles.adminControlRole)).toBe(true);
    expect(await signUp(db, "after-upgrade@example.invalid")).toBe(200);

    const again = db.runMigrateCli();
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("HOOX_MIGRATIONS_APPLIED=0");
    expect(await defaultFor(db, db.roles.runtimeRole)).toBe(true);
    // 控制面角色只拿到这一个布尔值，原表仍不可读。
    await expect(
      db.openPool(db.roles.adminControlRole).query("SELECT * FROM installation_state"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it.each([
    ["从空库一次建到最新", 117],
    ["升级前从未有过账号", 116],
  ])("全新安装默认拒绝注册：%s", async (_name, maxVersion) => {
    const db = await createLegacyDatabase({ maxVersion });
    db.runPostgresInit();
    expect(db.runMigrateCli()).toMatchObject({ status: 0 });
    expect(await defaultFor(db, db.roles.runtimeRole)).toBe(false);
    expect(await signUp(db, "stranger@example.invalid")).toBe(400);
    expect(
      (await db.admin.query("SELECT count(*)::int AS total FROM better_auth_users")).rows[0],
    ).toEqual({ total: 0 });

    const migrator = db.openPool(db.roles.migratorRole);
    const security = { ...db.roles, schema: db.schema };
    await migrateDown(migrator, {
      ...security,
      targetVersion: 116,
      allowDestructive: true,
      environment: "test",
    });
    await expect(defaultFor(db, db.roles.runtimeRole)).rejects.toThrow();
    await migrateUp(migrator, security);
    expect(await defaultFor(db, db.roles.runtimeRole)).toBe(false);
  });
});
