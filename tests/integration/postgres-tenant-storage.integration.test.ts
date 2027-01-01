import { createHash, randomBytes, randomUUID } from "node:crypto";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
} from "./tenant-isolation-fixture.js";
import { readTenantTables, tenantRowSeeder, verifyTenantRow } from "./tenant-isolation-rows.js";
import {
  readAuditView,
  verifyEvaluationCommandViews,
  verifyInvitationMailViews,
  verifyTenantDirectoryViews,
  verifyViewReaders,
  withViewRole,
} from "./tenant-isolation-views.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
const claimedRuns = new Map<string, { runId: string; attemptId: string }>();
const scheduledRuns = new Map<string, string>();
const toolVersions = new Map<string, string>();
const remainingTenantTables = [
  "agent_evaluation_materialization_staging",
  "artifact_deliverable_declarations",
  "artifact_publication_commands",
  "artifact_publication_settlements",
  "artifact_publications",
  "blob_allocations",
  "blob_gc_claims",
  "cleanup_outbox",
  "evaluation_tool_argument_evidence",
  "external_effect_permits",
  "memory_ingestion_outbox",
  "model_wire_trace_cleanup_commands",
  "model_wire_trace_cleanup_items",
  "model_wire_trace_expiry_tombstones",
  "model_wire_trace_records",
  "promotion_authorizations",
  "promotion_executions",
  "retired_blob_tombstones",
  "rollout_projections",
  "run_model_pricing_snapshots",
  "run_playground_mocks",
  "run_runtime_config_snapshots",
  "run_skill_snapshot_items",
  "run_trajectory_entries",
  "run_workspace_results",
  "runtime_agent_commands",
  "runtime_agent_mailbox_messages",
  "runtime_agent_turns",
  "runtime_alert_outbox",
  "runtime_ptc_dispatches",
  "runtime_recovery_metrics",
  "runtime_rollout_replacements",
  "runtime_subagent_conversations",
  "sandbox_configuration_bindings",
  "sandbox_lifecycle_effects",
  "sandbox_lifecycle_unknown",
  "sandbox_registry",
  "sandbox_resource_volumes",
  "skill_invocations",
  "thread_context_append_commands",
  "thread_context_compaction_checkpoints",
  "thread_context_compaction_replacement_items",
  "thread_context_entries",
  "thread_context_history_audits",
  "thread_context_streams",
  "thread_forks",
  "thread_history_directories",
  "thread_history_file_entries",
  "thread_input_receipt_events",
  "thread_sandbox_leases",
  "thread_sandbox_sessions",
  "waiting_recovery_checkpoints",
  "waiting_recovery_effect_outbox",
  "webhook_outbox",
  "worker_tenant_assignments",
  "workspace_operation_journal",
  "workspace_revision_candidate_files",
  "workspace_revision_candidates",
  "workspace_revision_files",
  "workspace_revision_manifests",
  "workspace_revisions",
] as const;
let remainingSeed: ReturnType<typeof tenantRowSeeder>;
let tenantTables: Awaited<ReturnType<typeof readTenantTables>>;

const runtimeDirectAccessWithoutTenant: Record<string, readonly [string, string]> = {
  admin_control_active_configs: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
  admin_control_config_revisions: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
  admin_control_generation: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
  agent_definitions: ["S", "已发布 Agent，由定义公开性或 CLI 工作区及关联修订限定"],
  agent_revision_revocations: ["S", "已发布 Agent，由定义公开性或 CLI 工作区及关联修订限定"],
  agent_revisions: ["S", "已发布 Agent，由定义公开性或 CLI 工作区及关联修订限定"],
  api_end_users: ["SI", "集成租户与映射用户上下文"],
  app_users: ["SI", "当前用户或当前空间成员关系"],
  better_auth_accounts: [
    "SIUD",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  better_auth_mailbox_proofs: [
    "SIU",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  better_auth_rate_limits: [
    "SIUD",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  better_auth_sessions: [
    "SIUD",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  better_auth_users: [
    "SIUD",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  better_auth_verifications: [
    "SIUD",
    "Better Auth 存储由身份适配器按账号、会话和用途查询，Runtime 的 RLS 允许身份服务访问",
  ],
  identity_auth_configuration: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
  installation_state: ["Su", "平台级配置或保留任务状态，由服务入口限定用途"],
  platform_control_operators: ["SI", "当前用户身份及对应 RLS"],
  platform_skill_operators: ["SI", "当前用户身份及对应 RLS"],
  sandbox_control_head: ["S", "平台路由配置，供应商配置由已绑定修订投影限制"],
  sandbox_provider_profiles: ["S", "平台路由配置，供应商配置由已绑定修订投影限制"],
  sandbox_routing_revisions: ["S", "平台路由配置，供应商配置由已绑定修订投影限制"],
  sandbox_routing_targets: ["S", "平台路由配置，供应商配置由已绑定修订投影限制"],
  scheduler_retention_heartbeats: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
  skill_namespace_publishers: ["s", "当前用户身份及对应 RLS"],
  skill_version_files: ["S", "共享已发布技能目录，基于用户或运行上下文"],
  skill_versions: ["S", "共享已发布技能目录，基于用户或运行上下文"],
  skills: ["S", "共享已发布技能目录，基于用户或运行上下文"],
  tenants: ["SI", "租户主键是空间标识，RLS 使用当前空间和创建者"],
  user_accounts: ["SIu", "当前用户、认证查找上下文及显式授予的服务投影"],
  user_display_preferences: ["SIu", "当前用户身份及对应 RLS"],
  user_personalization_settings: ["SIu", "当前用户身份及对应 RLS"],
  user_sessions: ["SID", "当前用户或认证会话摘要"],
  web_tools_configuration: ["S", "平台级配置或保留任务状态，由服务入口限定用途"],
};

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
  await expect(
    rollout.append({
      context: stream.context,
      idempotencyKey: randomUUID(),
      entries: [
        { kind: "tool_call", toolCallId: `fixture_call_${run.id}`, body: { name: "run_code" } },
      ],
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

async function seedIsolationPlayground(side: typeof tenants.a) {
  const { scope, user, personal } = side.owner;
  const now = currentTime();
  const thread = createThread({
    id: threadId("thread_fixture_playground"),
    tenant: personal.tenant,
    membership: personal.ownerMembership,
    title: "隔离试跑",
    user,
    now,
  });
  const run = createRun({ id: runId("run_fixture_playground"), thread, now });
  await expect(tenants.core.threads.create(scope, thread)).resolves.toMatchObject({
    outcome: "created",
  });
  await expect(tenants.core.runs.create(scope, run)).resolves.toMatchObject({ outcome: "created" });
  await database.admin.query("UPDATE threads SET is_playground=true WHERE tenant_id=$1 AND id=$2", [
    scope.tenantId,
    thread.id,
  ]);
  await database.admin.query("UPDATE runs SET origin='playground' WHERE tenant_id=$1 AND id=$2", [
    scope.tenantId,
    run.id,
  ]);
  return run.id;
}

async function seedRowAuditBlobs(tenantId: string) {
  const objects = [];
  for (const purpose of ["resource", "trace"] as const) {
    const lifecycle = randomUUID();
    const incarnation = randomUUID();
    const sha256 = (purpose === "resource" ? "e" : "f").repeat(64);
    const key = `isolation/stable/${tenantId}/${purpose}/sha256/${sha256}/incarnations/${incarnation}`;
    const operation = `fixture-${purpose}`;
    await withTransaction(database.admin, async (client) => {
      await client.query(
        `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id)
         VALUES($1,$2,$3,$4,1,'active',$5)`,
        [tenantId, lifecycle, purpose, sha256, incarnation],
      );
      await client.query(
        `INSERT INTO blob_incarnations(tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state)
         VALUES($1,$2,$3,$4,1,$5,$6,'active')`,
        [tenantId, lifecycle, purpose, sha256, incarnation, key],
      );
      await client.query(
        `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot) VALUES($1,$2,'completed',1,'{}')`,
        [tenantId, operation],
      );
      await client.query(
        `INSERT INTO blob_references(tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
           staging_upload_id,lifecycle_id,incarnation_id,physical_object_key)
         VALUES($1,$2,$3,'stable',$4,$5,1,'text/plain',$2,$2::text::uuid,$6,$7)`,
        [tenantId, lifecycle, operation, purpose, sha256, incarnation, key],
      );
    });
    objects.push({
      purpose,
      lifecycle_id: lifecycle,
      incarnation_id: incarnation,
      physical_object_key: key,
      sha256,
      size: 1,
      blob_reference_id: lifecycle,
    });
  }
  const trace = objects.find(({ purpose }) => purpose === "trace");
  if (!trace) throw new Error("缺少诊断对象夹具");
  return trace;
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

async function setupRemainingTenantRows() {
  tenantTables = await readTenantTables(database.admin, database.schema);
  const { a } = tenants;
  const scope = a.owner.scope;
  const trace = await seedRowAuditBlobs(scope.tenantId);
  const playground = await seedIsolationPlayground(a);
  remainingSeed = tenantRowSeeder(database.admin, tenantTables, scope.tenantId, {
    agent_evaluation_materialization_staging: {
      blob_operation_id: `deliver-eval-${"a".repeat(64)}`,
    },
    artifact_publications: { purpose: "diagnostic", blob_purpose: "resource" },
    evaluation_tool_argument_evidence: {
      capture_status: "limit",
      expires_at: "2099-01-01T00:00:00.000Z",
    },
    external_effect_permits: { expires_at: "2099-01-01T00:00:00.000Z" },
    model_wire_trace_cleanup_items: { ...trace },
    model_wire_trace_expiry_tombstones: { blob_operation_id: `trace-${"b".repeat(64)}` },
    model_wire_trace_records: {
      blob_operation_id: `trace-${"c".repeat(64)}`,
      persistence_status: "not_captured",
      capture_error_code: "CAPTURE_UNAVAILABLE",
    },
    run_trajectory_entries: { blob_operation_id: `trace-${"d".repeat(64)}` },
    run_playground_mocks: { run_id: playground, origin: "playground" },
    run_workspace_results: { outcome: "failed_before_commit" },
    resource_versions: { blob_purpose: "resource" },
    runtime_ptc_dispatches: { parent_kind: "tool_call" },
    runtime_subagent_conversations: { enabled_tools: [], fork_turns: "none" },
    sandbox_provider_profiles: {
      configuration: {
        providerKey: "cube",
        displayName: "隔离沙箱",
        endpoint: "https://sandbox.example.invalid",
        credentialConfigured: false,
        policy: {},
      },
    },
    sandbox_resource_volumes: { name: `rfs3-${"a".repeat(64)}` },
    skills: { status: "revoked" },
    skill_versions: { entrypoint_path: "SKILL.md", security_status: "restricted" },
    thread_context_compaction_checkpoints: { checkpoint_fact_sequence: 2 },
    thread_forks: { source_tenant_id: a.owner.scope.tenantId, source_thread_id: a.thread.id },
    thread_history_directories: { directory_time_zone: "UTC" },
    thread_history_file_entries: { first_receipt_id: "fixture_receipt_id" },
    thread_input_receipts: {
      receipt_id: "fixture_receipt_id",
      state: "cancelled",
      disposition: "cancelled",
      input_text: "a",
      body_size_bytes: 1,
    },
    thread_sandbox_leases: { expires_at: "2099-01-01T00:00:00.000Z" },
    waiting_recovery_checkpoints: { workspace_head_state: "empty" },
    waiting_recovery_effect_outbox: {
      state: "pending",
      payload: { plan: {}, decision: {}, requestDigest: "a".repeat(64) },
    },
    worker_tenant_assignments: { state: "active" },
  });
}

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

it("无 tenant_id 的表只允许 Runtime 直接访问已登记的关系", async () => {
  const { rows } = await database.runtime.query<{ name: string; rights: string }>(
    `SELECT rel.relname AS name,
       concat(
         CASE WHEN has_table_privilege(rel.oid,'SELECT') THEN 'S' WHEN has_any_column_privilege(rel.oid,'SELECT') THEN 's' END,
         CASE WHEN has_table_privilege(rel.oid,'INSERT') THEN 'I' WHEN has_any_column_privilege(rel.oid,'INSERT') THEN 'i' END,
         CASE WHEN has_table_privilege(rel.oid,'UPDATE') THEN 'U' WHEN has_any_column_privilege(rel.oid,'UPDATE') THEN 'u' END,
         CASE WHEN has_table_privilege(rel.oid,'DELETE') THEN 'D' END
       ) AS rights
     FROM pg_class rel
     WHERE rel.relnamespace=$1::regnamespace AND rel.relkind IN ('r','p')
       AND NOT EXISTS (SELECT 1 FROM pg_attribute col
         WHERE col.attrelid=rel.oid AND col.attname='tenant_id' AND NOT col.attisdropped)
     ORDER BY rel.relname`,
    [database.schema],
  );
  expect(rows.length).toBeGreaterThanOrEqual(92);
  expect(rows.filter(({ rights }) => rights !== "").map(({ name }) => name)).toEqual(
    Object.keys(runtimeDirectAccessWithoutTenant).sort(),
  );
  for (const { name, rights } of rows) {
    const expected = runtimeDirectAccessWithoutTenant[name];
    expect(rights, expected ? `${name}（${expected[1]}）` : name).toBe(expected?.[0] ?? "");
  }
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

it("轨迹正文强制行级隔离，运行角色仅可插入本租户正文，删除索引才级联清理", async () => {
  const { a, b } = tenants;
  const own = a.owner.scope;
  const claimed = claimedRuns.get(own.tenantId);
  if (!claimed) throw new Error("缺少轨迹 Attempt 夹具");
  const table = "run_trajectory_inline_bodies";
  const flags = await database.admin.query(
    "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass",
    [table],
  );
  expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  const args = [own.tenantId, claimed.attemptId];
  const entry = await database.admin.query(
    `INSERT INTO run_trajectory_entries(tenant_id,thread_id,run_id,attempt_id,sequence,source,event_type,occurred_at,
      monotonic_offset_ms,sha256,size,persistence_status,blob_operation_id,expires_at)
      SELECT tenant_id,thread_id,run_id,attempt_id,79,'runtime','audit_fixture',now(),0,repeat('f',64),1,
        'stored','trace-'||repeat('f',64),now()+interval '1 day' FROM execution_attempts WHERE tenant_id=$1 AND attempt_id=$2
      RETURNING thread_id`,
    args,
  );
  expect(entry.rowCount).toBe(1);
  const insert = (scope: typeof own, format = 0, length = 29) =>
    withTenantTransaction(database.runtime, scope, (client) =>
      client.query(`INSERT INTO run_trajectory_inline_bodies VALUES ($1,$2,'','',79,$3)`, [
        ...args,
        Buffer.concat([Buffer.from([format]), randomBytes(length)]),
      ]),
    );
  await expect(insert(b.owner.scope)).rejects.toMatchObject({ code: "42501" });
  await expect(insert(own, 0, 30)).rejects.toMatchObject({ code: "42501" });
  await expect(insert(own, 1)).rejects.toMatchObject({ code: "42501" });
  await expect(insert(own, 2)).rejects.toMatchObject({ code: "42501" });
  expect((await insert(own)).rowCount).toBe(1);
  for (const pool of [database.runtime, database.control]) {
    await withTenantTransaction(pool, own, async (client) => {
      for (const sql of [
        "SELECT * FROM run_trajectory_inline_bodies",
        "DELETE FROM run_trajectory_inline_bodies",
        "UPDATE run_trajectory_inline_bodies SET sequence=80",
      ]) {
        await expectMissingPrivilege(client, sql, table);
      }
    });
  }
  for (const [name, id] of [
    ["runs", claimed.runId],
    ["threads", entry.rows[0].thread_id],
    ["tenants", own.tenantId],
  ]) {
    await expect(
      database.admin.query(`DELETE FROM ${name} WHERE id=$1`, [id]),
    ).rejects.toMatchObject({ code: "23503" });
  }
  const bodies = () =>
    database.admin.query(
      "SELECT 1 FROM run_trajectory_inline_bodies WHERE tenant_id=$1 AND attempt_id=$2 AND sequence=79",
      args,
    );
  expect((await bodies()).rowCount).toBe(1);
  await withTenantTransaction(database.runtime, own, (client) =>
    client.query(
      "DELETE FROM run_trajectory_entries WHERE tenant_id=$1 AND attempt_id=$2 AND sequence=79",
      args,
    ),
  );
  expect((await bodies()).rowCount).toBe(0);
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
      "runtime_evaluation_local_grader_runs",
      "runtime_evaluation_tool_evidence_runs",
      "runtime_evaluation_tool_responses",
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

it("逐视图核对数据库角色的读取授权及最小投影", async () => {
  await verifyViewReaders(database);
  for (const [role, view] of [
    ["adminControlRole", "identity_registration_default"],
    ["teamCoordinatorRole", "user_app_personalization_gate"],
    ["evaluationRole", "user_app_skill_center_write_gate"],
  ] as const) {
    const sql = `SELECT * FROM ${view}`;
    const first = await readAuditView(database, role, tenants.a.owner.scope, sql);
    const second = await readAuditView(database, role, tenants.b.owner.scope, sql);
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  }
});

it("团队资料和创建记录只给当前成员和创建者", async () => {
  const { a, b } = tenants;
  await database.admin.query("INSERT INTO team_creator_allowlist(user_id) VALUES($1)", [
    a.owner.user.id,
  ]);
  for (const [side, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const scopes = [side.teamScope, { ...side.teamScope, userId: other.owner.user.id }];
    expect(
      await readAuditView(
        database,
        "teamCoordinatorRole",
        side.teamScope,
        "SELECT allowlisted FROM team_actor_policy",
      ),
    ).toEqual([{ allowlisted: side === a }]);
    const members = "SELECT user_id FROM team_active_member_profiles ORDER BY user_id";
    expect(await readAuditView(database, "teamCoordinatorRole", side.teamScope, members)).toEqual(
      [side.owner.user.id, side.admin.user.id, side.member.user.id]
        .sort()
        .map((user_id) => ({ user_id })),
    );
    expect(
      await readAuditView(
        database,
        "teamCoordinatorRole",
        { ...other.teamScope, userId: side.owner.user.id },
        members,
      ),
    ).toEqual([]);
    expect(
      await readAuditView(
        database,
        "teamCoordinatorRole",
        { ...side.teamScope, userId: side.removed.user.id },
        members,
      ),
    ).toEqual([]);
    for (const [view, ids] of [
      ["team_actor_creations", [side.teamId, other.teamId]],
      ["team_actor_personal_tenant", [side.owner.scope.tenantId, other.owner.scope.tenantId]],
    ] as const) {
      for (const [index, scope] of scopes.entries()) {
        expect(
          await readAuditView(
            database,
            "teamCoordinatorRole",
            scope,
            `SELECT id FROM ${view} ORDER BY id`,
          ),
        ).toEqual([{ id: ids[index] }]);
      }
    }
  }
});

it("Worker 工具快照须绑定当前空间和有效工作租约", async () => {
  const { a, b } = tenants;
  for (const [side, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const scope = side.owner.scope;
    const claimed = claimedRuns.get(scope.tenantId);
    if (!claimed) throw new Error("缺少 Worker 快照租约夹具");
    const {
      rows: [claim],
    } = await database.admin.query<{
      claim_token: string;
      claim_epoch: string;
      workspace_lease_epoch: string;
    }>(
      `UPDATE run_claims SET expires_at=clock_timestamp()+interval '1 minute'
        WHERE tenant_id=$1 AND attempt_id=$2 RETURNING claim_token,claim_epoch,workspace_lease_epoch`,
      [scope.tenantId, claimed.attemptId],
    );
    if (!claim) throw new Error("缺少 Worker 领取租约");
    await database.admin.query(
      `UPDATE workspace_write_leases SET expires_at=clock_timestamp()+interval '1 minute'
        WHERE tenant_id=$1 AND root_run_id=$2`,
      [scope.tenantId, claimed.runId],
    );
    const settings = {
      "app.external_claim_token": claim.claim_token,
      "app.external_claim_epoch": claim.claim_epoch,
      "app.external_lease_epoch": claim.workspace_lease_epoch,
    };
    const select =
      "SELECT tenant_id,run_id,tool_version_id FROM worker_run_external_tool_snapshots";
    expect(await readAuditView(database, "workerCoordinatorRole", scope, select, settings)).toEqual(
      [
        {
          tenant_id: scope.tenantId,
          run_id: claimed.runId,
          tool_version_id: toolVersions.get(scope.tenantId),
        },
      ],
    );
    expect(
      await readAuditView(database, "workerCoordinatorRole", other.owner.scope, select, settings),
    ).toEqual([]);
    expect(await readAuditView(database, "workerCoordinatorRole", scope, select)).toEqual([]);
  }
});

it("后台运行正文视图只读取审计绑定的空间和运行，事件大纲隐藏正文", async () => {
  const { a, b, platformAdmin } = tenants;
  const actor = platformAdmin.user.id;
  const fixtures = await Promise.all(
    [a, b].map(async (side) => {
      const { tenantId } = side.owner.scope;
      const claimed = claimedRuns.get(tenantId);
      if (!claimed) throw new Error("缺少后台正文审计夹具");
      const text = `合成输入 ${tenantId}`;
      const reply = `合成通知 ${tenantId}`;
      await database.admin.query(
        "UPDATE run_execution_inputs SET input_text=$3 WHERE tenant_id=$1 AND run_id=$2",
        [tenantId, claimed.runId, text],
      );
      await database.admin.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
       SELECT $1,$2,COALESCE(max(sequence)+1,0),1,'agent_event',$3
         FROM run_events WHERE tenant_id=$1 AND attempt_id=$2`,
        [tenantId, claimed.attemptId, { type: "runtime.notice", level: "info", message: reply }],
      );
      const comment = `合成反馈 ${tenantId}`;
      await expect(
        new PgRunFeedbackRepository(database.runtime).execute({
          scope: side.owner.scope,
          threadId: side.thread.id,
          runId: side.run.id,
          operation: "put",
          feedback: { rating: "down", comment },
        }),
      ).resolves.toMatchObject({ feedback: { runId: side.run.id } });
      await database.admin.query(
        "UPDATE runs SET status='succeeded' WHERE tenant_id=$1 AND id=$2",
        [tenantId, side.run.id],
      );
      return { ...claimed, tenantId, text, reply, feedbackRun: side.run.id, comment };
    }),
  );
  const operator = a.admin.user.id;
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active')",
    [operator],
  );
  const directory =
    "SELECT tenant_id,user_input FROM admin_run_directory WHERE run_id LIKE 'run_lifecycle_%' ORDER BY tenant_id";
  expect(
    await readAuditView(
      database,
      "adminControlRole",
      { ...a.owner.scope, userId: actor },
      directory,
    ),
  ).toEqual(fixtures.map(({ tenantId, text }) => ({ tenant_id: tenantId, user_input: text })));
  expect(
    await readAuditView(
      database,
      "adminControlRole",
      { ...a.owner.scope, userId: operator },
      directory,
    ),
  ).toEqual(fixtures.map(({ tenantId }) => ({ tenant_id: tenantId, user_input: null })));
  for (const fixture of fixtures) {
    const foreign = fixtures.find(({ tenantId }) => tenantId !== fixture.tenantId);
    if (!foreign) throw new Error("缺少另一空间的后台正文夹具");
    const outline = await readAuditView<{ payload: { message: string } }>(
      database,
      "adminControlRole",
      { tenantId: fixture.tenantId, userId: actor },
      "SELECT payload FROM admin_run_event_outline WHERE payload->>'type'='runtime.notice'",
    );
    expect(outline).toHaveLength(2);
    expect(outline.every(({ payload }) => payload.message === "")).toBe(true);
    const archive = `audit_${randomUUID()}`;
    const scope = { userId: actor, tenantId: fixture.tenantId };
    const settings = {
      "app.run_content_audit_id": archive,
      "app.run_screening_tenant_id": scope.tenantId,
    };
    const importEvent =
      "SELECT tenant_id,payload FROM admin_run_import_event_content WHERE payload->>'type'='runtime.notice'";
    const importInput = "SELECT tenant_id,input_text FROM admin_run_import_input_content";
    const eventContent =
      "SELECT tenant_id,payload FROM admin_run_event_content WHERE payload->>'type'='runtime.notice'";
    const feedback = "SELECT tenant_id,comment FROM admin_run_feedback_content";
    const screeningInput = "SELECT tenant_id,input_text FROM admin_run_screening_inputs";
    const screeningContext =
      "SELECT tenant_id,run_id FROM admin_run_screening_context WHERE source='instructions'";
    const terminalRuns = "SELECT tenant_id,run_id FROM admin_run_screening_terminal_runs";
    const negativeFeedback = "SELECT tenant_id,run_id FROM admin_run_screening_negative_feedback";
    await withViewRole(
      database,
      "adminControlRole",
      scope,
      async (client) => {
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
         VALUES($1,$2,$3,$4,$5,$6)`,
          [
            archive,
            actor,
            scope.tenantId,
            fixture.runId,
            fixture.attemptId,
            {
              reason: "评测导入",
              stage: "preview",
              includeAssistantReply: true,
            },
          ],
        );
        expect((await client.query(importEvent)).rows).toMatchObject([
          { tenant_id: scope.tenantId, payload: { message: fixture.reply } },
        ]);
        expect((await client.query(eventContent)).rows).toMatchObject([
          { tenant_id: scope.tenantId, payload: { message: fixture.reply } },
        ]);
        expect((await client.query(importInput)).rows).toEqual([
          { tenant_id: scope.tenantId, input_text: fixture.text },
        ]);
        expect((await client.query(feedback)).rows).toEqual([]);
        const feedbackAudit = `audit_${randomUUID()}`;
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary)
           VALUES($1,$2,$3,$4,'{}')`,
          [feedbackAudit, actor, scope.tenantId, fixture.feedbackRun],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
          feedbackAudit,
        ]);
        expect((await client.query(feedback)).rows).toEqual([
          { tenant_id: scope.tenantId, comment: fixture.comment },
        ]);
        expect((await client.query(screeningInput)).rows).toEqual([]);
        const screening = `audit_${randomUUID()}`;
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
         VALUES($1,$2,$3,$4,$5,$6)`,
          [
            screening,
            actor,
            scope.tenantId,
            fixture.runId,
            fixture.attemptId,
            { reason: "run_screening", mode: "full" },
          ],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [screening]);
        expect((await client.query(screeningInput)).rows).toEqual([
          { tenant_id: scope.tenantId, input_text: fixture.text },
        ]);
        expect((await client.query(screeningContext)).rows).toEqual([
          { tenant_id: scope.tenantId, run_id: fixture.runId },
        ]);
        for (const view of [terminalRuns, negativeFeedback]) {
          expect((await client.query(view)).rows).toEqual([
            { tenant_id: scope.tenantId, run_id: fixture.feedbackRun },
          ]);
        }
        await client.query("SELECT set_config('app.run_screening_tenant_id',$1,true)", [
          foreign.tenantId,
        ]);
        expect((await client.query(screeningInput)).rows).toEqual([]);
        expect((await client.query(screeningContext)).rows).toEqual([]);
        for (const view of [terminalRuns, negativeFeedback]) {
          expect((await client.query(view)).rows).toEqual([
            { tenant_id: foreign.tenantId, run_id: foreign.feedbackRun },
          ]);
        }
      },
      settings,
    );
    for (const view of [importEvent, importInput, eventContent, feedback]) {
      expect(await readAuditView(database, "adminControlRole", scope, view, settings)).toEqual([]);
    }
    for (const view of [terminalRuns, negativeFeedback]) {
      expect(
        await readAuditView(
          database,
          "adminControlRole",
          { ...scope, userId: operator },
          view,
          settings,
        ),
      ).toEqual([]);
    }
  }
});

it("评测执行人与团队接入视图绑定当前操作者和目标空间", async () => {
  const { a, b } = tenants;
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active'),($2,'admin','active')",
    [a.owner.user.id, b.owner.user.id],
  );
  for (const [side, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const scope = side.owner.scope;
    const outside = { userId: scope.userId, tenantId: other.owner.scope.tenantId };
    const execution = "SELECT user_id,tenant_id FROM admin_evaluation_executor_scope";
    const review = "SELECT user_id,tenant_id FROM admin_evaluation_review_executor";
    const own = [{ user_id: scope.userId, tenant_id: scope.tenantId }];
    expect(await readAuditView(database, "adminControlRole", scope, execution)).toEqual(own);
    expect(await readAuditView(database, "adminControlRole", outside, execution)).toEqual(own);
    expect(await readAuditView(database, "adminControlRole", scope, review)).toEqual(own);
    expect(await readAuditView(database, "adminControlRole", outside, review)).toEqual([]);
    const admission = "SELECT 1 AS allowed FROM admin_integration_team_admission";
    const settings = { "app.integration_admin_user_id": scope.userId };
    expect(
      await readAuditView(database, "adminControlRole", side.teamScope, admission, settings),
    ).toEqual([{ allowed: 1 }]);
    expect(
      await readAuditView(database, "adminControlRole", other.teamScope, admission, settings),
    ).toEqual([]);
  }
});

it("团队邀请证明和成员人数只投影当前邀请空间", async () => {
  const { a, b } = tenants;
  const invites = await Promise.all(
    [a, b].map(async (side) => {
      const created = await tenants.invitations.createLink({
        scope: side.teamScope,
        role: "member",
        commandId: randomUUID(),
      });
      if (created.outcome !== "succeeded" || !created.value.token)
        throw new Error("缺少邀请证明夹具");
      const digest = createHash("sha256")
        .update(Buffer.from(created.value.token, "base64url"))
        .digest("hex");
      return { side, digest, invitationId: created.value.invitation.id };
    }),
  );
  for (const { side, digest, invitationId } of invites) {
    const other = side === a ? b : a;
    const settings = {
      "app.team_link_mode": "accept",
      "app.team_link_validated_at": currentTime(),
      "app.team_link_digest": digest,
    };
    const opts = { tenantId: side.teamId, userId: other.owner.user.id };
    const proof = "SELECT tenant_id,role FROM team_link_invitation_join_proof";
    expect(await readAuditView(database, "teamCoordinatorRole", opts, proof, settings)).toEqual([
      { tenant_id: side.teamId, role: "member" },
    ]);
    expect(await readAuditView(database, "teamCoordinatorRole", opts, proof)).toEqual([]);
    expect(
      await readAuditView(database, "teamCoordinatorRole", other.teamScope, proof, settings),
    ).toEqual([]);
    const visible = "SELECT DISTINCT tenant_id FROM team_link_scope_proof";
    expect(await readAuditView(database, "teamCoordinatorRole", opts, visible, settings)).toEqual([
      { tenant_id: side.teamId },
    ]);
    const totals = "SELECT DISTINCT tenant_id,member_count::int FROM team_link_member_totals";
    expect(await readAuditView(database, "teamCoordinatorRole", opts, totals, settings)).toEqual([
      { tenant_id: side.teamId, member_count: 3 },
    ]);
    const inviter = "SELECT id,inviter_eligible FROM team_link_inviter_display";
    expect(await readAuditView(database, "teamCoordinatorRole", opts, inviter, settings)).toEqual([
      { id: invitationId, inviter_eligible: true },
    ]);
    expect(
      await readAuditView(database, "teamCoordinatorRole", other.teamScope, inviter, settings),
    ).toEqual([]);
  }
});

it("邀请邮箱按操作者投影，投递扫描只给索引，详情须持有当前团队租约", async () => {
  await verifyInvitationMailViews(database, tenants);
});

it("评测命令与批准附件绑定执行身份、空间和租约", async () => {
  await verifyEvaluationCommandViews(database, tenants);
});

it("轨迹清理、调度保留和暂停订阅目录只跨空间返回租户标识", async () => {
  await verifyTenantDirectoryViews(database, tenants, claimedRuns);
});

describe("剩余租户表的 Runtime 行隔离", () => {
  beforeAll(setupRemainingTenantRows);

  it.each(remainingTenantTables)("运行角色在错误租户上下文中不能读写 %s", async (name) => {
    const table = tenantTables.get(name);
    if (!table) throw new Error(`缺少目标表 ${name}`);
    await verifyTenantRow({
      admin: database.admin,
      runtime: database.runtime,
      table,
      own: { tenantId: tenants.a.owner.scope.tenantId },
      other: { tenantId: tenants.b.owner.scope.tenantId },
      row: await remainingSeed(name),
    });
  });
});
