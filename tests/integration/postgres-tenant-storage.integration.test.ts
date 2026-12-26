import { randomBytes, randomUUID } from "node:crypto";
import {
  createRun,
  createThread,
  createWorkspace,
  digestCanonical,
  normalizeExternalToolSchema,
  rehydrateThread,
  runId,
  sha256Digest,
  threadId,
  workspaceId,
} from "@hoox/domain";
import { runtimeMutationDigest } from "@hoox/run-contracts/mutation-protocol";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgPersonalizationSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-personalization-settings.js";
import { PgRunCompactionSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-run-compaction-settings.js";
import { PgRunDispatchCreation } from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import { PgRunFeedbackRepository } from "../../runtime-ts/packages/persistence/src/pg-run-feedback.js";
import { PgExecutionPersistence } from "../../runtime-ts/packages/persistence/src/pg-run-worker-state.js";
import { PgRuntimeRolloutRepository } from "../../runtime-ts/packages/persistence/src/pg-runtime-rollout.js";
import {
  PgScheduledTaskDueConsumer,
  PgScheduledTaskRepository,
} from "../../runtime-ts/packages/persistence/src/pg-scheduled-tasks.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgWebhookRepository } from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import {
  type PoolClient,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
} from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
const claimedRuns = new Map<string, { runId: string; attemptId: string }>();
const scheduledRuns = new Map<string, string>();
const toolVersions = new Map<string, string>();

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

async function seedQueuedRun(side: typeof tenants.a) {
  const { scope, user, personal } = side.owner;
  const now = currentTime();
  const platform = tenants.platformAdmin.user.id;
  const versionId = `tool_lifecycle_${scope.tenantId}`;
  const input = normalizeExternalToolSchema({ type: "object", additionalProperties: false });
  await database.admin.query(
    `INSERT INTO external_tool_versions(tool_version_id,source,http_method,endpoint,model_tool_name,
       description,input_schema,input_schema_digest,timeout_ms,max_response_bytes,side_effect,idempotent,published_by)
     VALUES($1,'http','GET','https://tool.example.invalid/fixture',$2,'测试查询',$3,$4,1000,1024,'read_only',true,$5)`,
    [versionId, `http__lookup_${scope.tenantId}`, input.schema, input.digest, platform],
  );
  await database.admin.query(
    `WITH draft AS (
       INSERT INTO external_tool_registration_drafts(draft_id,source,display_name,server_name,endpoint,
         timeout_ms,max_response_bytes,side_effect,idempotent,created_by,updated_by)
       VALUES($1,'mcp','测试工具','fixture','https://tool.example.invalid/fixture',1000,1024,'read_only',true,$2,$2)
       RETURNING draft_id,display_name,server_name,endpoint
     ), batch AS (
       INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by)
       SELECT $3,draft_id,1,0,display_name,'http',server_name,endpoint,$2 FROM draft RETURNING batch_id
     ) INSERT INTO external_tool_publish_batch_versions(batch_id,tool_version_id) SELECT batch_id,$4 FROM batch`,
    [`${versionId}_draft`, platform, `${versionId}_batch`, versionId],
  );
  toolVersions.set(scope.tenantId, versionId);
  const agents = new PgAgentDefinitionRepository(database.control);
  const source = await agents.readAdminRevision(
    platform,
    "agent_default",
    "agent_default_revision_1",
  );
  if (!source) throw new Error("缺少工具视图的 Agent 夹具");
  const definitionId = `agent_lifecycle_${scope.tenantId}`;
  const revisionId = `${definitionId}_revision`;
  const revision = { actorUserId: platform, revisionId, expectedGeneration: 0 };
  await agents.createDraft({
    ...revision,
    id: definitionId,
    idempotencyKey: randomUUID(),
    content: {
      ...source.content,
      tools: {
        mode: "configured",
        builtinTools: [],
        externalTools: [{ kind: "http", versionId }],
        clientTools: [],
        toolCallingMode: "native",
      },
    },
  });
  await agents.publish({ ...revision, definitionId, idempotencyKey: randomUUID() });
  const thread = rehydrateThread(
    {
      ...createThread({
        id: threadId(`thread_lifecycle_${scope.tenantId}`),
        tenant: personal.tenant,
        membership: personal.ownerMembership,
        user,
        title: "运行生命周期",
        now,
      }),
      agentDefinitionId: definitionId,
    },
    personal.tenant,
    user,
    personal.ownerMembership,
  );
  const workspace = createWorkspace({
    id: workspaceId(`workspace_lifecycle_${scope.tenantId}`),
    thread,
    now,
  });
  const run = createRun({ id: runId(`run_lifecycle_${scope.tenantId}`), thread, now });
  const idempotency = () => ({ key: randomUUID(), requestHash: sha256Digest("0".repeat(64)) });
  await expect(
    new PgThreadCreation(database.runtime).createThread({
      scope,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
      user,
      thread,
      workspace,
      idempotency: idempotency(),
    }),
  ).resolves.toMatchObject({ outcome: "created" });
  await expect(
    new PgRunDispatchCreation(database.runtime, {
      historyTitleGenerationEnabled: true,
    }).createQueuedRun({
      scope,
      thread,
      run,
      inputText: "测试运行调度",
      idempotency: idempotency(),
    }),
  ).resolves.toMatchObject({ outcome: "created" });
  const execution = new PgExecutionPersistence(database.runtime);
  const claim = await execution.claim({
    scope: {
      tenantId: scope.tenantId,
      threadId: thread.id,
      runId: run.id,
      rootRunId: run.id,
      workspaceId: workspace.id,
    },
    workerId: "fixture-worker",
    leaseDurationMs: 30_000,
  });
  if (claim.outcome !== "claimed") throw new Error(`未领取运行夹具（${claim.outcome}）`);
  const attempt = claim.snapshot.attempt;
  claimedRuns.set(scope.tenantId, { runId: run.id, attemptId: attempt.attemptId });
  const running = {
    schemaVersion: 1,
    idempotencyKey: randomUUID(),
    fence: claim.fence,
    expectedAttemptVersion: attempt.version,
    nextAttemptStatus: "running",
    events: [
      {
        schemaVersion: 1,
        kind: "attempt_state_changed",
        sequence: attempt.nextEventSequence,
        payload: { status: "running", stage: "claimed" },
      },
    ],
    outbox: [],
  } as const;
  await expect(
    execution.mutate({ ...running, commandDigest: runtimeMutationDigest(running) }),
  ).resolves.toMatchObject({ outcome: "applied" });
  const rollout = new PgRuntimeRolloutRepository(database.runtime);
  const stream = await rollout.openRootStreamFromClaim({
    fence: claim.fence,
    attemptId: attempt.attemptId,
    compatibility: {
      modelId: "fixture/runtime",
      modelCompatibilityHash: sha256Digest("1".repeat(64)),
      promptPolicyHash: sha256Digest("2".repeat(64)),
      toolSchemaHash: sha256Digest("3".repeat(64)),
      skillManifestHash: sha256Digest("4".repeat(64)),
    },
  });
  if (stream.outcome !== "ready") throw new Error(`未打开运行记录夹具（${stream.outcome}）`);
  const checkpointId = randomUUID();
  const appended = await rollout.append({
    context: stream.context,
    idempotencyKey: randomUUID(),
    entries: [{ kind: "waiting", body: { checkpointId } }],
  });
  const sequence = appended.outcome === "created" ? appended.value[0]?.sequence : undefined;
  if (sequence === undefined) throw new Error("缺少运行记录夹具的序号");
  await expect(
    rollout.writeCheckpoint({
      context: stream.context,
      idempotencyKey: randomUUID(),
      checkpointId,
      windowStartSequence: sequence,
      throughSequence: sequence,
      projection: { turns: [] },
      replacementHistory: [],
    }),
  ).resolves.toMatchObject({ outcome: "created" });
  await new PgRunCompactionSettingsRepository(database.runtime).resolveForRun({
    tenantId: scope.tenantId,
    runId: run.id,
    deploymentSettings: {
      softLimitPercent: 80,
      targetPercent: 55,
      recentUserTokens: 4096,
      maxOutputTokens: 2048,
      timeoutMs: 30_000,
    },
  });
}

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
      firstRunAt: new Date(Date.now() - 60_000).toISOString(),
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
      new PgScheduledTaskDueConsumer(database.runtime).drainTenant(scope.tenantId),
    ).resolves.toBe(1);
    const {
      rows: [dispatch],
    } = await database.admin.query<{ run_id: string }>(
      "SELECT run_id FROM scheduled_task_occurrences WHERE tenant_id=$1 AND state='enqueued'",
      [scope.tenantId],
    );
    if (!dispatch) throw new Error("缺少已受理的定时运行夹具");
    scheduledRuns.set(scope.tenantId, dispatch.run_id);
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
    await seedQueuedRun(side);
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
  { table: "api_idempotency_records" },
  { table: "api_keys", column: "last_used_at" },
  { table: "api_thread_idempotency_records" },
  { table: "execution_attempts", column: "updated_at" },
  { table: "execution_workspace_fences" },
  { table: "memberships", column: "lock_marker" },
  { table: "mutation_receipts" },
  { table: "run_agent_snapshots" },
  { table: "run_claims", column: "expires_at" },
  { table: "run_compaction_settings_snapshots" },
  { table: "run_dispatch_outbox", column: "next_attempt_at" },
  { table: "run_events" },
  { table: "run_execution_inputs", column: "answer_text" },
  { table: "run_feedback", column: "rating", deleteGranted: true },
  { table: "run_skill_snapshots" },
  { table: "runs", column: "updated_at" },
  { table: "runtime_agent_threads" },
  { table: "runtime_rollout_append_commands" },
  { table: "runtime_rollout_checkpoint_commands" },
  { table: "runtime_rollout_checkpoints" },
  { table: "runtime_rollout_entries" },
  { table: "runtime_rollout_streams" },
  { table: "scheduled_task_commands" },
  { table: "scheduled_task_occurrences", column: "next_attempt_at" },
  { table: "scheduled_task_revisions" },
  { table: "scheduled_tasks", column: "name" },
  { table: "team_personalization_settings", team: true },
  { table: "tenant_webhooks", column: "disabled_at", deleteGranted: true },
  { table: "thread_execution_heads" },
  { table: "thread_continuity_metric_observations" },
  { table: "thread_follow_up_queue" },
  { table: "thread_input_receipts" },
  { table: "thread_title_generation_outbox" },
  { table: "threads", column: "title" },
  { table: "workspace_write_leases", column: "expires_at", deleteGranted: true },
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
  // 重放已有业务行时由 PostgreSQL 重算生成列；同租户命中唯一约束，跨租户应先被行策略拒绝。
  const {
    rows: [sample],
  } = team
    ? { rows: [] }
    : await database.admin.query<{ body: string; columns: string }>(
        `SELECT to_jsonb(t)::text AS body,
                (SELECT string_agg(quote_ident(attname),',' ORDER BY attnum)
                   FROM pg_attribute WHERE attrelid=$2::regclass AND attnum>0
                    AND NOT attisdropped AND attgenerated='' AND attidentity='') AS columns
           FROM ${table} t WHERE tenant_id=$1 LIMIT 1`,
        [scopeA.tenantId, table],
      );
  if (!team && !sample) throw new Error(`缺少插入对照数据（${table}）`);
  const replay = sample
    ? `INSERT INTO ${table} (${sample.columns}) SELECT ${sample.columns}
         FROM jsonb_populate_record(NULL::${table},$1::jsonb) ON CONFLICT DO NOTHING`
    : undefined;
  await withTenantTransaction(database.runtime, scopeA, async (client) => {
    const own = await client.query(read, [scopeA.tenantId]);
    expect(own.rowCount).toBe(before.count);
    if (sample && replay) expect((await client.query(replay, [sample.body])).rowCount).toBe(0);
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
  if (sample && replay) {
    await expect(
      withTenantTransaction(database.runtime, scopeB, (client) =>
        client.query(replay, [sample.body]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  }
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

it("运行角色只能写入本空间的模型调用失败，读取经后台视图", async () => {
  const { a, b, platformAdmin } = tenants;
  const own = a.owner.scope;
  const claimed = claimedRuns.get(own.tenantId);
  if (!claimed) throw new Error("缺少模型失败所需的 Attempt 夹具");
  const insert = (scope: typeof own) =>
    withTenantTransaction(database.runtime, scope, (client) =>
      client.query(
        "INSERT INTO run_model_call_failures(tenant_id,run_id,attempt_id,category,http_status) VALUES($1,$2,$3,'rate_limited',429)",
        [own.tenantId, claimed.runId, claimed.attemptId],
      ),
    );
  const select = () =>
    database.admin.query(
      "SELECT category,http_status FROM run_model_call_failures WHERE tenant_id=$1",
      [own.tenantId],
    );
  await expect(insert(b.owner.scope)).rejects.toMatchObject({ code: "42501" });
  expect((await select()).rows).toEqual([]);
  expect((await insert(own)).rowCount).toBe(1);
  await withTenantTransaction(database.runtime, b.owner.scope, (client) =>
    expectMissingPrivilege(
      client,
      "SELECT tenant_id FROM run_model_call_failures",
      "run_model_call_failures",
    ),
  );
  const projected = (userId: string) =>
    withTenantTransaction(database.control, { ...b.owner.scope, userId }, (client) =>
      client.query("SELECT tenant_id,run_id,category FROM admin_run_model_call_failures"),
    );
  expect((await projected(platformAdmin.user.id)).rows).toEqual([
    { tenant_id: own.tenantId, run_id: claimed.runId, category: "rate_limited" },
  ]);
  expect((await projected(b.owner.user.id)).rows).toEqual([]);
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

it("已挂起的定时运行输入视图按空间过滤读写", async () => {
  const { a, b } = tenants;
  for (const side of [a, b]) {
    const { tenantId } = side.owner.scope;
    const run = scheduledRuns.get(tenantId);
    if (!run) throw new Error("缺少定时运行夹具");
    // 挂起后的持久状态保留 execution input，并释放尚未领取的队首。
    await withTenantTransaction(database.admin, side.owner.scope, async (client) => {
      expect(
        (
          await client.query(
            "UPDATE thread_follow_up_queue SET state='queued',activated_at=NULL WHERE tenant_id=$1 AND run_id=$2 AND state='active' AND claim_epoch=0",
            [tenantId, run],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await client.query(
            "UPDATE thread_execution_heads SET active_run_id=NULL,active_turn_id=NULL WHERE tenant_id=$1 AND active_run_id=$2",
            [tenantId, run],
          )
        ).rowCount,
      ).toBe(1);
    });
  }
  const runA = scheduledRuns.get(a.owner.scope.tenantId);
  const runB = scheduledRuns.get(b.owner.scope.tenantId);
  for (const [side, run] of [
    [a, runA],
    [b, runB],
  ] as const) {
    await withTenantTransaction(database.runtime, side.owner.scope, async (client) => {
      const { rows } = await client.query(
        "SELECT tenant_id,run_id FROM parked_scheduled_run_input",
      );
      expect(rows).toEqual([{ tenant_id: side.owner.scope.tenantId, run_id: run }]);
    });
  }
  const query =
    "UPDATE parked_scheduled_run_input SET context_through_sequence=0 WHERE tenant_id=$1 AND run_id=$2";
  const write = (side: typeof a) =>
    withTenantTransaction(database.runtime, side.owner.scope, (client) =>
      client.query(query, [a.owner.scope.tenantId, runA]),
    );
  const read = () =>
    database.admin.query(
      "SELECT context_through_sequence FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2",
      [a.owner.scope.tenantId, runA],
    );
  expect((await read()).rows).toEqual([{ context_through_sequence: null }]);
  expect((await write(b)).rowCount).toBe(0);
  expect((await read()).rows).toEqual([{ context_through_sequence: null }]);
  expect((await write(a)).rowCount).toBe(1);
  expect((await read()).rows).toEqual([{ context_through_sequence: "0" }]);
});

it("运行角色的工具许可视图只读取本空间已绑定的工具", async () => {
  for (const side of [tenants.a, tenants.b]) {
    const { scope } = side.owner;
    const rows = await withTenantTransaction(database.runtime, scope, async (client) => {
      const result = await client.query(
        "SELECT tenant_id,run_id,tool_version_id,revoked FROM runtime_external_tool_permit_gate",
      );
      return result.rows;
    });
    expect(rows).toEqual([
      {
        tenant_id: scope.tenantId,
        run_id: claimedRuns.get(scope.tenantId)?.runId,
        tool_version_id: toolVersions.get(scope.tenantId),
        revoked: false,
      },
    ]);
  }
});

it("控制角色经过后台授权可跨空间读取运行目录", async () => {
  const { b, platformAdmin } = tenants;
  const read = (userId: string) =>
    withTenantTransaction(database.control, { ...b.owner.scope, userId }, async (client) => {
      const { rows } = await client.query<{ tenant_id: string; run_id: string }>(
        "SELECT tenant_id,run_id FROM admin_run_directory ORDER BY tenant_id,run_id",
      );
      return rows;
    });
  const all = (
    await database.admin.query("SELECT tenant_id,id AS run_id FROM runs ORDER BY tenant_id,id")
  ).rows;
  expect(all).toHaveLength(10);
  await expect(read(platformAdmin.user.id)).resolves.toEqual(all);
  await expect(read(b.owner.user.id)).resolves.toEqual([]);
});
