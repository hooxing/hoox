import { randomBytes, randomUUID } from "node:crypto";
import { digestCanonical } from "@hoox/domain";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PgPersonalizationSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-personalization-settings.js";
import { PgRunFeedbackRepository } from "../../runtime-ts/packages/persistence/src/pg-run-feedback.js";
import { PgScheduledTaskRepository } from "../../runtime-ts/packages/persistence/src/pg-scheduled-tasks.js";
import { PgWebhookRepository } from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import {
  type PoolClient,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import { createIsolationDatabase, seedIsolationTenants } from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;

const platformViews = [
  "identity_registration_default",
  "installation_status",
  "public_branding",
  "public_user_app_features",
  "public_user_app_settings",
  "runtime_title_model_reference",
  "user_app_cloud_drive_gate",
  "user_app_personalization_gate",
  "user_app_run_effect_gate",
  "user_app_sandbox_resource_gate",
  "user_app_scheduled_tasks_gate",
  "user_app_skill_center_write_gate",
  "user_app_teams_runtime_gate",
] as const;

beforeAll(async () => {
  database = await createIsolationDatabase();
  tenants = await seedIsolationTenants(database);
  const feedback = new PgRunFeedbackRepository(database.runtime);
  const tasks = new PgScheduledTaskRepository(database.runtime);
  const webhooks = new PgWebhookRepository(database.runtime);
  const personalization = new PgPersonalizationSettingsRepository(database.runtime, database.team);
  const cipher = new WebhookSecretCipher(randomBytes(32).toString("hex"));

  for (const side of [tenants.a, tenants.b]) {
    const { scope } = side.owner;
    await expect(
      feedback.execute({
        scope,
        threadId: side.thread.id,
        runId: side.run.id,
        operation: "put",
        feedback: { rating: "up" },
      }),
    ).resolves.toMatchObject({ feedback: { runId: side.run.id } });
    const mutation = {
      action: "create",
      sourceThreadId: side.thread.id,
      targetThreadId: side.thread.id,
      name: "定时整理",
      instruction: "整理测试记录",
      firstRunAt: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: "UTC",
    } as const;
    await expect(
      tasks.mutate({
        scope,
        mutation,
        commandId: randomUUID(),
        requestDigest: digestCanonical(mutation),
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    await expect(
      personalization.updateTeam({
        scope: side.teamScope,
        content: `团队偏好 ${side.teamId}`,
        expectedVersion: 0,
      }),
    ).resolves.toMatchObject({ outcome: "succeeded" });
    const webhookId = `webhook_${scope.tenantId}`;
    await webhooks.create({
      scope,
      id: webhookId,
      name: "运行完成",
      endpointUrl: "https://webhook.example.invalid/complete",
      eventTypes: ["run.succeeded"],
      secret: cipher.encrypt(scope.tenantId, webhookId, randomBytes(32).toString("hex")),
    });
  }
}, 60_000);

afterAll(async () => database?.close());

it("租户表全部启用运行角色的行级策略", async () => {
  const { rows } = await database.runtime.query<{ name: string; active: boolean }>(
    `SELECT c.relname AS name, row_security_active(c.oid) AS active
     FROM pg_class c
     JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped
     WHERE c.relnamespace=$1::regnamespace AND c.relkind IN ('r','p')
     ORDER BY c.relname`,
    [database.schema],
  );
  expect(rows.length).toBeGreaterThanOrEqual(127);
  expect(rows.filter(({ active }) => !active).map(({ name }) => name)).toEqual([]);
});

async function expectMissingPrivilege(client: PoolClient, query: string, label: string) {
  await client.query("SAVEPOINT missing_privilege");
  try {
    await expect(client.query(query), label).rejects.toMatchObject({ code: "42501" });
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT missing_privilege");
    await client.query("RELEASE SAVEPOINT missing_privilege");
  }
}

it.each([
  "admin_run_content_access_audits",
  "agent_evaluation_case_jobs",
  "agent_evaluation_model_review_attempts",
  "agent_evaluation_model_review_results",
  "agent_evaluation_model_usage",
  "agent_evaluation_results",
  "agent_evaluation_runs",
  "integration_admin_audits",
  "run_screening_batch_runs",
  "run_screening_batches",
  "run_screening_decision_snapshots",
  "run_screening_results",
  "run_screening_settings",
  "team_invitation_mail_outbox",
  "team_link_invitation_acceptances",
  "team_link_invitations",
  "thread_context_legacy_backfill_items",
])("运行角色没有访问 %s 的表权限", async (table) => {
  await withTenantTransaction(database.runtime, tenants.b.owner.scope, async (client) => {
    const queries = [
      `SELECT tenant_id FROM ${table} WHERE FALSE`,
      `INSERT INTO ${table}(tenant_id) SELECT NULL::text WHERE FALSE`,
      `UPDATE ${table} SET tenant_id=tenant_id WHERE FALSE`,
      `DELETE FROM ${table} WHERE FALSE`,
    ];
    for (const query of queries) await expectMissingPrivilege(client, query, table);
  });
});

it.each([
  { table: "api_keys", column: "last_used_at" },
  { table: "memberships", column: "lock_marker" },
  { table: "run_agent_snapshots" },
  { table: "run_feedback", column: "rating", deleteGranted: true },
  { table: "run_skill_snapshots" },
  { table: "runs", column: "updated_at" },
  { table: "scheduled_task_commands" },
  { table: "scheduled_task_revisions" },
  { table: "scheduled_tasks", column: "name" },
  { table: "team_personalization_settings", team: true },
  { table: "tenant_webhooks", column: "disabled_at", deleteGranted: true },
  { table: "threads", column: "title" },
  { table: "workspaces", column: "updated_at" },
])("运行角色按空间隔离 $table 的行", async ({ table, column, team, deleteGranted }) => {
  const { a, b } = tenants;
  const scopeA = team ? a.teamScope : a.owner.scope;
  const scopeB = team ? b.teamScope : b.owner.scope;
  const snapshot = async () => {
    const {
      rows: [row],
    } = await database.admin.query<{ count: number; digest: string }>(
      `SELECT count(*)::int AS count,
              encode(sha256(convert_to(string_agg(to_jsonb(t)::text, ',' ORDER BY to_jsonb(t)::text), 'UTF8')), 'hex') AS digest
       FROM ${table} t WHERE tenant_id=$1`,
      [scopeA.tenantId],
    );
    if (!row) throw new Error("测试租户快照未返回");
    return row;
  };
  const before = await snapshot();
  expect(before.count).toBeGreaterThan(0);
  const read = `SELECT tenant_id FROM ${table} WHERE tenant_id=$1`;
  await withTenantTransaction(database.runtime, scopeA, async (client) => {
    const own = await client.query(read, [scopeA.tenantId]);
    expect(own.rowCount).toBe(before.count);
    if (column) {
      const permitted = await client.query(
        `UPDATE ${table} SET ${column}=${column} WHERE tenant_id=$1`,
        [scopeA.tenantId],
      );
      expect(permitted.rowCount).toBe(before.count);
    }
  });
  await withTenantTransaction(database.runtime, scopeB, async (client) => {
    expect((await client.query(read, [scopeB.tenantId])).rowCount).toBeGreaterThan(0);
    expect((await client.query(read, [scopeA.tenantId])).rows).toEqual([]);
    if (column) {
      const foreign = await client.query(
        `UPDATE ${table} SET ${column}=${column} WHERE tenant_id=$1`,
        [scopeA.tenantId],
      );
      expect(foreign.rowCount).toBe(0);
    }
    if (deleteGranted) {
      const foreign = await client.query(`DELETE FROM ${table} WHERE tenant_id=$1`, [
        scopeA.tenantId,
      ]);
      expect(foreign.rowCount).toBe(0);
    }
  });
  expect(await snapshot()).toEqual(before);
});

it("运行角色只能在本空间插入对话行", async () => {
  const { a, b } = tenants;
  const newId = "thread_rls_insert";
  const insert = (scope: typeof a.owner.scope) =>
    withTenantTransaction(database.runtime, scope, (client) =>
      client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id)
     VALUES ($1,$2,$3,'新建对话','active',now(),now(),$4)`,
        [a.owner.scope.tenantId, newId, a.owner.user.id, a.thread.agentDefinitionId],
      ),
    );
  await expect(insert(b.owner.scope)).rejects.toMatchObject({ code: "42501" });
  const lookup = () => database.admin.query("SELECT tenant_id FROM threads WHERE id=$1", [newId]);
  expect((await lookup()).rows).toEqual([]);
  expect((await insert(a.owner.scope)).rowCount).toBe(1);
  expect((await lookup()).rows).toEqual([{ tenant_id: a.owner.scope.tenantId }]);
});

it("运行角色的受限视图仅有明确授权，其他视图拒绝读取", async () => {
  const { rows } = await database.runtime.query<{ name: string; granted: boolean }>(
    `SELECT relname AS name, has_any_column_privilege(oid, 'SELECT') AS granted
     FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind IN ('v','m') ORDER BY relname`,
    [database.schema],
  );
  expect(rows.length).toBeGreaterThanOrEqual(95);
  expect(rows.filter(({ granted }) => granted).map(({ name }) => name)).toEqual(
    [
      ...platformViews,
      "admin_cli_playground_principal",
      "parked_scheduled_run_input",
      "playground_acceptance_scope",
      "runtime_external_tool_permit_gate",
    ].sort(),
  );
  await withTenantTransaction(database.runtime, tenants.b.owner.scope, async (client) => {
    for (const { name } of rows.filter(({ granted }) => !granted)) {
      const view = `"${name.replaceAll('"', '""')}"`;
      await expectMissingPrivilege(client, `SELECT 1 FROM ${view} LIMIT 0`, name);
    }
  });
});

it.each(platformViews)("平台配置视图 %s 投影同一份配置", async (name) => {
  const read = (side: typeof tenants.a) =>
    withTenantTransaction(database.runtime, side.owner.scope, async (client) => {
      const result = await client.query(
        `SELECT encode(sha256(convert_to(to_jsonb(settings)::text,'UTF8')),'hex') AS digest FROM ${name} AS settings`,
      );
      return result.rows;
    });
  const [a, b] = await Promise.all([read(tenants.a), read(tenants.b)]);
  if (name !== "runtime_title_model_reference") expect(a).toHaveLength(1);
  expect(a).toEqual(b);
});

it("试跑受理视图只识别有后台资格的本人空间", async () => {
  const { b, platformAdmin } = tenants;
  const read = (scope: typeof b.owner.scope) =>
    withTenantTransaction(database.runtime, scope, async (client) => {
      await client.query("SELECT set_config('app.playground_acceptance','true',true)");
      const { rows } = await client.query(
        "SELECT tenant_id,user_id FROM playground_acceptance_scope",
      );
      return rows;
    });
  await expect(read(platformAdmin.scope)).resolves.toEqual([
    { tenant_id: platformAdmin.scope.tenantId, user_id: platformAdmin.user.id },
  ]);
  await expect(read({ ...platformAdmin.scope, tenantId: b.owner.scope.tenantId })).resolves.toEqual(
    [],
  );
  await expect(read(b.owner.scope)).resolves.toEqual([]);
});

it("控制角色经过后台授权可跨空间读取运行目录", async () => {
  const { a, b, platformAdmin } = tenants;
  const read = (userId: string) =>
    withTenantTransaction(database.control, { ...b.owner.scope, userId }, async (client) => {
      const { rows } = await client.query<{ tenant_id: string; run_id: string }>(
        "SELECT tenant_id,run_id FROM admin_run_directory ORDER BY tenant_id,run_id",
      );
      return rows;
    });
  const all = [a, b]
    .flatMap((side) => [side.run, side.teamConversation.run, side.endUser.run])
    .map((run) => ({ tenant_id: run.tenantId, run_id: run.id }))
    .sort((left, right) => left.tenant_id.localeCompare(right.tenant_id));
  await expect(read(platformAdmin.user.id)).resolves.toEqual(all);
  await expect(read(b.owner.user.id)).resolves.toEqual([]);
});
