import { createHash, randomBytes, randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  apiKeyScope,
  artifactId,
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  digestCanonical,
  isoTimestamp,
  type Membership,
  membershipId,
  normalizeExternalToolSchema,
  rehydrateMembership,
  rehydrateTenant,
  rehydrateThread,
  resourceId,
  resourceVersionId,
  runId,
  sha256Digest,
  type Tenant,
  tenantId,
  threadId,
  transitionRun,
  userId,
  workspaceId,
  workspaceRevisionId,
} from "@hoox/domain";
import { HistoryFileLibraryService } from "@hoox/resource";
import type {
  ControlledRolloutProjection,
  ExecutionFence,
  ExecutionScope,
  RuntimeMutation,
  RuntimeOutboxV1,
  SandboxSessionRegistryPort,
  ThreadSandboxProviderPort,
} from "@hoox/run-contracts";
import { assertProtocolSize, threadActiveHistoryDigest } from "@hoox/run-contracts";
import {
  outboxPayloadDigest,
  rolloutProjectionDigest,
  runtimeMutationDigest,
} from "@hoox/run-contracts/mutation-protocol";
import { E2BSandboxGateway } from "@hoox/sandbox";
import { FakeSandboxGateway } from "@hoox/sandbox/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPgDurableObservationSession } from "../../runtime-ts/apps/agent-worker/src/pg-observation-assembly.js";
import { PiWorkerSessionFactory } from "../../runtime-ts/apps/agent-worker/src/pi-session-factory.js";
import { RunWorker } from "../../runtime-ts/apps/agent-worker/src/run-worker.js";
import { fakeAgentSnapshot } from "../../runtime-ts/apps/agent-worker/src/testing/agent-snapshot.js";
import {
  FakeCancellationPort,
  FakeClock,
  FakeRecoveryMetrics,
  FakeRevisionVerifier,
  FakeSandboxRegistry,
  FakeSessionFactory,
  FakeThreadContextBodies,
  ScriptedAgentSession,
} from "../../runtime-ts/apps/agent-worker/src/testing/fakes.js";
import { createThreadHistoryReader } from "../../runtime-ts/apps/agent-worker/src/thread-history-reader.js";
import { performWorkerMaintenance } from "../../runtime-ts/apps/agent-worker/src/worker-maintenance.js";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../../runtime-ts/apps/api/src/capabilities.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import { createDevelopmentAuthResolver } from "../../runtime-ts/apps/api/src/development-auth.js";
import {
  SandboxCleanupConsumer,
  SandboxCleanupRouterResolver,
} from "../../runtime-ts/apps/scheduler/src/sandbox-cleanup-consumer.js";
import {
  AdminControlService,
  RunExplorerService,
} from "../../runtime-ts/packages/admin-control/src/index.js";
import {
  createArtifactExecutionAuthorizationAuthority,
  PgSimpleDeliveredFileRepository,
} from "../../runtime-ts/packages/artifact/src/index.js";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import { MemoryIngestionConsumer } from "../../runtime-ts/packages/memory/src/index.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
import { cancelScopedRun } from "../../runtime-ts/packages/persistence/src/cancel-run.js";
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
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import { PgBlobLifecycleRepository } from "../../runtime-ts/packages/persistence/src/pg-blob-lifecycle.js";
import {
  PgClientToolCallHistoryReader,
  PgClientToolResults,
} from "../../runtime-ts/packages/persistence/src/pg-client-tool-calls.js";
import {
  PgArchiveThreadCommand,
  PgCoreRepositories,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgMemoryIngestionStore } from "../../runtime-ts/packages/persistence/src/pg-memory-ingestion.js";
import { PgExternalToolSnapshotReader } from "../../runtime-ts/packages/persistence/src/pg-external-tool-snapshot-reader.js";
import { PgPlaygroundRepository } from "../../runtime-ts/packages/persistence/src/pg-playground.js";
import { PgResourceFilesystemCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-filesystem.js";
import { PgResourceUploadRepository } from "../../runtime-ts/packages/persistence/src/pg-resource-upload.js";
import {
  PgRunDispatchCreation,
  PgRunDispatchOutbox,
} from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import {
  PgRunEventWakeListener,
  RUN_EVENT_WAKE_CHANNEL,
  runEventWakeKey,
} from "../../runtime-ts/packages/persistence/src/pg-run-event-wake.js";
import {
  PgBackedSandboxSessionRegistry,
  PgExecutionPersistence,
  PgRunExecutionSetup,
} from "../../runtime-ts/packages/persistence/src/pg-run-worker-state.js";
import { PgRuntimeRolloutRepository } from "../../runtime-ts/packages/persistence/src/pg-runtime-rollout.js";
import { PgSandboxCleanupConsumerStore } from "../../runtime-ts/packages/persistence/src/pg-sandbox-cleanup-consumer.js";
import { PgSandboxResourceVolumes } from "../../runtime-ts/packages/persistence/src/pg-sandbox-resource-volumes.js";
import {
  PgScheduledTaskDueConsumer,
  PgScheduledTaskRepository,
} from "../../runtime-ts/packages/persistence/src/pg-scheduled-tasks.js";
import { PgSkillRuntimeRepository } from "../../runtime-ts/packages/persistence/src/pg-skill-runtime.js";
import { PgThreadForkRepository } from "../../runtime-ts/packages/persistence/src/pg-team-collaboration.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgThreadInputRouting } from "../../runtime-ts/packages/persistence/src/pg-thread-input.js";
import { enqueueThreadFollowUp } from "../../runtime-ts/packages/persistence/src/pg-thread-run-queue.js";
import { PgThreadSandboxLifecycleConsumerStore } from "../../runtime-ts/packages/persistence/src/pg-thread-sandbox-lifecycle-consumer.js";
import { PgThreadTitleGenerationStore } from "../../runtime-ts/packages/persistence/src/pg-thread-title-generation.js";
import {
  PgWebhookOutboxStore,
  PgWebhookRepository,
  type WebhookEventType,
} from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import { PgWorkerTenantAssignments } from "../../runtime-ts/packages/persistence/src/pg-worker-tenant-assignment.js";
import {
  PgWorkspaceCandidateHandoff,
  workspaceCandidateOperationDigest,
} from "../../runtime-ts/packages/persistence/src/pg-workspace-candidate.js";
import {
  PgWorkspaceManifestRepository,
  PgWorkspaceStableBlobAccess,
} from "../../runtime-ts/packages/persistence/src/pg-workspace-manifest.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { verifyRuntimeAccessOnClient } from "../../runtime-ts/packages/persistence/src/role-bootstrap.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import {
  PgThreadContextCompactionRepository,
  PgThreadContextHistoryRepository,
  PgThreadContextReadRepository,
} from "../../runtime-ts/packages/persistence/src/thread-context.js";
import { PgThreadContinuityReadRepository } from "../../runtime-ts/packages/persistence/src/thread-continuity.js";
import { PgThreadSandboxSessionLifecycle } from "../../runtime-ts/packages/persistence/src/thread-sandbox-session.js";
import { createWorkspaceManifest } from "../../runtime-ts/packages/workspace/src/manifest.js";
import {
  loadPostgreSqlMigrationContract,
  type PostgreSqlMigrationContract,
} from "./postgres-migration-contract.js";

const enabled = process.env.RUN_PG_RUN_WORKER_INTEGRATION === "true";
const bootstrapUrl = process.env.DATABASE_BOOTSTRAP_URL ?? "";
const preprovisionedDatabase = process.env.M4_PREPROVISIONED_DATABASE === "true";
const adminUrl = preprovisionedDatabase ? (process.env.M4_DATABASE_ADMIN_URL ?? "") : bootstrapUrl;
const configuredRuntimeUrl = process.env.DATABASE_URL ?? "";
const configuredWorkerCoordinatorUrl = process.env.DATABASE_WORKER_COORDINATOR_URL ?? "";
const suffix = `${process.pid}_${Date.now().toString(36)}`;
const schema = preprovisionedDatabase ? (process.env.DATABASE_SCHEMA ?? "") : `it_rw_${suffix}`;
const runtimeRole = preprovisionedDatabase
  ? (process.env.DATABASE_RUNTIME_ROLE ?? "")
  : `it_rw_rt_${suffix}`;
const migratorRole = preprovisionedDatabase
  ? (process.env.DATABASE_MIGRATOR_ROLE ?? "")
  : `it_rw_mg_${suffix}`;
const skillPublisherRole = preprovisionedDatabase
  ? (process.env.DATABASE_SKILL_PUBLISHER_ROLE ?? "")
  : `it_rw_pub_${suffix}`;
const workerCoordinatorRole = preprovisionedDatabase
  ? (process.env.DATABASE_WORKER_COORDINATOR_ROLE ?? "")
  : `it_rw_coord_${suffix}`;
const teamCoordinatorRole = preprovisionedDatabase
  ? (process.env.DATABASE_TEAM_COORDINATOR_ROLE ?? "")
  : `it_rw_team_${suffix}`;
const adminControlRole = preprovisionedDatabase
  ? (process.env.DATABASE_ADMIN_CONTROL_ROLE ?? "")
  : `it_rw_control_${suffix}`;
const trajectoryDirectoryRole = preprovisionedDatabase
  ? (process.env.DATABASE_TRAJECTORY_DIRECTORY_ROLE ?? "")
  : `it_rw_directory_${suffix}`;
const webhookDispatcherRole = preprovisionedDatabase
  ? (process.env.DATABASE_WEBHOOK_DISPATCHER_ROLE ?? "")
  : `it_rw_webhook_${suffix}`;
const runtimePassword = randomBytes(24).toString("hex");
const migratorPassword = randomBytes(24).toString("hex");
const skillPublisherPassword = randomBytes(24).toString("hex");
const workerCoordinatorPassword = randomBytes(24).toString("hex");
const teamCoordinatorPassword = randomBytes(24).toString("hex");
const adminControlPassword = randomBytes(24).toString("hex");
const safePgIdentifier = /^[a-z][a-z0-9_]{0,62}$/u;
let admin!: Pool;
let migrator!: Pool;
let runtime!: Pool;
let workerCoordinator!: Pool;
let runtimeConnectionString = "";
let repositories!: PgCoreRepositories;
let setup!: PgRunExecutionSetup;
let persistence!: PgExecutionPersistence;
let runDispatchCreation!: PgRunDispatchCreation;
let runDispatchOutbox!: PgRunDispatchOutbox;
let workerTenantAssignments!: PgWorkerTenantAssignments;
let migrationContract!: PostgreSqlMigrationContract;
let databaseName = "";

interface Fixture {
  readonly scope: ExecutionScope;
  readonly user: ReturnType<typeof createUser>;
  readonly thread: ReturnType<typeof createThread>;
  readonly workspace: ReturnType<typeof createWorkspace>;
}

interface SerialQueueFixture {
  readonly tenantScope: {
    readonly tenantId: ReturnType<typeof tenantId>;
    readonly userId: ReturnType<typeof userId>;
  };
  readonly user: ReturnType<typeof createUser>;
  readonly tenant: Tenant;
  readonly membership: Membership;
  readonly thread: ReturnType<typeof createThread>;
  readonly workspace: ReturnType<typeof createWorkspace>;
}

async function serialQueueFixture(
  label: string,
  clientTimeoutMs?: number,
  kind: "personal" | "team" = "personal",
): Promise<SerialQueueFixture> {
  const now = isoTimestamp("2099-07-26T00:00:00.000Z");
  const user = createUser(userId(`serial-user-${label}`), now);
  const personal = createPersonalTenant({
    id: tenantId(`serial-tenant-${label}`),
    ownerMembershipId: membershipId(`serial-member-${label}`),
    owner: user,
    createdAt: now,
  });
  expect(
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    }),
  ).toEqual({ outcome: "created" });
  const target = await executionTenant(kind, label, user, now, personal);
  const tenantScope = { tenantId: target.tenant.id, userId: user.id } as const;
  let thread = createThread({
    id: threadId(`serial-thread-${label}`),
    tenant: target.tenant,
    user,
    membership: target.ownerMembership,
    title: "Thread 串行队列集成测试",
    now,
  });
  if (clientTimeoutMs !== undefined) {
    const id = `agent-${label}`;
    const snapshot = fakeAgentSnapshot({
      tools: {
        mode: "configured",
        toolCallingMode: "native",
        builtinTools: [],
        externalTools: [],
        clientTools: [
          {
            name: "client_lookup",
            description: "客户端查询",
            inputSchema: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
              additionalProperties: false,
            },
            waitTimeoutMs: clientTimeoutMs,
          },
        ],
      },
    });
    await withTransaction(admin, async (client) => {
      await client.query(
        `INSERT INTO "${schema}".agent_definitions(id,status,current_revision_id) VALUES($1,'published',$2)`,
        [id, `${id}-rev`],
      );
      await client.query(
        `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by) VALUES($1,$2,1,'published',$3,$4,$5)`,
        [`${id}-rev`, id, snapshot.content, snapshot.revisionDigest, user.id],
      );
    });
    thread = rehydrateThread(
      { ...thread, agentDefinitionId: id },
      target.tenant,
      user,
      target.ownerMembership,
    );
  }
  expect(await repositories.threads.create(tenantScope, thread)).toMatchObject({
    outcome: "created",
  });
  const workspace = createWorkspace({
    id: workspaceId(`serial-workspace-${label}`),
    thread,
    now,
  });
  expect(await repositories.workspaces.create(tenantScope, workspace)).toEqual({
    outcome: "created",
  });
  return {
    tenantScope,
    user,
    tenant: target.tenant,
    membership: target.ownerMembership,
    thread,
    workspace,
  };
}

function requestDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function seedStableResourceBlob(tenant: ExecutionScope["tenantId"], label: string) {
  const lifecycleId = randomUUID();
  const incarnationId = randomUUID();
  const physicalObjectKey = `integration/${label}`;
  const referenceId = `${label}-ref`;
  const blob = {
    kind: "stable",
    tenantId: tenant,
    purpose: "resource",
    sha256: requestDigest(label),
    size: 1,
    mediaType: "text/plain",
    incarnationId,
    physicalObjectKey,
  } as const;
  await withTenantTransaction(runtime, { tenantId: tenant }, async (client) => {
    await client.query(
      `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id)
     VALUES($1,$2,'resource',$3,1,'active',$4)`,
      [tenant, lifecycleId, blob.sha256, incarnationId],
    );
    await client.query(
      `INSERT INTO blob_incarnations(tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state)
     VALUES($1,$2,'resource',$3,1,$4,$5,'active')`,
      [tenant, lifecycleId, blob.sha256, incarnationId, physicalObjectKey],
    );
    await client.query(
      `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
     VALUES($1,$2,'completed',1,'{}'::jsonb)`,
      [tenant, label],
    );
    await client.query(
      `INSERT INTO blob_references(
       tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
       staging_upload_id,lifecycle_id,incarnation_id,physical_object_key
     ) VALUES($1,$2,$3,'stable','resource',$4,1,$5,$3,$6,$7,$8)`,
      [
        tenant,
        referenceId,
        label,
        blob.sha256,
        blob.mediaType,
        lifecycleId,
        incarnationId,
        physicalObjectKey,
      ],
    );
  });
  return { referenceId, blob };
}

let fakeThreadSandboxProviderSequence = 0;

function fakeThreadSandboxProvider(
  gateway: FakeSandboxGateway,
  resourceFilesystemRequirements?: boolean[],
): ThreadSandboxProviderPort {
  const providerPrefix = `thread-provider-${process.pid}-${++fakeThreadSandboxProviderSequence}`;
  return {
    defaultProviderKey: "cube",
    create: async (input) => {
      resourceFilesystemRequirements?.push(input.requiresResourceFilesystem);
      const sandbox = await gateway.create(
        {
          templateId: "thread-session-integration",
          ttlSeconds: 120,
          lifecycle: { onTimeout: "pause", autoResume: true },
        },
        { signal: input.signal },
      );
      const providerSandboxId = `${providerPrefix}-${sandbox.id}`;
      // Fake gateway 每个实例都会从 fake-1 起号，而 Provider capability 在数据库中全局唯一。
      // 以进程内 provider 身份加前缀，避免不同测试 gateway 伪造同一个远端 Sandbox。
      gateway.sandboxes.set(providerSandboxId, sandbox);
      gateway.sandboxes.delete(sandbox.id);
      return {
        outcome: "ready",
        session: {
          registryId: input.registryId,
          providerKey: "cube",
          providerSandboxId,
          mode: "created",
          sandbox,
        },
      };
    },
    connect: async (input) => {
      try {
        const sandbox = await gateway.connect(input.providerSandboxId, {
          signal: input.signal,
        });
        return {
          outcome: "ready",
          session: {
            registryId: input.registryId,
            providerKey: "cube",
            providerSandboxId: input.providerSandboxId,
            mode: "connected",
            sandbox,
          },
        };
      } catch {
        return { outcome: "not_found" };
      }
    },
    settle: async (input) => {
      if (input.disposition === "pause") await input.session.sandbox.pause();
      else await input.session.sandbox.kill({ ignoreNotFound: true });
      return { outcome: "settled" };
    },
  };
}

async function executionTenant(
  kind: "personal" | "team",
  label: string,
  user: ReturnType<typeof createUser>,
  now: ReturnType<typeof isoTimestamp>,
  personal: ReturnType<typeof createPersonalTenant>,
) {
  // 团队租户经持久层快照装配，与生产的行映射路径一致；个人租户保持原工厂。
  const teamTenant = rehydrateTenant(
    {
      id: tenantId(`rw-team-${label}`),
      kind: "team",
      displayName: "运行功能开关测试团队",
      createdByUserId: user.id,
      createdAt: now,
    },
    user,
  );
  const target =
    kind === "personal"
      ? personal
      : {
          tenant: teamTenant,
          ownerMembership: rehydrateMembership(
            {
              id: membershipId(`rw-team-member-${label}`),
              tenantId: teamTenant.id,
              userId: user.id,
              role: "owner",
              status: "active",
              createdAt: now,
            },
            teamTenant,
            user,
          ),
        };
  if (target.tenant.kind === "team") {
    await admin.query(
      `INSERT INTO "${schema}".tenants
      (id,kind,display_name,created_by_user_id,created_at,team_creation_name)
      VALUES ($1,'team',$2,$3,$4,$2)`,
      [target.tenant.id, target.tenant.displayName, user.id, now],
    );
    await admin.query(
      `INSERT INTO "${schema}".memberships
      (tenant_id,id,user_id,role,status,created_at) VALUES ($1,$2,$3,'owner','active',$4)`,
      [target.tenant.id, target.ownerMembership.id, user.id, now],
    );
  }
  return target;
}

async function fixture(
  label: string,
  rolloutProjection: ControlledRolloutProjection = {
    schemaVersion: 2,
    checkpointId: `cp-${label}`,
    items: [],
  },
  kind: "personal" | "team" = "personal",
  historicalStatus?: "queued" | "running" | "waiting" | "succeeded",
): Promise<Fixture> {
  const now = isoTimestamp("2099-07-26T00:00:00.000Z");
  const user = createUser(userId(`rw-user-${label}`), now);
  const personal = createPersonalTenant({
    id: tenantId(`rw-tenant-${label}`),
    ownerMembershipId: membershipId(`rw-member-${label}`),
    owner: user,
    createdAt: now,
  });
  expect(
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    }),
  ).toEqual({ outcome: "created" });
  const target = await executionTenant(kind, label, user, now, personal);
  const tenantScope = { tenantId: target.tenant.id, userId: user.id };
  const thread = createThread({
    id: threadId(`rw-thread-${label}`),
    tenant: target.tenant,
    user,
    membership: target.ownerMembership,
    title: "PG Run Worker 集成测试",
    now,
  });
  await repositories.threads.create(tenantScope, thread);
  const run = createRun({ id: runId(`rw-run-${label}`), thread, now });
  await repositories.runs.create(tenantScope, run);
  const workspace = createWorkspace({ id: workspaceId(`rw-workspace-${label}`), thread, now });
  await repositories.workspaces.create(tenantScope, workspace);
  const scope: ExecutionScope = {
    tenantId: target.tenant.id,
    threadId: thread.id,
    runId: run.id,
    rootRunId: run.id,
    workspaceId: workspace.id,
  };
  const input = "执行 PostgreSQL Run Worker 集成任务";
  if (historicalStatus === undefined) {
    await withTenantTransaction(runtime, tenantScope, (client) =>
      enqueueThreadFollowUp(client, {
        tenantId: scope.tenantId,
        threadId: scope.threadId,
        runId: scope.runId,
        clientRequestId: `fixture-${run.id}`,
        requestDigest: requestDigest(input),
        inputText: input,
        inputDigest: requestDigest(input),
      }),
    );
    await admin.query(
      `UPDATE "${schema}".run_execution_inputs
          SET initial_projection=$3::jsonb,initial_projection_digest=$4
        WHERE tenant_id=$1 AND run_id=$2`,
      [
        scope.tenantId,
        scope.runId,
        JSON.stringify(rolloutProjection),
        rolloutProjectionDigest(rolloutProjection),
      ],
    );
  } else {
    expect(await setup.initialize({ scope, input, rolloutProjection })).toBe("created");
    await admin.query(`UPDATE "${schema}".runs SET status=$3 WHERE tenant_id=$1 AND id=$2`, [
      scope.tenantId,
      scope.runId,
      historicalStatus,
    ]);
  }
  return { scope, user, thread, workspace };
}

/** 为夹具 Tenant 注册订阅；密文为占位值，本套件只验证入队事实，不实际投递。 */
async function subscribeWebhook(f: Fixture, eventTypes: readonly WebhookEventType[]) {
  await new PgWebhookRepository(runtime).create({
    scope: { tenantId: f.scope.tenantId, userId: f.user.id },
    name: "integration",
    endpointUrl: "https://hooks.example.invalid/run-worker",
    eventTypes,
    secret: { version: 1, nonce: "n", ciphertext: "c", authTag: "t" },
  });
}

async function webhookOutbox(f: Fixture) {
  const result = await admin.query<{
    readonly event_type: string;
    readonly payload: { readonly data: Record<string, unknown> };
  }>(
    `SELECT event_type,payload FROM "${schema}".webhook_outbox WHERE tenant_id=$1 ORDER BY event_type`,
    [f.scope.tenantId],
  );
  return result.rows;
}

/** 用真实 PostgreSQL 的 jsonb::text 计算边界，避免测试复制一套不等价序列化规则。 */
async function projectionAtStoredBytes(targetBytes: number) {
  // 用多个合法 turn 填充字节：checkpoint 受 200 字节限制，单个 turn 受 16KiB 限制。
  const empty = {
    schemaVersion: 2 as const,
    checkpointId: "projection-boundary",
    items: Array.from({ length: 5 }, () => ({
      kind: "turn" as const,
      role: "user" as const,
      text: "",
    })),
  };
  const measured = await migrator.query<{ bytes: number }>(
    "SELECT octet_length($1::jsonb::text) AS bytes",
    [JSON.stringify(empty)],
  );
  const baseBytes = Number(measured.rows[0]?.bytes);
  let remaining = targetBytes - baseBytes;
  const items = empty.items.map((turn, index) => {
    const slots = empty.items.length - index;
    const bytes = Math.min(16 * 1024, Math.floor(remaining / slots));
    remaining -= bytes;
    return { ...turn, text: "x".repeat(bytes) };
  });
  if (remaining !== 0) throw new Error("无法构造受控 Projection 边界");
  const projection = { ...empty, items };
  const verified = await migrator.query<{ bytes: number }>(
    "SELECT octet_length($1::jsonb::text) AS bytes",
    [JSON.stringify(projection)],
  );
  expect(Number(verified.rows[0]?.bytes)).toBe(targetBytes);
  return projection;
}

function signed(input: Omit<RuntimeMutation, "schemaVersion" | "commandDigest">): RuntimeMutation {
  const unsigned = { ...input, schemaVersion: 1 as const };
  return { ...unsigned, commandDigest: runtimeMutationDigest(unsigned) };
}

/** 在真实 COMMIT 已成功后丢弃客户端响应，覆盖事务框架而非业务 afterCommit hook。 */
function withLostCommitResponse(
  upstream: Pool,
  options: { readonly failReadback?: boolean } = {},
): Pool {
  let responseDiscarded = false;
  let readbackFailed = false;
  return {
    connect: async () => {
      const client = await upstream.connect();
      const originalQuery = client.query.bind(client) as (
        ...args: readonly unknown[]
      ) => Promise<unknown>;
      client.query = (async (...args: readonly unknown[]) => {
        const result = await originalQuery(...args);
        const first = args[0];
        const sql =
          typeof first === "string"
            ? first
            : typeof first === "object" && first !== null && "text" in first
              ? String(first.text)
              : "";
        if (
          responseDiscarded &&
          options.failReadback === true &&
          !readbackFailed &&
          sql.includes("FROM api_thread_idempotency_records")
        ) {
          readbackFailed = true;
          throw Object.assign(new Error("不得泄漏的恢复查询连接错误"), { code: "ECONNRESET" });
        }
        if (!responseDiscarded && sql.trim().toUpperCase() === "COMMIT") {
          responseDiscarded = true;
          throw Object.assign(new Error("模拟 COMMIT 响应丢失"), { code: "ECONNRESET" });
        }
        return result;
      }) as typeof client.query;
      return client;
    },
  } as unknown as Pool;
}

/** 在首条匹配语句发出前插入一段并发操作，用真实数据库固定事务交错。 */
function beforeFirstStatement(
  upstream: Pool,
  statementFragment: string | RegExp,
  interleave: () => Promise<void>,
): Pool {
  let interleaved = false;
  return {
    connect: async () => {
      const client = await upstream.connect();
      const originalQuery = client.query.bind(client) as (
        ...args: readonly unknown[]
      ) => Promise<unknown>;
      client.query = (async (...args: readonly unknown[]) => {
        const sql = String(args[0]);
        if (
          !interleaved &&
          (typeof statementFragment === "string"
            ? sql.includes(statementFragment)
            : statementFragment.test(sql))
        ) {
          interleaved = true;
          await interleave();
        }
        return await originalQuery(...args);
      }) as typeof client.query;
      return client;
    },
  } as unknown as Pool;
}

function withOneSerializationFailure(
  upstream: Pool,
  statementFragment: string,
): { readonly pool: Pool; readonly rejectionCount: () => number } {
  let rejected = false;
  let rejectionCount = 0;
  const pool = {
    connect: async () => {
      const client = await upstream.connect();
      const originalQuery = client.query.bind(client) as (
        ...args: readonly unknown[]
      ) => Promise<unknown>;
      client.query = (async (...args: readonly unknown[]) => {
        const first = args[0];
        const sql =
          typeof first === "string"
            ? first
            : typeof first === "object" && first !== null && "text" in first
              ? String(first.text)
              : "";
        if (!rejected && sql.includes(statementFragment)) {
          rejected = true;
          rejectionCount += 1;
          throw Object.assign(new Error("模拟 SERIALIZABLE 事务被数据库明确回滚"), {
            code: "40001",
          });
        }
        return await originalQuery(...args);
      }) as typeof client.query;
      return client;
    },
  } as unknown as Pool;
  return { pool, rejectionCount: () => rejectionCount };
}

function withOneTransientStatementFailure(
  upstream: Pool,
  statementFragment: string,
): { readonly pool: Pool; readonly rejectionCount: () => number } {
  let rejected = false;
  let rejectionCount = 0;
  const pool = {
    connect: async () => {
      const client = await upstream.connect();
      const originalQuery = client.query.bind(client) as (
        ...args: readonly unknown[]
      ) => Promise<unknown>;
      client.query = (async (...args: readonly unknown[]) => {
        const first = args[0];
        const sql =
          typeof first === "string"
            ? first
            : typeof first === "object" && first !== null && "text" in first
              ? String(first.text)
              : "";
        if (!rejected && sql.includes(statementFragment)) {
          rejected = true;
          rejectionCount += 1;
          throw Object.assign(new Error("模拟许可消费连接被重置"), { code: "ECONNRESET" });
        }
        return await originalQuery(...args);
      }) as typeof client.query;
      return client;
    },
  } as unknown as Pool;
  return { pool, rejectionCount: () => rejectionCount };
}

describe.runIf(enabled)("PostgreSQL Run Worker 状态与并发契约", () => {
  beforeAll(async () => {
    migrationContract = await loadPostgreSqlMigrationContract();
    if (!bootstrapUrl) throw new Error("缺少 DATABASE_BOOTSTRAP_URL");
    if (!adminUrl) throw new Error("缺少 M4 数据库管理连接");
    admin = createPostgresPool({ connectionString: adminUrl, maxConnections: 2 });
    databaseName = new URL(adminUrl).pathname.slice(1);
    if (!preprovisionedDatabase) {
      await admin.query(
        `CREATE ROLE "${runtimeRole}" LOGIN PASSWORD '${runtimePassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${migratorRole}" LOGIN PASSWORD '${migratorPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${skillPublisherRole}" LOGIN PASSWORD '${skillPublisherPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${workerCoordinatorRole}" LOGIN PASSWORD '${workerCoordinatorPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${teamCoordinatorRole}" LOGIN PASSWORD '${teamCoordinatorPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${adminControlRole}" LOGIN PASSWORD '${adminControlPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${trajectoryDirectoryRole}" LOGIN PASSWORD '${adminControlPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       CREATE ROLE "${webhookDispatcherRole}" LOGIN PASSWORD '${adminControlPassword}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       GRANT CONNECT ON DATABASE "${databaseName}"
         TO "${trajectoryDirectoryRole}", "${runtimeRole}", "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}", "${webhookDispatcherRole}";
       CREATE SCHEMA "${schema}" AUTHORIZATION "${migratorRole}"`,
      );
    }
    if (!preprovisionedDatabase) {
      await withTransaction(admin, (client) => bootstrapEvaluationRole(client, runtimeRole));
    }
    const migratorUrl = new URL(bootstrapUrl);
    const runtimeUrl = new URL(preprovisionedDatabase ? configuredRuntimeUrl : bootstrapUrl);
    const workerCoordinatorUrl = new URL(
      preprovisionedDatabase ? configuredWorkerCoordinatorUrl : bootstrapUrl,
    );
    if (preprovisionedDatabase) {
      if (
        !schema.startsWith("m4_ci_") ||
        !runtimeRole.startsWith("m4_ci_") ||
        !migratorRole.startsWith("m4_ci_") ||
        !skillPublisherRole.startsWith("m4_ci_") ||
        !workerCoordinatorRole.startsWith("m4_ci_") ||
        !teamCoordinatorRole.startsWith("m4_ci_") ||
        !adminControlRole.startsWith("m4_ci_") ||
        !webhookDispatcherRole.startsWith("m4_ci_") ||
        !trajectoryDirectoryRole.startsWith("m4_ci_") ||
        !safePgIdentifier.test(schema) ||
        !safePgIdentifier.test(runtimeRole) ||
        !safePgIdentifier.test(migratorRole) ||
        !safePgIdentifier.test(skillPublisherRole) ||
        !safePgIdentifier.test(workerCoordinatorRole) ||
        !safePgIdentifier.test(teamCoordinatorRole) ||
        !safePgIdentifier.test(adminControlRole) ||
        !safePgIdentifier.test(webhookDispatcherRole) ||
        !safePgIdentifier.test(trajectoryDirectoryRole) ||
        migratorUrl.username !== migratorRole ||
        runtimeUrl.username !== runtimeRole ||
        workerCoordinatorUrl.username !== workerCoordinatorRole ||
        schema.length === 0
      ) {
        throw new Error("M4 预置数据库角色、连接或 Schema 配置不一致");
      }
    } else {
      migratorUrl.username = migratorRole;
      migratorUrl.password = migratorPassword;
      runtimeUrl.username = runtimeRole;
      runtimeUrl.password = runtimePassword;
      workerCoordinatorUrl.username = workerCoordinatorRole;
      workerCoordinatorUrl.password = workerCoordinatorPassword;
    }
    runtimeConnectionString = runtimeUrl.toString();
    migrator = createPostgresPool({ connectionString: migratorUrl.toString(), schema });
    // 与生产 Worker 一致开启预备语句缓存，让整套黑盒在真实 PostgreSQL 上覆盖计划复用路径。
    runtime = createPostgresPool({
      connectionString: runtimeConnectionString,
      schema,
      preparedStatements: "generic",
    });
    workerCoordinator = createPostgresPool({
      connectionString: workerCoordinatorUrl.toString(),
      schema,
    });
    await migrateUp(migrator, {
      runtimeRole,
      migratorRole,
      skillPublisherRole,
      workerCoordinatorRole,
      teamCoordinatorRole,
      adminControlRole,
      webhookDispatcherRole,
      trajectoryDirectoryRole,
      schema,
    });
    const dispatchAcl = await admin.query<{ readonly allowed: boolean; readonly version: number }>(
      `SELECT has_table_privilege($1::text, format('%I.api_idempotency_records', $2::text), 'SELECT') AS allowed,
              (SELECT max(version) FROM "${schema}".runtime_schema_migrations)::int AS version`,
      [runtimeRole, schema],
    );
    // Thread 创建 0007 在 Cleanup 0006 后叠加，既有 Dispatch ACL 仍须存在。
    expect(dispatchAcl.rows[0]).toEqual({
      allowed: true,
      version: migrationContract.latestVersion,
    });
    const runtimeSchema = await runtime.query<{
      readonly schema: string;
      readonly current_user: string;
    }>("SELECT current_schema() AS schema,current_user");
    expect(runtimeSchema.rows[0]).toEqual({ schema, current_user: runtimeRole });
    repositories = new PgCoreRepositories(runtime);
    setup = new PgRunExecutionSetup(runtime);
    persistence = new PgExecutionPersistence(runtime);
    runDispatchCreation = new PgRunDispatchCreation(runtime);
    runDispatchOutbox = new PgRunDispatchOutbox(runtime);
    workerTenantAssignments = new PgWorkerTenantAssignments({
      runtime,
      coordinator: workerCoordinator,
    });
  });

  afterAll(async () => {
    await runtime?.end();
    await workerCoordinator?.end();
    await migrator?.end();
    if (preprovisionedDatabase) {
      // 预置角色属于整个 CI 集群；本套件只清理约定的 M4 Schema，保留所有角色与 CONNECT。
      if (schema !== "m4_ci_runtime_schema") throw new Error("拒绝清理非 M4 测试 Schema");
      await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } else {
      const roles = [
        runtimeRole,
        migratorRole,
        skillPublisherRole,
        workerCoordinatorRole,
        teamCoordinatorRole,
        adminControlRole,
        webhookDispatcherRole,
        trajectoryDirectoryRole,
      ];
      if (
        schema !== `it_rw_${suffix}` ||
        !roles.every((role) => role.startsWith("it_rw_") && role.endsWith(suffix))
      )
        throw new Error("拒绝清理非本测试角色");
      await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE;
        DROP ROLE IF EXISTS "${evaluationRoleName(runtimeRole)}";
        REVOKE CONNECT ON DATABASE "${databaseName}" FROM ${roles.map((role) => `"${role}"`).join(",")};
        DROP ROLE ${roles.map((role) => `"${role}"`).join(",")}`);
    }
    await admin?.end();
  });

  it("0044 提交前，普通 Run 仍能通过真实 Worker 事务追加事件", async () => {
    const f = await fixture(`arguments-rollout-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "rollout-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("普通 Run 未领取");
    const security = {
      runtimeRole,
      migratorRole,
      skillPublisherRole,
      workerCoordinatorRole,
      teamCoordinatorRole,
      adminControlRole,
      webhookDispatcherRole,
      trajectoryDirectoryRole,
      schema,
    };
    const probe = createPostgresPool({
      connectionString: runtimeConnectionString,
      schema,
      maxConnections: 1,
    });
    let tested = false;
    let probeFailure: unknown;
    try {
      await probe.query("SET lock_timeout='500ms'");
      await migrateDown(migrator, {
        ...security,
        targetVersion: 43,
        allowDestructive: true,
        environment: "test",
      });
      const lastOnlineMigration = (await loadMigrations()).find(
        (migration) => migration.name === "admin_statistics_skill_rls",
      );
      if (!lastOnlineMigration) throw new Error("缺少 0055 前的在线迁移边界");
      const pausedMigrator = {
        async connect() {
          const client = await migrator.connect();
          return {
            release: client.release.bind(client),
            async query(sql: string, ...params: unknown[]) {
              const result = await Reflect.apply(client.query, client, [sql, ...params]);
              if (sql === lastOnlineMigration.upSql)
                try {
                  // 0044 至 0054 不应阻塞写入；0055 另有运行表 DDL，不纳入这个在线迁移探针。
                  await verifyRuntimeAccessOnClient(client, security);
                  const locks = await client.query<{ relname: string; mode: string }>(
                    `SELECT c.relname,l.mode FROM pg_locks l JOIN pg_class c ON c.oid=l.relation
                    JOIN pg_namespace n ON n.oid=c.relnamespace
                    WHERE l.pid=pg_backend_pid() AND n.nspname=$1
                      AND c.relname IN ('run_events','execution_attempts','effect_invocations','runs')`,
                    [schema],
                  );
                  console.info("[0044 shared locks]", locks.rows);
                  expect(locks.rows).toContainEqual({
                    relname: "run_events",
                    mode: "AccessShareLock",
                  });
                  expect(
                    locks.rows.every(({ mode }) =>
                      ["AccessShareLock", "RowShareLock"].includes(mode),
                    ),
                  ).toBe(true);
                  const callId = "rollout-probe";
                  const name = "write";
                  const writer = new PgExecutionPersistence(probe);
                  expect(
                    await writer.mutate(
                      signed({
                        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/rollout`,
                        fence: claimed.fence,
                        expectedAttemptVersion: 0,
                        events: [
                          {
                            schemaVersion: 1,
                            kind: "agent_event",
                            sequence: 0,
                            payload: { type: "tool.started", callId, name },
                          },
                        ],
                        effectInvocation: { callId, toolName: name },
                        outbox: [],
                      }),
                    ),
                  ).toMatchObject({ outcome: "applied" });
                  expect(
                    (
                      await admin.query(
                        `SELECT 1 FROM "${schema}".run_events WHERE tenant_id=$1 AND attempt_id=$2 AND sequence=0`,
                        [f.scope.tenantId, claimed.snapshot.attempt.attemptId],
                      )
                    ).rowCount,
                  ).toBe(1);
                  tested = true;
                } catch (error) {
                  probeFailure = error;
                  throw error;
                }
              return result;
            },
          };
        },
      } as unknown as Pool;
      await migrateUp(pausedMigrator, security).catch((error: unknown) => {
        throw probeFailure ?? error;
      });
      expect(tested).toBe(true);
    } finally {
      await probe.end();
      if (!tested) await migrateUp(migrator, security);
    }
  });

  it("Playground Run 在执行与 PostgreSQL 写入边界都不能暂停正式定时任务", async () => {
    const f = await fixture(`playground-automation-${suffix}`);
    const repository = new PgScheduledTaskRepository(runtime);
    const task = await repository.mutate({
      scope: { tenantId: f.scope.tenantId, userId: f.user.id },
      commandId: `normal-task-${suffix}`,
      requestDigest: digestCanonical({
        action: "create",
        sourceThreadId: f.thread.id,
        targetThreadId: f.thread.id,
        name: "正式任务",
        instruction: "保持正式任务不变",
        firstRunAt: "2099-07-27T00:00:00.000Z",
        timezone: "UTC",
      }),
      mutation: {
        action: "create",
        sourceThreadId: f.thread.id,
        targetThreadId: f.thread.id,
        name: "正式任务",
        instruction: "保持正式任务不变",
        firstRunAt: "2099-07-27T00:00:00.000Z",
        timezone: "UTC",
      },
    });
    expect(task.outcome).toBe("applied");
    if (task.outcome !== "applied") throw new Error("未创建正式定时任务");
    await admin.query(
      `UPDATE "${schema}".runs SET origin='playground',status='running'
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, f.scope.runId],
    );
    const mutation = { action: "pause" as const, taskId: task.task.id };
    expect(
      await repository.mutateFromRun({
        tenantId: f.scope.tenantId,
        threadId: f.scope.threadId,
        runId: f.scope.runId,
        commandId: `playground-pause-${suffix}`,
        mutation,
      }),
    ).toEqual({ outcome: "not_authorized" });
    expect(
      await repository.mutate({
        scope: { tenantId: f.scope.tenantId, userId: f.user.id },
        commandId: `direct-playground-pause-${suffix}`,
        requestDigest: digestCanonical(mutation),
        mutation,
        createdByRunId: f.scope.runId,
      }),
    ).toEqual({ outcome: "not_authorized" });
    const persisted = await admin.query<{ readonly status: string }>(
      `SELECT status FROM "${schema}".scheduled_tasks WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, task.task.id],
    );
    expect(persisted.rows[0]?.status).toBe("active");
  });

  it("Webhook 领取与发送许可边界跳过 Playground Outbox 且不停用订阅", async () => {
    const f = await fixture(`playground-webhook-${suffix}`);
    await admin.query(
      `UPDATE "${schema}".runs SET origin='playground',status='running'
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, f.scope.runId],
    );
    const subscription = await new PgWebhookRepository(runtime).create({
      scope: { tenantId: f.scope.tenantId, userId: f.user.id },
      name: "Playground 防护测试",
      endpointUrl: "https://hooks.example.invalid/playground",
      eventTypes: ["run.failed"],
      secret: { version: 1, nonce: "n", ciphertext: "c", authTag: "t" },
    });
    const suffixId = `playground-${suffix}`;
    await admin.query(
      `INSERT INTO "${schema}".webhook_outbox(
         tenant_id,id,webhook_id,event_id,event_type,payload,source_run_id,source_run_origin
       ) VALUES($1,$2,$3,$4,'run.failed',$5::jsonb,$6,'playground')`,
      [
        f.scope.tenantId,
        `delivery-${suffixId}`,
        subscription.id,
        `event-${suffixId}`,
        JSON.stringify({ type: "run.failed", data: { runId: f.scope.runId } }),
        f.scope.runId,
      ],
    );
    const webhookStorePool = createPostgresPool({ connectionString: adminUrl, schema });
    const store = new PgWebhookOutboxStore(webhookStorePool);
    const startSend = vi.fn();
    await admin.query(
      `INSERT INTO "${schema}".webhook_outbox(
         tenant_id,id,webhook_id,event_id,event_type,payload,source_run_origin
       ) VALUES($1,$2,$3,$4,'run.failed',$5::jsonb,'unknown')`,
      [
        f.scope.tenantId,
        `delivery-unknown-${suffixId}`,
        subscription.id,
        `event-unknown-${suffixId}`,
        JSON.stringify({ type: "run.failed", data: { runId: "unresolved" } }),
      ],
    );
    expect(await store.claim({ owner: `claim-${suffixId}` })).toBeUndefined();
    const settled = await admin.query<{ readonly state: string; readonly last_error_code: string }>(
      `SELECT state,last_error_code FROM "${schema}".webhook_outbox
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, `delivery-${suffixId}`],
    );
    expect(settled.rows[0]).toEqual({ state: "disabled", last_error_code: "source_not_allowed" });
    const unresolved = await admin.query<{
      readonly state: string;
      readonly last_error_code: string | null;
    }>(
      `SELECT state,last_error_code FROM "${schema}".webhook_outbox
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, `delivery-unknown-${suffixId}`],
    );
    expect(unresolved.rows[0]).toEqual({
      state: "disabled",
      last_error_code: "source_not_allowed",
    });

    const unknownPermitId = `delivery-unknown-permit-${suffixId}`;
    const unknownToken = `unknown-claim-${suffixId}`;
    await admin.query(
      `INSERT INTO "${schema}".webhook_outbox(
         tenant_id,id,webhook_id,event_id,event_type,payload,state,claim_token,claim_expires_at,source_run_origin
       ) VALUES($1,$2,$3,$4,'run.failed',$5::jsonb,'claimed',$6,clock_timestamp()+interval '1 minute','unknown')`,
      [
        f.scope.tenantId,
        unknownPermitId,
        subscription.id,
        `event-unknown-permit-${suffixId}`,
        JSON.stringify({ type: "run.failed", data: { runId: "unresolved" } }),
        unknownToken,
      ],
    );
    expect(
      await store.startSend(
        {
          tenantId: f.scope.tenantId,
          id: unknownPermitId,
          webhookId: subscription.id,
          eventId: `event-unknown-permit-${suffixId}`,
          endpointUrl: "https://hooks.example.invalid/playground",
          payload: {},
          attempts: 1,
          claimToken: unknownToken,
        },
        100,
        startSend,
      ),
    ).toEqual({ outcome: "skip" });
    const unresolvedPermit = await admin.query<{
      readonly state: string;
      readonly last_error_code: string | null;
    }>(
      `SELECT state,last_error_code FROM "${schema}".webhook_outbox
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, unknownPermitId],
    );
    expect(unresolvedPermit.rows[0]).toEqual({
      state: "disabled",
      last_error_code: "source_not_allowed",
    });

    const permitId = `delivery-permit-${suffixId}`;
    const token = `legacy-claim-${suffixId}`;
    await admin.query(
      `INSERT INTO "${schema}".webhook_outbox(
         tenant_id,id,webhook_id,event_id,event_type,payload,state,claim_token,claim_expires_at,
         source_run_id,source_run_origin
       ) VALUES($1,$2,$3,$4,'run.failed',$5::jsonb,'claimed',$6,clock_timestamp()+interval '1 minute',$7,'playground')`,
      [
        f.scope.tenantId,
        permitId,
        subscription.id,
        `event-permit-${suffixId}`,
        JSON.stringify({ type: "run.failed", data: { runId: f.scope.runId } }),
        token,
        f.scope.runId,
      ],
    );
    expect(
      await store.startSend(
        {
          tenantId: f.scope.tenantId,
          id: permitId,
          webhookId: subscription.id,
          eventId: `event-permit-${suffixId}`,
          endpointUrl: "https://hooks.example.invalid/playground",
          payload: {},
          attempts: 1,
          claimToken: token,
        },
        100,
        startSend,
      ),
    ).toEqual({ outcome: "skip" });
    expect(startSend).not.toHaveBeenCalled();
    const result = await admin.query<{ readonly state: string; readonly last_error_code: string }>(
      `SELECT state,last_error_code FROM "${schema}".webhook_outbox
        WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, permitId],
    );
    expect(result.rows[0]).toEqual({ state: "disabled", last_error_code: "source_not_allowed" });
    expect(
      (
        await new PgWebhookRepository(runtime).list({
          tenantId: f.scope.tenantId,
          userId: f.user.id,
        })
      ).find(({ id }) => id === subscription.id)?.disabledAt,
    ).toBeUndefined();
    await webhookStorePool.end();
  });

  it("受限控制角色保存工具模式、恢复历史配置并拒绝非法直写", async () => {
    // 全局 generation 与运行设置不能影响同套件的 Worker 和历史迁移回退用例。
    const isolatedSchema = `it_rw_tool_mode_${suffix}`;
    if (!safePgIdentifier.test(isolatedSchema)) throw new Error("工具模式测试 Schema 名称无效");
    // 迁移角色只能拥有一个 Schema，隔离用例不能复用主套件的迁移角色。
    const isolatedMigratorRole = `it_rw_tool_mg_${suffix}`;
    const isolatedRuntimeRole = `it_rw_tool_rt_${suffix}`;
    const isolatedEvaluationRole = evaluationRoleName(isolatedRuntimeRole);
    if (
      !safePgIdentifier.test(isolatedMigratorRole) ||
      !safePgIdentifier.test(isolatedRuntimeRole) ||
      !safePgIdentifier.test(databaseName)
    ) {
      throw new Error("工具模式测试迁移角色或数据库名称无效");
    }
    const isolatedMigratorPassword = randomBytes(24).toString("hex");
    const migrationUrl = new URL(bootstrapUrl);
    migrationUrl.username = isolatedMigratorRole;
    migrationUrl.password = isolatedMigratorPassword;
    let isolatedDatabasePrepared = false;
    // CI 未公开控制角色密码；仅用管理连接建立会话，所有业务 SQL 均以受限角色执行。
    const controlUrl = new URL(adminUrl);
    controlUrl.searchParams.set(
      "options",
      `-c role=${adminControlRole} -c search_path=${isolatedSchema}`,
    );
    const isolatedMigrator = createPostgresPool({
      connectionString: migrationUrl.toString(),
      schema: isolatedSchema,
      maxConnections: 2,
    });
    const control = createPostgresPool({
      connectionString: controlUrl.toString(),
      maxConnections: 4,
    });
    const actorUserId = `tool-mode-admin-${suffix}`;
    const historicalConfiguration = {
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 50,
      compactionRecentUserTokens: 2048,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 30_000,
    };
    const context = (action: string) => ({
      actorUserId,
      idempotencyKey: `tool-mode-${action}-${suffix}`,
      requestDigest: requestDigest(action),
    });
    const cipher = new ModelProviderCredentialCipher("integration-tool-mode-key-at-least-32-bytes");
    const createService = () => {
      const repository = new PgAdminControlRepository(control, cipher);
      return new AdminControlService(
        repository,
        repository,
        { probeModel: async () => undefined, probeMemory: async () => undefined },
        [],
      );
    };
    // FORCE RLS 对迁移角色同样生效；仅夹具准备与全量事实观察使用管理连接，业务 mutation 仍走受限控制角色。
    const readFacts = async () => ({
      revisions: (
        await admin.query(
          `SELECT * FROM "${isolatedSchema}".admin_control_config_revisions ORDER BY object_kind,object_key,revision`,
        )
      ).rows,
      migrations: (
        await admin.query(
          `SELECT * FROM "${isolatedSchema}".runtime_schema_migrations ORDER BY version`,
        )
      ).rows,
    });
    try {
      await withTransaction(admin, async (client) => {
        await client.query(`CREATE ROLE "${isolatedMigratorRole}" LOGIN PASSWORD '${isolatedMigratorPassword}'
          NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
          CREATE ROLE "${isolatedRuntimeRole}" NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
          GRANT CONNECT ON DATABASE "${databaseName}" TO "${isolatedMigratorRole}", "${isolatedRuntimeRole}";
          CREATE SCHEMA "${isolatedSchema}" AUTHORIZATION "${isolatedMigratorRole}"`);
      });
      isolatedDatabasePrepared = true;
      await withTransaction(admin, (client) =>
        bootstrapEvaluationRole(client, isolatedRuntimeRole),
      );
      await migrateUp(isolatedMigrator, {
        runtimeRole: isolatedRuntimeRole,
        migratorRole: isolatedMigratorRole,
        skillPublisherRole,
        workerCoordinatorRole,
        teamCoordinatorRole,
        adminControlRole,
        webhookDispatcherRole,
        trajectoryDirectoryRole,
        schema: isolatedSchema,
      });
      const identity = await control.query<{
        readonly current_user: string;
        readonly schema: string;
        readonly rolsuper: boolean;
        readonly rolbypassrls: boolean;
      }>(
        "SELECT current_user,current_schema() AS schema,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(identity.rows[0]).toEqual({
        current_user: adminControlRole,
        schema: isolatedSchema,
        rolsuper: false,
        rolbypassrls: false,
      });
      await admin.query(
        `INSERT INTO "${isolatedSchema}".app_users(id,created_at) VALUES($1,clock_timestamp())`,
        [actorUserId],
      );
      await admin.query(
        `INSERT INTO "${isolatedSchema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active')`,
        [actorUserId],
      );
      const insertRevisionSql = `INSERT INTO admin_control_config_revisions(
        object_kind,object_key,revision,configuration,configuration_digest,created_by
      ) VALUES('runtime_settings','global',$1,$2::jsonb,$3,$4)`;
      await withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
        await client.query(insertRevisionSql, [
          1,
          JSON.stringify(historicalConfiguration),
          digestCanonical(historicalConfiguration),
          actorUserId,
        ]);
      });
      const service = createService();
      const repository = new PgAdminControlRepository(control, cipher);
      const [historicalRevision] = await repository.listRuntimeSettings(actorUserId);
      expect(historicalRevision).toMatchObject({
        revision: 1,
        status: "draft",
        configuration: { ...historicalConfiguration, toolCallingMode: "native" },
      });
      const activateHistorical = async (action: string) => {
        const current = (await repository.listRuntimeSettings(actorUserId)).find(
          (revision) => revision.revision === 1,
        );
        if (current === undefined) throw new Error("历史运行设置 Revision 缺失");
        return await service.publish(context(action), {
          kind: "runtime_settings",
          objectKey: "global",
          revision: 1,
          command: { expectedVersionToken: current.versionToken, reason: "恢复历史运行设置" },
        });
      };
      await activateHistorical("activate-historical");
      expect((await createService().overview(actorUserId)).activeRuntimeSettings).toMatchObject({
        revision: 1,
        status: "active",
        configuration: { ...historicalConfiguration, toolCallingMode: "native" },
      });
      for (const toolCallingMode of ["native", "ptc"] as const) {
        const before = await service.overview(actorUserId);
        const saved = await service.saveRuntimeSettingsConfiguration(context(toolCallingMode), {
          ...historicalConfiguration,
          toolCallingMode,
          expectedGeneration: before.generation,
        });
        expect(saved).toMatchObject({
          status: "active",
          configuration: { ...historicalConfiguration, toolCallingMode },
        });
        const recovered = await createService().overview(actorUserId);
        expect(recovered.generation).toBe(before.generation + 1);
        expect(recovered.activeRuntimeSettings).toEqual(saved);
        const stored = await admin.query<{ readonly configuration: unknown }>(
          `SELECT configuration FROM "${isolatedSchema}".admin_control_config_revisions WHERE object_kind='runtime_settings' AND object_key='global' AND revision=$1`,
          [saved.revision],
        );
        expect(stored.rows[0]?.configuration).toEqual({
          ...historicalConfiguration,
          toolCallingMode,
        });
      }
      const factsBeforeRejections = await readFacts();
      const invalidConfigurations = [
        ...["auto", null, 1, {}, [], true].map((toolCallingMode) => ({
          ...historicalConfiguration,
          toolCallingMode,
        })),
        { ...historicalConfiguration, toolCallingMode: "native", unexpectedSetting: true },
        { ...historicalConfiguration, unexpectedSetting: true },
      ];
      await withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [actorUserId]);
        for (const configuration of invalidConfigurations) {
          // CHECK 失败会中止 PostgreSQL 事务；每个非法值必须独立恢复后再验证下一个。
          await client.query("SAVEPOINT invalid_runtime_settings");
          try {
            await expect(
              client.query(insertRevisionSql, [
                100,
                JSON.stringify(configuration),
                digestCanonical(configuration),
                actorUserId,
              ]),
            ).rejects.toMatchObject({
              code: "23514",
              constraint: "admin_control_configuration_shape",
            });
          } finally {
            await client.query("ROLLBACK TO SAVEPOINT invalid_runtime_settings");
            await client.query("RELEASE SAVEPOINT invalid_runtime_settings");
          }
        }
      });
      expect(await readFacts()).toEqual(factsBeforeRejections);
      await activateHistorical("reactivate-historical");
      const retired = await repository.listRuntimeSettings(actorUserId);
      expect(retired.filter((revision) => revision.status === "retired")).toHaveLength(2);
      const historicalStored = await admin.query<{ readonly configuration: unknown }>(
        `SELECT configuration FROM "${isolatedSchema}".admin_control_config_revisions WHERE object_kind='runtime_settings' AND revision=1`,
      );
      expect(historicalStored.rows[0]?.configuration).toEqual(historicalConfiguration);
      expect((await createService().overview(actorUserId)).activeRuntimeSettings).toMatchObject({
        revision: 1,
        status: "active",
        configuration: { ...historicalConfiguration, toolCallingMode: "native" },
      });
    } finally {
      await control.end();
      await isolatedMigrator.end();
      if (isolatedDatabasePrepared) {
        await admin.query(`DROP SCHEMA IF EXISTS "${isolatedSchema}" CASCADE;
          REVOKE ALL PRIVILEGES ON DATABASE "${databaseName}" FROM "${isolatedMigratorRole}", "${isolatedRuntimeRole}";
          REVOKE "${isolatedEvaluationRole}" FROM "${isolatedRuntimeRole}";
          DROP ROLE "${isolatedMigratorRole}";
          DROP ROLE "${isolatedEvaluationRole}";
          DROP ROLE "${isolatedRuntimeRole}"`);
      }
    }
  }, 90_000);

  it("Workspace journal 保持 completed 单调，manifest 外键、RLS 与 runtime ACL 均受约束", async () => {
    const f = await fixture(`workspace-manifest-contract-${suffix}`);
    const policy = {
      maxEntries: 8,
      maxFiles: 8,
      maxTotalBytes: 1024,
      maxSingleFileBytes: 1024,
      maxChunkBytes: 1024,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 8, maxTotalBytes: 1024 },
    } as const;
    const journal = new PgWorkspaceManifestRepository(runtime, policy);
    const scope = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
    } as const;
    const identity = {
      schemaVersion: 1 as const,
      digestAlgorithm: "workspace-operation-v2" as const,
      operationKey: `journal-${suffix}`,
      kind: "materialize" as const,
      inputDigest: "a".repeat(64),
      ...scope,
      sandbox: { sessionId: "sandbox-journal", generation: 1 },
    };
    expect(await journal.begin(identity)).toEqual({ status: "started" });
    await journal.complete(identity, {
      kind: "materialized",
      operationKey: identity.operationKey,
      scope,
      sandbox: identity.sandbox,
      targetManifestDigest: "b".repeat(64),
    });
    await journal.recordUnknown(identity, {
      operationKey: identity.operationKey,
      kind: identity.kind,
      inputDigest: identity.inputDigest,
      phase: "after_complete",
      dependencyCode: "SIMULATED_UNKNOWN",
      occurredAt: "2026-07-29T00:00:00.000Z",
    });
    await expect(
      journal.lookupCompleted({
        operationKey: identity.operationKey,
        scope,
        kind: identity.kind,
      }),
    ).resolves.toMatchObject({ status: "completed" });

    const schemaFacts = await admin.query<{
      readonly table_name: string;
      readonly rls: boolean;
      readonly force_rls: boolean;
      readonly definition: string;
    }>(
      `SELECT relation.relname AS table_name,relation.relrowsecurity AS rls,
              relation.relforcerowsecurity AS force_rls,
              COALESCE(constraint_def.definition, '') AS definition
         FROM pg_class relation
         JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
         LEFT JOIN LATERAL (
           SELECT pg_get_constraintdef(constraint_row.oid) AS definition
             FROM pg_constraint constraint_row
            WHERE constraint_row.conrelid=relation.oid AND constraint_row.contype='f'
            ORDER BY constraint_row.oid
            LIMIT 1
         ) constraint_def ON true
        WHERE namespace.nspname=$1
          AND relation.relname IN ('workspace_revision_manifests','workspace_revision_files','workspace_operation_journal')
        ORDER BY relation.relname`,
      [schema],
    );
    expect(schemaFacts.rows).toHaveLength(3);
    expect(schemaFacts.rows.every((row) => row.rls && row.force_rls)).toBe(true);
    const fileForeignKeys = await admin.query<{ readonly definition: string }>(
      `SELECT pg_get_constraintdef(constraint_row.oid) AS definition
         FROM pg_constraint constraint_row
         JOIN pg_class relation ON relation.oid=constraint_row.conrelid
         JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
        WHERE namespace.nspname=$1 AND relation.relname='workspace_revision_files' AND constraint_row.contype='f'`,
      [schema],
    );
    expect(fileForeignKeys.rows.map((row) => row.definition).join("\n")).toContain(
      "blob_incarnations",
    );
    expect(fileForeignKeys.rows.map((row) => row.definition).join("\n")).toContain(
      "workspace_revision_manifests",
    );
    const acl = await admin.query<{
      readonly select_insert_update: boolean;
      readonly delete: boolean;
    }>(
      `SELECT has_table_privilege($1::text, format('%I.workspace_operation_journal', $2::text), 'SELECT,INSERT,UPDATE') AS select_insert_update,
              has_table_privilege($1::text, format('%I.workspace_operation_journal', $2::text), 'DELETE') AS delete`,
      [runtimeRole, schema],
    );
    expect(acl.rows[0]).toEqual({ select_insert_update: true, delete: false });
  });

  it("Workspace journal complete 的 COMMIT 响应未知映射为 unknown，原 identity 可读回", async () => {
    const f = await fixture(`workspace-journal-commit-unknown-${suffix}`);
    const policy = {
      maxEntries: 1,
      maxFiles: 1,
      maxTotalBytes: 1,
      maxSingleFileBytes: 1,
      maxChunkBytes: 1,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 1, maxTotalBytes: 1 },
    } as const;
    const scope = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
    } as const;
    const identity = {
      schemaVersion: 1 as const,
      digestAlgorithm: "workspace-operation-v2" as const,
      operationKey: `journal-complete-unknown-${suffix}`,
      kind: "publish" as const,
      inputDigest: "d".repeat(64),
      ...scope,
      sandbox: { sessionId: "sandbox-journal-unknown", generation: 1 },
      snapshotToken: "snapshot-journal-unknown",
    };
    const journal = new PgWorkspaceManifestRepository(runtime, policy);
    expect(await journal.begin(identity)).toEqual({ status: "started" });
    const result = {
      kind: "published" as const,
      operationKey: identity.operationKey,
      change: {
        kind: "validated_workspace_change" as const,
        operationKey: identity.operationKey,
        ...scope,
        sandboxSnapshot: { ...identity.sandbox, snapshotToken: identity.snapshotToken },
        candidateManifest: createWorkspaceManifest(
          { tenantId: scope.tenantId, entries: [] },
          policy.historicalManifest,
        ),
        verifiedAt: "2026-07-29T00:00:00.000Z",
      },
    };
    await expect(
      new PgWorkspaceManifestRepository(withLostCommitResponse(runtime), policy).complete(
        identity,
        result,
      ),
    ).rejects.toMatchObject({
      result: "unknown",
      dependencyCode: "WORKSPACE_JOURNAL_COMPLETE_COMMIT_UNKNOWN",
    });
    await expect(
      journal.lookupCompleted({ operationKey: identity.operationKey, scope, kind: identity.kind }),
    ).resolves.toMatchObject({ status: "completed", identity, result });
  });

  it("Workspace candidate prepare 的 COMMIT 响应未知映射为 unknown，原 identity 可恢复", async () => {
    const f = await fixture(`workspace-prepare-commit-unknown-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "workspace-prepare-unknown-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("candidate prepare claim 失败");
    const policy = {
      maxEntries: 1,
      maxFiles: 1,
      maxTotalBytes: 1,
      maxSingleFileBytes: 1,
      maxChunkBytes: 1,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 1, maxTotalBytes: 1 },
    } as const;
    const unsigned = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
      attemptId: claimed.snapshot.attempt.attemptId,
      runId: f.scope.runId,
      rootRunId: f.scope.rootRunId,
      revisionId: workspaceRevisionId(`prepare-unknown-revision-${suffix}`),
      operationKey: `${claimed.snapshot.attempt.attemptId}/workspace/prepare-unknown`,
    };
    const identity = {
      ...unsigned,
      operationDigest: workspaceCandidateOperationDigest(unsigned),
    };
    const manifest = createWorkspaceManifest(
      { tenantId: f.scope.tenantId, entries: [] },
      policy.historicalManifest,
    );
    const handoff = new PgWorkspaceCandidateHandoff(runtime, policy);
    await handoff.begin(identity);
    await expect(
      new PgWorkspaceCandidateHandoff(withLostCommitResponse(runtime), policy).prepare({
        identity,
        manifest,
      }),
    ).rejects.toMatchObject({
      result: "unknown",
      dependencyCode: "WORKSPACE_CANDIDATE_PREPARE_COMMIT_UNKNOWN",
    });
    await expect(handoff.prepare({ identity, manifest })).resolves.toBeUndefined();
    const recovered = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ readonly status: string; readonly manifest_digest: string }>(
          `SELECT status,manifest_digest FROM workspace_revision_candidates
            WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 AND operation_key=$4`,
          [identity.tenantId, identity.workspaceId, identity.attemptId, identity.operationKey],
        ),
      { readOnly: true },
    );
    expect(recovered.rows[0]).toEqual({ status: "prepared", manifest_digest: manifest.digest });
  });

  it("双 Worker 并发 claim 只有一个取得双栅栏", async () => {
    const f = await fixture(`claim-${suffix}`);
    const outcomes = await Promise.all([
      persistence.claim({ scope: f.scope, workerId: "worker-a", leaseDurationMs: 30_000 }),
      persistence.claim({ scope: f.scope, workerId: "worker-b", leaseDurationMs: 30_000 }),
    ]);
    expect(outcomes.filter((result) => result.outcome === "claimed")).toHaveLength(1);
    expect(outcomes.filter((result) => result.outcome === "busy")).toEqual([{ outcome: "busy" }]);
    const winner = outcomes.find((result) => result.outcome === "claimed");
    if (winner?.outcome !== "claimed") throw new Error("没有 claim 胜者");
    const renewed = await persistence.inspectAndRenew({
      fence: winner.fence,
      leaseDurationMs: 30_000,
    });
    expect(renewed).toMatchObject({
      outcome: "active",
      fence: {
        runClaim: { token: winner.fence.runClaim.token, epoch: winner.fence.runClaim.epoch },
        workspaceLease: {
          rootRunId: winner.fence.workspaceLease.rootRunId,
          epoch: winner.fence.workspaceLease.epoch,
        },
      },
    });
    if (renewed.outcome !== "active") throw new Error("续租失败");
    expect(Date.parse(renewed.fence.runClaim.expiresAt)).toBeGreaterThan(
      Date.parse(winner.fence.runClaim.expiresAt),
    );
    await expect(
      persistence.inspectAndRenew({
        fence: {
          ...renewed.fence,
          workspaceLease: {
            ...renewed.fence.workspaceLease,
            epoch: renewed.fence.workspaceLease.epoch + 1,
          },
        },
        leaseDurationMs: 30_000,
      }),
    ).resolves.toEqual({ outcome: "fence_lost" });
  });

  it("并发领取不同 Tenant 的 Run 各自建立一个 Attempt 和双租约", async () => {
    const fixtures = await Promise.all(
      Array.from({ length: 12 }, (_, index) => fixture(`parallel-claim-${suffix}-${index}`)),
    );
    const outcomes = await Promise.all(
      fixtures.map(({ scope }, index) =>
        persistence.claim({ scope, workerId: `parallel-worker-${index}`, leaseDurationMs: 30_000 }),
      ),
    );
    for (const [index, { scope }] of fixtures.entries()) {
      expect(outcomes[index]).toMatchObject({ outcome: "claimed", fence: { scope } });
    }
    const claims = await admin.query<{ run_id: string; count: number }>(
      `SELECT a.run_id,count(*)::integer AS count
         FROM "${schema}".execution_attempts a
         JOIN "${schema}".run_claims c USING (tenant_id,attempt_id)
         JOIN "${schema}".workspace_write_leases w
           ON w.tenant_id=a.tenant_id AND w.workspace_id=a.workspace_id
          AND w.root_run_id=a.root_run_id AND w.epoch=c.workspace_lease_epoch
        WHERE a.run_id=ANY($1) AND c.released_at IS NULL GROUP BY a.run_id`,
      [fixtures.map(({ scope }) => scope.runId)],
    );
    expect(claims.rows).toHaveLength(fixtures.length);
    expect(claims.rows.every(({ count }) => count === 1)).toBe(true);
  });

  it("Skill 恢复可在空调用集合上按稳定名称排序", async () => {
    const f = await fixture(`skill-recovery-empty-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "skill-recovery-empty-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Skill 恢复 claim 失败");

    const loaded = await new PgSkillRuntimeRepository(runtime).listLoadedPackages({
      binding: {
        ...f.scope,
        attemptId: claimed.snapshot.attempt.attemptId,
        runClaimToken: claimed.fence.runClaim.token,
        runClaimEpoch: claimed.fence.runClaim.epoch,
        workspaceLeaseRootRunId: claimed.fence.workspaceLease.rootRunId,
        workspaceLeaseEpoch: claimed.fence.workspaceLease.epoch,
      },
    });

    expect(loaded).toEqual([]);
  });

  it("同键 Run 创建原子重放，并由 Outbox 至少一次领取", async () => {
    const label = `dispatch-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`dispatch-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`dispatch-tenant-${label}`),
      ownerMembershipId: membershipId(`dispatch-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`dispatch-thread-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "Dispatch PG 集成任务",
      now,
    });
    await repositories.threads.create(scope, thread);
    await repositories.workspaces.create(
      scope,
      createWorkspace({ id: workspaceId(`dispatch-workspace-${label}`), thread, now }),
    );
    const run = createRun({ id: runId(`dispatch-run-${label}`), thread, now });
    const command = {
      scope,
      run,
      thread,
      inputText: "可靠 Dispatch 输入",
      idempotency: {
        key: `dispatch-key-${label}`,
        requestHash: "a".repeat(64),
      },
    } as const;
    const created = await Promise.all([
      runDispatchCreation.createQueuedRun(command),
      runDispatchCreation.createQueuedRun(command),
    ]);
    expect(created.map((value) => value.outcome).sort()).toEqual(["created", "replayed"]);
    const storedRun = await repositories.runs.get(scope, run.id);
    expect(storedRun?.entity).toBeDefined();
    for (const result of created) {
      expect(result).toMatchObject({ entity: storedRun?.entity });
    }
    await expect(
      runDispatchCreation.createQueuedRun({
        ...command,
        inputText: "不同输入",
        idempotency: { ...command.idempotency, requestHash: "b".repeat(64) },
      }),
    ).resolves.toEqual({ outcome: "key_conflict" });

    const claimTenant = () =>
      withTransaction(admin, async (client) => {
        await client.query(
          `SELECT tenant_id FROM "${schema}".worker_tenant_assignments WHERE tenant_id<>$1 FOR UPDATE`,
          [scope.tenantId],
        );
        return workerTenantAssignments.claim({
          workerId: "dynamic-dispatch-worker",
          leaseMilliseconds: 30_000,
        });
      });
    const assignment = await claimTenant();
    expect(assignment).toMatchObject({ tenantId: scope.tenantId, generation: 1 });
    if (assignment === undefined) throw new Error("没有动态 Tenant assignment claim 胜者");
    await workerTenantAssignments.retry(assignment);
    await vi.waitFor(async () => {
      const next = await claimTenant();
      if (next === undefined) throw new Error("等待 Tenant assignment 重领");
      expect(next).toMatchObject({ tenantId: scope.tenantId, generation: 2 });
      await workerTenantAssignments.retry(assignment);
      await expect(workerTenantAssignments.settle(next)).resolves.toBe(true);
    });

    const runtimeGlobalCount = await withTransaction(runtime, async (client) => {
      // 旧原型使用过这个 GUC；独立角色策略必须保证普通 Runtime 无法借它打开全局视图。
      await client.query("SELECT set_config('app.worker_id','forged-runtime-worker',true)");
      return client.query<{ readonly count: number }>(
        "SELECT count(*)::int AS count FROM worker_tenant_assignments",
      );
    });
    expect(runtimeGlobalCount.rows[0]?.count).toBe(0);
    await expect(workerCoordinator.query("SELECT id FROM runs LIMIT 1")).rejects.toMatchObject({
      code: "42501",
    });

    const claims = await Promise.all([
      runDispatchOutbox.claim({
        tenantId: scope.tenantId,
        dispatcherId: "dispatch-a",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
      runDispatchOutbox.claim({
        tenantId: scope.tenantId,
        dispatcherId: "dispatch-b",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
    ]);
    expect(claims.flat()).toHaveLength(1);
    const claim = claims.flat()[0];
    if (claim === undefined) throw new Error("没有 Outbox claim 胜者");
    const execution = await persistence.claim({
      scope: claim.scope as ExecutionScope,
      workerId: "dispatch-worker",
      leaseDurationMs: 30_000,
    });
    expect(execution).toMatchObject({
      outcome: "claimed",
      snapshot: {
        requestedByUserId: user.id,
        input: command.inputText,
        rolloutProjection: { schemaVersion: 2, checkpointId: "initial", items: [] },
      },
    });
    if (execution.outcome !== "claimed") throw new Error("Run 未领取");
    const lease = await withTenantTransaction(runtime, scope, (client) =>
      client.query<{ expires_at: Date }>(
        "SELECT expires_at FROM run_claims WHERE tenant_id=$1 AND run_id=$2",
        [scope.tenantId, run.id],
      ),
    );
    expect(lease.rows[0]?.expires_at).toBeInstanceOf(Date);
    expect(execution.fence.runClaim.expiresAt).toBe(lease.rows[0]?.expires_at.toISOString());
    expect(execution.fence.workspaceLease.expiresAt).toBe(execution.fence.runClaim.expiresAt);
    await runDispatchOutbox.acknowledge({ claim, outcome: "dispatched" });
    await expect(
      runDispatchOutbox.claim({
        tenantId: scope.tenantId,
        dispatcherId: "dispatch-c",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
    ).resolves.toEqual([]);
  });

  it("无队列行的非终态历史 Run 不能领取，可通过现有取消命令排空并保留幂等重放", async () => {
    for (const status of ["queued", "running", "waiting", "succeeded"] as const) {
      const f = await fixture(`drain-${status}-${suffix}`, undefined, "personal", status);
      const scope = { tenantId: f.scope.tenantId, userId: f.user.id };
      if (status === "queued") {
        await withTenantTransaction(runtime, scope, (client) =>
          client.query(
            `INSERT INTO run_dispatch_outbox(tenant_id,outbox_id,run_id,thread_id,workspace_id,root_run_id,input_digest,state)
           VALUES ($1,$2,$3,$4,$5,$3,$6,'ready')`,
            [
              scope.tenantId,
              `legacy-outbox-${suffix}`,
              f.scope.runId,
              f.scope.threadId,
              f.scope.workspaceId,
              requestDigest(status),
            ],
          ),
        );
        await expect(
          runDispatchOutbox.claim({
            tenantId: scope.tenantId,
            dispatcherId: "legacy-dispatcher",
            limit: 1,
            leaseMilliseconds: 30_000,
          }),
        ).resolves.toEqual([]);
      }
      const idempotency = { key: `historical-${status}`, requestHash: requestDigest(status) };
      await withTenantTransaction(runtime, scope, (client) =>
        client.query(
          `INSERT INTO api_idempotency_records(tenant_id,user_id,operation,idempotency_key,request_hash,run_id)
         VALUES ($1,$2,'run.create',$3,$4,$5)`,
          [scope.tenantId, scope.userId, idempotency.key, idempotency.requestHash, f.scope.runId],
        ),
      );
      await expect(
        persistence.claim({ scope: f.scope, workerId: "legacy-worker", leaseDurationMs: 30_000 }),
      ).resolves.toEqual({ outcome: status === "succeeded" ? "terminal" : "busy" });
      const command = {
        scope,
        thread: f.thread,
        run: createRun({
          id: runId(`new-${status}-${suffix}`),
          thread: f.thread,
          now: f.thread.createdAt,
        }),
        inputText: status,
        idempotency,
      };
      const readStatus = await repositories.runs.get(scope, f.scope.runId);
      expect(readStatus?.entity.status).toBe(status);
      if (status !== "succeeded") {
        await expect(
          cancelScopedRun(repositories.runs, scope, f.scope.threadId, f.scope.runId, () =>
            isoTimestamp(new Date().toISOString()),
          ),
        ).resolves.toMatchObject({ status: "cancelled" });
      }
      await expect(runDispatchCreation.createQueuedRun(command)).resolves.toMatchObject({
        outcome: "replayed",
        entity: { id: f.scope.runId, status: status === "succeeded" ? "succeeded" : "cancelled" },
      });
      await expect(
        runDispatchCreation.createQueuedRun({
          ...command,
          idempotency: { ...idempotency, requestHash: requestDigest("different") },
        }),
      ).resolves.toEqual({ outcome: "key_conflict" });
    }
  });

  it("同一 Tenant 的另一个 Thread 不会被有 50 条待执行输入的 Thread 饿死", async () => {
    const f = await serialQueueFixture(`fair-${suffix}`);
    const second = createThread({
      id: threadId(`fair-second-${suffix}`),
      tenant: f.tenant,
      user: f.user,
      membership: f.membership,
      title: "另一个 Thread",
      now: f.thread.createdAt,
    });
    await repositories.threads.create(f.tenantScope, second);
    await repositories.workspaces.create(
      f.tenantScope,
      createWorkspace({
        id: workspaceId(`fair-second-${suffix}`),
        thread: second,
        now: second.createdAt,
      }),
    );
    const create = (thread: typeof second, seq: number) =>
      runDispatchCreation.createQueuedRun({
        scope: f.tenantScope,
        thread,
        run: createRun({ id: runId(`${thread.id}-fair-${seq}`), thread, now: thread.createdAt }),
        inputText: `输入 ${seq}`,
        idempotency: { key: `fairness-${seq}`, requestHash: requestDigest(`${seq}`) },
      });
    for (let seq = 0; seq <= 50; seq += 1) {
      expect((await create(f.thread, seq)).outcome).toBe("created");
    }
    expect((await create(second, 51)).outcome).toBe("created");
    const claims = await runDispatchOutbox.claim({
      tenantId: f.tenantScope.tenantId,
      dispatcherId: "fairness-check",
      limit: 2,
      leaseMilliseconds: 30_000,
    });
    expect(new Set(claims.map((claim) => claim.scope.threadId))).toEqual(
      new Set([f.thread.id, second.id]),
    );
  });

  it("并发批量领取共享 Tenant 内的用户额度，Attempt 接力后继续占槽", async () => {
    const f = await serialQueueFixture(`batch-slots-${suffix}`);
    const threads = [f.thread];
    for (const number of [2, 3]) {
      const thread = createThread({
        id: threadId(`batch-slots-${number}-${suffix}`),
        tenant: f.tenant,
        user: f.user,
        membership: f.membership,
        title: "并发占槽",
        now: f.thread.createdAt,
      });
      await repositories.threads.create(f.tenantScope, thread);
      await repositories.workspaces.create(
        f.tenantScope,
        createWorkspace({
          id: workspaceId(`batch-slots-${number}-${suffix}`),
          thread,
          now: thread.createdAt,
        }),
      );
      threads.push(thread);
    }
    for (const thread of threads) {
      await expect(
        runDispatchCreation.createQueuedRun({
          scope: f.tenantScope,
          thread,
          run: createRun({
            id: runId(`${thread.id}-run`),
            thread,
            now: thread.createdAt,
          }),
          inputText: "测试并发占槽",
          idempotency: { key: thread.id, requestHash: requestDigest(thread.id) },
        }),
      ).resolves.toMatchObject({ outcome: "created" });
    }
    const dispatch = (dispatcherId: string) =>
      runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId,
        limit: 3,
        leaseMilliseconds: 30_000,
        userMaxConcurrentRunsPerTenant: 2,
      });
    const claims = (await Promise.all([dispatch("batch-a"), dispatch("batch-b")])).flat();
    expect(claims).toHaveLength(2);
    expect(new Set(claims.map(({ outboxId }) => outboxId)).size).toBe(2);
    for (const claim of claims) {
      await expect(
        persistence.claim({
          scope: claim.scope as ExecutionScope,
          workerId: "batch-execution",
          leaseDurationMs: 30_000,
        }),
      ).resolves.toMatchObject({ outcome: "claimed" });
      await runDispatchOutbox.acknowledge({ claim, outcome: "dispatched" });
    }
    await expect(dispatch("batch-c")).resolves.toEqual([]);
  });

  it("直接 Run 入口的首条回执可用于标题生成，重放不重复入队", async () => {
    const f = await serialQueueFixture(`title-${suffix}`);
    await admin.query(
      `UPDATE "${schema}".threads SET title_source='deterministic' WHERE tenant_id=$1 AND id=$2`,
      [f.tenantScope.tenantId, f.thread.id],
    );
    const inputText = "按章节整理合同";
    const command = {
      scope: f.tenantScope,
      thread: f.thread,
      run: createRun({
        id: runId(`title-run-${suffix}`),
        thread: f.thread,
        now: f.thread.createdAt,
      }),
      inputText,
      idempotency: { key: "title-creation", requestHash: requestDigest(inputText) },
    };
    const creation = new PgRunDispatchCreation(runtime, { historyTitleGenerationEnabled: true });
    await expect(creation.createQueuedRun(command)).resolves.toMatchObject({ outcome: "created" });
    await expect(creation.createQueuedRun(command)).resolves.toMatchObject({ outcome: "replayed" });
    const jobs = await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query(
        `SELECT receipt.queued_run_id FROM thread_title_generation_outbox title
        JOIN thread_input_receipts receipt ON receipt.tenant_id=title.tenant_id
         AND receipt.thread_id=title.thread_id AND receipt.receipt_id=title.source_receipt_id
        WHERE title.tenant_id=$1 AND title.thread_id=$2`,
        [f.tenantScope.tenantId, f.thread.id],
      ),
    );
    expect(jobs.rows).toEqual([{ queued_run_id: command.run.id }]);
  });

  it("输入回执和 dispatch 重放从同一 PG Run 行恢复领域值与 UTC 时间", async () => {
    const f = await serialQueueFixture(`row-roundtrip-${suffix}`);
    const submitted = {
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({
        id: runId(`row-roundtrip-run-${suffix}`),
        thread: f.thread,
        now: f.thread.createdAt,
      }),
      inputText: "Run 行往返",
      attachments: [],
      mode: "follow_up",
      fallbackToFollowUp: false,
      idempotency: { key: "row-roundtrip", requestHash: requestDigest("Run 行往返") },
    } as const;
    const routing = new PgThreadInputRouting(runtime);
    const first = await routing.submit(submitted);
    if (first.outcome !== "accepted" || first.queuedRun === undefined) {
      throw new Error("未创建 follow-up Run");
    }
    const id = first.queuedRun.id;
    const before = await repositories.runs.get(f.tenantScope, id);
    expect(first.queuedRun).toEqual(before?.entity);
    expect(first.receipt).not.toHaveProperty("targetRunId");
    expect(first.receipt).not.toHaveProperty("targetTurnId");
    expect(first.receipt.events[0]).toMatchObject({ kind: "accepted", queuedRunId: id });

    await admin.query(
      `UPDATE "${schema}".runs SET created_at=$3::timestamptz,updated_at=$4::timestamptz
        WHERE tenant_id=$1 AND id=$2`,
      [
        f.tenantScope.tenantId,
        id,
        "2026-01-02 10:00:00.123456+08",
        "2026-01-02 10:00:01.987654+08",
      ],
    );
    const expected = {
      ...first.queuedRun,
      createdAt: "2026-01-02T02:00:00.123Z",
      updatedAt: "2026-01-02T02:00:01.987Z",
    };
    expect((await repositories.runs.get(f.tenantScope, id))?.entity).toEqual(expected);
    await expect(routing.submit(submitted)).resolves.toEqual({
      outcome: "replayed",
      receipt: first.receipt,
      queuedRun: expected,
    });
    await expect(new PgRunDispatchCreation(runtime).replayQueuedRun(submitted)).resolves.toEqual({
      outcome: "replayed",
      entity: expected,
    });
  });

  it("V2 并发 100 次 follow-up 只激活一个 Run，重试不复制 receipt、Run 或 dispatch", async () => {
    const f = await serialQueueFixture(`hundred-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const commands = Array.from({ length: 100 }, (_, index) => {
      const inputText = `串行输入 ${index}`;
      return {
        scope: f.tenantScope,
        run: createRun({ id: runId(`serial-run-${suffix}-${index}`), thread: f.thread, now }),
        thread: f.thread,
        inputText,
        idempotency: {
          key: `serial-key-${suffix}-${index}`,
          requestHash: requestDigest(`${f.thread.id}\u0000${inputText}`),
        },
      } as const;
    });
    const firstCommand = commands[0];
    if (firstCommand === undefined) throw new Error("并发命令 fixture 缺失");
    const results = await Promise.all([
      ...commands.map((command) => creation.createQueuedRun(command)),
      ...Array.from({ length: 10 }, () => creation.createQueuedRun(firstCommand)),
    ]);
    expect(results.filter((result) => result.outcome === "created")).toHaveLength(100);
    expect(results.filter((result) => result.outcome === "replayed")).toHaveLength(10);
    const snapshot = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
      const queue = await client.query<{ queue_sequence: string; state: string; run_id: string }>(
        `SELECT queue_sequence::text,state,run_id FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY thread_follow_up_queue.queue_sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const head = await client.query<{ active_run_id: string }>(
        `SELECT active_run_id FROM thread_execution_heads
          WHERE tenant_id=$1 AND thread_id=$2`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const counts = await client.query<{
        receipts: string;
        execution_inputs: string;
        dispatches: string;
      }>(
        `SELECT
           (SELECT count(*)::text FROM thread_input_receipts
             WHERE tenant_id=$1 AND thread_id=$2) AS receipts,
           (SELECT count(*)::text FROM run_execution_inputs
             WHERE tenant_id=$1 AND thread_id=$2) AS execution_inputs,
           (SELECT count(*)::text FROM run_dispatch_outbox
             WHERE tenant_id=$1 AND thread_id=$2 AND state IN ('ready','claimed')) AS dispatches`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      return { queue: queue.rows, head: head.rows[0], counts: counts.rows[0] };
    });
    expect(snapshot.queue.map((item) => Number(item.queue_sequence))).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    );
    expect(snapshot.queue.filter((item) => item.state === "active")).toHaveLength(1);
    expect(snapshot.queue.filter((item) => item.state === "queued")).toHaveLength(99);
    expect(snapshot.head?.active_run_id).toBe(snapshot.queue[0]?.run_id);
    expect(snapshot.counts).toEqual({ receipts: "100", execution_inputs: "1", dispatches: "1" });

    const initial = await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query(
        `SELECT initial_projection,initial_projection_digest FROM run_execution_inputs
          WHERE tenant_id=$1 AND thread_id=$2`,
        [f.tenantScope.tenantId, f.thread.id],
      ),
    );
    expect(initial.rows).toEqual([
      {
        initial_projection: { schemaVersion: 2, checkpointId: "initial", items: [] },
        initial_projection_digest:
          "ca284337e834847750726f64275672d6c96c139b9b4a2a5cce1718a373e34ab3",
      },
    ]);

    const dispatches = await runDispatchOutbox.claim({
      tenantId: f.tenantScope.tenantId,
      dispatcherId: "serial-hundred-dispatcher",
      limit: 100,
      leaseMilliseconds: 30_000,
    });
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]?.scope.runId).toBe(snapshot.head?.active_run_id);
  });

  it.each([false, true])("排队期间提交新版本，并发领取=%s", async (race) => {
    const f = await serialQueueFixture(`late-bind-${race}-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const firstRun = createRun({ id: runId(`serial-first-${suffix}`), thread: f.thread, now });
    const secondRun = createRun({ id: runId(`serial-second-${suffix}`), thread: f.thread, now });
    for (const [index, run] of [firstRun, secondRun].entries()) {
      const inputText = `延迟绑定输入 ${index + 1}`;
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          run,
          thread: f.thread,
          inputText,
          idempotency: {
            key: `late-bind-key-${suffix}-${index}`,
            requestHash: requestDigest(inputText),
          },
        }),
      ).resolves.toMatchObject({ outcome: "created", entity: { id: run.id } });
    }
    await expect(
      withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(`SELECT 1 FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`, [
          f.tenantScope.tenantId,
          secondRun.id,
        ]),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });

    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "late-bind-dispatcher",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("首个 Run dispatch 缺失");
    expect(dispatch.scope.runId).toBe(firstRun.id);
    const claimed = await persistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "late-bind-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("首个 Run 未取得 writer");
    await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });

    const revision = workspaceRevisionId(`serial-revision-${race}-${suffix}`);
    const manifestDigest = "f".repeat(64);
    const claimNext = () =>
      runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "late-bind-next-dispatcher",
        limit: 10,
        leaseMilliseconds: 30_000,
      });
    await withTenantTransaction(runtime, f.tenantScope, async (client) => {
      await client.query(
        `INSERT INTO workspace_revisions(
           tenant_id,workspace_id,id,thread_id,revision_number,parent_revision_id,
           created_by_run_id,lease_epoch,object_key,digest,created_at
         ) VALUES ($1,$2,$3,$4,1,NULL,$5,$6,NULL,$7,clock_timestamp())`,
        [
          f.tenantScope.tenantId,
          f.workspace.id,
          revision,
          f.thread.id,
          firstRun.id,
          claimed.fence.workspaceLease.epoch,
          manifestDigest,
        ],
      );
      await client.query(
        `INSERT INTO workspace_revision_manifests(
           tenant_id,workspace_id,revision_id,thread_id,schema_version,manifest_digest,
           entry_count,total_bytes
         ) VALUES ($1,$2,$3,$4,1,$5,0,0)`,
        [f.tenantScope.tenantId, f.workspace.id, revision, f.thread.id, manifestDigest],
      );
      await client.query(
        `UPDATE workspaces SET current_revision_number=1,current_revision_id=$3,
             updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND id=$2`,
        [f.tenantScope.tenantId, f.workspace.id, revision],
      );
      await client.query(
        `UPDATE execution_attempts SET current_revision_id=$3,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND attempt_id=$2`,
        [f.tenantScope.tenantId, claimed.snapshot.attempt.attemptId, revision],
      );
      if (race) expect(await claimNext()).toEqual([]);
    });

    const running = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/running`,
      fence: claimed.fence,
      expectedAttemptVersion: 0,
      nextAttemptStatus: "running",
      events: [],
      outbox: [],
    });
    expect(await persistence.mutate(running)).toMatchObject({ outcome: "applied" });
    const finalizing = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/finalizing`,
      fence: claimed.fence,
      expectedAttemptVersion: 1,
      nextAttemptStatus: "finalizing",
      nextStage: "finalizing",
      events: [],
      outbox: [],
    });
    expect(await persistence.mutate(finalizing)).toMatchObject({ outcome: "applied" });
    const terminal = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/terminal`,
      fence: claimed.fence,
      expectedAttemptVersion: 2,
      nextAttemptStatus: "succeeded",
      nextStage: "finished",
      nextRunStatus: "succeeded",
      events: [],
      outbox: [],
      releaseFences: true,
    });
    const [finished, early] = await Promise.all([
      persistence.mutate(terminal),
      race ? claimNext() : Promise.resolve([]),
    ]);
    expect(finished).toMatchObject({
      outcome: "applied",
      run: { status: "succeeded" },
    });

    const handoff = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
      const input = await client.query<{
        base_revision_id: string;
        context_through_sequence: string;
      }>(
        `SELECT base_revision_id,context_through_sequence::text
           FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
        [f.tenantScope.tenantId, secondRun.id],
      );
      const result = await client.query<{
        base_revision_id: string | null;
        result_revision_id: string;
        outcome: string;
        manifest_digest: string;
      }>(
        `SELECT base_revision_id,result_revision_id,outcome,manifest_digest
           FROM run_workspace_results WHERE tenant_id=$1 AND run_id=$2`,
        [f.tenantScope.tenantId, firstRun.id],
      );
      const head = await client.query<{
        active_run_id: string;
        writer_token: string | null;
      }>(
        `SELECT active_run_id,writer_token FROM thread_execution_heads
          WHERE tenant_id=$1 AND thread_id=$2`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      return { input: input.rows[0], result: result.rows[0], head: head.rows[0] };
    });
    expect(handoff.input).toEqual({
      base_revision_id: revision,
      context_through_sequence: "2",
    });
    expect(handoff.result).toEqual({
      base_revision_id: null,
      result_revision_id: revision,
      outcome: "committed",
      manifest_digest: manifestDigest,
    });
    expect(handoff.head).toEqual({ active_run_id: secondRun.id, writer_token: null });
    await expect(
      persistence.inspectAndRenew({ fence: claimed.fence, leaseDurationMs: 30_000 }),
    ).resolves.toEqual({ outcome: "fence_lost" });
    const nextDispatches = early.length ? early : await claimNext();
    expect(nextDispatches.map((item) => item.scope.runId)).toEqual([secondRun.id]);
    const next = nextDispatches[0];
    if (!next) throw new Error("没有后继 dispatch");
    expect(next.scope.baseRevisionId).toBe(revision);
    const request = {
      scope: next.scope as ExecutionScope,
      workerId: "next-writer",
      leaseDurationMs: 30_000,
    };
    if (race) {
      const { baseRevisionId: _oldBase, ...staleScope } = request.scope;
      expect(await persistence.claim({ ...request, scope: staleScope })).toEqual({
        outcome: "scope_mismatch",
      });
    }
    expect(await persistence.claim(request)).toMatchObject({
      outcome: "claimed",
      snapshot: { run: { status: "running" }, attempt: { currentRevisionId: revision } },
    });
  });

  it("Thread Sandbox acquire 遇到已回滚的 SERIALIZABLE 事务时重试完整准备流程", async () => {
    const f = await serialQueueFixture(`sandbox-acquire-retry-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const sandboxPersistence = new PgExecutionPersistence(runtime, {
      threadSandboxSessionReuseEnabled: true,
      threadSandboxHandoffLeaseMs: 30_000,
    });
    const run = createRun({
      id: runId(`sandbox-acquire-retry-${suffix}`),
      thread: f.thread,
      now: isoTimestamp("2099-07-26T00:00:00.000Z"),
    });
    await expect(
      creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText: "Thread Sandbox acquire retry",
        idempotency: {
          key: `sandbox-acquire-retry-key-${suffix}`,
          requestHash: requestDigest("Thread Sandbox acquire retry"),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "sandbox-acquire-retry-dispatcher",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("Thread Sandbox retry dispatch 缺失");
    const claimed = await sandboxPersistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "sandbox-acquire-retry-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Thread Sandbox retry claim 失败");
    await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });

    const injected = withOneSerializationFailure(runtime, "FROM thread_sandbox_sessions");
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      injected.pool,
      fakeThreadSandboxProvider(new FakeSandboxGateway()),
      { pausedRetentionSeconds: 600, transitionWaitMs: 1_000 },
    );
    await expect(
      lifecycle.acquire({
        scope: claimed.fence.scope,
        attemptId: claimed.snapshot.attempt.attemptId,
        owner: "sandbox-acquire-retry-worker",
        leaseDurationMs: 30_000,
        signal: new AbortController().signal,
        requiresResourceFilesystem: true,
      }),
    ).resolves.toMatchObject({
      outcome: "ready",
      source: "cold_created",
      resourceFilesystemMounted: true,
      requiresMaterialization: true,
    });
    expect(injected.rejectionCount()).toBe(1);
  });

  it.each(["pause", "kill"] as const)(
    "阶段 5 并发 handoff 与绑定配置的 %s 终态策略",
    async (idleAction) => {
      const caseSuffix = `${suffix}-${idleAction}`;
      const f = await serialQueueFixture(`sandbox-session-${caseSuffix}`);
      const creation = new PgRunDispatchCreation(runtime);
      const sandboxPersistence = new PgExecutionPersistence(runtime, {
        threadSandboxSessionReuseEnabled: true,
        threadSandboxHandoffLeaseMs: 30_000,
      });
      const gateway = new FakeSandboxGateway();
      const lifecycle = new PgThreadSandboxSessionLifecycle(
        runtime,
        fakeThreadSandboxProvider(gateway),
        { pausedRetentionSeconds: 600, transitionWaitMs: 1_000 },
      );
      const now = isoTimestamp("2099-07-26T00:00:00.000Z");
      const runA = createRun({ id: runId(`sandbox-a-${caseSuffix}`), thread: f.thread, now });
      const runB = createRun({ id: runId(`sandbox-b-${caseSuffix}`), thread: f.thread, now });
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          run: runA,
          thread: f.thread,
          inputText: "Sandbox Session 输入 1",
          idempotency: {
            key: `sandbox-session-key-${caseSuffix}-0`,
            requestHash: requestDigest("Sandbox Session 输入 1"),
          },
        }),
      ).resolves.toMatchObject({ outcome: "created" });

      const dispatchA = (
        await runDispatchOutbox.claim({
          tenantId: f.tenantScope.tenantId,
          dispatcherId: "sandbox-session-dispatcher-a",
          limit: 10,
          leaseMilliseconds: 30_000,
        })
      )[0];
      if (dispatchA === undefined) throw new Error("Run A dispatch 缺失");
      const claimedA = await sandboxPersistence.claim({
        scope: dispatchA.scope as ExecutionScope,
        workerId: "sandbox-session-worker-a",
        leaseDurationMs: 30_000,
      });
      if (claimedA.outcome !== "claimed") throw new Error("Run A claim 失败");
      await runDispatchOutbox.acknowledge({ claim: dispatchA, outcome: "dispatched" });
      const acquiredA = await lifecycle.acquire({
        scope: claimedA.fence.scope,
        attemptId: claimedA.snapshot.attempt.attemptId,
        owner: "sandbox-session-worker-a",
        leaseDurationMs: 30_000,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      });
      if (acquiredA.outcome !== "ready") throw new Error("Run A Sandbox acquire 失败");
      expect(acquiredA).toMatchObject({ source: "cold_created", requiresMaterialization: true });
      expect(acquiredA.resourceFilesystemMounted).toBe(false);
      await expect(
        lifecycle.attestMaterialized({
          scope: claimedA.fence.scope,
          attemptId: claimedA.snapshot.attempt.attemptId,
          lease: acquiredA.lease,
        }),
      ).resolves.toBe("attested");

      const revision = workspaceRevisionId(`sandbox-revision-${caseSuffix}`);
      const manifestDigest = "e".repeat(64);
      await withTenantTransaction(runtime, f.tenantScope, async (client) => {
        await client.query(
          `INSERT INTO workspace_revisions(
           tenant_id,workspace_id,id,thread_id,revision_number,parent_revision_id,
           created_by_run_id,lease_epoch,object_key,digest,created_at
         ) VALUES ($1,$2,$3,$4,1,NULL,$5,$6,NULL,$7,clock_timestamp())`,
          [
            f.tenantScope.tenantId,
            f.workspace.id,
            revision,
            f.thread.id,
            runA.id,
            claimedA.fence.workspaceLease.epoch,
            manifestDigest,
          ],
        );
        await client.query(
          `INSERT INTO workspace_revision_manifests(
           tenant_id,workspace_id,revision_id,thread_id,schema_version,manifest_digest,
           entry_count,total_bytes
         ) VALUES ($1,$2,$3,$4,1,$5,0,0)`,
          [f.tenantScope.tenantId, f.workspace.id, revision, f.thread.id, manifestDigest],
        );
        await client.query(
          `UPDATE workspaces SET current_revision_number=1,current_revision_id=$3,
             updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND id=$2`,
          [f.tenantScope.tenantId, f.workspace.id, revision],
        );
        await client.query(
          `UPDATE execution_attempts SET current_revision_id=$3,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND attempt_id=$2`,
          [f.tenantScope.tenantId, claimedA.snapshot.attempt.attemptId, revision],
        );
      });

      expect(
        await sandboxPersistence.mutate(
          signed({
            idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/running-sandbox`,
            fence: claimedA.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await sandboxPersistence.mutate(
          signed({
            idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/finalizing-sandbox`,
            fence: claimedA.fence,
            expectedAttemptVersion: 1,
            nextAttemptStatus: "finalizing",
            nextStage: "finalizing",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      const terminalACommand = signed({
        idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/terminal-sandbox`,
        fence: claimedA.fence,
        expectedAttemptVersion: 2,
        nextAttemptStatus: "succeeded",
        nextStage: "finished",
        nextRunStatus: "succeeded",
        events: [],
        outbox: [],
        releaseFences: true,
        threadSandboxTerminal: {
          schemaVersion: 1,
          sessionId: acquiredA.lease.sessionId,
          generation: acquiredA.lease.generation,
          leaseId: acquiredA.lease.leaseId,
          leaseToken: acquiredA.lease.leaseToken,
        },
      });
      const [terminalA, queuedB] = await Promise.all([
        sandboxPersistence.mutate(terminalACommand),
        creation.createQueuedRun({
          scope: f.tenantScope,
          run: runB,
          thread: f.thread,
          inputText: "Sandbox Session 输入 2",
          idempotency: {
            key: `sandbox-session-key-${caseSuffix}-1`,
            requestHash: requestDigest("Sandbox Session 输入 2"),
          },
        }),
      ]);
      expect(queuedB).toMatchObject({ outcome: "created" });
      if (terminalA.outcome !== "applied") throw new Error("Run A terminal 失败");
      const firstSandboxReceipt = terminalA.receipt.threadSandbox;
      if (firstSandboxReceipt === undefined) throw new Error("Run A Sandbox terminal receipt 缺失");
      expect(["handed_off", "effect_pending"]).toContain(firstSandboxReceipt.outcome);

      const handoffState = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
        const session = await client.query<{
          state: string;
          materialized_revision_id: string | null;
          materialization_attested: boolean;
        }>(
          `SELECT state,materialized_revision_id,materialization_attested
           FROM thread_sandbox_sessions WHERE tenant_id=$1 AND session_id=$2`,
          [f.tenantScope.tenantId, acquiredA.lease.sessionId],
        );
        const leases = await client.query<{
          run_id: string | null;
          attempt_id: string | null;
          active_count: string;
        }>(
          `SELECT min(run_id) AS run_id,min(attempt_id) AS attempt_id,count(*)::text AS active_count
           FROM thread_sandbox_leases
          WHERE tenant_id=$1 AND session_id=$2 AND released_at IS NULL`,
          [f.tenantScope.tenantId, acquiredA.lease.sessionId],
        );
        const queue = await client.query<{ active_count: string }>(
          `SELECT count(*)::text AS active_count FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 AND state='active'`,
          [f.tenantScope.tenantId, f.thread.id],
        );
        return { session: session.rows[0], leases: leases.rows[0], queue: queue.rows[0] };
      });
      expect(handoffState.session).toEqual({
        state: firstSandboxReceipt.outcome === "handed_off" ? "running" : "pausing",
        materialized_revision_id: revision,
        materialization_attested: true,
      });
      expect(handoffState.leases).toEqual(
        firstSandboxReceipt.outcome === "handed_off"
          ? { run_id: runB.id, attempt_id: null, active_count: "1" }
          : { run_id: null, attempt_id: null, active_count: "0" },
      );
      expect(handoffState.queue?.active_count).toBe("1");
      if (firstSandboxReceipt.outcome === "effect_pending") {
        await expect(
          lifecycle.completeTerminalEffect({
            scope: claimedA.fence.scope,
            session: acquiredA.session,
            receipt: firstSandboxReceipt,
          }),
        ).resolves.toBe("settled");
      }

      const dispatchB = (
        await runDispatchOutbox.claim({
          tenantId: f.tenantScope.tenantId,
          dispatcherId: "sandbox-session-dispatcher-b",
          limit: 10,
          leaseMilliseconds: 30_000,
        })
      )[0];
      if (dispatchB === undefined) throw new Error("Run B dispatch 缺失");
      expect(dispatchB.scope.baseRevisionId).toBe(revision);
      const claimedB = await sandboxPersistence.claim({
        scope: dispatchB.scope as ExecutionScope,
        workerId: "sandbox-session-worker-b",
        leaseDurationMs: 30_000,
      });
      if (claimedB.outcome !== "claimed") throw new Error("Run B claim 失败");
      await runDispatchOutbox.acknowledge({ claim: dispatchB, outcome: "dispatched" });
      const acquiredB = await lifecycle.acquire({
        scope: claimedB.fence.scope,
        attemptId: claimedB.snapshot.attempt.attemptId,
        owner: "sandbox-session-worker-b",
        leaseDurationMs: 30_000,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      });
      if (acquiredB.outcome !== "ready") throw new Error("Run B Sandbox acquire 失败");
      expect(acquiredB).toMatchObject({
        source: firstSandboxReceipt.outcome === "handed_off" ? "running_handoff" : "paused_resumed",
        requiresMaterialization: false,
        resourceFilesystemMounted: false,
        session: { providerSandboxId: acquiredA.session.providerSandboxId },
        lease: { sessionId: acquiredA.lease.sessionId, generation: acquiredA.lease.generation },
      });
      expect(gateway.sandboxes.size).toBe(1);
      await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(
          `UPDATE thread_sandbox_leases
            SET expires_at=clock_timestamp()+interval '100 milliseconds',updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND session_id=$2 AND lease_id=$3 AND released_at IS NULL`,
          [f.tenantScope.tenantId, acquiredB.lease.sessionId, acquiredB.lease.leaseId],
        ),
      );
      const renewedB = await sandboxPersistence.inspectAndRenew({
        fence: claimedB.fence,
        leaseDurationMs: 30_000,
      });
      if (renewedB.outcome !== "active") throw new Error("Run B heartbeat 续租失败");
      await expect(
        withTenantTransaction(runtime, f.tenantScope, (client) =>
          client.query<{ lease_renewed: boolean }>(
            `SELECT expires_at > clock_timestamp()+interval '20 seconds' AS lease_renewed
             FROM thread_sandbox_leases
            WHERE tenant_id=$1 AND session_id=$2 AND lease_id=$3 AND released_at IS NULL`,
            [f.tenantScope.tenantId, acquiredB.lease.sessionId, acquiredB.lease.leaseId],
          ),
        ),
      ).resolves.toMatchObject({ rows: [{ lease_renewed: true }] });
      const otherTenant = await serialQueueFixture(`sandbox-other-tenant-${caseSuffix}`);
      const crossTenantReplay = await withTenantTransaction(
        runtime,
        otherTenant.tenantScope,
        (client) =>
          client.query(
            `SELECT session_id FROM thread_sandbox_sessions WHERE provider_sandbox_id=$1`,
            [acquiredA.session.providerSandboxId],
          ),
      );
      expect(crossTenantReplay.rowCount).toBe(0);

      expect(
        await sandboxPersistence.mutate(
          signed({
            idempotencyKey: `${claimedB.snapshot.attempt.attemptId}/running-sandbox`,
            fence: renewedB.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await sandboxPersistence.mutate(
          signed({
            idempotencyKey: `${claimedB.snapshot.attempt.attemptId}/finalizing-sandbox`,
            fence: renewedB.fence,
            expectedAttemptVersion: 1,
            nextAttemptStatus: "finalizing",
            nextStage: "finalizing",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      // 为已有测试实例补齐托管绑定夹具，单独验证终态事务读取的策略与默认值不同。
      const profileRevision = idleAction === "pause" ? 700001 : 700002;
      const configuration = {
        providerKey: "cube",
        displayName: "测试沙箱",
        endpoint: "http://cube.example.test",
        credentialConfigured: false,
        policy: {
          templateId: "test-template",
          sessionTtlSeconds: 300,
          operationTimeoutMs: 30000,
          lifecycleTimeoutMs: 30000,
          pausedRetentionSeconds: 123,
          idleAction,
        },
      };
      await migrator.query(
        "INSERT INTO sandbox_provider_profiles(provider_key,revision,configuration,created_by) VALUES('cube',$1,$2,$3)",
        [profileRevision, configuration, f.user.id],
      );
      await migrator.query(
        "INSERT INTO sandbox_routing_revisions(revision,mode,created_by) VALUES($1,'single',$2)",
        [profileRevision, f.user.id],
      );
      await migrator.query(
        "INSERT INTO sandbox_routing_targets(routing_revision,provider_key,profile_revision,weight) VALUES($1,'cube',$1,1)",
        [profileRevision],
      );
      await migrator.query(
        "INSERT INTO sandbox_configuration_bindings(tenant_id,registry_id,routing_revision,provider_key,profile_revision) VALUES($1,$2,$3,'cube',$3)",
        [f.tenantScope.tenantId, acquiredB.session.registryId, profileRevision],
      );
      const terminalB = await sandboxPersistence.mutate(
        signed({
          idempotencyKey: `${claimedB.snapshot.attempt.attemptId}/terminal-sandbox`,
          fence: renewedB.fence,
          expectedAttemptVersion: 2,
          nextAttemptStatus: "succeeded",
          nextStage: "finished",
          nextRunStatus: "succeeded",
          events: [],
          outbox: [],
          releaseFences: true,
          threadSandboxTerminal: {
            schemaVersion: 1,
            sessionId: acquiredB.lease.sessionId,
            generation: acquiredB.lease.generation,
            leaseId: acquiredB.lease.leaseId,
            leaseToken: acquiredB.lease.leaseToken,
          },
        }),
      );
      if (terminalB.outcome !== "applied") throw new Error("Run B terminal 失败");
      const pauseReceipt = terminalB.receipt.threadSandbox;
      if (pauseReceipt?.outcome !== "effect_pending") throw new Error("pause intent 缺失");
      await expect(
        withTenantTransaction(runtime, f.tenantScope, async (client) => {
          const session = await client.query<{ state: string; current_effect_id: string | null }>(
            `SELECT state,current_effect_id FROM thread_sandbox_sessions
            WHERE tenant_id=$1 AND session_id=$2`,
            [f.tenantScope.tenantId, acquiredB.lease.sessionId],
          );
          const lease = await client.query<{ active_count: string }>(
            `SELECT count(*)::text AS active_count FROM thread_sandbox_leases
            WHERE tenant_id=$1 AND session_id=$2 AND released_at IS NULL`,
            [f.tenantScope.tenantId, acquiredB.lease.sessionId],
          );
          return { session: session.rows[0], activeLeases: lease.rows[0]?.active_count };
        }),
      ).resolves.toEqual({
        session: { state: "pausing", current_effect_id: pauseReceipt.effectId },
        activeLeases: "0",
      });
      await expect(
        lifecycle.completeTerminalEffect({
          scope: renewedB.fence.scope,
          session: acquiredB.session,
          receipt: pauseReceipt,
        }),
      ).resolves.toBe("settled");
      expect(pauseReceipt.effectKind).toBe(idleAction === "pause" ? "pause" : "terminate");
      await expect(gateway.inspect(acquiredB.session.providerSandboxId)).resolves.toBe(
        idleAction === "pause" ? "paused" : "not_found",
      );
      const stored = await withTenantTransaction(runtime, f.tenantScope, async (client) =>
        client.query<{ state: string; retention: string }>(
          "SELECT state,extract(epoch FROM retention_expires_at-paused_at)::text AS retention FROM thread_sandbox_sessions WHERE tenant_id=$1 AND session_id=$2",
          [f.tenantScope.tenantId, acquiredB.lease.sessionId],
        ),
      );
      expect(stored.rows[0]?.state).toBe(idleAction === "pause" ? "paused" : "terminated");
      if (idleAction === "pause") expect(Number(stored.rows[0]?.retention)).toBeCloseTo(123, 1);
      await migrator.query("DELETE FROM sandbox_configuration_bindings WHERE routing_revision=$1", [
        profileRevision,
      ]);
      await migrator.query("DELETE FROM sandbox_routing_targets WHERE routing_revision=$1", [
        profileRevision,
      ]);
      await migrator.query("DELETE FROM sandbox_routing_revisions WHERE revision=$1", [
        profileRevision,
      ]);
      await migrator.query(
        "DELETE FROM sandbox_provider_profiles WHERE provider_key='cube' AND revision=$1",
        [profileRevision],
      );
    },
  );

  it("Thread Sandbox 的附件能力升级会退役无挂载 Session 并冷建新 generation", async () => {
    const f = await serialQueueFixture(`sandbox-capability-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const sandboxPersistence = new PgExecutionPersistence(runtime, {
      threadSandboxSessionReuseEnabled: true,
      threadSandboxHandoffLeaseMs: 30_000,
    });
    const gateway = new FakeSandboxGateway();
    const requirements: boolean[] = [];
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      runtime,
      fakeThreadSandboxProvider(gateway, requirements),
      { pausedRetentionSeconds: 600, transitionWaitMs: 1_000 },
    );
    const run = createRun({
      id: runId(`sandbox-capability-run-${suffix}`),
      thread: f.thread,
      now: isoTimestamp("2099-07-26T00:00:00.000Z"),
    });
    await expect(
      creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText: "Thread Sandbox capability upgrade",
        idempotency: {
          key: `sandbox-capability-key-${suffix}`,
          requestHash: requestDigest("Thread Sandbox capability upgrade"),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "sandbox-capability-dispatcher",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("capability dispatch 缺失");
    const claimed = await sandboxPersistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "sandbox-capability-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("capability claim 失败");
    await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });

    const first = await lifecycle.acquire({
      scope: claimed.fence.scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      owner: "sandbox-capability-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    if (first.outcome !== "ready") throw new Error("首次 capability acquire 失败");
    await expect(
      lifecycle.attestMaterialized({
        scope: claimed.fence.scope,
        attemptId: claimed.snapshot.attempt.attemptId,
        lease: first.lease,
      }),
    ).resolves.toBe("attested");
    await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query(
        `UPDATE thread_sandbox_leases
            SET released_at=clock_timestamp(),updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND session_id=$2 AND lease_id=$3 AND released_at IS NULL`,
        [f.tenantScope.tenantId, first.lease.sessionId, first.lease.leaseId],
      ),
    );

    const upgraded = await lifecycle.acquire({
      scope: claimed.fence.scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      owner: "sandbox-capability-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: true,
    });
    if (upgraded.outcome !== "ready") throw new Error("升级 capability acquire 失败");

    expect(requirements).toEqual([false, true]);
    expect(upgraded).toMatchObject({
      source: "cold_created",
      resourceFilesystemMounted: true,
      lease: { generation: first.lease.generation + 1 },
    });
    expect(upgraded.session.providerSandboxId).not.toBe(first.session.providerSandboxId);
    const sessions = await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query<{
        generation: string;
        resource_filesystem_mounted: boolean;
        state: string;
      }>(
        `SELECT generation::text,resource_filesystem_mounted,state
           FROM thread_sandbox_sessions
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY generation`,
        [f.tenantScope.tenantId, f.thread.id],
      ),
    );
    expect(sessions.rows).toEqual([
      { generation: "1", resource_filesystem_mounted: false, state: "terminated" },
      { generation: "2", resource_filesystem_mounted: true, state: "running" },
    ]);
  });

  it("隔离旧 ResourceFS generation，并在远端恢复期间策略变化时禁止交付旧 Session", async () => {
    const f = await serialQueueFixture(`sandbox-policy-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const run = createRun({
      id: runId(`sandbox-policy-run-${suffix}`),
      thread: f.thread,
      now: isoTimestamp("2099-07-26T00:00:00.000Z"),
    });
    await creation.createQueuedRun({
      scope: f.tenantScope,
      run,
      thread: f.thread,
      inputText: "Sandbox policy",
      idempotency: {
        key: `sandbox-policy-key-${suffix}`,
        requestHash: requestDigest("Sandbox policy"),
      },
    });
    const [dispatch] = await runDispatchOutbox.claim({
      tenantId: f.tenantScope.tenantId,
      dispatcherId: "sandbox-policy-dispatcher",
      limit: 1,
      leaseMilliseconds: 30_000,
    });
    if (!dispatch) throw new Error("Sandbox policy dispatch 缺失");
    const claimed = await persistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "sandbox-policy-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Sandbox policy claim 失败");
    const gateway = new FakeSandboxGateway();
    const fakeProvider = fakeThreadSandboxProvider(gateway);
    const connect = vi.fn(fakeProvider.connect);
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      runtime,
      { ...fakeProvider, connect },
      {
        pausedRetentionSeconds: 600,
        transitionWaitMs: 1_000,
        historyFilesystemEnabled: true,
      },
    );
    const input = {
      scope: claimed.fence.scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      owner: "sandbox-policy-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: true,
    };
    const acquire = async () => {
      const result = await lifecycle.acquire(input);
      if (result.outcome !== "ready") throw new Error(`Sandbox policy acquire ${result.outcome}`);
      return result;
    };
    const volumes = new PgSandboxResourceVolumes(runtime);
    const firstVolume = await volumes.register(input.scope, true);
    await expect(volumes.resolve(firstVolume)).resolves.toEqual({
      tenantId: input.scope.tenantId,
      threadId: input.scope.threadId,
      cloudDrive: true,
      historyEnabled: true,
    });
    await expect(
      volumes.register({ ...input.scope, threadId: threadId("different-thread") }, true),
    ).rejects.toThrow("Run 范围无效");
    const otherTenant = await serialQueueFixture(`scope-other-${suffix}`);
    await withTenantTransaction(runtime, otherTenant.tenantScope, async (client) => {
      await client.query("SELECT set_config('app.resource_volume_name',$1,true)", [firstVolume]);
      const denied = await client.query("SELECT 1 FROM sandbox_resource_volumes WHERE name=$1", [
        firstVolume,
      ]);
      expect(denied.rowCount).toBe(0);
    });
    const first = await acquire();
    await admin.query(
      `UPDATE "${schema}".thread_sandbox_sessions SET resource_policy_key=NULL
        WHERE tenant_id=$1 AND session_id=$2`,
      [f.tenantScope.tenantId, first.lease.sessionId],
    );
    const second = await acquire();
    expect(second.lease.generation).toBe(first.lease.generation + 1);
    expect(connect).not.toHaveBeenCalled();
    await expect(lifecycle.attestMaterialized({ ...input, lease: second.lease })).resolves.toBe(
      "attested",
    );
    try {
      connect.mockImplementationOnce(async (request) => {
        // 即使开关在远端操作返回前恢复为原值，旧策略 generation 也不能恢复可用。
        await admin.query(
          `UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false,sandbox_resource_generation=sandbox_resource_generation+1`,
        );
        await admin.query(
          `UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true,sandbox_resource_generation=sandbox_resource_generation+1`,
        );
        return fakeProvider.connect(request);
      });
      const third = await acquire();
      await expect(volumes.resolve(firstVolume)).resolves.toBeUndefined();
      const replacement = await volumes.register(input.scope, true);
      expect(replacement).not.toBe(firstVolume);
      await expect(volumes.resolve(replacement)).resolves.toMatchObject({
        threadId: input.scope.threadId,
      });
      expect(third.lease.generation).toBe(second.lease.generation + 1);
      expect(connect).toHaveBeenCalledTimes(1);
      const facts = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(
          `SELECT session.generation::text,session.state,effect.effect_kind,effect.state AS effect_state
           FROM thread_sandbox_sessions session
           LEFT JOIN sandbox_lifecycle_effects effect
             ON (effect.tenant_id,effect.effect_id)=(session.tenant_id,session.current_effect_id)
          WHERE session.tenant_id=$1 AND session.thread_id=$2 ORDER BY session.generation`,
          [f.tenantScope.tenantId, f.thread.id],
        ),
      );
      expect(facts.rows).toEqual([
        { generation: "1", state: "unknown", effect_kind: "terminate", effect_state: "pending" },
        { generation: "2", state: "unknown", effect_kind: "terminate", effect_state: "pending" },
        { generation: "3", state: "running", effect_kind: null, effect_state: null },
      ]);
    } finally {
      await admin.query(
        `UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true,sandbox_resource_generation=sandbox_resource_generation+1`,
      );
    }
  });

  it("0087 约束放行 :browser=1 策略键（含停用市场摘要）并在切换浏览器能力时隔离 generation", async () => {
    const f = await serialQueueFixture(`sandbox-browser-policy-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const run = createRun({
      id: runId(`sandbox-browser-policy-run-${suffix}`),
      thread: f.thread,
      now: isoTimestamp("2099-07-26T00:05:00.000Z"),
    });
    await creation.createQueuedRun({
      scope: f.tenantScope,
      run,
      thread: f.thread,
      inputText: "Sandbox browser policy",
      idempotency: {
        key: `sandbox-browser-policy-key-${suffix}`,
        requestHash: requestDigest("Sandbox browser policy"),
      },
    });
    const [dispatch] = await runDispatchOutbox.claim({
      tenantId: f.tenantScope.tenantId,
      dispatcherId: "sandbox-browser-policy-dispatcher",
      limit: 1,
      leaseMilliseconds: 30_000,
    });
    if (!dispatch) throw new Error("Sandbox browser policy dispatch 缺失");
    const claimed = await persistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "sandbox-browser-policy-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Sandbox browser policy claim 失败");
    const gateway = new FakeSandboxGateway();
    const fakeProvider = fakeThreadSandboxProvider(gateway);
    const create = vi.fn(fakeProvider.create);
    const connect = vi.fn(fakeProvider.connect);
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      runtime,
      { ...fakeProvider, create, connect },
      {
        pausedRetentionSeconds: 600,
        transitionWaitMs: 1_000,
        historyFilesystemEnabled: true,
      },
    );
    const baseInput = {
      scope: claimed.fence.scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      owner: "sandbox-browser-policy-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: true,
    };
    const acquire = async (requiresBrowser: boolean) => {
      const result = await lifecycle.acquire({
        ...baseInput,
        ...(requiresBrowser ? { requiresBrowser: true } : {}),
      });
      if (result.outcome !== "ready") {
        throw new Error(`Sandbox browser policy acquire ${result.outcome}`);
      }
      return result;
    };

    try {
      // 1. 开启 skill_center 时：snapshot-v1:1:<gen>:browser=1 可正常写入并被同策略复用
      const first = await acquire(true);
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ requiresBrowser: true }));
      await expect(
        lifecycle.attestMaterialized({ ...baseInput, lease: first.lease }),
      ).resolves.toBe("attested");

      const reused = await acquire(true);
      expect(reused.lease.generation).toBe(first.lease.generation);
      expect(create).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);

      // 2. 停用 skill_center 时：snapshot-v1:1:<gen>:<64hex>:browser=1 同样通过 CHECK 约束
      await admin.query(
        `UPDATE "${schema}".user_app_feature_settings SET skill_center=false,sandbox_resource_generation=sandbox_resource_generation+1`,
      );
      const withSkillDigest = await acquire(true);
      expect(withSkillDigest.lease.generation).toBe(first.lease.generation + 1);
      expect(create).toHaveBeenCalledTimes(2);
      expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ requiresBrowser: true }));

      // 3. 切回非浏览器能力时：隔离到新 generation 且不再携带 :browser=1
      const nonBrowser = await acquire(false);
      expect(nonBrowser.lease.generation).toBe(withSkillDigest.lease.generation + 1);
      expect(create).toHaveBeenCalledTimes(3);
      expect(create.mock.calls[2]?.[0].requiresBrowser).toBeUndefined();

      const rows = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query<{ generation: string; resource_policy_key: string | null }>(
          `SELECT generation::text, resource_policy_key
             FROM thread_sandbox_sessions
            WHERE tenant_id=$1 AND thread_id=$2
            ORDER BY generation`,
          [f.tenantScope.tenantId, f.thread.id],
        ),
      );
      expect(rows.rows).toHaveLength(3);
      expect(rows.rows[0]?.resource_policy_key).toMatch(/^snapshot-v1:1:\d+:browser=1$/u);
      expect(rows.rows[1]?.resource_policy_key).toMatch(
        /^snapshot-v1:1:\d+:[0-9a-f]{64}:browser=1$/u,
      );
      expect(rows.rows[2]?.resource_policy_key).toMatch(/^snapshot-v1:1:\d+:[0-9a-f]{64}$/u);

      // 4. 非法后缀仍被 CHECK 约束拒绝
      await expect(
        admin.query(
          `UPDATE "${schema}".thread_sandbox_sessions
              SET resource_policy_key='snapshot-v1:1:0:browser=2'
            WHERE tenant_id=$1 AND session_id=$2`,
          [f.tenantScope.tenantId, nonBrowser.lease.sessionId],
        ),
      ).rejects.toThrow(/thread_sandbox_sessions_resource_policy_key_check/u);
    } finally {
      await admin.query(
        `UPDATE "${schema}".user_app_feature_settings SET skill_center=true,sandbox_resource_generation=sandbox_resource_generation+1`,
      );
    }
  });

  it.each(["pending", "expired", "submitted"] as const)(
    "关闭记忆将 %s 任务收尾为 skipped，释放租户租约并立即领取新 Run",
    async (initialState) => {
      const base = await serialQueueFixture(`memory-skip-${initialState}-${suffix}`);
      const sourceRun = createRun({
        id: runId(`memory-source-${initialState}-${suffix}`),
        thread: base.thread,
        now: isoTimestamp("2099-07-26T00:00:00.000Z"),
      });
      const f = {
        ...base,
        scope: {
          tenantId: base.tenantScope.tenantId,
          threadId: base.thread.id,
          runId: sourceRun.id,
          rootRunId: sourceRun.id,
          workspaceId: base.workspace.id,
        },
      };
      const creation = new PgRunDispatchCreation(runtime);
      const memoryPersistence = new PgExecutionPersistence(runtime, {
        memoryIngestionEnabled: true,
      });
      await creation.createQueuedRun({
        scope: f.tenantScope,
        run: sourceRun,
        thread: f.thread,
        inputText: "生成记忆关闭回归的来源消息",
        idempotency: { key: `memory-source-${initialState}`, requestHash: requestDigest("source") },
      });
      const sourceDispatch = (
        await runDispatchOutbox.claim({
          tenantId: f.scope.tenantId,
          dispatcherId: "memory-fixture-dispatcher",
          limit: 1,
          leaseMilliseconds: 30_000,
        })
      )[0];
      if (sourceDispatch === undefined) throw new Error("记忆来源 dispatch 缺失");
      const runClaim = await memoryPersistence.claim({
        scope: f.scope,
        workerId: "memory-fixture-worker",
        leaseDurationMs: 30_000,
      });
      if (runClaim.outcome !== "claimed") throw new Error("记忆来源 Attempt 缺失");
      expect(
        await memoryPersistence.mutate(
          signed({
            idempotencyKey: `${runClaim.snapshot.attempt.attemptId}/running`,
            fence: runClaim.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await memoryPersistence.mutate(
          signed({
            idempotencyKey: `${runClaim.snapshot.attempt.attemptId}/finalizing`,
            fence: runClaim.fence,
            expectedAttemptVersion: 1,
            nextAttemptStatus: "finalizing",
            nextStage: "finalizing",
            events: [],
            outbox: [],
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await memoryPersistence.mutate(
          signed({
            idempotencyKey: `${runClaim.snapshot.attempt.attemptId}/terminal`,
            fence: runClaim.fence,
            expectedAttemptVersion: 2,
            nextAttemptStatus: "succeeded",
            nextStage: "finished",
            nextRunStatus: "succeeded",
            releaseFences: true,
            events: [],
            outbox: [],
            threadContextAppend: {
              schemaVersion: 1,
              idempotencyKey: `${runClaim.snapshot.attempt.attemptId}/context/terminal`,
              entries: (
                [
                  {
                    kind: "workspace_unchanged",
                    value: { outcome: "unchanged", revisionId: null },
                  },
                  { kind: "run_terminal", value: { status: "succeeded" } },
                ] as const
              ).map(({ kind, value }) => ({
                entryId: `${runClaim.snapshot.attempt.attemptId}/${kind}`,
                kind,
                body: {
                  storage: "inline" as const,
                  value,
                  sha256: digestCanonical(value),
                  size: Buffer.byteLength(JSON.stringify(value), "utf8"),
                },
              })),
            },
          }),
        ),
      ).toMatchObject({ outcome: "applied", run: { status: "succeeded" } });
      await runDispatchOutbox.acknowledge({ claim: sourceDispatch, outcome: "terminal" });
      const store = new PgMemoryIngestionStore(runtime, {} as BlobStore);
      const claim = await store.claimNext({
        tenantId: f.scope.tenantId,
        workerId: "memory-old-worker",
        leaseMs: 30_000,
      });
      if (claim === undefined) throw new Error("记忆任务缺失");
      await expect(store.complete(claim)).rejects.toThrow("记忆成功必须具有 Provider 事件");
      // 直接走数据库验证 succeeded 约束仍在，不能通过放宽成功语义修复关闭分支。
      await expect(
        withTenantTransaction(runtime, f.scope, (client) =>
          client.query(
            `UPDATE memory_ingestion_outbox SET state='succeeded',completed_at=clock_timestamp(),
               claim_token=NULL,claimed_by=NULL,claim_expires_at=NULL
             WHERE tenant_id=$1 AND run_id=$2`,
            [f.scope.tenantId, f.scope.runId],
          ),
        ),
      ).rejects.toMatchObject({ code: "23514" });
      const eventId = "ba2763d6-284d-4d01-b5ca-cac9f98d99db";
      if (initialState === "submitted") {
        await store.submitted(claim, { eventId, status: "PENDING" });
      }
      await withTenantTransaction(runtime, f.scope, (client) =>
        client.query(
          initialState === "expired"
            ? `UPDATE memory_ingestion_outbox SET claim_expires_at=clock_timestamp()-interval '1 second'
                 WHERE tenant_id=$1 AND run_id=$2`
            : `UPDATE memory_ingestion_outbox SET state=$3,claim_token=NULL,claimed_by=NULL,
                 claim_expires_at=NULL,next_attempt_at=clock_timestamp()
                 WHERE tenant_id=$1 AND run_id=$2`,
          initialState === "expired"
            ? [f.scope.tenantId, f.scope.runId]
            : [f.scope.tenantId, f.scope.runId, initialState],
        ),
      );
      const assignment = {
        tenantId: f.scope.tenantId,
        workerId: "memory-maintenance-worker",
        generation: 1,
        claimToken: randomUUID(),
      };
      await workerCoordinator.query(
        `UPDATE worker_tenant_assignments SET state='claimed',generation=$2,claim_token=$3,
           claimed_by=$4,lease_expires_at=clock_timestamp()+interval '5 minutes'
         WHERE tenant_id=$1`,
        [assignment.tenantId, assignment.generation, assignment.claimToken, assignment.workerId],
      );
      const consumer = new MemoryIngestionConsumer(
        store,
        { resolve: async () => undefined },
        "memory-maintenance-worker",
        30_000,
        5,
        1_000,
        2_000,
      );
      await performWorkerMaintenance({
        recoverResourceBlobs: async () => ({ claimed: 0, converged: 0 }),
        drainMemory: () => consumer.drainTenant(f.scope.tenantId),
        drainScheduledTasks: async () => undefined,
        resourceBlobBatchLimit: 16,
      });
      expect(await store.skip(claim)).toBe(false);
      expect(await consumer.drainTenant(f.scope.tenantId)).toBe(0);
      expect(await workerTenantAssignments.settle(assignment)).toBe(true);
      const state = await withTenantTransaction(runtime, f.scope, (client) =>
        client.query(
          `SELECT state,provider_event_id,submitted_at,completed_at,claim_token,claim_expires_at,
                  claim_generation::text FROM memory_ingestion_outbox WHERE tenant_id=$1 AND run_id=$2`,
          [f.scope.tenantId, f.scope.runId],
        ),
      );
      expect(state.rows[0]).toMatchObject({
        state: "skipped",
        provider_event_id: initialState === "submitted" ? eventId : null,
        submitted_at: initialState === "submitted" ? expect.any(Date) : null,
        completed_at: expect.any(Date),
        claim_token: null,
        claim_expires_at: null,
        claim_generation: "2",
      });
      const settled = await workerCoordinator.query(
        "SELECT state,lease_expires_at FROM worker_tenant_assignments WHERE tenant_id=$1",
        [f.scope.tenantId],
      );
      expect(settled.rows[0]).toEqual({ state: "idle", lease_expires_at: null });
      const nextRun = createRun({
        id: runId(`memory-next-${initialState}-${suffix}`),
        thread: f.thread,
        now: isoTimestamp("2099-07-26T00:00:00.000Z"),
      });
      await creation.createQueuedRun({
        scope: { tenantId: tenantId(f.scope.tenantId), userId: f.user.id },
        run: nextRun,
        thread: f.thread,
        inputText: "验证记忆关闭后的调度",
        idempotency: { key: `memory-next-${initialState}`, requestHash: requestDigest("next") },
      });
      const ready = await workerCoordinator.query(
        "SELECT state,next_attempt_at<=clock_timestamp() AS due FROM worker_tenant_assignments WHERE tenant_id=$1",
        [f.scope.tenantId],
      );
      expect(ready.rows[0]).toEqual({ state: "ready", due: true });
      const dispatches = await runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: "memory-next-worker",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      expect(dispatches[0]?.scope.runId).toBe(nextRun.id);
    },
  );

  it("旧 Thread 无 Context 时为后续 Run 写入可见缺口，不合成 Assistant 或回退 Session", async () => {
    const f = await fixture(`ctx-legacy-${suffix}`, undefined, "personal", "succeeded");
    const tenantScope = { tenantId: f.scope.tenantId, userId: f.user.id };
    const command = {
      scope: tenantScope,
      thread: f.thread,
      run: createRun({
        id: runId(`ctx-legacy-next-${suffix}`),
        thread: f.thread,
        now: f.thread.createdAt,
      }),
      inputText: "继续核对已保存事实",
      idempotency: { key: "ctx-legacy-next", requestHash: requestDigest("ctx-legacy-next") },
    };
    await expect(runDispatchCreation.createQueuedRun(command)).resolves.toMatchObject({
      outcome: "created",
    });
    const [dispatch] = await runDispatchOutbox.claim({
      tenantId: tenantScope.tenantId,
      dispatcherId: "legacy-context-dispatch",
      limit: 1,
      leaseMilliseconds: 30_000,
    });
    if (!dispatch) throw new Error("新 Run 不能激活");
    const scope = dispatch.scope as ExecutionScope;
    const initialClaim = await persistence.claim({
      scope,
      workerId: "legacy-context-worker",
      leaseDurationMs: 30_000,
    });
    if (initialClaim.outcome !== "claimed")
      throw new Error(`新 Run 不能领取：${initialClaim.outcome}`);
    const featurePause = signed({
      idempotencyKey: `${initialClaim.snapshot.attempt.attemptId}/legacy-feature-pause`,
      fence: initialClaim.fence,
      expectedAttemptVersion: 0,
      pauseForFeaturePolicy: true,
      nextRunStatus: "queued",
      nextAttemptStatus: "abandoned",
      nextStage: "finished",
      releaseFences: true,
      events: [],
      outbox: [],
    });
    let resumedClaim: Awaited<ReturnType<typeof persistence.claim>> | undefined;
    await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=false`);
    try {
      await expect(
        persistence.checkProviderFeaturePolicy({ fence: initialClaim.fence }),
      ).resolves.toEqual({
        outcome: "feature_disabled",
      });
      await expect(persistence.mutate(featurePause)).resolves.toMatchObject({
        outcome: "applied",
        run: { status: "queued" },
      });
      await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });
      const [resumeDispatch] = await runDispatchOutbox.claim({
        tenantId: tenantScope.tenantId,
        dispatcherId: "legacy-context-resume",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      if (!resumeDispatch) throw new Error("旧 Thread Run 暂停后未重新投递");
      resumedClaim = await persistence.claim({
        scope,
        workerId: "legacy-context-resumed-worker",
        leaseDurationMs: 30_000,
      });
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true`);
    }
    if (resumedClaim?.outcome !== "claimed") throw new Error("旧 Thread Run 暂停后未重领");
    const claimed = resumedClaim;
    expect(claimed.snapshot.contextThroughSequence).toBe(1);
    const gapCount = await admin.query<{ readonly count: string }>(
      `SELECT count(*)::text AS count FROM "${schema}".thread_context_entries
       WHERE tenant_id=$1 AND thread_id=$2 AND kind='legacy_history_gap'`,
      [tenantScope.tenantId, f.thread.id],
    );
    expect(gapCount.rows[0]?.count).toBe("1");
    const history = new PgThreadContextHistoryRepository(runtime, {} as BlobStore);
    const identity = {
      modelId: "legacy-context",
      modelCompatibilityHash: sha256Digest("a".repeat(64)),
      promptPolicyHash: sha256Digest("b".repeat(64)),
      toolSchemaHash: sha256Digest("c".repeat(64)),
      skillManifestHash: sha256Digest("d".repeat(64)),
    };
    const readInput = {
      scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      contextThroughSequence: 1,
    };
    const read = createThreadHistoryReader(history, { record: async () => undefined });
    await expect(read(readInput, identity)).resolves.toMatchObject({
      messages: [{ role: "runtimeNotice", code: "legacy_history_gap" }],
    });
    const messages = await new PgThreadContextReadRepository(runtime, {} as BlobStore).listMessages(
      {
        scope: tenantScope,
        threadId: f.thread.id,
        after: 0,
        limit: 10,
      },
    );
    expect(messages).toMatchObject({
      items: [
        { sequence: 1, role: "runtime", text: expect.stringContaining("缺失") },
        { sequence: 3, role: "user", text: command.inputText },
      ],
    });
    await expect(read({ ...readInput, contextThroughSequence: 5 }, identity)).rejects.toThrow(
      "THREAD_CONTEXT_UNAVAILABLE",
    );
    const checkpointCompatibility = sha256Digest("e".repeat(64));
    const checkpointMessage = {
      sequence: 1,
      role: "user" as const,
      text: "checkpoint history",
      timestamp: 1,
    };
    await admin.query(
      `INSERT INTO "${schema}".thread_context_compaction_checkpoints(
         tenant_id,thread_id,checkpoint_id,operation_id,request_digest,window_number,
         previous_checkpoint_id,source_from_sequence,source_prefix_through_sequence,
         through_sequence,checkpoint_fact_sequence,compatibility_digest,policy_digest,
         source_history_digest,replacement_history_digest,tokenizer_identity,tokens_before,
         tokens_after,compaction_path
       ) VALUES ($1,$2,$3,$4,$5,1,NULL,1,2,2,3,$6,$7,$8,$9,$10,2,1,$11)`,
      [
        tenantScope.tenantId,
        f.thread.id,
        "ctx-corrupt-checkpoint",
        "ctx-corrupt-operation",
        requestDigest("ctx-corrupt-checkpoint"),
        checkpointCompatibility,
        sha256Digest("a".repeat(64)),
        sha256Digest("b".repeat(64)),
        sha256Digest("f".repeat(64)),
        "integration-test",
        "local",
      ],
    );
    await admin.query(
      `INSERT INTO "${schema}".thread_context_compaction_replacement_items(
         tenant_id,thread_id,checkpoint_id,item_ordinal,history_sequence,item_kind,message,message_digest
       ) VALUES ($1,$2,$3,0,1,$4,$5::jsonb,$6)`,
      [
        tenantScope.tenantId,
        f.thread.id,
        "ctx-corrupt-checkpoint",
        "user",
        JSON.stringify(checkpointMessage),
        digestCanonical(checkpointMessage),
      ],
    );
    await expect(
      history.readActiveHistory({
        scope,
        attemptId: claimed.snapshot.attempt.attemptId,
        throughSequence: 3,
        compatibilityDigest: checkpointCompatibility,
      }),
    ).resolves.toEqual({ outcome: "unavailable" });
    await admin.query(
      `DELETE FROM "${schema}".thread_context_append_commands
       WHERE tenant_id=$1 AND thread_id=$2 AND idempotency_key='legacy-context-gap'`,
      [tenantScope.tenantId, f.thread.id],
    );
    await admin.query(
      `DELETE FROM "${schema}".thread_context_entries WHERE tenant_id=$1 AND thread_id=$2 AND sequence=1`,
      [tenantScope.tenantId, f.thread.id],
    );
    const recovered = await read({ ...readInput, contextThroughSequence: 3 }, identity);
    expect(recovered.messages).toMatchObject([
      { sequence: 1, role: "runtimeNotice", code: "legacy_history_gap" },
      { sequence: 3, role: "user", text: command.inputText },
    ]);
    expect(
      await new PgThreadContextHistoryRepository(runtime, {} as BlobStore).readActiveHistory({
        scope,
        attemptId: readInput.attemptId,
        throughSequence: 3,
        compatibilityDigest: digestCanonical(identity),
      }),
    ).toEqual({ outcome: "ready", history: recovered });
    await admin.query(
      `UPDATE "${schema}".thread_context_entries SET body_sha256=$3
       WHERE tenant_id=$1 AND thread_id=$2 AND sequence=2`,
      [tenantScope.tenantId, f.thread.id, "f".repeat(64)],
    );
    await expect(
      history.readActiveHistory({
        scope,
        attemptId: readInput.attemptId,
        throughSequence: 3,
        compatibilityDigest: digestCanonical(identity),
      }),
    ).resolves.toEqual({ outcome: "unavailable" });
  });

  it("复制到团队的任务能带着历史继续：首轮可见、工具轮后和后续 Run 都能重建", async () => {
    const source = await serialQueueFixture(`fork-source-${suffix}`);
    const target = await serialQueueFixture(`fork-target-${suffix}`, undefined, "team");
    const createdAt = isoTimestamp("2099-07-26T00:00:00.000Z");
    // 只复制可见正文，没有模型身份与停止原因；已经写坏的线上任务就是这个形状。
    await expect(
      new PgThreadForkRepository(runtime).seed({
        scope: target.tenantScope,
        childThreadId: target.thread.id,
        sourceTenantId: source.tenantScope.tenantId,
        sourceThreadId: source.thread.id,
        kind: "team_publish",
        hasClientToolHistory: false,
        messages: [
          { role: "user", text: "复制前的要求", createdAt },
          { role: "assistant", text: "复制前的第一版稿件", createdAt },
          { role: "assistant", text: "复制前的补充说明", createdAt },
        ],
      }),
    ).resolves.toBe("seeded");

    const faux = fauxProvider({ api: "fork-api", provider: "fork-provider" });
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(faux.provider.id, async () => ({
      type: "api_key",
      key: "placeholder-key",
    }));
    const models = createModels({ credentials });
    models.setProvider(faux.provider);
    const requests: string[] = [];
    const reply = (message: ReturnType<typeof fauxAssistantMessage>) => (context: unknown) => {
      requests.push(JSON.stringify(context));
      return message;
    };
    const blobs = {} as BlobStore; // 本用例的历史与回执均为内联正文。
    const readHistory = createThreadHistoryReader(
      new PgThreadContextHistoryRepository(runtime, blobs),
      { record: async () => undefined },
    );
    // 倒数计数：1 是建会话时的首次读取，2 是工具轮后的重建。
    let readsBeforeFailure = 0;
    const submit = async (label: string) => {
      const run = createRun({
        id: runId(`${label}-${suffix}`),
        thread: target.thread,
        now: createdAt,
      });
      await new PgRunDispatchCreation(runtime).createQueuedRun({
        scope: target.tenantScope,
        run,
        thread: target.thread,
        inputText: label,
        idempotency: { key: run.id, requestHash: requestDigest(run.id) },
      });
    };
    const execute = async (label: string) => {
      const [dispatch] = await runDispatchOutbox.claim({
        tenantId: target.tenantScope.tenantId,
        dispatcherId: label,
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      if (!dispatch) throw new Error("复制任务未领取投递");
      const gateway = new FakeSandboxGateway();
      const registry = new PgBackedSandboxSessionRegistry(runtime, {
        acquire: async () => {
          const sandbox = await gateway.create({ templateId: "fork-test", ttlSeconds: 120 });
          const id = randomUUID();
          return {
            outcome: "ready",
            session: {
              registryId: id,
              providerKey: "cube",
              providerSandboxId: id,
              mode: "created",
              sandbox,
            },
          };
        },
        settle: async () => ({ outcome: "settled" }),
      });
      const observations = createPgDurableObservationSession({
        blobRepository: new PgBlobLifecycleRepository(runtime),
        blobs,
        rolloutRepository: new PgRuntimeRolloutRepository(runtime),
        policy: { maxModelObservationBytes: 4096 },
      });
      const result = await new RunWorker(
        {
          persistence: new PgExecutionPersistence(runtime),
          threadContextBodies: new FakeThreadContextBodies(),
          revisions: new FakeRevisionVerifier(),
          sandboxes: registry,
          orphanSandboxes: registry,
          sessions: new PiWorkerSessionFactory(
            faux.getModel(),
            models,
            observations.createRecorder,
            undefined,
            observations.prepare,
            undefined,
            undefined,
            async (input, compatibility) => {
              // 只让一次轮间重建失败：本 Run 应换 Attempt 接着做，而不是整体失败。
              if (readsBeforeFailure > 0 && --readsBeforeFailure === 0) {
                throw new Error("THREAD_CONTEXT_UNAVAILABLE");
              }
              return await readHistory(input, compatibility);
            },
          ),
          cancellation: new FakeCancellationPort(),
          clock: new FakeClock(),
          metrics: new FakeRecoveryMetrics(),
        },
        { workerId: label, leaseDurationMs: 30_000, heartbeatMs: 10_000 },
      ).execute(dispatch.scope as ExecutionScope);
      await runDispatchOutbox.acknowledge(
        result.outcome === "interrupted"
          ? { claim: dispatch, outcome: "defer", retryAfterMilliseconds: 1_000 }
          : { claim: dispatch, outcome: "terminal" },
      );
      return result;
    };

    faux.setResponses([
      reply(
        fauxAssistantMessage([fauxToolCall("todo_write", { todos: [] }, { id: "fork-todo" })], {
          stopReason: "toolUse",
        }),
      ),
      reply(fauxAssistantMessage("改好了", { stopReason: "stop" })),
      reply(fauxAssistantMessage("又改了一版", { stopReason: "stop" })),
      reply(
        fauxAssistantMessage([fauxToolCall("todo_write", { todos: [] }, { id: "retry-todo" })], {
          stopReason: "toolUse",
        }),
      ),
      reply(fauxAssistantMessage("接手后完成", { stopReason: "stop" })),
    ]);

    await submit("fork-first");
    await expect(execute("fork-first")).resolves.toEqual({ outcome: "succeeded" });
    await submit("fork-second");
    await expect(execute("fork-second")).resolves.toEqual({ outcome: "succeeded" });
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request).toContain("复制前的要求");
      expect(request).toContain("复制前的第一版稿件");
    }
    expect(requests[2]).toContain("改好了");

    await submit("fork-third");
    readsBeforeFailure = 2;
    await expect(execute("fork-third")).resolves.toEqual({
      outcome: "interrupted",
      code: "INTERNAL",
    });
    // 与生产一致：Worker 确认中断后立即巡检，让同一 Run 重新排队由新 Attempt 接手。
    await workerTenantAssignments.reconcileInterruptedTenant(target.tenantScope.tenantId);
    // 内部错误的重试带退避，直接把投递置为到期。
    await admin.query(
      `UPDATE "${schema}".run_dispatch_outbox SET next_attempt_at=clock_timestamp() WHERE tenant_id=$1 AND state='ready'`,
      [target.tenantScope.tenantId],
    );
    await expect(execute("fork-third-retry")).resolves.toEqual({ outcome: "succeeded" });
    expect(requests).toHaveLength(5);
    expect(requests[4]).toContain("复制前的第一版稿件");
    expect(requests[4]).toContain("retry-todo");
  });

  it("阶段 2 让 Run B 只读取激活时冻结的 Run A 历史，重启重建 digest 稳定", async () => {
    const f = await serialQueueFixture(`context-v2-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const contextPersistence = new PgExecutionPersistence(runtime, {
      memoryIngestionEnabled: true,
    });
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const runA = createRun({ id: runId(`context-a-${suffix}`), thread: f.thread, now });
    const runB = createRun({ id: runId(`context-b-${suffix}`), thread: f.thread, now });
    for (const [index, run] of [runA, runB].entries()) {
      const inputText = index === 0 ? "Run A 用户输入" : "Run B 用户输入";
      await creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText,
        idempotency: {
          key: `context-key-${suffix}-${index}`,
          requestHash: requestDigest(inputText),
        },
      });
    }
    const dispatchA = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "context-dispatcher-a",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatchA === undefined) throw new Error("Run A dispatch 缺失");
    const claimedA = await contextPersistence.claim({
      scope: dispatchA.scope as ExecutionScope,
      workerId: "context-worker-a",
      leaseDurationMs: 30_000,
    });
    if (claimedA.outcome !== "claimed") throw new Error("Run A claim 失败");
    await runDispatchOutbox.acknowledge({ claim: dispatchA, outcome: "dispatched" });
    const assistantBody = {
      role: "assistant",
      text: "Run A Assistant 最终回复",
      content: [
        {
          type: "thinking",
          thinking: "Run A 先核对 Workspace 状态",
          thinkingSignature: "reasoning_content",
        },
        { type: "text", text: "Run A Assistant 最终回复" },
      ],
      api: "openai-completions",
      provider: "integration",
      model: "integration-model",
      stopReason: "stop",
      timestamp: 1,
    };
    const inlineBody = (value: Readonly<Record<string, unknown>>) => ({
      storage: "inline" as const,
      value,
      sha256: digestCanonical(value),
      size: Buffer.byteLength(JSON.stringify(value), "utf8"),
    });
    const toolTurns = Array.from({ length: 3 }, (_, index) => {
      const callId = `context-tool-${index}-${suffix}`;
      const toolName = "exec_command";
      const turnBody = {
        ...assistantBody,
        text: "",
        content: [
          {
            type: "thinking",
            thinking: `Run A 工具轮次 ${index + 1}`,
            thinkingSignature: "reasoning_content",
          },
        ],
        stopReason: "toolUse",
        timestamp: index + 1,
      };
      const callBody = {
        name: toolName,
        arguments: { cmd: `printf context-${index + 1}` },
        timestamp: index + 1,
      };
      const resultBody = {
        name: toolName,
        text: `context-${index + 1}`,
        isError: false,
        timestamp: index + 1,
      };
      return [
        {
          entryId: `${claimedA.snapshot.attempt.attemptId}/assistant/${index}`,
          kind: "assistant_message" as const,
          body: inlineBody(turnBody),
        },
        {
          entryId: `${claimedA.snapshot.attempt.attemptId}/tool-call/${index}`,
          kind: "tool_call" as const,
          toolCallId: callId,
          toolName,
          body: inlineBody(callBody),
        },
        {
          entryId: `${claimedA.snapshot.attempt.attemptId}/tool-result/${index}`,
          kind: "tool_result" as const,
          toolCallId: callId,
          toolName,
          body: inlineBody(resultBody),
        },
      ];
    }).flat();
    expect(
      await contextPersistence.mutate(
        signed({
          idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/context-turn`,
          fence: claimedA.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          events: [],
          outbox: [],
          threadContextAppend: {
            schemaVersion: 1,
            idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/context/turn/0`,
            entries: [
              ...toolTurns,
              {
                entryId: `${claimedA.snapshot.attempt.attemptId}/assistant/final`,
                kind: "assistant_message",
                body: inlineBody(assistantBody),
              },
            ],
          },
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
    expect(
      await contextPersistence.mutate(
        signed({
          idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/finalizing-context`,
          fence: claimedA.fence,
          expectedAttemptVersion: 1,
          nextAttemptStatus: "finalizing",
          nextStage: "finalizing",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
    const workspaceBody = { outcome: "unchanged", revisionId: null };
    const terminalBody = { status: "succeeded" };
    expect(
      await contextPersistence.mutate(
        signed({
          idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/terminal-context`,
          fence: claimedA.fence,
          expectedAttemptVersion: 2,
          nextAttemptStatus: "succeeded",
          nextStage: "finished",
          nextRunStatus: "succeeded",
          events: [],
          outbox: [],
          releaseFences: true,
          threadContextAppend: {
            schemaVersion: 1,
            idempotencyKey: `${claimedA.snapshot.attempt.attemptId}/context/final/succeeded`,
            entries: [
              {
                entryId: `${claimedA.snapshot.attempt.attemptId}/workspace`,
                kind: "workspace_unchanged",
                body: {
                  storage: "inline",
                  value: workspaceBody,
                  sha256: digestCanonical(workspaceBody),
                  size: Buffer.byteLength(JSON.stringify(workspaceBody), "utf8"),
                },
              },
              {
                entryId: `${claimedA.snapshot.attempt.attemptId}/terminal`,
                kind: "run_terminal",
                body: {
                  storage: "inline",
                  value: terminalBody,
                  sha256: digestCanonical(terminalBody),
                  size: Buffer.byteLength(JSON.stringify(terminalBody), "utf8"),
                },
              },
            ],
          },
        }),
      ),
    ).toMatchObject({ outcome: "applied", run: { status: "succeeded" } });

    const noBlobReads = {
      getBytes: async () => {
        throw new Error("内联记忆正文不应读取 Blob");
      },
    } as unknown as BlobStore;
    const memoryStore = new PgMemoryIngestionStore(runtime, noBlobReads);
    const memoryClaim = await memoryStore.claimNext({
      tenantId: f.tenantScope.tenantId,
      workerId: "context-memory-worker",
      leaseMs: 30_000,
    });
    expect(memoryClaim).toMatchObject({
      tenantId: f.tenantScope.tenantId,
      tenantKind: "personal",
      userId: f.user.id,
      threadId: f.thread.id,
      runId: runA.id,
      messages: [
        { role: "user", content: "Run A 用户输入" },
        { role: "assistant", content: "Run A Assistant 最终回复" },
      ],
    });
    if (memoryClaim === undefined) throw new Error("记忆 Outbox claim 缺失");
    expect(
      await memoryStore.complete(memoryClaim, {
        eventId: "b6c2d5f0-c65f-4f27-8f04-0adf25a69428",
        status: "SUCCEEDED",
      }),
    ).toBe(true);

    const dispatchB = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "context-dispatcher-b",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatchB === undefined) throw new Error("Run B dispatch 缺失");
    const claimedB = await contextPersistence.claim({
      scope: dispatchB.scope as ExecutionScope,
      workerId: "context-worker-b",
      leaseDurationMs: 30_000,
    });
    if (claimedB.outcome !== "claimed") throw new Error("Run B claim 失败");
    await runDispatchOutbox.acknowledge({ claim: dispatchB, outcome: "dispatched" });
    expect(claimedB.snapshot.contextThroughSequence).toBe(14);
    const throughSequence = claimedB.snapshot.contextThroughSequence;
    if (throughSequence === undefined) throw new Error("Run B context cursor 缺失");
    const compatibilityDigest = sha256Digest("a".repeat(64));
    const firstReader = new PgThreadContextHistoryRepository(runtime, noBlobReads);
    const first = await firstReader.readActiveHistory({
      scope: dispatchB.scope as ExecutionScope,
      attemptId: claimedB.snapshot.attempt.attemptId,
      throughSequence,
      compatibilityDigest,
    });
    if (first.outcome !== "ready") throw new Error("首次 history 重建失败");
    const restartedReader = new PgThreadContextHistoryRepository(runtime, noBlobReads);
    const restarted = await restartedReader.readActiveHistory({
      scope: dispatchB.scope as ExecutionScope,
      attemptId: claimedB.snapshot.attempt.attemptId,
      throughSequence,
      compatibilityDigest,
    });
    if (restarted.outcome !== "ready") throw new Error("重启 history 重建失败");
    expect(JSON.stringify(restarted.history)).toBe(JSON.stringify(first.history));
    expect(JSON.stringify(restarted.history.messages)).toContain("Run A 用户输入");
    expect(JSON.stringify(restarted.history.messages)).toContain("Run A 先核对 Workspace 状态");
    expect(JSON.stringify(restarted.history.messages)).toContain("reasoning_content");
    expect(JSON.stringify(restarted.history.messages)).toContain("Run A Assistant 最终回复");
    expect(JSON.stringify(restarted.history.messages)).not.toContain("Run B 用户输入");

    const active = await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query<{ active_count: string }>(
        `SELECT count(*)::text AS active_count FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 AND state='active'`,
        [f.tenantScope.tenantId, f.thread.id],
      ),
    );
    expect(active.rows[0]?.active_count).toBe("1");
  });

  it.each(["runs", "inputs"] as const)(
    "并发提交 %s 等待 execution head 时允许 Worker 校验 Thread 外键",
    async (entry) => {
      const f = await serialQueueFixture(`thread-fk-${entry}-${suffix}`);
      const makeRun = (label: string) =>
        createRun({
          id: runId(`thread-fk-${entry}-${label}-${suffix}`),
          thread: f.thread,
          now: f.thread.createdAt,
        });
      const creation = new PgRunDispatchCreation(runtime);
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          thread: f.thread,
          run: makeRun("active"),
          inputText: "当前任务",
          idempotency: { key: "active-run", requestHash: requestDigest("active") },
        }),
      ).resolves.toMatchObject({ outcome: "created" });

      const input = {
        scope: f.tenantScope,
        thread: f.thread,
        inputText: "后续任务",
        idempotency: { key: "follow-up", requestHash: requestDigest("follow-up") },
      };
      const followUp = makeRun("follow-up");
      let submit: Promise<unknown> | undefined;
      try {
        await withTenantTransaction(runtime, f.tenantScope, async (worker) => {
          await worker.query(
            `SELECT 1 FROM thread_execution_heads WHERE tenant_id=$1 AND thread_id=$2 FOR UPDATE`,
            [f.tenant.id, f.thread.id],
          );
          const { rows } = await worker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
          const pid = rows[0]?.pid;
          if (pid === undefined) throw new Error("无法获取 Worker 事务 PID");
          submit =
            entry === "runs"
              ? creation.createQueuedRun({ ...input, run: followUp })
              : new PgThreadInputRouting(runtime).submit({
                  ...input,
                  fallbackRun: followUp,
                  attachments: [],
                  mode: "follow_up",
                  fallbackToFollowUp: true,
                });
          await expect
            .poll(async () => {
              const { rows } = await admin.query<{ blocked: boolean }>(
                `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked`,
                [pid],
              );
              return rows[0]?.blocked;
            })
            .toBe(true);
          // 外键检查同样取得 KEY SHARE。NOWAIT 直接检出会形成循环等待的锁模式。
          await worker.query(
            `SELECT 1 FROM threads WHERE tenant_id=$1 AND id=$2 FOR KEY SHARE NOWAIT`,
            [f.tenant.id, f.thread.id],
          );
        });
      } finally {
        if (submit !== undefined)
          await expect(submit).resolves.toMatchObject({
            outcome: entry === "runs" ? "created" : "accepted",
          });
      }
    },
  );

  it("PG 池观测区分排队与普通取连接并保留查询结果", async () => {
    const observations: unknown[] = [];
    const listener = (event: unknown) => observations.push(event);
    subscribe("hoox.postgres.pool", listener);
    const pool = createPostgresPool({
      connectionString: runtimeConnectionString,
      applicationName: "hoox-test-pool-observation",
      maxConnections: 1,
    });
    try {
      const client = await pool.connect();
      const pending = pool.query("SELECT 1 AS value");
      client.release();
      await expect(pending).resolves.toMatchObject({ rows: [{ value: 1 }] });
      expect(observations).toEqual([
        expect.objectContaining({
          queued: false,
          outcome: "acquired",
          durationMs: expect.any(Number),
        }),
        expect.objectContaining({ waiters: 1 }),
        expect.objectContaining({
          queued: true,
          outcome: "acquired",
          durationMs: expect.any(Number),
        }),
      ]);
    } finally {
      unsubscribe("hoox.postgres.pool", listener);
      await pool.end();
    }
  });

  it("后台运行归属按实际发起人：团队对话、并入任务、旧运行回退与租户隔离", async () => {
    const label = `initiator-${suffix}`;
    const f = await serialQueueFixture(label, undefined, "team");
    const other = await serialQueueFixture(`initiator-other-${suffix}`);
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const member = createUser(userId(`serial-user-member-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`serial-tenant-member-${label}`),
      ownerMembershipId: membershipId(`serial-member-own-${label}`),
      owner: member,
      createdAt: now,
    });
    await repositories.tenants.createPersonal({
      user: member,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    await admin.query(
      `INSERT INTO "${schema}".memberships(tenant_id,id,user_id,role,status,created_at)
       VALUES($1,$2,$3,'member','active',$4)`,
      [f.tenant.id, membershipId(`serial-member-team-${label}`), member.id, now],
    );
    for (const [user, tenant, email] of [
      [f.user.id, `serial-tenant-${label}`, `creator-${suffix}@example.invalid`],
      [member.id, personal.tenant.id, `member-${suffix}@example.invalid`],
    ] as const) {
      await admin.query(
        `INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
         VALUES($1,$2,$3,$3,'归属用例账号','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now())`,
        [user, tenant, email],
      );
    }
    await admin.query(
      `INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active')`,
      [f.user.id],
    );

    const creation = new PgRunDispatchCreation(runtime);
    const inputRouting = new PgThreadInputRouting(runtime);
    const activeRun = createRun({ id: runId(`${label}-active`), thread: f.thread, now });
    await creation.createQueuedRun({
      scope: f.tenantScope,
      run: activeRun,
      thread: f.thread,
      inputText: "起草通知",
      idempotency: { key: `${label}-active`, requestHash: requestDigest("active") },
    });
    const memberScope = { tenantId: f.tenant.id, userId: member.id };
    const submit = (id: string, mode: "auto" | "follow_up", text: string) =>
      inputRouting.submit({
        scope: memberScope,
        thread: f.thread,
        fallbackRun: createRun({ id: runId(id), thread: f.thread, now }),
        inputText: text,
        attachments: [],
        mode,
        ...(mode === "auto" ? { expectedRunId: activeRun.id } : {}),
        fallbackToFollowUp: false,
        idempotency: { key: id, requestHash: requestDigest(text) },
      });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenant.id,
        dispatcherId: "initiator-dispatcher",
        limit: 1,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("发起人归属用例缺少 dispatch");
    const claimed = await new PgExecutionPersistence(runtime, {}).claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "initiator-worker",
      leaseDurationMs: 30_000,
    });
    expect(claimed.outcome).toBe("claimed");
    // 并入进行中任务的消息不产生新运行，归属仍是原发起人。
    await expect(submit(`${label}-steer`, "auto", "末尾补充一句")).resolves.toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "pending_steer", targetRunId: activeRun.id },
    });
    const memberRunId = `${label}-member`;
    await expect(submit(memberRunId, "follow_up", "再改一版")).resolves.toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "queued" },
    });

    const controlUrl = new URL(adminUrl);
    controlUrl.searchParams.set("options", `-c role=${adminControlRole} -c search_path=${schema}`);
    const control = createPostgresPool({ connectionString: controlUrl.toString() });
    try {
      const explorer = new PgAdminRunExplorerRepository(control);
      const list = async () =>
        new Map(
          (
            await explorer.listRuns({ actorUserId: f.user.id, tenantId: f.tenant.id, limit: 10 })
          ).map((run) => [String(run.runId), run]),
        );
      const runCounts = () =>
        withTransaction(control, async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [f.user.id]);
          const { rows } = await client.query<{ user_id: string; run_count: string }>(
            "SELECT user_id,run_count::text FROM admin_user_directory WHERE user_id=ANY($1)",
            [[f.user.id, member.id]],
          );
          return Object.fromEntries(rows.map((row) => [row.user_id, Number(row.run_count)]));
        });

      const runs = await list();
      expect([...runs.keys()].sort()).toEqual([activeRun.id, memberRunId].sort());
      expect(runs.get(activeRun.id)).toMatchObject({
        userEmail: `creator-${suffix}@example.invalid`,
      });
      expect(runs.get(activeRun.id)).not.toHaveProperty("conversationCreatorEmail");
      expect(runs.get(memberRunId)).toMatchObject({
        userEmail: `member-${suffix}@example.invalid`,
        conversationCreatorEmail: `creator-${suffix}@example.invalid`,
      });
      await expect(runCounts()).resolves.toEqual({
        [f.user.id]: 1,
        [member.id]: 1,
      });

      // 控制角色只能经视图得到运行对应的用户，不能直接读快照表。
      await expect(control.query("SELECT user_id FROM run_skill_snapshots")).rejects.toMatchObject({
        code: "42501",
      });
      // 新策略只作用于视图属主，运行角色即使带着管理员身份也读不到别的租户。
      await withTransaction(runtime, async (client) => {
        await client.query(
          "SELECT set_config('app.tenant_id',$1,true),set_config('app.user_id',$2,true)",
          [other.tenant.id, f.user.id],
        );
        const { rowCount } = await client.query(
          "SELECT 1 FROM run_skill_snapshots WHERE tenant_id=$1",
          [f.tenant.id],
        );
        expect(rowCount).toBe(0);
      });

      // 没有快照的旧运行回退到对话创建者。
      await withTransaction(admin, async (client) => {
        await client.query("SET LOCAL session_replication_role=replica");
        await client.query(
          `DELETE FROM "${schema}".run_skill_snapshots WHERE tenant_id=$1 AND run_id=$2`,
          [f.tenant.id, memberRunId],
        );
      });
      expect((await list()).get(memberRunId)).toMatchObject({
        userEmail: `creator-${suffix}@example.invalid`,
      });
      await expect(runCounts()).resolves.toMatchObject({ [f.user.id]: 2, [member.id]: 0 });
    } finally {
      await control.end();
    }
  });

  it("阶段 3 在并发 head 写入时重试 auto steer，terminal fallback 保持原 input 顺序", async () => {
    const f = await serialQueueFixture(`input-v2-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const inputRouting = new PgThreadInputRouting(runtime);
    const inputPersistence = new PgExecutionPersistence(runtime, {});
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const activeRun = createRun({ id: runId(`input-active-${suffix}`), thread: f.thread, now });
    await creation.createQueuedRun({
      scope: f.tenantScope,
      run: activeRun,
      thread: f.thread,
      inputText: "先执行当前任务",
      idempotency: { key: `input-active-key-${suffix}`, requestHash: requestDigest("active") },
    });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "input-v2-dispatcher",
        limit: 1,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("阶段 3 active dispatch 缺失");
    const claimed = await inputPersistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "input-v2-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("阶段 3 active Run claim 失败");
    const blocker = await runtime.connect();
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
      [f.tenantScope.tenantId, f.tenantScope.userId],
    );
    const blockerPid = Number(
      (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid,
    );
    await blocker.query(
      `UPDATE thread_execution_heads SET updated_at=clock_timestamp()
        WHERE tenant_id=$1 AND thread_id=$2`,
      [f.tenantScope.tenantId, f.thread.id],
    );

    const steerText = "不要改后端，只调整配色";
    const steerAttachment = {
      resourceId: resourceId(`resource-input-steer-${suffix}`),
      versionId: resourceVersionId(`version-input-steer-${suffix}`),
    };
    const steerPromise = inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({
        id: runId(`input-steer-fallback-${suffix}`),
        thread: f.thread,
        now,
      }),
      inputText: steerText,
      attachments: [steerAttachment],
      mode: "auto",
      expectedRunId: activeRun.id,
      fallbackToFollowUp: false,
      idempotency: { key: `input-steer-key-${suffix}`, requestHash: requestDigest(steerText) },
    });
    let submitWasBlocked = false;
    let blockerCommitted = false;
    try {
      for (let poll = 0; poll < 100; poll += 1) {
        const blocked = await admin.query<{ blocked: boolean }>(
          `SELECT EXISTS(
             SELECT 1 FROM pg_stat_activity
              WHERE $1=ANY(pg_blocking_pids(pid))
           ) AS blocked`,
          [blockerPid],
        );
        if (blocked.rows[0]?.blocked === true) {
          submitWasBlocked = true;
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      await blocker.query("COMMIT");
      blockerCommitted = true;
    } finally {
      if (!blockerCommitted) await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }
    expect(submitWasBlocked).toBe(true);
    const steer = await steerPromise;
    expect(steer).toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "pending_steer", targetRunId: activeRun.id },
    });
    await expect(
      inputPersistence.readPendingThreadSteers({ fence: claimed.fence }),
    ).resolves.toEqual({
      outcome: "none",
    });
    expect(
      await inputPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/model-started`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          nextStage: "model_execution_started",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });

    const secondSteerText = "保留现有字体";
    const secondSteer = await inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({
        id: runId(`input-steer-second-fallback-${suffix}`),
        thread: f.thread,
        now,
      }),
      inputText: secondSteerText,
      attachments: [],
      mode: "auto",
      expectedRunId: activeRun.id,
      expectedTurnId: "turn-1",
      fallbackToFollowUp: false,
      idempotency: {
        key: `input-steer-second-key-${suffix}`,
        requestHash: requestDigest(secondSteerText),
      },
    });
    expect(secondSteer).toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "pending_steer", targetRunId: activeRun.id },
    });
    const pending = await inputPersistence.readPendingThreadSteers({ fence: claimed.fence });
    if (pending.outcome !== "pending") throw new Error("阶段 3 pending steer 缺失");
    expect(pending.items.map((item) => item.inputText)).toEqual([steerText, secondSteerText]);
    expect(pending.items[0]?.attachments).toEqual([steerAttachment]);
    for (const [index, item] of pending.items.entries()) {
      expect(
        await inputPersistence.mutate(
          signed({
            idempotencyKey: `${claimed.snapshot.attempt.attemptId}/steer/${item.receiptId}`,
            fence: claimed.fence,
            expectedAttemptVersion: 1 + index,
            events: [],
            outbox: [],
            threadSteer: {
              receiptId: item.receiptId,
              targetTurnId: item.targetTurnId,
              bodyDigest: item.bodyDigest,
            },
          }),
        ),
      ).toMatchObject({
        outcome: "applied",
        receipt: {
          threadSteer: { receiptId: item.receiptId },
          threadContext: { entryCount: 1 },
        },
      });
    }

    const strictText = "只允许当前 Run，结束后不要自动排队";
    const strict = await inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({ id: runId(`input-strict-${suffix}`), thread: f.thread, now }),
      inputText: strictText,
      attachments: [],
      mode: "steer",
      expectedRunId: activeRun.id,
      expectedTurnId: "turn-1",
      fallbackToFollowUp: false,
      idempotency: { key: `input-strict-key-${suffix}`, requestHash: requestDigest(strictText) },
    });
    expect(strict).toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "pending_steer" },
    });
    if (strict.outcome !== "accepted" && strict.outcome !== "replayed") {
      throw new Error("阶段 3 strict steer receipt 未接受");
    }

    const fallbackText = "若已结束则排到下一项";
    const fallback = await inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({ id: runId(`input-fallback-${suffix}`), thread: f.thread, now }),
      inputText: fallbackText,
      attachments: [],
      mode: "auto",
      expectedRunId: activeRun.id,
      expectedTurnId: "turn-1",
      fallbackToFollowUp: false,
      idempotency: {
        key: `input-fallback-key-${suffix}`,
        requestHash: requestDigest(fallbackText),
      },
    });
    if (fallback.outcome !== "accepted" && fallback.outcome !== "replayed") {
      throw new Error("阶段 3 fallback receipt 未接受");
    }
    const laterText = "更晚的显式下一项";
    const later = await inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({ id: runId(`input-later-${suffix}`), thread: f.thread, now }),
      inputText: laterText,
      attachments: [],
      mode: "follow_up",
      fallbackToFollowUp: false,
      idempotency: { key: `input-later-key-${suffix}`, requestHash: requestDigest(laterText) },
    });
    expect(later).toMatchObject({ outcome: "accepted", receipt: { disposition: "queued" } });

    expect(
      await inputPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/finalizing-input-v2`,
          fence: claimed.fence,
          expectedAttemptVersion: 3,
          nextAttemptStatus: "finalizing",
          nextStage: "finalizing",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
    expect(
      await inputPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/terminal-input-v2`,
          fence: claimed.fence,
          expectedAttemptVersion: 4,
          nextAttemptStatus: "succeeded",
          nextStage: "finished",
          nextRunStatus: "succeeded",
          events: [],
          outbox: [],
          releaseFences: true,
        }),
      ),
    ).toMatchObject({ outcome: "applied" });

    const snapshot = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
      const receipts = await client.query<{
        receipt_id: string;
        disposition: string;
        applied_context_sequence: string | null;
        queued_run_id: string | null;
        input_sequence: string;
        rejection_code: string | null;
      }>(
        `SELECT receipt_id,disposition,applied_context_sequence::text,queued_run_id,
                input_sequence::text,rejection_code
           FROM thread_input_receipts WHERE tenant_id=$1 AND thread_id=$2
           ORDER BY input_sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const queue = await client.query<{ run_id: string; queue_sequence: string; state: string }>(
        `SELECT run_id,queue_sequence::text,state FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY queue_sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const userFacts = await client.query<{ text: string }>(
        `SELECT body_inline->>'text' AS text FROM thread_context_entries
          WHERE tenant_id=$1 AND thread_id=$2 AND kind='user_message' ORDER BY sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      return { receipts: receipts.rows, queue: queue.rows, userFacts: userFacts.rows };
    });
    expect(snapshot.userFacts.map((item) => item.text)).toEqual(
      expect.arrayContaining([steerText, secondSteerText]),
    );
    for (const item of pending.items) {
      const steerReceipt = snapshot.receipts.find(
        (receipt) => receipt.receipt_id === item.receiptId,
      );
      expect(steerReceipt).toMatchObject({ disposition: "steered" });
      expect(steerReceipt?.applied_context_sequence).not.toBeNull();
    }
    expect(
      snapshot.receipts.find((item) => item.receipt_id === strict.receipt.receiptId),
    ).toMatchObject({ disposition: "rejected", rejection_code: "target_run_finished" });
    const fallbackReceipt = snapshot.receipts.find(
      (item) => item.receipt_id === fallback.receipt.receiptId,
    );
    expect(fallbackReceipt).toMatchObject({ disposition: "queued" });
    expect(snapshot.queue.find((item) => item.state === "active")?.run_id).toBe(
      fallbackReceipt?.queued_run_id,
    );
    expect(Number(snapshot.queue.at(-2)?.queue_sequence)).toBeLessThan(
      Number(snapshot.queue.at(-1)?.queue_sequence),
    );
  });

  it("阶段 3 active Run 取消把 pending auto 原子转 follow-up，且不重复写 user fact", async () => {
    const f = await serialQueueFixture(`input-cancel-v2-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const inputRouting = new PgThreadInputRouting(runtime);
    const inputPersistence = new PgExecutionPersistence(runtime, {});
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const activeRun = createRun({
      id: runId(`input-cancel-active-${suffix}`),
      thread: f.thread,
      now,
    });
    await creation.createQueuedRun({
      scope: f.tenantScope,
      run: activeRun,
      thread: f.thread,
      inputText: "取消前的当前任务",
      idempotency: {
        key: `input-cancel-active-key-${suffix}`,
        requestHash: requestDigest("active"),
      },
    });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "input-cancel-v2-dispatcher",
        limit: 1,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("阶段 3 cancel dispatch 缺失");
    const claimed = await inputPersistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "input-cancel-v2-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("阶段 3 cancel Run claim 失败");
    expect(
      await inputPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/model-started-cancel-v2`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          nextStage: "model_execution_started",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });

    const inputText = "当前 Run 已取消则排到下一项";
    const submitted = await inputRouting.submit({
      scope: f.tenantScope,
      thread: f.thread,
      fallbackRun: createRun({
        id: runId(`input-cancel-fallback-${suffix}`),
        thread: f.thread,
        now,
      }),
      inputText,
      attachments: [],
      mode: "auto",
      expectedRunId: activeRun.id,
      expectedTurnId: "turn-1",
      fallbackToFollowUp: false,
      idempotency: {
        key: `input-cancel-fallback-key-${suffix}`,
        requestHash: requestDigest(inputText),
      },
    });
    expect(submitted).toMatchObject({
      outcome: "accepted",
      receipt: { disposition: "pending_steer" },
    });
    if (submitted.outcome !== "accepted" && submitted.outcome !== "replayed") {
      throw new Error("阶段 3 cancel pending receipt 未接受");
    }
    const current = await repositories.runs.get(f.tenantScope, activeRun.id);
    if (current === undefined) throw new Error("阶段 3 cancel active Run 缺失");
    await expect(
      repositories.runs.update(
        f.tenantScope,
        transitionRun(current.entity, "cancelled", isoTimestamp("2099-07-26T00:00:01.000Z")),
        current.version,
      ),
    ).resolves.toMatchObject({ outcome: "updated" });

    const receipt = await inputRouting.get({
      scope: f.tenantScope,
      threadId: f.thread.id,
      receiptId: submitted.receipt.receiptId,
    });
    expect(receipt).toMatchObject({
      disposition: "queued",
      events: [
        { sequence: 1, disposition: "pending_steer" },
        { sequence: 2, disposition: "queued" },
      ],
    });
    const facts = await withTenantTransaction(runtime, f.tenantScope, (client) =>
      client.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM thread_context_entries
          WHERE tenant_id=$1 AND thread_id=$2 AND kind='user_message'
            AND body_inline->>'text'=$3`,
        [f.tenantScope.tenantId, f.thread.id, inputText],
      ),
    );
    expect(facts.rows[0]?.count).toBe("0");
  });

  it("取消 queued Run 保留 receipt/queue 事实，取消 active Run 后 FIFO 跳过它", async () => {
    const f = await serialQueueFixture(`cancel-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const firstRun = createRun({ id: runId(`cancel-run-${suffix}-0`), thread: f.thread, now });
    const secondRun = createRun({ id: runId(`cancel-run-${suffix}-1`), thread: f.thread, now });
    const thirdRun = createRun({ id: runId(`cancel-run-${suffix}-2`), thread: f.thread, now });
    const runs = [firstRun, secondRun, thirdRun] as const;
    for (const [index, run] of runs.entries()) {
      const inputText = `取消队列输入 ${index}`;
      await creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText,
        idempotency: {
          key: `cancel-key-${suffix}-${index}`,
          requestHash: requestDigest(inputText),
        },
      });
    }
    for (const run of [secondRun, firstRun]) {
      const current = await repositories.runs.get(f.tenantScope, run.id);
      if (current === undefined) throw new Error("待取消 Run 缺失");
      const cancelled = transitionRun(
        current.entity,
        "cancelled",
        isoTimestamp("2099-07-26T00:00:01.000Z"),
      );
      await expect(
        repositories.runs.update(f.tenantScope, cancelled, current.version),
      ).resolves.toMatchObject({ outcome: "updated" });
    }
    const cancelled = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
      const queue = await client.query<{ run_id: string; state: string }>(
        `SELECT run_id,state FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY thread_follow_up_queue.queue_sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const receipts = await client.query<{ queued_run_id: string; state: string }>(
        `SELECT queued_run_id,state FROM thread_input_receipts
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY queue_sequence`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const head = await client.query<{ active_run_id: string }>(
        `SELECT active_run_id FROM thread_execution_heads
          WHERE tenant_id=$1 AND thread_id=$2`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      const inputs = await client.query<{ run_id: string }>(
        `SELECT run_id FROM run_execution_inputs
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY created_at,run_id`,
        [f.tenantScope.tenantId, f.thread.id],
      );
      return {
        queue: queue.rows,
        receipts: receipts.rows,
        head: head.rows[0],
        inputs: inputs.rows,
      };
    });
    expect(cancelled.queue).toEqual([
      { run_id: firstRun.id, state: "cancelled" },
      { run_id: secondRun.id, state: "cancelled" },
      { run_id: thirdRun.id, state: "active" },
    ]);
    expect(cancelled.receipts).toEqual([
      { queued_run_id: firstRun.id, state: "consumed" },
      { queued_run_id: secondRun.id, state: "cancelled" },
      { queued_run_id: thirdRun.id, state: "consumed" },
    ]);
    expect(cancelled.head).toEqual({ active_run_id: thirdRun.id });
    expect(cancelled.inputs.map((item) => item.run_id).sort()).toEqual(
      [firstRun.id, thirdRun.id].sort(),
    );
  });

  it.each(["claim", "model_start"] as const)(
    "V2 writer 在 %s 后崩溃：Context 与队列按持久边界恢复",
    async (boundary) => {
      const f = await serialQueueFixture(`writer-recovery-${boundary}-${suffix}`);
      const creation = new PgRunDispatchCreation(runtime);
      const now = isoTimestamp("2099-07-26T00:00:00.000Z");
      const firstRun = createRun({
        id: runId(`recovery-first-${boundary}-${suffix}`),
        thread: f.thread,
        now,
      });
      const secondRun = createRun({
        id: runId(`recovery-second-${boundary}-${suffix}`),
        thread: f.thread,
        now,
      });
      const runs = [firstRun, secondRun] as const;
      for (const [index, run] of runs.entries()) {
        const inputText = `崩溃恢复输入 ${index}`;
        await creation.createQueuedRun({
          scope: f.tenantScope,
          run,
          thread: f.thread,
          inputText,
          idempotency: {
            key: `writer-recovery-key-${suffix}-${index}`,
            requestHash: requestDigest(inputText),
          },
        });
      }
      const dispatch = (
        await runDispatchOutbox.claim({
          tenantId: f.tenantScope.tenantId,
          dispatcherId: "writer-recovery-dispatcher",
          limit: 10,
          leaseMilliseconds: 30_000,
        })
      )[0];
      if (dispatch === undefined) throw new Error("恢复测试 dispatch 缺失");
      const claimed = await persistence.claim({
        scope: dispatch.scope as ExecutionScope,
        workerId: "crashed-thread-writer",
        leaseDurationMs: 2_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("恢复测试 writer claim 失败");
      const scope = dispatch.scope as ExecutionScope;
      const attemptId = claimed.snapshot.attempt.attemptId;
      // Context run_started 与 claim 同一事务，不能观察到已领取但未写 Context 起点。
      const contextStart = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(
          `SELECT kind FROM thread_context_entries
          WHERE tenant_id=$1 AND thread_id=$2 AND attempt_id=$3 ORDER BY sequence`,
          [scope.tenantId, scope.threadId, attemptId],
        ),
      );
      expect(contextStart.rows).toEqual([{ kind: "run_started" }, { kind: "user_message" }]);
      if (boundary === "model_start") {
        const start = await persistence.mutate(
          signed({
            idempotencyKey: `${attemptId}/model-checkpoint`,
            fence: claimed.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            nextStage: "model_execution_started",
            events: [],
            outbox: [],
          }),
        );
        if (start.outcome !== "applied") throw new Error("模型 checkpoint 未提交");
        const permit = await persistence.issueExternalEffectPermit({
          fence: claimed.fence,
          expectedAttemptVersion: start.attemptVersion,
          effect: "model_start",
          call: {
            callId: `${attemptId}/model`,
            toolName: "model",
            argsDigest: sha256Digest(requestDigest("model")),
          },
          permitDurationMs: 500,
        });
        if (permit.outcome !== "authorized") throw new Error("模型许可未签发");
        await expect(
          persistence.consumeExternalEffectPermit({
            fence: claimed.fence,
            expectedAttemptVersion: start.attemptVersion,
            permit: permit.permit,
          }),
        ).resolves.toMatchObject({ outcome: "consumed" });
      }
      await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query("SELECT pg_sleep(2.05)"),
      );
      await expect(
        persistence.recoverExpiredAttempt({
          scope: dispatch.scope as ExecutionScope,
          decision: "safe_fail",
        }),
      ).resolves.toBe("recovered");
      const recovered = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
        const queue = await client.query<{ run_id: string; state: string }>(
          `SELECT run_id,state FROM thread_follow_up_queue
          WHERE tenant_id=$1 AND thread_id=$2 ORDER BY queue_sequence`,
          [f.tenantScope.tenantId, f.thread.id],
        );
        const head = await client.query<{ active_run_id: string; writer_token: string | null }>(
          `SELECT active_run_id,writer_token FROM thread_execution_heads
          WHERE tenant_id=$1 AND thread_id=$2`,
          [f.tenantScope.tenantId, f.thread.id],
        );
        const result = await client.query<{ outcome: string }>(
          `SELECT outcome FROM run_workspace_results WHERE tenant_id=$1 AND run_id=$2`,
          [f.tenantScope.tenantId, firstRun.id],
        );
        const nextInput = await client.query(
          `SELECT 1 FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
          [f.tenantScope.tenantId, secondRun.id],
        );
        const attempt = await client.query(
          `SELECT status FROM execution_attempts WHERE tenant_id=$1 AND attempt_id=$2`,
          [scope.tenantId, attemptId],
        );
        return {
          attempt: attempt.rows[0],
          queue: queue.rows,
          head: head.rows[0],
          result: result.rows[0],
          nextInputCount: nextInput.rowCount,
        };
      });
      if (boundary === "model_start") {
        expect(recovered.attempt).toEqual({ status: "abandoned" });
        expect(recovered.queue).toEqual([
          { run_id: firstRun.id, state: "active" },
          { run_id: secondRun.id, state: "queued" },
        ]);
        expect(recovered.head).toEqual({ active_run_id: firstRun.id, writer_token: null });
        expect(recovered.nextInputCount).toBe(0);
        return;
      }
      expect(recovered.attempt).toEqual({ status: "failed" });
      expect(recovered.queue).toEqual([
        { run_id: firstRun.id, state: "failed" },
        { run_id: secondRun.id, state: "active" },
      ]);
      expect(recovered.head).toEqual({ active_run_id: secondRun.id, writer_token: null });
      expect(recovered.result).toEqual({ outcome: "failed_before_commit" });
      expect(recovered.nextInputCount).toBe(1);
    },
  );

  it("过期 ack 不能覆盖重领，两个连接只会产生一个下一代 claim", async () => {
    const f = await fixture(`dispatch-reclaim-${suffix}`);
    await expect(
      runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: " \t ",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
    ).rejects.toThrow("dispatcherId");
    await expect(
      runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: "too-long-dispatcher",
        limit: 1,
        leaseMilliseconds: 300_001,
      }),
    ).rejects.toThrow("Outbox lease");
    const first = (
      await runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: "first-dispatcher",
        limit: 1,
        leaseMilliseconds: 1_000,
      })
    )[0];
    if (first === undefined) throw new Error("首次 claim 缺失");
    const outboxId = first.outboxId;
    await admin.query(
      `UPDATE "${schema}".run_dispatch_outbox
          SET lease_expires_at=clock_timestamp()-interval '1 second'
        WHERE tenant_id=$1 AND outbox_id=$2`,
      [f.scope.tenantId, outboxId],
    );
    const [lateAck, reclaimLeft, reclaimRight] = await Promise.all([
      runDispatchOutbox.acknowledge({ claim: first, outcome: "dispatched" }),
      runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: "second-dispatcher-left",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
      runDispatchOutbox.claim({
        tenantId: f.scope.tenantId,
        dispatcherId: "second-dispatcher-right",
        limit: 1,
        leaseMilliseconds: 30_000,
      }),
    ]);
    await lateAck;
    const next = [...reclaimLeft, ...reclaimRight];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ outboxId, generation: first.generation + 1 });
    const winner = next[0];
    if (winner === undefined) throw new Error("重领 winner 缺失");
    await expect(
      runDispatchOutbox.acknowledge({
        claim: winner,
        outcome: "defer",
        retryAfterMilliseconds: 86_400_001,
      }),
    ).rejects.toThrow("Outbox defer");
    await runDispatchOutbox.acknowledge({ claim: winner, outcome: "dispatched" });
  });

  it("COMMIT 响应丢失后，即使 Thread 已归档仍先按同键读回", async () => {
    const label = `dispatch-unknown-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`dispatch-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`dispatch-tenant-${label}`),
      ownerMembershipId: membershipId(`dispatch-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`dispatch-thread-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "响应丢失后归档",
      now,
    });
    await repositories.threads.create(scope, thread);
    await repositories.workspaces.create(
      scope,
      createWorkspace({ id: workspaceId(`dispatch-workspace-${label}`), thread, now }),
    );
    const command = {
      scope,
      run: createRun({ id: runId(`dispatch-run-${label}`), thread, now }),
      thread,
      inputText: "提交成功但响应丢失",
      idempotency: { key: `dispatch-key-${label}`, requestHash: "c".repeat(64) },
    } as const;
    const lossy = new PgRunDispatchCreation(runtime, {
      afterCommit: () => {
        throw new Error("模拟响应丢失");
      },
    });
    await expect(lossy.createQueuedRun(command)).resolves.toMatchObject({ outcome: "replayed" });
    await expect(
      new PgArchiveThreadCommand(runtime).archiveThread({ scope, threadId: thread.id }),
    ).resolves.toMatchObject({ outcome: "archived" });
    await expect(runDispatchCreation.createQueuedRun(command)).resolves.toMatchObject({
      outcome: "replayed",
      entity: { id: command.run.id },
    });
    await expect(
      runDispatchCreation.createQueuedRun({
        ...command,
        inputText: "同键不同载荷",
        idempotency: { ...command.idempotency, requestHash: "d".repeat(64) },
      }),
    ).resolves.toEqual({ outcome: "key_conflict" });
  });

  it("Thread 创建在 COMMIT 响应丢失后精确重放，且不会留下第二个 Workspace", async () => {
    const label = `thread-unknown-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`thread-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`thread-tenant-${label}`),
      ownerMembershipId: membershipId(`thread-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`thread-id-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "Thread 提交响应丢失",
      now,
    });
    const workspace = createWorkspace({
      id: workspaceId(`thread-workspace-${label}`),
      thread,
      now,
    });
    const command = {
      scope,
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      thread,
      workspace,
      idempotency: { key: `thread-key-${label}`, requestHash: "a".repeat(64) },
    } as const;
    const lossy = new PgThreadCreation(runtime, {
      afterCommit: () => {
        throw new Error("模拟 Thread 提交响应丢失");
      },
    });
    await expect(lossy.createThread(command)).resolves.toMatchObject({
      outcome: "replayed",
      entity: { id: thread.id },
    });
    await expect(new PgThreadCreation(runtime).createThread(command)).resolves.toMatchObject({
      outcome: "replayed",
      entity: { id: thread.id },
    });
    const conflictingThread = createThread({
      id: threadId(`thread-conflict-id-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "同键不同标题",
      now,
    });
    await expect(
      new PgThreadCreation(runtime).createThread({
        ...command,
        thread: conflictingThread,
        workspace: createWorkspace({
          id: workspaceId(`thread-conflict-workspace-${label}`),
          thread: conflictingThread,
          now,
        }),
        idempotency: { ...command.idempotency, requestHash: "b".repeat(64) },
      }),
    ).resolves.toEqual({ outcome: "key_conflict" });
    const facts = await withTenantTransaction(runtime, scope, async (client) => {
      const [threads, workspaces] = await Promise.all([
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM threads WHERE tenant_id=$1",
          [scope.tenantId],
        ),
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM workspaces WHERE tenant_id=$1",
          [scope.tenantId],
        ),
      ]);
      return {
        threads: threads.rows[0]?.count,
        workspaces: workspaces.rows[0]?.count,
      };
    });
    expect(facts).toEqual({ threads: "1", workspaces: "1" });
  });

  it("Thread 创建直接命中 TransactionCommitUnknownError 后按原键精确读回", async () => {
    const label = `thread-transaction-unknown-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`thread-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`thread-tenant-${label}`),
      ownerMembershipId: membershipId(`thread-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`thread-id-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "事务 COMMIT 结果未知",
      now,
    });
    const workspace = createWorkspace({
      id: workspaceId(`thread-workspace-${label}`),
      thread,
      now,
    });
    const command = {
      scope,
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      thread,
      workspace,
      idempotency: { key: `thread-key-${label}`, requestHash: "e".repeat(64) },
    } as const;

    await expect(
      new PgThreadCreation(withLostCommitResponse(runtime)).createThread(command),
    ).resolves.toMatchObject({ outcome: "replayed", entity: { id: thread.id } });

    const facts = await withTenantTransaction(runtime, scope, async (client) => {
      const [threads, workspaces, idempotency] = await Promise.all([
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM threads WHERE tenant_id=$1 AND id=$2",
          [scope.tenantId, thread.id],
        ),
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM workspaces WHERE tenant_id=$1 AND id=$2",
          [scope.tenantId, workspace.id],
        ),
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM api_thread_idempotency_records
            WHERE tenant_id=$1 AND user_id=$2 AND idempotency_key=$3`,
          [scope.tenantId, scope.userId, command.idempotency.key],
        ),
      ]);
      return {
        threads: threads.rows[0]?.count,
        workspaces: workspaces.rows[0]?.count,
        idempotency: idempotency.rows[0]?.count,
      };
    });
    expect(facts).toEqual({ threads: "1", workspaces: "1", idempotency: "1" });
  });

  it("Thread 提交结果未知且恢复查询失败时返回稳定脱敏错误，事实仍可重放", async () => {
    const label = `thread-readback-failure-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`thread-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`thread-tenant-${label}`),
      ownerMembershipId: membershipId(`thread-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`thread-id-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "恢复查询也失败",
      now,
    });
    const command = {
      scope,
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      thread,
      workspace: createWorkspace({ id: workspaceId(`thread-workspace-${label}`), thread, now }),
      idempotency: { key: `thread-key-${label}`, requestHash: "d".repeat(64) },
    } as const;

    const unknownResult = new PgThreadCreation(
      withLostCommitResponse(runtime, { failReadback: true }),
    ).createThread(command);
    await expect(unknownResult).rejects.toMatchObject({
      name: "PersistenceError",
      code: "UNAVAILABLE",
      message: "读取 Thread 创建恢复结果暂时不可用",
    });
    await expect(unknownResult).rejects.not.toThrow("不得泄漏的恢复查询连接错误");
    await expect(new PgThreadCreation(runtime).createThread(command)).resolves.toMatchObject({
      outcome: "replayed",
      entity: { id: thread.id },
    });
  });

  it("Thread 创建中途 Workspace 写入失败时完整回滚 Thread 与幂等事实", async () => {
    const label = `thread-rollback-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`thread-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`thread-tenant-${label}`),
      ownerMembershipId: membershipId(`thread-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const existingThread = createThread({
      id: threadId(`thread-existing-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "已有 Thread",
      now,
    });
    const existingWorkspace = createWorkspace({
      id: workspaceId(`thread-shared-workspace-${label}`),
      thread: existingThread,
      now,
    });
    await repositories.threads.create(scope, existingThread);
    await repositories.workspaces.create(scope, existingWorkspace);

    const targetThread = createThread({
      id: threadId(`thread-target-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "必须整体回滚的 Thread",
      now,
    });
    const idempotencyKey = `thread-key-${label}`;
    await expect(
      new PgThreadCreation(runtime).createThread({
        scope,
        tenant: personal.tenant,
        user,
        membership: personal.ownerMembership,
        thread: targetThread,
        // 复用已存在的 Workspace ID，确保 Thread INSERT 后的第二次写入在真实 PG 中失败。
        workspace: createWorkspace({ id: existingWorkspace.id, thread: targetThread, now }),
        idempotency: { key: idempotencyKey, requestHash: "f".repeat(64) },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const facts = await withTenantTransaction(runtime, scope, async (client) => {
      const [threads, targetWorkspaces, idempotency, existingWorkspaces] = await Promise.all([
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM threads WHERE tenant_id=$1 AND id=$2",
          [scope.tenantId, targetThread.id],
        ),
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM workspaces WHERE tenant_id=$1 AND thread_id=$2",
          [scope.tenantId, targetThread.id],
        ),
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM api_thread_idempotency_records
            WHERE tenant_id=$1 AND user_id=$2 AND idempotency_key=$3`,
          [scope.tenantId, scope.userId, idempotencyKey],
        ),
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM workspaces
            WHERE tenant_id=$1 AND id=$2 AND thread_id=$3`,
          [scope.tenantId, existingWorkspace.id, existingThread.id],
        ),
      ]);
      return {
        threads: threads.rows[0]?.count,
        targetWorkspaces: targetWorkspaces.rows[0]?.count,
        idempotency: idempotency.rows[0]?.count,
        existingWorkspaces: existingWorkspaces.rows[0]?.count,
      };
    });
    expect(facts).toEqual({
      threads: "0",
      targetWorkspaces: "0",
      idempotency: "0",
      existingWorkspaces: "1",
    });
  });

  it("两个独立 PostgreSQL 连接首次并发创建 Thread 只会产生 created 与 replayed", async () => {
    const label = `thread-race-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`thread-race-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`thread-race-tenant-${label}`),
      ownerMembershipId: membershipId(`thread-race-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`thread-race-id-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "并发 Thread 创建",
      now,
    });
    const command = {
      scope,
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      thread,
      workspace: createWorkspace({
        id: workspaceId(`thread-race-workspace-${label}`),
        thread,
        now,
      }),
      idempotency: { key: `thread-race-key-${label}`, requestHash: "c".repeat(64) },
    } as const;
    // 两个独立 Pool 强制走不同物理连接；advisory lock 不能依赖单例或对象内存。
    const firstConnection = createPostgresPool({
      connectionString: runtimeConnectionString,
      schema,
      maxConnections: 1,
    });
    const secondConnection = createPostgresPool({
      connectionString: runtimeConnectionString,
      schema,
      maxConnections: 1,
    });
    let outcomes: readonly [
      Awaited<ReturnType<PgThreadCreation["createThread"]>>,
      Awaited<ReturnType<PgThreadCreation["createThread"]>>,
    ];
    try {
      outcomes = await Promise.all([
        new PgThreadCreation(firstConnection).createThread(command),
        new PgThreadCreation(secondConnection).createThread(command),
      ]);
    } finally {
      await Promise.all([firstConnection.end(), secondConnection.end()]);
    }
    const [left, right] = outcomes;
    expect([left.outcome, right.outcome].sort()).toEqual(["created", "replayed"]);
    const facts = await withTenantTransaction(runtime, scope, async (client) => {
      const [threads, workspaces] = await Promise.all([
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM threads WHERE tenant_id=$1",
          [scope.tenantId],
        ),
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM workspaces WHERE tenant_id=$1",
          [scope.tenantId],
        ),
      ]);
      return { threads: threads.rows[0]?.count, workspaces: workspaces.rows[0]?.count };
    });
    expect(facts).toEqual({ threads: "1", workspaces: "1" });
  });

  it("Thread 幂等键按 Tenant 隔离，相同键不会跨租户读回", async () => {
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const key = `thread-isolation-key-${suffix}`;
    const createFor = async (suffixPart: string) => {
      const user = createUser(userId(`thread-isolation-user-${suffixPart}-${suffix}`), now);
      const personal = createPersonalTenant({
        id: tenantId(`thread-isolation-tenant-${suffixPart}-${suffix}`),
        ownerMembershipId: membershipId(`thread-isolation-member-${suffixPart}-${suffix}`),
        owner: user,
        createdAt: now,
      });
      const scope = { tenantId: personal.tenant.id, userId: user.id };
      await repositories.tenants.createPersonal({
        user,
        tenant: personal.tenant,
        membership: personal.ownerMembership,
      });
      const thread = createThread({
        id: threadId(`thread-isolation-id-${suffixPart}-${suffix}`),
        tenant: personal.tenant,
        user,
        membership: personal.ownerMembership,
        title: "同键隔离",
        now,
      });
      return new PgThreadCreation(runtime).createThread({
        scope,
        tenant: personal.tenant,
        user,
        membership: personal.ownerMembership,
        thread,
        workspace: createWorkspace({
          id: workspaceId(`thread-isolation-workspace-${suffixPart}-${suffix}`),
          thread,
          now,
        }),
        idempotency: { key, requestHash: "d".repeat(64) },
      });
    };
    const [left, right] = await Promise.all([createFor("a"), createFor("b")]);
    expect(left.outcome).toBe("created");
    expect(right.outcome).toBe("created");
  });

  it("重命名与撤销 Membership 线性化：撤权先提交拒绝改名，改名持锁时撤权等待", async () => {
    const f = await fixture(`rename-revoke-${suffix}`);
    const scope = { tenantId: f.scope.tenantId, userId: f.user.id };
    const command = new PgRenamePersonalThreadCommand(runtime);
    await admin.query(
      `UPDATE "${schema}".memberships SET status='revoked' WHERE tenant_id=$1 AND user_id=$2`,
      [scope.tenantId, scope.userId],
    );
    expect(
      await command.renamePersonalThread({ scope, threadId: f.thread.id, title: "撤权后" }),
    ).toEqual({ outcome: "not_authorized" });
    await admin.query(
      `UPDATE "${schema}".memberships SET status='active' WHERE tenant_id=$1 AND user_id=$2`,
      [scope.tenantId, scope.userId],
    );

    let signalLocked!: () => void;
    let releaseCommand!: () => void;
    const membershipLocked = new Promise<void>((resolve) => (signalLocked = resolve));
    const resumeCommand = new Promise<void>((resolve) => (releaseCommand = resolve));
    const pausedPool = {
      ...runtime,
      connect: async () => {
        const client = await runtime.connect();
        return new Proxy(client, {
          get(target, property, receiver) {
            if (property !== "query") return Reflect.get(target, property, receiver) as unknown;
            return async (...args: Parameters<typeof target.query>) => {
              const result = await target.query(...args);
              const sql = typeof args[0] === "string" ? args[0] : "";
              if (sql.includes("FOR SHARE OF membership")) {
                signalLocked();
                await resumeCommand;
              }
              return result;
            };
          },
        });
      },
    } as unknown as Pool;
    const pausedRename = new PgRenamePersonalThreadCommand(pausedPool).renamePersonalThread({
      scope,
      threadId: f.thread.id,
      title: "改名先提交",
    });
    await membershipLocked;
    const revoker = await admin.connect();
    try {
      await revoker.query("BEGIN");
      const pid = Number((await revoker.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid);
      let revokeSettled = false;
      const revoke = revoker
        .query(
          `UPDATE "${schema}".memberships SET status='revoked' WHERE tenant_id=$1 AND user_id=$2`,
          [scope.tenantId, scope.userId],
        )
        .finally(() => {
          revokeSettled = true;
        });
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        const state = await admin.query<{ waiting: boolean }>(
          "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        waiting = state.rows[0]?.waiting === true;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      expect(revokeSettled).toBe(false);
      releaseCommand();
      expect(await pausedRename).toMatchObject({ outcome: "renamed" });
      await revoke;
      await revoker.query("COMMIT");
      const reread = await admin.query<{ title: string }>(
        `SELECT title FROM "${schema}".threads WHERE tenant_id=$1 AND id=$2`,
        [scope.tenantId, f.thread.id],
      );
      expect(reread.rows[0]?.title).toBe("改名先提交");
    } finally {
      releaseCommand();
      await revoker.query("ROLLBACK").catch(() => undefined);
      revoker.release();
      await admin.query(
        `UPDATE "${schema}".memberships SET status='active' WHERE tenant_id=$1 AND user_id=$2`,
        [scope.tenantId, scope.userId],
      );
    }
  });

  it.each(["runs", "inputs"] as const)("真实 PG HTTP %s：同键重放与不同载荷冲突", async (route) => {
    const label = `dispatch-http-${route}-${suffix}`;
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");
    const user = createUser(userId(`dispatch-user-${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`dispatch-tenant-${label}`),
      ownerMembershipId: membershipId(`dispatch-member-${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await repositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const thread = createThread({
      id: threadId(`dispatch-thread-${label}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: "HTTP 幂等回放",
      now,
    });
    await repositories.threads.create(scope, thread);
    await repositories.workspaces.create(
      scope,
      createWorkspace({ id: workspaceId(`dispatch-workspace-${label}`), thread, now }),
    );
    const app = createApiApp(
      {
        auth: { resolve: async () => ({ tenantId: scope.tenantId, userId: scope.userId }) },
        repositories,
        createCapability: createApiCreateCapability({
          // 已有 Thread 的两种写入口都必须使用持久队列。
          threadCreation: { createThread: async () => ({ outcome: "not_authorized" }) },
          enqueueOutbox: runDispatchCreation,
          threadInputs: new PgThreadInputRouting(runtime),
        }),
        archiveThread: new PgArchiveThreadCommand(runtime),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
        cursorCodec: createThreadCursorCodec({
          activeKid: "integration-key",
          keys: [{ kid: "integration-key", secret: randomBytes(32).toString("base64url") }],
          clock: { now: () => now },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: { probe: async () => runtime.query("SELECT 1").then(() => undefined) },
        clock: { now: () => now },
        ids: {
          thread: () => threadId(`unused-thread-${label}`),
          run: () => runId(`dispatch-run-${label}`),
          workspace: () => workspaceId(`unused-workspace-${label}`),
        },
      },
      { logger: false },
    );
    try {
      const request = {
        method: "POST" as const,
        url: `/v1/threads/${thread.id}/${route}`,
        headers: { authorization: "Bearer integration", "idempotency-key": `http-key-${label}` },
        payload: { input: "HTTP 原始输入", ...(route === "inputs" ? { mode: "follow_up" } : {}) },
      };
      const first = await app.inject(request);
      expect(first.statusCode).toBe(200);
      if (route === "runs") {
        const archived = await app.inject({
          method: "DELETE",
          url: `/v1/threads/${thread.id}`,
          headers: { authorization: "Bearer integration" },
        });
        expect(archived.statusCode).toBe(200);
      } else {
        const data = first.json().data;
        expect(data).toMatchObject({ disposition: "queued", queueSequence: 1 });
        const receipt = await app.inject({
          method: "GET",
          url: `${request.url}/${data.receiptId}`,
          headers: { authorization: "Bearer integration" },
        });
        expect(receipt.statusCode).toBe(200);
        expect(receipt.json().data).toEqual(data);
        const hidden = await app.inject({ ...request, url: `/v1/threads/missing-${label}/inputs` });
        expect(hidden.statusCode).toBe(404);
        expect(hidden.json().error.code).toBe("NOT_FOUND");
      }
      const replay = await app.inject(request);
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data).toEqual(first.json().data);
      const conflict = await app.inject({
        ...request,
        payload: { ...request.payload, input: "HTTP 不同输入" },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error.code).toBe("CONFLICT");
    } finally {
      await app.close();
    }
  });

  it.each(["workbench", "api", "playground"] as const)(
    "开发黑盒 Gate（%s）：真实 HTTP、PG 原子创建、投递、Faux Pi 执行与 Sandbox 收敛",
    exerciseRunPath,
  );

  async function exerciseRunPath(origin: "workbench" | "api" | "playground") {
    const label = `m4-e2e-${randomUUID()}`;
    const now = isoTimestamp(new Date().toISOString());
    const userA = createUser(userId(`m4-user-a-${label}`), now);
    const tenantA = createPersonalTenant({
      id: tenantId(`m4-tenant-a-${label}`),
      ownerMembershipId: membershipId(`m4-member-a-${label}`),
      owner: userA,
      createdAt: now,
    });
    const userB = createUser(userId(`m4-user-b-${label}`), now);
    const tenantB = createPersonalTenant({
      id: tenantId(`m4-tenant-b-${label}`),
      ownerMembershipId: membershipId(`m4-member-b-${label}`),
      owner: userB,
      createdAt: now,
    });
    await repositories.tenants.createPersonal({
      user: userA,
      tenant: tenantA.tenant,
      membership: tenantA.ownerMembership,
    });
    await repositories.tenants.createPersonal({
      user: userB,
      tenant: tenantB.tenant,
      membership: tenantB.ownerMembership,
    });

    let requestAuthorization = "Bearer dev-user-a";
    if (origin === "api") {
      const apiKey = createApiKeyToken();
      requestAuthorization = `Bearer ${apiKey}`;
      const keyStore = createPostgresPool({
        connectionString: adminUrl,
        schema,
        maxConnections: 1,
      });
      try {
        await new PgApiKeyRepository(keyStore).create({
          scope: { tenantId: tenantA.tenant.id, userId: userA.id },
          createdBy: userA.id,
          keyHash: hashApiKey(apiKey),
          prefix: apiKey.slice(0, 12),
          name: "M4 公开 API",
          scopes: ["threads:read", "threads:create", "runs:read", "runs:create"].map(apiKeyScope),
          now,
        });
      } finally {
        await keyStore.end();
      }
    }
    const definitionId = `m4-agent-${label}`;
    const draftId = `m4-draft-${label}`;
    const nextDraftId = `m4-next-draft-${label}`;
    const revokedRevisionId = `m4-revoked-${label}`;
    let otherPlaygroundThreadId: ReturnType<typeof threadId> | undefined;
    // 两个写工具：首轮只给其中一个填模拟返回，续聊两个都不填。
    const mockedToolVersionId = `m4-mocked-${label}`;
    const realToolVersionId = `m4-real-${label}`;
    const toolInput = normalizeExternalToolSchema({
      type: "object",
      properties: { order: { type: "string" } },
      required: ["order"],
      additionalProperties: false,
    });
    const externalCalls = () => [
      fauxToolCall("mcp__m4__mocked", { order: "A" }, { id: `m4-mocked-call-${randomUUID()}` }),
      fauxToolCall("mcp__m4__real", { order: "B" }, { id: `m4-real-call-${randomUUID()}` }),
    ];
    if (origin === "playground") {
      const otherPlaygroundThread = createThread({
        id: threadId(`m4-playground-other-thread-${label}`),
        tenant: tenantA.tenant,
        user: userA,
        membership: tenantA.ownerMembership,
        title: "同租户其他 Thread",
        now,
      });
      otherPlaygroundThreadId = otherPlaygroundThread.id;
      await repositories.threads.create(
        { tenantId: tenantA.tenant.id, userId: userA.id },
        otherPlaygroundThread,
      );
      await admin.query(
        `INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active');`,
        [userA.id],
      );
      await admin.query(`INSERT INTO "${schema}".agent_definitions(id,status) VALUES($1,'draft')`, [
        definitionId,
      ]);
      for (const [versionId, name] of [
        [mockedToolVersionId, "mocked"],
        [realToolVersionId, "real"],
      ] as const) {
        await admin.query(
          `INSERT INTO "${schema}".external_tool_versions(tool_version_id,source,endpoint,model_tool_name,remote_tool_name,description,input_schema,input_schema_digest,timeout_ms,max_response_bytes,side_effect,idempotent,published_by,result_policy)
           VALUES($1,'mcp','https://8.8.8.8/mcp',$2,$3,'处理订单',$4,$5,1000,512,'write',false,$6,'content')`,
          [versionId, `mcp__m4__${name}`, name, toolInput.schema, toolInput.digest, userA.id],
        );
      }
      const draft = fakeAgentSnapshot({
        tools: {
          mode: "configured",
          builtinTools: [],
          externalTools: [
            { kind: "mcp", versionId: mockedToolVersionId },
            { kind: "mcp", versionId: realToolVersionId },
          ],
          clientTools: [
            {
              name: "client_lookup",
              description: "查询客户端数据",
              inputSchema: { type: "object", properties: {}, additionalProperties: false },
            },
          ],
          toolCallingMode: "native",
        },
      });
      await admin.query(
        `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
         VALUES($1,$2,1,'draft',$3,$4,$5),($6,$2,2,'draft',$3,$4,$5),($7,$2,3,'published',$3,$4,$5)`,
        [
          draftId,
          definitionId,
          draft.content,
          draft.revisionDigest,
          userA.id,
          nextDraftId,
          revokedRevisionId,
        ],
      );
      await admin.query(
        `INSERT INTO "${schema}".agent_revision_revocations(revision_id) VALUES ($1)`,
        [revokedRevisionId],
      );
    }
    let readinessAvailable = true;
    let generatedThreadId = threadId(`m4-thread-${label}`);
    const generatedWorkspaceId = workspaceId(`m4-workspace-${label}`);
    let generatedRunId = runId(`m4-run-${label}`);
    const app = createApiApp(
      {
        auth: createDevelopmentAuthResolver({
          runtimeEnvironment: "test",
          principals: [
            { tenantId: tenantA.tenant.id, userId: userA.id },
            { tenantId: tenantB.tenant.id, userId: userB.id },
          ],
        }),
        repositories,
        apiKeys: new PgApiKeyRepository(runtime),
        playground: new PgPlaygroundRepository(runtime),
        threadContinuity: new PgThreadContinuityReadRepository(runtime),
        createCapability: createApiCreateCapability({
          threadCreation: new PgThreadCreation(runtime),
          enqueueOutbox: new PgRunDispatchCreation(runtime),
          threadInputs: new PgThreadInputRouting(runtime),
        }),
        archiveThread: new PgArchiveThreadCommand(runtime),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
        cursorCodec: createThreadCursorCodec({
          activeKid: "m4-e2e-key",
          keys: [{ kid: "m4-e2e-key", secret: randomBytes(32).toString("base64url") }],
          clock: { now: () => isoTimestamp(new Date().toISOString()) },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: {
          probe: async () => {
            if (!readinessAvailable) throw new Error("postgres-private-detail");
            await runtime.query("SELECT 1");
          },
        },
        clock: { now: () => isoTimestamp(new Date().toISOString()) },
        ids: {
          thread: () => generatedThreadId,
          workspace: () => generatedWorkspaceId,
          run: () => generatedRunId,
        },
      },
      { logger: false },
    );
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const baseUrl = new URL(address).origin;
    const request = async (path: string, init: RequestInit) => fetch(`${baseUrl}${path}`, init);
    type RunPathEnvelope = {
      readonly data?: {
        readonly id?: string;
        readonly status?: string;
        readonly threadId?: string;
        readonly runId?: string;
      };
      readonly error?: { readonly code?: string };
    };
    const responseJson = async (response: Response) => (await response.json()) as RunPathEnvelope;
    const followUp = (thread: string, revisionId = nextDraftId) =>
      request("/v1/playground/runs", {
        method: "POST",
        headers: {
          authorization: requestAuthorization,
          "content-type": "application/json",
          "idempotency-key": `m4-playground-follow-up-${label}`,
        },
        body: JSON.stringify({ definitionId, revisionId, threadId: thread, message: "续聊试跑" }),
      });
    // 只替换最后的发包；快照读取、地址检查和许可消费都走真实实现。
    // Session Factory 按包名加载注入到应用里的构建产物，这里须取同一份模块。
    const { McpExternalToolTransport } = await import(
      "../../runtime-ts/apps/agent-worker/node_modules/@hoox/tool-router/dist/index.js"
    );
    const sent =
      origin === "playground"
        ? vi
            .spyOn(McpExternalToolTransport.prototype, "invoke")
            .mockResolvedValue({ body: Buffer.from("订单已处理"), contentType: "text/plain" })
        : undefined;
    const sentTools = () => sent?.mock.calls.map(([call]) => call.tool.toolVersionId);
    try {
      if (origin === "playground") {
        const requestInit = {
          method: "POST",
          headers: {
            authorization: requestAuthorization,
            "content-type": "application/json",
            "idempotency-key": `m4-playground-${label}`,
          },
          body: JSON.stringify({
            definitionId,
            revisionId: draftId,
            message: "草稿试运行",
            mocks: {
              client_lookup: { result: "本地模拟结果" },
              [mockedToolVersionId]: { status: "模拟已处理" },
            },
          }),
        };
        const invalidMocks = await request("/v1/playground/runs", {
          ...requestInit,
          body: JSON.stringify({
            definitionId,
            revisionId: draftId,
            message: "草稿试运行",
            mocks: 0,
          }),
        });
        expect(invalidMocks.status).toBe(400);
        const created = await request("/v1/playground/runs", requestInit);
        expect(created.status).toBe(200);
        const receipt = (await responseJson(created)).data;
        if (receipt?.runId === undefined || receipt.threadId === undefined)
          throw new Error("Playground 受理响应缺少 Run 或 Thread ID");
        generatedRunId = runId(receipt.runId);
        generatedThreadId = threadId(receipt.threadId);
        const replay = await request("/v1/playground/runs", requestInit);
        expect(replay.status).toBe(200);
        expect((await responseJson(replay)).data).toEqual(receipt);
        let continuation: Promise<Response> | undefined;
        let activeConflict: Response | undefined;
        try {
          await withTenantTransaction(runtime, { tenantId: tenantA.tenant.id }, async (worker) => {
            const {
              rows: [head],
            } = await worker.query<{ pid: number }>(
              `SELECT pg_backend_pid() AS pid FROM thread_execution_heads
               WHERE tenant_id=$1 AND thread_id=$2 FOR UPDATE`,
              [tenantA.tenant.id, generatedThreadId],
            );
            if (!head) throw new Error("缺少试跑执行队首");
            continuation = followUp(generatedThreadId).then((response) => {
              activeConflict = response;
              return response;
            });
            await expect
              .poll(async () => {
                if (activeConflict) return true;
                const {
                  rows: [lock],
                } = await admin.query<{ blocked: boolean }>(
                  `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked`,
                  [head.pid],
                );
                return lock?.blocked;
              })
              .toBe(true);
            // 模拟 Worker 写入上下文时的外键检查。旧受理路径等待队首时阻塞该锁。
            await worker.query(
              "SELECT 1 FROM threads WHERE tenant_id=$1 AND id=$2 FOR KEY SHARE NOWAIT",
              [tenantA.tenant.id, generatedThreadId],
            );
            expect(activeConflict?.status).toBe(409);
          });
        } finally {
          await continuation;
        }
        if (!activeConflict) throw new Error("缺少续聊冲突响应");
        expect((await responseJson(activeConflict)).error?.code).toBe("CONFLICT");
        const otherRevision = await followUp(generatedThreadId, "agent_default_revision_1");
        expect(otherRevision.status).toBe(404);
        expect((await responseJson(otherRevision)).error?.code).toBe("NOT_FOUND");
        const ordinaryAuthorization = "Bearer dev-user-a";
        const hiddenPlaygroundContinuity = await request(
          `/v1/threads/${generatedThreadId}/continuity`,
          { headers: { authorization: ordinaryAuthorization } },
        );
        const missingContinuity = await request(
          `/v1/threads/${threadId(`m4-missing-continuity-${label}`)}/continuity`,
          { headers: { authorization: ordinaryAuthorization } },
        );
        expect(hiddenPlaygroundContinuity.status).toBe(404);
        const hiddenBody = await responseJson(hiddenPlaygroundContinuity);
        const missingBody = await responseJson(missingContinuity);
        expect(hiddenBody).toMatchObject({ error: { code: "NOT_FOUND" } });
        expect(hiddenBody.error?.code).toBe(missingBody.error?.code);
        const evaluationThreadId = threadId(`m4-evaluation-continuity-${label}`);
        await admin.query(
          `INSERT INTO "${schema}".threads(
             tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id,is_playground,is_evaluation
           ) SELECT tenant_id,$2,created_by_user_id,'隐藏的评测 Thread',status,clock_timestamp(),clock_timestamp(),agent_definition_id,false,true
             FROM "${schema}".threads WHERE tenant_id=$1 AND id=$3`,
          [tenantA.tenant.id, evaluationThreadId, generatedThreadId],
        );
        const hiddenEvaluationContinuity = await request(
          `/v1/threads/${evaluationThreadId}/continuity`,
          { headers: { authorization: ordinaryAuthorization } },
        );
        expect(hiddenEvaluationContinuity.status).toBe(404);
        expect((await responseJson(hiddenEvaluationContinuity)).error?.code).toBe(
          missingBody.error?.code,
        );
        for (const invalidThreadId of [evaluationThreadId, otherPlaygroundThreadId]) {
          if (invalidThreadId === undefined) throw new Error("缺少非试跑对话夹具");
          const rejected = await followUp(invalidThreadId);
          expect(rejected.status).toBe(404);
          expect((await responseJson(rejected)).error?.code).toBe("NOT_FOUND");
        }
      } else {
        const threadRequest = {
          method: "POST",
          headers: {
            authorization: requestAuthorization,
            "content-type": "application/json",
            "idempotency-key": `m4-thread-key-${label}`,
          },
          body: JSON.stringify({ title: "M4 开发黑盒任务" }),
        } as const;
        const createdThread = await request("/v1/threads", threadRequest);
        expect(createdThread.status).toBe(200);
        const replayedThread = await request("/v1/threads", threadRequest);
        expect(replayedThread.status).toBe(200);
        expect((await responseJson(replayedThread)).data?.id).toBe(
          (await responseJson(createdThread.clone())).data?.id,
        );

        if (origin === "workbench") {
          const rename = await request(`/v1/threads/${generatedThreadId}`, {
            method: "PATCH",
            headers: { authorization: requestAuthorization, "content-type": "application/json" },
            body: JSON.stringify({ title: "重命名后的任务" }),
          });
          expect(rename.status).toBe(200);
          const reread = await request(`/v1/threads/${generatedThreadId}`, {
            headers: { authorization: requestAuthorization },
          });
          expect(await reread.json()).toMatchObject({ data: { title: "重命名后的任务" } });
          const continuity = await request(`/v1/threads/${generatedThreadId}/continuity`, {
            headers: { authorization: requestAuthorization },
          });
          expect(continuity.status).toBe(200);
          expect(await continuity.json()).toMatchObject({
            data: { queueDepth: 0, contextSequence: 0, compactionWindow: 0 },
          });
          await admin.query(
            `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at)
             VALUES ($1,$2,$3,'succeeded',clock_timestamp(),clock_timestamp())`,
            [tenantA.tenant.id, `m4-legacy-run-${label}`, generatedThreadId],
          );
        }
        const runRequest = {
          method: "POST",
          headers: {
            authorization: requestAuthorization,
            "content-type": "application/json",
            "idempotency-key": `m4-run-key-${label}`,
          },
          body: JSON.stringify({ input: "仅完成这个没有交付物的任务" }),
        } as const;
        const createdRun = await request(`/v1/threads/${generatedThreadId}/runs`, runRequest);
        expect(createdRun.status).toBe(200);
        const replayedRun = await request(`/v1/threads/${generatedThreadId}/runs`, runRequest);
        expect(replayedRun.status).toBe(200);
        expect((await responseJson(replayedRun)).data?.id).toBe(generatedRunId);
      }
      const persisted = await admin.query(
        `SELECT run.origin,run.status,outbox.state,agent.revision_id
         FROM "${schema}".runs run
         LEFT JOIN "${schema}".run_dispatch_outbox outbox ON outbox.tenant_id=run.tenant_id AND outbox.run_id=run.id
         JOIN "${schema}".run_agent_snapshots agent ON agent.tenant_id=run.tenant_id AND agent.run_id=run.id
        WHERE run.tenant_id=$1 AND run.id=$2`,
        [tenantA.tenant.id, generatedRunId],
      );
      expect(persisted.rows).toEqual([
        expect.objectContaining({
          origin: origin === "workbench" ? "normal" : origin,
          status: "queued",
          state: "ready",
          ...(origin === "playground" ? { revision_id: draftId } : {}),
        }),
      ]);
      const guessedByOtherTenant = await request(`/v1/threads/${generatedThreadId}`, {
        headers: { authorization: "Bearer dev-user-b" },
      });
      expect(guessedByOtherTenant.status).toBe(404);
      expect((await responseJson(guessedByOtherTenant)).error?.code).toBe("NOT_FOUND");
      const hiddenContinuity = await request(`/v1/threads/${generatedThreadId}/continuity`, {
        headers: { authorization: "Bearer dev-user-b" },
      });
      expect(hiddenContinuity.status).toBe(404);

      readinessAvailable = false;
      const unavailable = await request("/ready", { method: "GET" });
      expect(unavailable.status).toBe(503);
      expect(JSON.stringify(await responseJson(unavailable))).not.toContain(
        "postgres-private-detail",
      );
      readinessAvailable = true;

      const gateway = new FakeSandboxGateway();
      let sandboxSequence = 0;
      const upstream: SandboxSessionRegistryPort = {
        acquire: async () => {
          const sandbox = await gateway.create({
            templateId: "m4-faux-template",
            ttlSeconds: 120,
          });
          sandboxSequence += 1;
          return {
            outcome: "ready",
            session: {
              registryId: `m4-registry-${label}-${sandboxSequence}`,
              providerKey: "cube",
              providerSandboxId: sandbox.id,
              mode: "created",
              sandbox,
            },
          };
        },
        settle: async ({ session, disposition }) => {
          if (disposition === "pause") await session.sandbox.pause();
          else await session.sandbox.kill({ ignoreNotFound: true });
          return { outcome: "settled" };
        },
      };
      const faux = fauxProvider({
        api: `m4-faux-pi-${label}`,
        provider: `m4-faux-pi-${label}`,
        tokensPerSecond: 10_000,
      });
      faux.setResponses([
        ...(origin === "playground"
          ? [
              fauxAssistantMessage([
                fauxToolCall("client_lookup", {}, { id: "m4-mock-call" }),
                ...externalCalls(),
              ]),
            ]
          : []),
        fauxAssistantMessage("M4 Faux Pi 执行完成"),
      ]);
      const credentials = new InMemoryCredentialStore();
      await credentials.modify(faux.provider.id, async () => ({
        type: "api_key",
        key: "test-only-key",
      }));
      const modelRuntime = createModels({ credentials });
      modelRuntime.setProvider(faux.provider);
      const blobs = {} as BlobStore;
      const baseRolloutRepository = new PgRuntimeRolloutRepository(runtime);
      const openedRoot = vi.spyOn(baseRolloutRepository, "openRootStreamFromClaim");
      const loadedRecovery = vi.spyOn(baseRolloutRepository, "loadRecovery");
      let playgroundRolloutAuthorizationChecked = false;
      let playgroundRolloutAuthorizationFailure: unknown;
      const rolloutRepository = new Proxy(baseRolloutRepository, {
        get(target, property, receiver) {
          if (property !== "openRootStreamFromClaim")
            return Reflect.get(target, property, receiver) as unknown;
          return async (...args: Parameters<typeof target.openRootStreamFromClaim>) => {
            const opened = await target.openRootStreamFromClaim(...args);
            if (
              origin !== "playground" ||
              opened.outcome !== "ready" ||
              playgroundRolloutAuthorizationChecked
            )
              return opened;
            playgroundRolloutAuthorizationChecked = true;
            const validContext = opened.context;
            try {
              const before = await admin.query<{ count: string }>(
                `SELECT count(*)::text AS count FROM "${schema}".runtime_rollout_entries WHERE tenant_id=$1 AND run_id=$2`,
                [tenantA.tenant.id, validContext.scope.runId],
              );
              const appendWith = async (context: typeof validContext, key: string) => {
                try {
                  const result = await target.append({
                    context,
                    idempotencyKey: key,
                    entries: [{ kind: "assistant", body: { text: "unauthorized" } }],
                  });
                  return result.outcome === "not_authorized" ? { outcome: "rejected" } : result;
                } catch {
                  return { outcome: "rejected" } as const;
                }
              };
              expect(
                await appendWith(
                  { ...validContext, userId: userB.id },
                  `m4-wrong-creator-${label}`,
                ),
              ).toEqual({ outcome: "rejected" });
              expect(
                await appendWith(
                  {
                    ...validContext,
                    scope: {
                      ...validContext.scope,
                      threadId: otherPlaygroundThreadId ?? validContext.scope.threadId,
                    },
                  },
                  `m4-wrong-thread-${label}`,
                ),
              ).toEqual({ outcome: "rejected" });
              expect(
                await appendWith(
                  {
                    ...validContext,
                    scope: { ...validContext.scope, attemptId: `other-attempt-${label}` },
                  },
                  `m4-wrong-attempt-${label}`,
                ),
              ).toEqual({ outcome: "rejected" });
              await admin.query(
                `UPDATE "${schema}".memberships SET status='revoked' WHERE tenant_id=$1 AND user_id=$2`,
                [tenantA.tenant.id, userA.id],
              );
              try {
                expect(await appendWith(validContext, `m4-revoked-member-${label}`)).toEqual({
                  outcome: "rejected",
                });
              } finally {
                await admin.query(
                  `UPDATE "${schema}".memberships SET status='active' WHERE tenant_id=$1 AND user_id=$2`,
                  [tenantA.tenant.id, userA.id],
                );
              }
              expect(
                await appendWith(
                  {
                    ...validContext,
                    fence: {
                      ...validContext.fence,
                      runClaim: { ...validContext.fence.runClaim, token: `invalid-${label}` },
                    },
                  },
                  `m4-invalid-fence-${label}`,
                ),
              ).toEqual({ outcome: "rejected" });
              const after = await admin.query<{ count: string }>(
                `SELECT count(*)::text AS count FROM "${schema}".runtime_rollout_entries WHERE tenant_id=$1 AND run_id=$2`,
                [tenantA.tenant.id, validContext.scope.runId],
              );
              expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
            } catch (error) {
              playgroundRolloutAuthorizationFailure = error;
            }
            return opened;
          };
        },
      });
      const observations = createPgDurableObservationSession({
        blobRepository: new PgBlobLifecycleRepository(runtime),
        blobs,
        rolloutRepository,
        policy: { maxModelObservationBytes: 4096 },
      });
      const prepareHistory = vi.fn(
        createThreadHistoryReader(new PgThreadContextHistoryRepository(runtime, blobs), {
          record: async () => undefined,
        }),
      );
      const sessions = new PiWorkerSessionFactory(
        faux.getModel(),
        modelRuntime,
        observations.createRecorder,
        undefined,
        observations.prepare,
        undefined,
        undefined,
        prepareHistory,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        "native",
        undefined,
        undefined,
        {
          snapshots: new PgExternalToolSnapshotReader(workerCoordinator, {
            decrypt: () => {
              throw new Error("测试工具没有凭据");
            },
          }),
          allowPrivateAddresses: false,
        },
      );
      const consumedToolPermits = async (run: string) =>
        (
          await admin.query<{ tool_version_id: string }>(
            `SELECT permit.tool_version_id FROM "${schema}".external_effect_permits permit
              JOIN "${schema}".execution_attempts attempt USING (tenant_id,attempt_id)
             WHERE permit.tenant_id=$1 AND attempt.run_id=$2 AND permit.effect='tool_execution'
               AND permit.consumed_at IS NOT NULL
             ORDER BY permit.tool_version_id`,
            [tenantA.tenant.id, run],
          )
        ).rows.map((row) => row.tool_version_id);
      const registeredSandboxes = new PgBackedSandboxSessionRegistry(runtime, upstream, 120);
      const worker = new RunWorker(
        {
          persistence: new PgExecutionPersistence(runtime),
          threadContextBodies: new FakeThreadContextBodies(),
          revisions: new FakeRevisionVerifier(),
          sandboxes: registeredSandboxes,
          orphanSandboxes: registeredSandboxes,
          sessions,
          cancellation: new FakeCancellationPort(),
          clock: new FakeClock(),
          metrics: new FakeRecoveryMetrics(),
        },
        {
          workerId: "m4-development-worker",
          leaseDurationMs: 30_000,
          heartbeatMs: 10_000,
        },
      );
      // 复用现行 PgRunDispatchOutbox 的领取/确认协议；execute 位于领取事务之外，每次 tick 重新构造端口以模拟重启。
      const tick = async (input: {
        readonly tenantId: string;
        readonly dispatcherId: string;
        readonly limit: number;
        readonly leaseMilliseconds: number;
      }): Promise<number> => {
        const outbox = new PgRunDispatchOutbox(runtime);
        const claimed = await outbox.claim(input);
        for (const claim of claimed) {
          const result = await worker.execute(claim.scope as ExecutionScope).catch(() => undefined);
          // Gate 注入的 Worker 同步执行到终态；不能把已经 succeeded 的 Run 当作异步已投递。
          if (result?.outcome === "succeeded")
            await outbox.acknowledge({ claim, outcome: "terminal" });
          else if (result?.outcome === "waiting")
            await outbox.acknowledge({ claim, outcome: "waiting", retryAfterMilliseconds: 5_000 });
          else if (result?.outcome === "ignored" && result.reason === "terminal")
            await outbox.acknowledge({ claim, outcome: "terminal" });
          else await outbox.acknowledge({ claim, outcome: "defer", retryAfterMilliseconds: 5_000 });
        }
        return claimed.length;
      };
      expect(
        await tick({
          tenantId: tenantA.tenant.id,
          dispatcherId: "m4-development-dispatcher",
          limit: 1,
          leaseMilliseconds: 30_000,
        }),
      ).toBe(1);
      if (playgroundRolloutAuthorizationFailure !== undefined)
        throw playgroundRolloutAuthorizationFailure;
      if (origin === "playground") expect(playgroundRolloutAuthorizationChecked).toBe(true);
      // 模拟进程重启：新的 tick 必须重新构造 outbox 端口，不能复用前一次领取状态。
      expect(
        await tick({
          tenantId: tenantA.tenant.id,
          dispatcherId: "m4-development-dispatcher-restart",
          limit: 1,
          leaseMilliseconds: 30_000,
        }),
      ).toBe(0);
      expect(faux.state.callCount).toBe(origin === "playground" ? 2 : 1);
      if (origin === "workbench") {
        expect(openedRoot).toHaveBeenCalledOnce();
        expect(loadedRecovery).toHaveBeenCalledTimes(2);
        expect(prepareHistory).toHaveBeenCalledOnce();
        await expect(prepareHistory.mock.results[0]?.value).resolves.toMatchObject({
          messages: [{ role: "runtimeNotice", code: "legacy_history_gap" }],
        });
      }
      const modelPermit = await withTenantTransaction(
        runtime,
        { tenantId: tenantA.tenant.id },
        async (client) =>
          client.query<{ readonly count: string }>(
            `SELECT count(*)::text AS count FROM external_effect_permits
          WHERE tenant_id=$1 AND effect='model_start' AND consumed_at IS NOT NULL`,
            [tenantA.tenant.id],
          ),
      );
      expect(modelPermit.rows[0]?.count).toBe("1");
      const releasedFences = await withTenantTransaction(
        runtime,
        { tenantId: tenantA.tenant.id },
        async (client) => {
          const [claims, leases] = await Promise.all([
            client.query<{ readonly count: string }>(
              `SELECT count(*)::text AS count FROM run_claims
              WHERE tenant_id=$1 AND released_at IS NULL`,
              [tenantA.tenant.id],
            ),
            client.query<{ readonly count: string }>(
              `SELECT count(*)::text AS count FROM workspace_write_leases WHERE tenant_id=$1`,
              [tenantA.tenant.id],
            ),
          ]);
          return { claims: claims.rows[0]?.count, leases: leases.rows[0]?.count };
        },
      );
      expect(releasedFences).toEqual({ claims: "0", leases: "0" });
      const cleanup = new SandboxCleanupConsumer(
        new PgSandboxCleanupConsumerStore(runtime),
        new SandboxCleanupRouterResolver({ require: () => gateway as never }),
        "m4-development-cleanup",
      );
      expect(await cleanup.drainTenant(tenantA.tenant.id)).toBe(0);
      await cleanup.close();
      expect([...gateway.sandboxes.values()].every((sandbox) => sandbox.killed)).toBe(true);
      const succeeded = await request(`/v1/threads/${generatedThreadId}/runs/${generatedRunId}`, {
        headers: { authorization: requestAuthorization },
      });
      if (origin === "playground") {
        expect(succeeded.status).toBe(404);
        const status = await admin.query(
          `SELECT status FROM "${schema}".runs WHERE tenant_id=$1 AND id=$2`,
          [tenantA.tenant.id, generatedRunId],
        );
        expect(status.rows).toEqual([{ status: "succeeded" }]);
        const rollout = await admin.query(
          `SELECT kind FROM "${schema}".runtime_rollout_entries
            WHERE tenant_id=$1 AND run_id=$2 AND tool_call_id='m4-mock-call' ORDER BY sequence`,
          [tenantA.tenant.id, generatedRunId],
        );
        expect(rollout.rows).toEqual([{ kind: "tool_call" }, { kind: "tool_result" }]);
        const clientTools = await admin.query(
          `SELECT 1 FROM "${schema}".client_tool_calls WHERE tenant_id=$1 AND run_id=$2`,
          [tenantA.tenant.id, generatedRunId],
        );
        expect(clientTools.rowCount).toBe(0);
        expect(sentTools()).toEqual([realToolVersionId]);
        expect(await consumedToolPermits(generatedRunId)).toEqual([realToolVersionId]);
        const revokedStart = await request("/v1/playground/runs", {
          method: "POST",
          headers: {
            authorization: requestAuthorization,
            "content-type": "application/json",
            "idempotency-key": `m4-playground-revoked-${label}`,
          },
          body: JSON.stringify({ definitionId, revisionId: revokedRevisionId, message: "撤销版" }),
        });
        for (const rejected of [
          revokedStart,
          await followUp(generatedThreadId, revokedRevisionId),
        ]) {
          expect(rejected.status).toBe(409);
          expect((await responseJson(rejected)).error?.code).toBe("AGENT_REVISION_UNAVAILABLE");
        }
        expect(
          (
            await admin.query(
              `SELECT 1 FROM "${schema}".run_agent_snapshots WHERE tenant_id=$1 AND revision_id=$2`,
              [tenantA.tenant.id, revokedRevisionId],
            )
          ).rowCount,
        ).toBe(0);
        const continued = await followUp(generatedThreadId);
        expect(continued.status).toBe(200);
        const next = (await responseJson(continued)).data;
        expect(next?.threadId).toBe(generatedThreadId);
        expect(next?.runId).not.toBe(generatedRunId);
        expect((await responseJson(await followUp(generatedThreadId))).data).toEqual(next);
        expect((await followUp(generatedThreadId, draftId)).status).toBe(409);
        const pinned = await admin.query(
          `SELECT s.revision_id,i.input_text FROM "${schema}".run_agent_snapshots s
           JOIN "${schema}".run_execution_inputs i USING (tenant_id,run_id,thread_id)
           WHERE s.tenant_id=$1 AND s.run_id=$2 AND s.thread_id=$3`,
          [tenantA.tenant.id, next?.runId, generatedThreadId],
        );
        expect(pinned.rows).toEqual([{ revision_id: nextDraftId, input_text: "续聊试跑" }]);
        sent?.mockClear();
        faux.setResponses([
          fauxAssistantMessage(externalCalls()),
          fauxAssistantMessage("续聊完成"),
        ]);
        expect(
          await tick({
            tenantId: tenantA.tenant.id,
            dispatcherId: "m4-playground-follow-up",
            limit: 1,
            leaseMilliseconds: 30_000,
          }),
        ).toBe(1);
        expect(sentTools()?.sort()).toEqual([mockedToolVersionId, realToolVersionId]);
        expect(await consumedToolPermits(next?.runId ?? "")).toEqual([
          mockedToolVersionId,
          realToolVersionId,
        ]);
        await expect(prepareHistory.mock.results.at(-1)?.value).resolves.toMatchObject({
          messages: expect.arrayContaining([
            expect.objectContaining({ role: "user", text: "草稿试运行" }),
          ]),
        });
        expect(
          (
            await admin.query(`SELECT status FROM "${schema}".runs WHERE tenant_id=$1 AND id=$2`, [
              tenantA.tenant.id,
              next?.runId,
            ])
          ).rows,
        ).toEqual([{ status: "succeeded" }]);
      } else {
        expect(succeeded.status).toBe(200);
        expect((await responseJson(succeeded)).data?.status).toBe("succeeded");
      }
    } finally {
      sent?.mockRestore();
      await app.close();
    }
  }

  it("workerId 按 UTF-8 字节边界拒绝多字节超限且不泄漏数据库约束", async () => {
    const f = await fixture(`worker-id-${suffix}`);
    await expect(
      persistence.claim({
        scope: f.scope,
        workerId: "中".repeat(67),
        leaseDurationMs: 30_000,
      }),
    ).rejects.toThrow("UTF-8 字节长度");
    await expect(
      persistence.claim({
        scope: f.scope,
        workerId: "中".repeat(66),
        leaseDurationMs: 30_000,
      }),
    ).resolves.toMatchObject({ outcome: "claimed" });
  });

  it("没有 Skill 快照的 Run 领取仍返回发起者", async () => {
    const f = await fixture(`claim-no-skill-snapshot-${suffix}`);
    // 当前初始化会写入 Skill 快照；移除它以重现历史领取形状。
    const removed = await admin.query(
      `DELETE FROM "${schema}".run_skill_snapshots WHERE tenant_id=$1 AND run_id=$2`,
      [f.scope.tenantId, f.scope.runId],
    );
    expect(removed.rowCount).toBe(1);
    await expect(
      persistence.claim({
        scope: f.scope,
        workerId: "historical-requester",
        leaseDurationMs: 30_000,
      }),
    ).resolves.toMatchObject({ outcome: "claimed", snapshot: { requestedByUserId: f.user.id } });
  });

  it("Runtime 受限 SQL 直写也拒绝只含 tab/newline 的输入", async () => {
    const f = await fixture(`dispatch-blank-db-${suffix}`);
    const run = createRun({
      id: runId(`blank-run-${suffix}`),
      thread: f.thread,
      now: f.thread.createdAt,
    });
    await repositories.runs.create({ tenantId: f.scope.tenantId, userId: f.user.id }, run);
    await expect(
      withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
        client.query(
          `INSERT INTO run_execution_inputs(
             tenant_id,run_id,thread_id,workspace_id,root_run_id,base_revision_id,
             input_text,initial_projection,initial_projection_digest
           ) VALUES ($1,$2,$3,$4,$2,NULL,$5,$6::jsonb,$7)`,
          [
            f.scope.tenantId,
            run.id,
            f.scope.threadId,
            f.scope.workspaceId,
            "\t\n\r ",
            JSON.stringify({ schemaVersion: 2, checkpointId: "db-check", items: [] }),
            "f".repeat(64),
          ],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("执行初始化逐字段幂等，冲突输入不会被 ON CONFLICT 吞掉", async () => {
    const f = await fixture(`setup-${suffix}`);
    const original = {
      scope: f.scope,
      input: "执行 PostgreSQL Run Worker 集成任务",
      rolloutProjection: {
        schemaVersion: 2 as const,
        checkpointId: `cp-setup-${suffix}`,
        items: [],
      },
    };
    // fixture 的 checkpointId 含完整 label；用数据库事实读出后验证原命令重放与异命令冲突。
    const stored = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) =>
        client.query<{ initial_projection: typeof original.rolloutProjection }>(
          "SELECT initial_projection FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2",
          [f.scope.tenantId, f.scope.runId],
        ),
      { readOnly: true },
    );
    await expect(
      setup.initialize({
        ...original,
        rolloutProjection: stored.rows[0]?.initial_projection ?? original.rolloutProjection,
      }),
    ).resolves.toBe("already_exists");
    await expect(
      setup.initialize({
        ...original,
        input: "另一份不能被吞掉的输入",
        rolloutProjection: stored.rows[0]?.initial_projection ?? original.rolloutProjection,
      }),
    ).resolves.toBe("conflict");
  });

  it("初始化与数据库按同一 jsonb 规范化字节边界接受 64KiB 并确定拒绝超限", async () => {
    const maximum = await projectionAtStoredBytes(65_536);
    await expect(
      fixture(`projection-max-${suffix}`, maximum, "personal", "queued"),
    ).resolves.toBeDefined();

    const oversized = await projectionAtStoredBytes(65_537);
    await expect(
      fixture(`projection-over-${suffix}`, oversized, "personal", "queued"),
    ).rejects.toThrow("PostgreSQL 规范化 64KiB 上限");
  });

  it("model_start 只在持久 checkpoint 后签发且每 Attempt 永久一次", async () => {
    const f = await fixture(`model-permit-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "model-permit-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const firstCall = {
      callId: "model-start-1",
      toolName: "model",
      argsDigest: sha256Digest("1".repeat(64)),
    };
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        effect: "model_start",
        call: firstCall,
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    const checkpoint = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/model-checkpoint`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
        events: [],
        outbox: [],
      }),
    );
    expect(checkpoint.outcome).toBe("applied");
    const permit = await persistence.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 1,
      effect: "model_start",
      call: firstCall,
      permitDurationMs: 3_000,
    });
    expect(permit.outcome).toBe("authorized");
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        effect: "model_start",
        call: { ...firstCall, callId: "model-start-2" },
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
  });

  it("功能策略在许可签发后收窄时拒绝消费与 Provider 请求，已消费许可不复活", async () => {
    const f = await fixture(`effect-feature-gate-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "feature-gated-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("功能许可 claim 失败");
    const { fence } = claimed;
    const attemptId = claimed.snapshot.attempt.attemptId;
    const toolCall = {
      toolName: "sandbox_write_file",
      callId: `${attemptId}/tool`,
      argsDigest: sha256Digest("3".repeat(64)),
    };
    const checkpoint = await persistence.mutate(
      signed({
        idempotencyKey: `${attemptId}/model-checkpoint`,
        fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
        events: [
          {
            schemaVersion: 1,
            kind: "agent_event",
            sequence: 0,
            payload: { type: "tool.started", callId: toolCall.callId, name: toolCall.toolName },
          },
        ],
        effectInvocation: { callId: toolCall.callId, toolName: toolCall.toolName },
        outbox: [],
      }),
    );
    if (checkpoint.outcome !== "applied") throw new Error("模型 checkpoint 未提交");
    const expectedAttemptVersion = checkpoint.attemptVersion;
    const issue = () =>
      persistence.issueExternalEffectPermit({
        fence,
        expectedAttemptVersion,
        effect: "tool_execution",
        permitDurationMs: 10_000,
        call: toolCall,
      });
    const consumed = await persistence.issueExternalEffectPermit({
      fence,
      expectedAttemptVersion,
      effect: "model_start",
      permitDurationMs: 10_000,
      call: {
        toolName: "pi_model",
        callId: `${attemptId}/model/start`,
        argsDigest: sha256Digest("3".repeat(64)),
      },
    });
    const pending = await issue();
    if (consumed.outcome !== "authorized" || pending.outcome !== "authorized")
      throw new Error("外部动作许可未签发");
    const firstUse = { fence, expectedAttemptVersion, permit: consumed.permit };
    const nextUse = { fence, expectedAttemptVersion, permit: pending.permit };
    await expect(persistence.consumeExternalEffectPermit(firstUse)).resolves.toMatchObject({
      outcome: "consumed",
    });
    try {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=false`);
      const withoutPersonalization = await fixture(`effect-feature-disabled-at-claim-${suffix}`);
      const nextClaim = await persistence.claim({
        scope: withoutPersonalization.scope,
        workerId: "feature-disabled-at-claim-worker",
        leaseDurationMs: 30_000,
      });
      expect(nextClaim).toMatchObject({
        outcome: "claimed",
        snapshot: { personalizationEnabled: false },
      });
      if (nextClaim.outcome !== "claimed") throw new Error("未领取停用偏好的任务");
      await expect(
        persistence.checkProviderFeaturePolicy({ fence: nextClaim.fence }),
      ).resolves.toEqual({
        outcome: "active",
      });
      await expect(issue()).resolves.toEqual({ outcome: "feature_disabled" });
      await expect(persistence.checkProviderFeaturePolicy({ fence })).resolves.toEqual({
        outcome: "feature_disabled",
      });
      await expect(persistence.consumeExternalEffectPermit(nextUse)).resolves.toEqual({
        outcome: "feature_disabled",
      });
      await expect(persistence.consumeExternalEffectPermit(firstUse)).resolves.toEqual({
        outcome: "already_consumed",
      });
      await expect(
        persistence.mutate(
          signed({
            idempotencyKey: `${attemptId}/unsafe-feature-pause`,
            fence,
            expectedAttemptVersion,
            pauseForFeaturePolicy: true,
            nextRunStatus: "queued",
            nextAttemptStatus: "abandoned",
            nextStage: "finished",
            releaseFences: true,
            events: [],
            outbox: [],
          }),
        ),
      ).resolves.toEqual({ outcome: "feature_pause_unsafe" });
      await expect(
        persistence.mutate(
          signed({
            idempotencyKey: `${attemptId}/blocked-todo`,
            fence,
            expectedAttemptVersion,
            events: [
              {
                schemaVersion: 1,
                kind: "agent_event",
                sequence: 1,
                payload: {
                  type: "todo.updated",
                  snapshot: { schemaVersion: 1, version: 1, todos: [] },
                },
              },
            ],
            outbox: [],
          }),
        ),
      ).resolves.toEqual({ outcome: "feature_disabled" });
      const steerAware = new PgExecutionPersistence(runtime);
      await expect(steerAware.readPendingThreadSteers({ fence })).resolves.toEqual({
        outcome: "none",
      });
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true`);
      await expect(
        persistence.checkProviderFeaturePolicy({ fence: nextClaim.fence }),
      ).resolves.toEqual({
        outcome: "feature_disabled",
      });
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true,
        sandbox_resource_generation=sandbox_resource_generation+2`);
      // 资源策略经过关闭再恢复，即使布尔值已与领取时相同，旧上下文也得重建。
      await expect(persistence.checkProviderFeaturePolicy({ fence })).resolves.toEqual({
        outcome: "feature_disabled",
      });
      const stored = await withTenantTransaction(
        runtime,
        { tenantId: f.scope.tenantId },
        (client) =>
          client.query(
            `SELECT consumed_at FROM external_effect_permits WHERE tenant_id=$1 AND permit_id=$2`,
            [f.scope.tenantId, pending.permit.permitId],
          ),
      );
      expect(stored.rows).toEqual([{ consumed_at: null }]);
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true`);
    }
  });

  it("团队关停在压缩准备与请求之间生效，只有消费本轮许可才启动", async () => {
    const f = await fixture(`compaction-gate-${suffix}`, undefined, "team");
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "compaction-gate-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("压缩测试未领取");
    const issue = (callId: string) =>
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        effect: "context_compaction",
        permitDurationMs: 10_000,
        call: {
          callId,
          toolName: "thread_context_compaction",
          argsDigest: sha256Digest("3".repeat(64)),
        },
      });
    const pending = await issue("compaction-pending");
    const approved = await issue("compaction-approved");
    if (pending.outcome !== "authorized" || approved.outcome !== "authorized")
      throw new Error("压缩许可未签发");
    const invoke = vi.fn(() => "started");
    const consume = (permit: typeof pending.permit) =>
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        permit,
      });
    const start = (permit: typeof pending.permit) =>
      persistence.invokeCompactionIfAllowed(
        {
          fence: claimed.fence,
          permit,
        },
        invoke,
      );
    await expect(start(pending.permit)).resolves.toEqual({ outcome: "fence_lost" });
    await expect(consume(approved.permit)).resolves.toMatchObject({ outcome: "consumed" });
    try {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET teams=false`);
      await expect(issue("compaction-closed")).resolves.toEqual({ outcome: "feature_disabled" });
      await expect(consume(pending.permit)).resolves.toEqual({ outcome: "feature_disabled" });
      await expect(start(approved.permit)).resolves.toEqual({ outcome: "feature_disabled" });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET teams=true`);
    }
    await expect(start(approved.permit)).resolves.toEqual({ outcome: "started", value: "started" });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it.each(["teams", "scheduled_tasks"] as const)(
    "已领取的 Run 在实际模型请求前遇到关停，恢复同一个 Run（%s）",
    async (column) => {
      const scheduled = column === "scheduled_tasks";
      const f = await serialQueueFixture(
        `active-gate-${column}-${suffix}`,
        undefined,
        scheduled ? "personal" : "team",
      );
      if (scheduled) {
        const mutation = {
          action: "create",
          sourceThreadId: f.thread.id,
          targetThreadId: f.thread.id,
          name: "关停回归",
          instruction: "仅发起一次",
          firstRunAt: new Date(Date.now() - 60_000).toISOString(),
          timezone: "UTC",
        } as const;
        await expect(
          new PgScheduledTaskRepository(runtime).mutate({
            scope: f.tenantScope,
            commandId: f.thread.id,
            requestDigest: digestCanonical(mutation),
            mutation,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          new PgScheduledTaskDueConsumer(runtime).drainTenant(f.tenant.id),
        ).resolves.toBe(1);
      } else {
        const run = createRun({
          id: runId(`active-gate-${suffix}`),
          thread: f.thread,
          now: f.thread.createdAt,
        });
        await expect(
          new PgRunDispatchCreation(runtime).createQueuedRun({
            scope: f.tenantScope,
            run,
            thread: f.thread,
            inputText: "受控团队 Run",
            idempotency: { key: run.id, requestHash: requestDigest(run.id) },
          }),
        ).resolves.toMatchObject({ outcome: "created" });
      }
      const claimDispatch = () =>
        runDispatchOutbox.claim({
          tenantId: f.tenantScope.tenantId,
          dispatcherId: "active-gate-dispatch",
          limit: 1,
          leaseMilliseconds: 30_000,
        });
      const [first] = await claimDispatch();
      if (!first) throw new Error("未派发受控 Run");
      const execution = new PgExecutionPersistence(runtime);
      const successful = () =>
        new ScriptedAgentSession([
          { type: "agent.started" },
          { type: "message.delta", delta: "完成" },
          { type: "message.completed", stopReason: "stop" },
          { type: "agent.settled" },
        ]);
      const interrupted = successful();
      const resumed = successful();
      const forbiddenPrompt = vi.spyOn(interrupted, "runPrompt");
      const restoredPrompt = vi.spyOn(resumed, "runPrompt");
      const prepare = interrupted.prepareInput.bind(interrupted);
      vi.spyOn(interrupted, "prepareInput").mockImplementation(async (input) => {
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET ${column}=false`);
        return await prepare(input);
      });
      const sandboxes = new FakeSandboxRegistry();
      const worker = new RunWorker(
        {
          persistence: execution,
          revisions: new FakeRevisionVerifier(),
          sandboxes,
          orphanSandboxes: sandboxes,
          sessions: new FakeSessionFactory([interrupted, resumed]),
          cancellation: new FakeCancellationPort(),
          clock: new FakeClock(),
          metrics: new FakeRecoveryMetrics(),
          threadContextBodies: new FakeThreadContextBodies(),
        },
        {
          workerId: "active-feature-worker",
          leaseDurationMs: 30_000,
          heartbeatMs: 10_000,
        },
      );
      try {
        await expect(worker.execute(first.scope as ExecutionScope)).resolves.toEqual({
          outcome: "feature_paused",
        });
        expect(forbiddenPrompt).not.toHaveBeenCalled();
        await runDispatchOutbox.acknowledge({ claim: first, outcome: "dispatched" });
        await expect(claimDispatch()).resolves.toEqual([]);
        await expect(worker.execute(first.scope as ExecutionScope)).resolves.toEqual({
          outcome: "ignored",
          reason: "busy",
        });
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET ${column}=true`);
        const deliveries = (await Promise.all([claimDispatch(), claimDispatch()])).flat();
        expect(deliveries).toMatchObject([
          { outboxId: first.outboxId, scope: first.scope, generation: first.generation + 1 },
        ]);
        await expect(worker.execute(first.scope as ExecutionScope)).resolves.toEqual({
          outcome: "succeeded",
        });
        expect(restoredPrompt).toHaveBeenCalledOnce();
      } finally {
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET ${column}=true`);
      }
    },
  );

  it("功能策略变化时可安全回队，保持 FIFO、释放双栅栏且不重复写入用户上下文", async () => {
    const f = await serialQueueFixture(`feature-pause-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const worker = new PgExecutionPersistence(runtime);
    const runs = [0, 1].map((i) =>
      createRun({
        id: runId(`feature-pause-${i}-${suffix}`),
        thread: f.thread,
        now: f.thread.createdAt,
      }),
    );
    for (const run of runs) {
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          run,
          thread: f.thread,
          inputText: run.id,
          idempotency: { key: run.id, requestHash: requestDigest(run.id) },
        }),
      ).resolves.toMatchObject({ outcome: "created" });
    }
    const claimDispatch = () =>
      runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "feature-pause-dispatch",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
    const [dispatch] = await claimDispatch();
    if (!dispatch) throw new Error("未领取第一个 Run 的投递");
    const scope = dispatch.scope as ExecutionScope;
    const claimed = await worker.claim({
      scope,
      workerId: "feature-pause-first",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("未领取暂停前的 Run");
    const command = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/feature-pause`,
      fence: claimed.fence,
      expectedAttemptVersion: 0,
      pauseForFeaturePolicy: true,
      nextRunStatus: "queued",
      nextAttemptStatus: "abandoned",
      nextStage: "finished",
      releaseFences: true,
      events: [],
      outbox: [],
    });
    try {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=false`);
      await expect(worker.checkProviderFeaturePolicy({ fence: claimed.fence })).resolves.toEqual({
        outcome: "feature_disabled",
      });
      await expect(worker.mutate(command)).resolves.toMatchObject({
        outcome: "applied",
        run: { status: "queued" },
      });
      await expect(
        worker.readMutation({ scope, idempotencyKey: command.idempotencyKey }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(worker.checkProviderFeaturePolicy({ fence: claimed.fence })).resolves.toEqual({
        outcome: "fence_lost",
      });
      // 迟到的投递确认不得覆盖事务重唤醒或跳过当前 FIFO 首项。
      await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });
      const [resumeDispatch] = await claimDispatch();
      expect(resumeDispatch).toMatchObject({
        scope: { runId: scope.runId },
        generation: dispatch.generation + 1,
      });
      if (!resumeDispatch) throw new Error("没有重唤醒");
      const resumed = await worker.claim({
        scope,
        workerId: "feature-pause-second",
        leaseDurationMs: 30_000,
      });
      expect(resumed).toMatchObject({
        outcome: "claimed",
        snapshot: { input: scope.runId, personalizationEnabled: false },
      });
      if (resumed.outcome !== "claimed") throw new Error("无法恢复未开始的 Run");
      expect(resumed.fence.workspaceLease.epoch).toBeGreaterThan(
        claimed.fence.workspaceLease.epoch,
      );
      const history = await withTenantTransaction(runtime, f.tenantScope, async (client) => {
        const context = await client.query(
          `SELECT kind FROM thread_context_entries
          WHERE tenant_id=$1 AND run_id=$2 ORDER BY sequence`,
          [scope.tenantId, scope.runId],
        );
        const paused = await client.query(
          `SELECT feature_pause_reason FROM execution_attempts
          WHERE tenant_id=$1 AND attempt_id=$2`,
          [scope.tenantId, claimed.snapshot.attempt.attemptId],
        );
        return { context: context.rows, paused: paused.rows };
      });
      expect(history).toEqual({
        context: [{ kind: "run_started" }, { kind: "user_message" }, { kind: "run_started" }],
        paused: [{ feature_pause_reason: "context_policy_changed" }],
      });
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true`);
    }
  });

  it.each(["compaction", "sandbox"] as const)(
    "%s 已着手远端调用且没有本地结果时不能安全回队",
    async (effect) => {
      const f = await serialQueueFixture(`pending-${effect}-${suffix}`);
      const creation = new PgRunDispatchCreation(runtime);
      const worker = new PgExecutionPersistence(runtime, {
        threadSandboxSessionReuseEnabled: true,
      });
      const run = createRun({
        id: runId(`pending-${effect}-${suffix}`),
        thread: f.thread,
        now: f.thread.createdAt,
      });
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          run,
          thread: f.thread,
          inputText: "外部动作待确定",
          idempotency: { key: run.id, requestHash: requestDigest(run.id) },
        }),
      ).resolves.toMatchObject({ outcome: "created" });
      const claimDispatch = () =>
        runDispatchOutbox.claim({
          tenantId: f.tenantScope.tenantId,
          dispatcherId: `pending-${effect}`,
          limit: 1,
          leaseMilliseconds: 30_000,
        });
      const [dispatch] = await claimDispatch();
      if (!dispatch) throw new Error("测试投递缺失");
      const claimed = await worker.claim({
        scope: dispatch.scope as ExecutionScope,
        workerId: `pending-${effect}`,
        leaseDurationMs: 30_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("测试领取失败");
      await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });
      const { fence } = claimed;
      const { attemptId } = claimed.snapshot.attempt;
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let remote: Promise<unknown> | undefined;
      try {
        if (effect === "sandbox") {
          const provider = fakeThreadSandboxProvider(new FakeSandboxGateway());
          const lifecycle = new PgThreadSandboxSessionLifecycle(
            runtime,
            {
              ...provider,
              create: async () => {
                entered.resolve();
                await release.promise;
                return {
                  outcome: "unknown",
                  event: {
                    providerKey: "cube",
                    requestId: `pending-${effect}-${suffix}`,
                    kind: "sandbox_create_outcome_unknown",
                    stage: "create_response",
                    actualTtlSeconds: 60,
                    occurredAt: new Date().toISOString(),
                  },
                };
              },
            },
            { pausedRetentionSeconds: 600, transitionWaitMs: 1_000 },
          );
          remote = lifecycle.acquire({
            scope: fence.scope,
            attemptId,
            owner: "pause-test",
            leaseDurationMs: 30_000,
            signal: new AbortController().signal,
            requiresResourceFilesystem: true,
          });
        } else {
          const issued = await worker.issueExternalEffectPermit({
            fence,
            expectedAttemptVersion: 0,
            effect: "context_compaction",
            permitDurationMs: 10_000,
            call: {
              callId: "pending-compaction",
              toolName: "thread_context_compaction",
              argsDigest: sha256Digest("3".repeat(64)),
            },
          });
          if (issued.outcome !== "authorized") throw new Error("压缩许可未签发");
          await expect(
            worker.consumeExternalEffectPermit({
              fence,
              expectedAttemptVersion: 0,
              permit: issued.permit,
            }),
          ).resolves.toMatchObject({ outcome: "consumed" });
          const started = await worker.invokeCompactionIfAllowed(
            { fence, permit: issued.permit },
            () => {
              entered.resolve();
              return { completion: release.promise };
            },
          );
          if (started.outcome !== "started") throw new Error("压缩未开始");
          remote = started.value.completion;
        }
        await entered.promise;
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=false`);
        await expect(
          worker.mutate(
            signed({
              idempotencyKey: `${attemptId}/unsafe-pause`,
              fence,
              expectedAttemptVersion: 0,
              pauseForFeaturePolicy: true,
              nextRunStatus: "queued",
              nextAttemptStatus: "abandoned",
              nextStage: "finished",
              releaseFences: true,
              events: [],
              outbox: [],
            }),
          ),
        ).resolves.toEqual({ outcome: "feature_pause_unsafe" });
        await expect(claimDispatch()).resolves.toEqual([]);
        const checkpoints = await admin.query(
          `SELECT 1 FROM "${schema}".thread_context_entries
          WHERE tenant_id=$1 AND attempt_id=$2 AND kind='compaction_checkpoint'`,
          [f.tenantScope.tenantId, attemptId],
        );
        expect(checkpoints.rowCount).toBe(0);
      } finally {
        release.resolve();
        await remote;
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET personalization=true`);
      }
    },
  );

  it.each([false, true])(
    "关停后已知模型终态可结算，只有实际待注入的 steer 被挡住（%s）",
    async (steer) => {
      const f = await serialQueueFixture(`settle-feature-${steer}-${suffix}`);
      const creation = new PgRunDispatchCreation(runtime);
      const scopeRun = (which: string) =>
        createRun({
          id: runId(`${which}-${steer}-${suffix}`),
          thread: f.thread,
          now: f.thread.createdAt,
        });
      const run = scopeRun("settle-feature-run");
      await creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText: "完成后正常结算",
        idempotency: { key: run.id, requestHash: requestDigest(run.id) },
      });
      const [dispatch] = await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "settle-after-feature",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      if (!dispatch) throw new Error("未派发测试 Run");
      const execution = new PgExecutionPersistence(runtime, {});
      const model = new ScriptedAgentSession([
        { type: "agent.started" },
        { type: "message.delta", delta: "结果已确定" },
        { type: "message.completed", stopReason: "stop" },
        { type: "agent.settled" },
      ]);
      const originalPrompt = model.runPrompt.bind(model);
      const followUp = scopeRun("settle-feature-steer");
      const prompt = vi.spyOn(model, "runPrompt").mockImplementation(async (input, permit) => {
        if (steer) {
          await expect(
            new PgThreadInputRouting(runtime).submit({
              scope: f.tenantScope,
              thread: f.thread,
              fallbackRun: followUp,
              inputText: "不要注入旧参数",
              attachments: [],
              mode: "auto",
              expectedRunId: run.id,
              fallbackToFollowUp: false,
              idempotency: { key: followUp.id, requestHash: requestDigest(followUp.id) },
            }),
          ).resolves.toMatchObject({ receipt: { disposition: "pending_steer" } });
        }
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false,
        sandbox_resource_generation=sandbox_resource_generation+1`);
        return await originalPrompt(input, permit);
      });
      const sandboxes = new FakeSandboxRegistry();
      const worker = new RunWorker(
        {
          persistence: execution,
          revisions: new FakeRevisionVerifier(),
          sandboxes,
          orphanSandboxes: sandboxes,
          sessions: new FakeSessionFactory([model]),
          cancellation: new FakeCancellationPort(),
          clock: new FakeClock(),
          metrics: new FakeRecoveryMetrics(),
          threadContextBodies: new FakeThreadContextBodies(),
        },
        {
          workerId: "settle-after-feature",
          leaseDurationMs: 30_000,
          heartbeatMs: 10_000,
        },
      );
      try {
        await expect(worker.execute(dispatch.scope as ExecutionScope)).resolves.toEqual(
          steer
            ? { outcome: "interrupted", code: "FEATURE_POLICY_CHANGED" }
            : { outcome: "succeeded" },
        );
        expect(prompt).toHaveBeenCalledOnce();
        expect(model.steers).toHaveLength(0);
        const persisted = await admin.query(
          `SELECT disposition,state,applied_context_sequence
        FROM "${schema}".thread_input_receipts WHERE tenant_id=$1 AND target_run_id=$2
          AND disposition IN ('pending_steer','steered')`,
          [f.tenantScope.tenantId, run.id],
        );
        expect(persisted.rows).toEqual(
          steer
            ? [{ disposition: "pending_steer", state: "pending", applied_context_sequence: null }]
            : [],
        );
      } finally {
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true`);
      }
    },
  );

  it("model_continue 只绑定已持久化的 Artifact 修正轮次与最新 Attempt version", async () => {
    const f = await fixture(`model-continue-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "model-continue-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const attemptId = claimed.snapshot.attempt.attemptId;
    const call = {
      callId: `${attemptId}/model/correction/1`,
      toolName: "pi_model",
      argsDigest: sha256Digest("2".repeat(64)),
    };
    const checkpoint = await persistence.mutate(
      signed({
        idempotencyKey: `${attemptId}/model-checkpoint`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
        events: [],
        outbox: [],
      }),
    );
    expect(checkpoint.outcome).toBe("applied");
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        effect: "model_continue",
        call,
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });

    const correction = await persistence.mutate(
      signed({
        idempotencyKey: `${attemptId}/correction/1/feedback`,
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        nextStage: "workspace_verified",
        events: [
          {
            schemaVersion: 1,
            kind: "artifact_correction_requested",
            sequence: 0,
            payload: {
              round: 1,
              maxRounds: 2,
              code: "ARTIFACT_NOT_READY",
              feedback: "请补齐必需交付物后继续。",
            },
          },
        ],
        outbox: [],
      }),
    );
    expect(correction.outcome).toBe("applied");
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        effect: "model_continue",
        call,
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        effect: "model_continue",
        call: { ...call, callId: `${attemptId}/model/correction/2` },
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    const permit = await persistence.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 2,
      effect: "model_continue",
      call,
      permitDurationMs: 3_000,
    });
    expect(permit.outcome).toBe("authorized");
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        effect: "model_continue",
        call,
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    if (permit.outcome !== "authorized") throw new Error("继续许可未签发");
    await expect(
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        permit: permit.permit,
      }),
    ).resolves.toMatchObject({ outcome: "consumed" });
    await expect(
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        permit: permit.permit,
      }),
    ).resolves.toEqual({ outcome: "already_consumed" });

    const overBudget = await persistence.mutate(
      signed({
        idempotencyKey: `${attemptId}/correction/2/feedback`,
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        events: [
          {
            schemaVersion: 1,
            kind: "artifact_correction_requested",
            sequence: 1,
            payload: {
              round: 2,
              maxRounds: 2,
              code: "ARTIFACT_NOT_READY",
              feedback: "x".repeat(8 * 1_024),
            },
          },
        ],
        outbox: [],
      }),
    );
    expect(overBudget.outcome).toBe("applied");
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 3,
        effect: "model_continue",
        call: { ...call, callId: `${attemptId}/model/correction/2` },
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      persistence.mutate(
        signed({
          idempotencyKey: `${attemptId}/correction/3/feedback`,
          fence: claimed.fence,
          expectedAttemptVersion: 3,
          events: [
            {
              schemaVersion: 1,
              kind: "artifact_correction_requested",
              sequence: 2,
              payload: {
                round: 3,
                maxRounds: 3,
                code: "ARTIFACT_NOT_READY",
                feedback: "不得接受第三轮",
              },
            } as never,
          ],
          outbox: [],
        }),
      ),
    ).resolves.toEqual({ outcome: "protocol_invalid" });
  });

  it.each(["before-input", "after-input"] as const)(
    "用户端改绑（%s）只结束旧 执行已中断的 Run，不改写 Attempt 或再次领取",
    async (order) => {
      const label = `${order}-${suffix}`;
      const f = await serialQueueFixture(`recovery-handoff-${label}`, 300_000);
      const creation = new PgRunDispatchCreation(runtime);
      const routing = new PgThreadInputRouting(runtime);
      const oldRun = createRun({
        id: runId(`old-recovery-${label}`),
        thread: f.thread,
        now: f.thread.createdAt,
      });
      // 升级前的用户会话没有 user_app 标记；来源和冻结快照仍可区分 API Key Run。
      await expect(
        creation.createQueuedRun({
          scope: f.tenantScope,
          run: oldRun,
          thread: f.thread,
          inputText: "核对东京办事处预算",
          idempotency: { key: oldRun.id, requestHash: requestDigest(oldRun.id) },
        }),
      ).resolves.toMatchObject({ outcome: "created" });
      const [outbound] = await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "office-budget",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      if (!outbound) throw new Error("旧投递缺失");
      const scope = outbound.scope as ExecutionScope;
      const claimed = await persistence.claim({
        scope,
        workerId: "office-budget-old",
        leaseDurationMs: 30_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("旧 Run 领取失败");
      await runDispatchOutbox.acknowledge({ claim: outbound, outcome: "dispatched" });
      const provider = fakeThreadSandboxProvider(new FakeSandboxGateway());
      const connect = vi.fn(provider.connect);
      const lifecycle = new PgThreadSandboxSessionLifecycle(
        runtime,
        { ...provider, connect },
        {
          pausedRetentionSeconds: 600,
          transitionWaitMs: 1_000,
        },
      );
      const acquireSandbox = (fence: ExecutionFence, attemptId: string) =>
        lifecycle.acquire({
          scope: fence.scope,
          attemptId,
          owner: "office-budget",
          leaseDurationMs: 30_000,
          signal: new AbortController().signal,
          requiresResourceFilesystem: false,
        });
      const oldSandbox = await acquireSandbox(claimed.fence, claimed.snapshot.attempt.attemptId);
      if (oldSandbox.outcome !== "ready") throw new Error("旧运行环境未创建");
      const parkOldRun = () =>
        expect(
          persistence.mutate(
            signed({
              idempotencyKey: "budget-receipt-unknown",
              fence: claimed.fence,
              expectedAttemptVersion: 0,
              nextAttemptStatus: "abandoned",
              releaseFences: true,
              events: [],
              outbox: [],
            }),
          ),
        ).resolves.toMatchObject({
          outcome: "applied",
          attempt: { status: "abandoned" },
          run: { status: order === "before-input" ? "running" : "cancelled" },
        });
      if (order === "before-input") {
        await parkOldRun();
        await expect(
          persistence.claim({ scope, workerId: "office-budget-retry", leaseDurationMs: 30_000 }),
        ).resolves.toEqual({ outcome: "expired" });
      }
      const newRun = createRun({
        id: runId(`new-recovery-${label}`),
        thread: f.thread,
        now: f.thread.createdAt,
      });
      await expect(
        routing.submit({
          scope: f.tenantScope,
          thread: f.thread,
          fallbackRun: newRun,
          userApp: true,
          inputText: "列出需要复核的金额",
          mode: "auto",
          expectedRunId: oldRun.id,
          attachments: [],
          fallbackToFollowUp: false,
          idempotency: { key: newRun.id, requestHash: requestDigest(newRun.id) },
        }),
      ).resolves.toMatchObject({ outcome: "accepted", queuedRun: { id: newRun.id } });
      if (order === "after-input") {
        await expect(repositories.runs.get(f.tenantScope, oldRun.id)).resolves.toMatchObject({
          entity: { status: "running" },
        });
        // 又改回旧 Agent 时，已经受理的新 Run 仍按自己的绑定快照解除队列阻塞。
        await admin.query(`UPDATE "${schema}".user_app_settings SET agent_definition_id=$1`, [
          f.thread.agentDefinitionId,
        ]);
        try {
          await parkOldRun();
        } finally {
          await admin.query(`UPDATE "${schema}".user_app_settings SET agent_definition_id=$1`, [
            "agent_default",
          ]);
        }
      }
      await expect(repositories.runs.get(f.tenantScope, oldRun.id)).resolves.toMatchObject({
        entity: { status: "cancelled" },
      });
      const evidence = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query("SELECT status FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2", [
          scope.tenantId,
          scope.runId,
        ]),
      );
      expect(evidence.rows).toEqual([{ status: "abandoned" }]);
      const [successor] = await runDispatchOutbox.claim({
        tenantId: scope.tenantId,
        dispatcherId: "office-budget-current",
        limit: 1,
        leaseMilliseconds: 30_000,
      });
      expect(successor?.scope.runId).toBe(newRun.id);
      if (!successor) throw new Error("新投递缺失");
      const active = await persistence.claim({
        scope: successor.scope as ExecutionScope,
        workerId: "office-budget-current",
        leaseDurationMs: 30_000,
      });
      if (active.outcome !== "claimed") throw new Error("新 Run 领取失败");
      await expect(
        acquireSandbox(active.fence, active.snapshot.attempt.attemptId),
      ).resolves.toMatchObject({
        outcome: "ready",
        lease: { generation: oldSandbox.lease.generation + 1 },
      });
      expect(connect).not.toHaveBeenCalled();
      const obsolete = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(
          `SELECT session.state,effect.effect_kind,effect.state AS effect_state
            FROM thread_sandbox_sessions session JOIN sandbox_lifecycle_effects effect
              ON effect.tenant_id=session.tenant_id AND effect.effect_id=session.current_effect_id
           WHERE session.tenant_id=$1 AND session.session_id=$2`,
          [scope.tenantId, oldSandbox.lease.sessionId],
        ),
      );
      expect(obsolete.rows).toEqual([
        { state: "unknown", effect_kind: "terminate", effect_state: "pending" },
      ]);
      const cleanup = new PgThreadSandboxLifecycleConsumerStore(runtime, 600, false);
      const retired = await cleanup.claimNext({
        tenantId: scope.tenantId,
        workerId: "office-budget-cleanup",
        leaseMs: 30_000,
      });
      expect(retired).toMatchObject({
        sessionId: oldSandbox.lease.sessionId,
        generation: oldSandbox.lease.generation,
        effectKind: "terminate",
        mode: "execute",
      });
      if (retired?.effectKind !== "terminate") throw new Error("旧运行环境的清理意图未被领取");
      await expect(cleanup.markRemoteStarted(retired)).resolves.toBe(true);
      await expect(cleanup.resolve(retired, "terminated")).resolves.toBe(true);
    },
  );

  const bindUserApp = (definitionId: string) =>
    admin.query(`UPDATE "${schema}".user_app_settings SET agent_definition_id=$1`, [definitionId]);
  const contextBody = (value: Readonly<Record<string, unknown>>) => ({
    storage: "inline" as const,
    value,
    sha256: digestCanonical(value),
    size: Buffer.byteLength(JSON.stringify(value), "utf8"),
  });
  const rebindDispatch = (tenant: string, dispatcherId: string) =>
    runDispatchOutbox.claim({
      tenantId: tenant,
      dispatcherId,
      limit: 1,
      leaseMilliseconds: 30_000,
    });
  const submitUserAppInput = (
    f: Awaited<ReturnType<typeof serialQueueFixture>>,
    id: string,
    inputText: string,
    extra: { readonly mode?: "auto" | "steer" | "follow_up" } = {},
  ) => {
    const next = createRun({ id: runId(id), thread: f.thread, now: f.thread.createdAt });
    return {
      next,
      result: new PgThreadInputRouting(runtime).submit({
        scope: f.tenantScope,
        thread: f.thread,
        fallbackRun: next,
        userApp: true,
        inputText,
        attachments: [],
        mode: extra.mode ?? "auto",
        fallbackToFollowUp: false,
        idempotency: { key: next.id, requestHash: requestDigest(next.id) },
      }),
    };
  };
  /** 用户端 Run 1（Agent A）发起客户端工具调用并进入 waiting；工具调用已写入 Thread 历史但没有 tool_result。 */
  const parkClientToolRun = async (label: string) => {
    const f = await serialQueueFixture(label, 300_000);
    const persistence = new PgExecutionPersistence(runtime);
    await bindUserApp(f.thread.agentDefinitionId);
    const run = createRun({
      id: runId(`parked-${label}`),
      thread: f.thread,
      now: f.thread.createdAt,
    });
    await new PgRunDispatchCreation(runtime).createQueuedRun({
      scope: f.tenantScope,
      run,
      thread: f.thread,
      inputText: "查询指定城市",
      idempotency: { key: run.id, requestHash: requestDigest(run.id) },
    });
    const [outbound] = await rebindDispatch(f.tenantScope.tenantId, `parked-${label}`);
    if (!outbound) throw new Error("旧投递缺失");
    const scope = outbound.scope as ExecutionScope;
    const claimed = await persistence.claim({
      scope,
      workerId: `parked-${label}`,
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("旧 Run 领取失败");
    await runDispatchOutbox.acknowledge({ claim: outbound, outcome: "dispatched" });
    const attemptId = claimed.snapshot.attempt.attemptId;
    const callId = `lookup-${label}`;
    await expect(
      persistence.mutate(
        signed({
          idempotencyKey: `${attemptId}/turn`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          events: [],
          outbox: [],
          threadContextAppend: {
            schemaVersion: 1,
            idempotencyKey: `${attemptId}/context/turn/0`,
            entries: [
              {
                entryId: `${attemptId}/assistant`,
                kind: "assistant_message",
                body: contextBody({
                  role: "assistant",
                  text: "先查一下城市",
                  content: [
                    { type: "text", text: "先查一下城市" },
                    { type: "thinking", thinking: "需要调用客户端工具", thinkingSignature: "sig" },
                  ],
                  api: "openai-completions",
                  provider: "integration",
                  model: "integration-model",
                  stopReason: "toolUse",
                  timestamp: 1,
                }),
              },
              {
                entryId: `${attemptId}/call`,
                kind: "tool_call",
                toolCallId: callId,
                toolName: "client_lookup",
                body: contextBody({
                  name: "client_lookup",
                  arguments: { city: "上海" },
                  timestamp: 1,
                }),
              },
            ],
          },
        }),
      ),
    ).resolves.toMatchObject({ outcome: "applied" });
    const clientCallId = `client_${"a".repeat(64)}`;
    const wait = (
      idempotencyKey: string,
      expectedAttemptVersion: number,
      sequence: number,
      { fence, callId }: { fence: ExecutionFence; callId: string } = {
        fence: claimed.fence,
        callId: clientCallId,
      },
    ) =>
      persistence.mutate(
        signed({
          idempotencyKey,
          fence,
          expectedAttemptVersion,
          nextAttemptStatus: "waiting",
          nextRunStatus: "waiting",
          releaseFences: true,
          effectInvocation: { callId, toolName: "client_lookup" },
          events: [
            {
              schemaVersion: 1,
              kind: "agent_event",
              sequence,
              payload: { type: "tool.started", callId, name: "client_lookup" },
            },
            {
              schemaVersion: 1,
              kind: "run_waiting",
              sequence: sequence + 1,
              payload: {
                question: "等待客户端工具结果",
                checkpointId: `${attemptId}/wait`,
                action: {
                  callId,
                  toolName: "client_lookup",
                  arguments: { city: "上海" },
                  waitTimeoutMs: 300_000,
                },
              },
            },
          ],
          outbox: [],
        }),
      );
    return { f, persistence, run, scope, claimed, attemptId, clientCallId, wait };
  };

  it("用户端 Agent 改绑后两个 follow-up 按同一队列顺序激活", async () => {
    const label = `rebind-fifo-${suffix}`;
    const parked = await parkClientToolRun(label);
    const { f } = parked;
    try {
      await expect(
        parked.wait(
          `${parked.attemptId}/wait`,
          1,
          parked.claimed.snapshot.attempt.nextEventSequence,
        ),
      ).resolves.toMatchObject({ outcome: "applied", run: { status: "waiting" } });
      await bindUserApp("agent_default");
      const first = submitUserAppInput(f, `${label}-first`, "第一项", { mode: "follow_up" });
      await expect(first.result).resolves.toMatchObject({
        outcome: "accepted",
        receipt: { disposition: "queued", queueSequence: 2 },
      });
      const second = submitUserAppInput(f, `${label}-second`, "第二项", { mode: "follow_up" });
      await expect(second.result).resolves.toMatchObject({
        outcome: "accepted",
        receipt: { disposition: "queued", queueSequence: 3 },
      });
      await expect(repositories.runs.get(f.tenantScope, parked.run.id)).resolves.toMatchObject({
        entity: { status: "cancelled" },
      });
      const [active] = await rebindDispatch(f.tenantScope.tenantId, `${label}-first`);
      if (!active) throw new Error("第一个改绑 follow-up 投递缺失");
      expect(active.scope.runId).toBe(first.next.id);
      await runDispatchOutbox.acknowledge({ claim: active, outcome: "dispatched" });
      await expect(rebindDispatch(f.tenantScope.tenantId, `${label}-busy`)).resolves.toEqual([]);
      await cancelScopedRun(
        repositories.runs,
        f.tenantScope,
        f.thread.id,
        first.next.id,
        () => f.thread.createdAt,
      );
      const [next] = await rebindDispatch(f.tenantScope.tenantId, `${label}-second`);
      expect(next?.scope.runId).toBe(second.next.id);
      await expect(
        parked.persistence.claim({
          scope: next?.scope as ExecutionScope,
          workerId: label,
          leaseDurationMs: 30_000,
        }),
      ).resolves.toMatchObject({
        outcome: "claimed",
        snapshot: { agent: { definitionId: "agent_default" } },
      });
    } finally {
      await bindUserApp("agent_default");
    }
  });

  it("改绑回原 Agent（A→B→A）后，已作废等待的工具调用只作为文字进入历史，对话继续可用", async () => {
    const label = `abba-${suffix}`;
    const parked = await parkClientToolRun(label);
    const { f, persistence } = parked;
    try {
      const sequence = parked.claimed.snapshot.attempt.nextEventSequence;
      await expect(parked.wait(`${parked.attemptId}/wait`, 1, sequence)).resolves.toMatchObject({
        outcome: "applied",
        run: { status: "waiting" },
      });
      await bindUserApp("agent_default");
      const second = submitUserAppInput(f, `abba-b-${suffix}`, "换成明天的城市行程");
      await expect(second.result).resolves.toMatchObject({ outcome: "accepted" });
      await expect(repositories.runs.get(f.tenantScope, parked.run.id)).resolves.toMatchObject({
        entity: { status: "cancelled" },
      });
      const [activatedB] = await rebindDispatch(f.tenantScope.tenantId, `abba-b-${label}`);
      if (activatedB?.scope.runId !== second.next.id) throw new Error("Agent B 投递缺失");
      const claimedB = await persistence.claim({
        scope: activatedB.scope as ExecutionScope,
        workerId: `abba-b-${label}`,
        leaseDurationMs: 30_000,
      });
      if (claimedB.outcome !== "claimed") throw new Error("Agent B 领取失败");
      await runDispatchOutbox.acknowledge({ claim: activatedB, outcome: "dispatched" });
      const attemptB = claimedB.snapshot.attempt.attemptId;
      const settleB = [
        signed({
          idempotencyKey: `${attemptB}/turn`,
          fence: claimedB.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          events: [],
          outbox: [],
          threadContextAppend: {
            schemaVersion: 1,
            idempotencyKey: `${attemptB}/context/turn/0`,
            entries: [
              {
                entryId: `${attemptB}/assistant`,
                kind: "assistant_message",
                body: contextBody({
                  role: "assistant",
                  text: "明天的行程已安排",
                  content: [{ type: "text", text: "明天的行程已安排" }],
                  api: "openai-completions",
                  provider: "integration",
                  model: "integration-model",
                  stopReason: "stop",
                  timestamp: 2,
                }),
              },
            ],
          },
        }),
        signed({
          idempotencyKey: `${attemptB}/finalizing`,
          fence: claimedB.fence,
          expectedAttemptVersion: 1,
          nextAttemptStatus: "finalizing",
          nextStage: "finalizing",
          events: [],
          outbox: [],
        }),
        signed({
          idempotencyKey: `${attemptB}/terminal`,
          fence: claimedB.fence,
          expectedAttemptVersion: 2,
          nextAttemptStatus: "succeeded",
          nextStage: "finished",
          nextRunStatus: "succeeded",
          releaseFences: true,
          events: [],
          outbox: [],
          threadContextAppend: {
            schemaVersion: 1,
            idempotencyKey: `${attemptB}/context/final`,
            entries: [
              {
                entryId: `${attemptB}/workspace`,
                kind: "workspace_unchanged",
                body: contextBody({ outcome: "unchanged", revisionId: null }),
              },
              {
                entryId: `${attemptB}/terminal`,
                kind: "run_terminal",
                body: contextBody({ status: "succeeded" }),
              },
            ],
          },
        }),
      ];
      for (const command of settleB) {
        await expect(persistence.mutate(command)).resolves.toMatchObject({ outcome: "applied" });
      }

      // 管理员把用户端切回原 Agent A；原 Agent 的旧 waiting 工具调用不得复活为原生工具协议。
      await bindUserApp(f.thread.agentDefinitionId);
      const third = submitUserAppInput(f, `abba-a-${suffix}`, "继续规划后天的行程");
      await expect(third.result).resolves.toMatchObject({ outcome: "accepted" });
      const [activatedA] = await rebindDispatch(f.tenantScope.tenantId, `abba-a-${label}`);
      if (activatedA?.scope.runId !== third.next.id) throw new Error("回滚后的投递缺失");
      const claimedA = await persistence.claim({
        scope: activatedA.scope as ExecutionScope,
        workerId: `abba-a-${label}`,
        leaseDurationMs: 30_000,
      });
      if (claimedA.outcome !== "claimed") throw new Error("回滚后领取失败");
      expect(claimedA.snapshot.agent).toMatchObject({ definitionId: f.thread.agentDefinitionId });
      const read = () =>
        new PgThreadContextHistoryRepository(runtime, {} as BlobStore).readActiveHistory({
          scope: activatedA.scope as ExecutionScope,
          attemptId: claimedA.snapshot.attempt.attemptId,
          compatibilityDigest: sha256Digest("c".repeat(64)),
          throughSequence: claimedA.snapshot.contextThroughSequence ?? 0,
        });
      const history = await read();
      await expect(read()).resolves.toEqual(history);
      expect(history).toMatchObject({ outcome: "ready", history: { agentHandoff: true } });
      if (history.outcome !== "ready") throw new Error("回滚后历史构造失败");
      const encoded = JSON.stringify(history.history.messages);
      expect(encoded).not.toContain('"type":"toolCall"');
      expect(encoded).not.toContain("thinkingSignature");
      expect(history.history.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "user", text: "查询指定城市" }),
          expect.objectContaining({
            role: "assistant",
            content: expect.arrayContaining([
              { type: "text", text: expect.stringContaining("历史工具调用记录") },
            ]),
          }),
          expect.objectContaining({ role: "user", text: "换成明天的城市行程" }),
        ]),
      );
      const audit = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query("SELECT outcome FROM client_tool_calls WHERE tenant_id=$1 AND run_id=$2", [
          parked.scope.tenantId,
          parked.scope.runId,
        ]),
      );
      expect(audit.rows).toEqual([{ outcome: null }]);
    } finally {
      await bindUserApp("agent_default");
    }
  });

  it("改绑后到达的客户端等待直接作废并清掉可重放回执，切回原 Agent 也不会续跑", async () => {
    const parked = await parkClientToolRun(`superseded-wait-${suffix}`);
    const { f, persistence } = parked;
    try {
      await expect(
        parked.wait(
          `${parked.attemptId}/wait`,
          1,
          parked.claimed.snapshot.attempt.nextEventSequence,
        ),
      ).resolves.toMatchObject({
        outcome: "applied",
        run: { status: "waiting" },
      });
      await expect(
        new PgClientToolResults(runtime).submit({
          scope: f.tenantScope,
          threadId: parked.scope.threadId,
          runId: parked.scope.runId,
          callId: parked.clientCallId,
          outcome: "succeeded",
          result: "上一轮回执",
        }),
      ).resolves.toBe("accepted");
      const [resumeDispatch] = await rebindDispatch(f.tenantScope.tenantId, "resume-old-wait");
      if (!resumeDispatch) throw new Error("第一轮工具回执未调度续跑");
      const resumed = await persistence.claim({
        scope: parked.scope,
        workerId: "resume-old-wait",
        leaseDurationMs: 30_000,
      });
      if (resumed.outcome !== "claimed") throw new Error("未领取第一轮回执");
      expect(resumed.snapshot.answer).toContain("上一轮回执");
      expect(resumed.snapshot.clientToolResume).toBe(true);
      await expect(
        persistence.mutate(
          signed({
            idempotencyKey: `${resumed.snapshot.attempt.attemptId}/start`,
            fence: resumed.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            events: [],
            outbox: [],
          }),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
      await bindUserApp("agent_default");
      const rejectedWait = await parked.wait(
        `${resumed.snapshot.attempt.attemptId}/wait`,
        1,
        resumed.snapshot.attempt.nextEventSequence,
        { fence: resumed.fence, callId: `client_${"b".repeat(64)}` },
      );
      // 在重新认领前改绑回去：旧 Run 已是终态，不会续跑，也没有旧回执可供重放。
      await bindUserApp(f.thread.agentDefinitionId);
      await expect(
        persistence.claim({
          scope: parked.scope,
          workerId: "superseded-wait",
          leaseDurationMs: 30_000,
        }),
      ).resolves.toMatchObject({ outcome: "busy" });
      expect(rejectedWait).toMatchObject({
        outcome: "applied",
        run: { status: "cancelled" },
        attempt: { status: "waiting" },
      });
      await expect(
        runDispatchOutbox.acknowledge({ claim: resumeDispatch, outcome: "waiting" }),
      ).resolves.toBeUndefined();
      await expect(
        rebindDispatch(f.tenantScope.tenantId, "dispatch-after-rebind"),
      ).resolves.toEqual([]);
      const state = await admin.query(
        `SELECT input.answer_text,run.status,
                (SELECT count(*)::int FROM "${schema}".client_tool_calls call
                  WHERE call.tenant_id=run.tenant_id AND call.run_id=run.id) AS client_calls,
                (SELECT state FROM "${schema}".run_dispatch_outbox outbox
                  WHERE outbox.tenant_id=run.tenant_id AND outbox.run_id=run.id) AS dispatch_state,
                (SELECT count(*)::int FROM "${schema}".execution_attempts attempt
                  WHERE attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id) AS attempts
           FROM "${schema}".runs run JOIN "${schema}".run_execution_inputs input
             ON input.tenant_id=run.tenant_id AND input.run_id=run.id
          WHERE run.tenant_id=$1 AND run.id=$2`,
        [parked.scope.tenantId, parked.scope.runId],
      );
      expect(state.rows).toEqual([
        {
          answer_text: null,
          status: "cancelled",
          client_calls: 1,
          dispatch_state: "cancelled",
          attempts: 2,
        },
      ]);
    } finally {
      await bindUserApp("agent_default");
    }
  });

  it("已被改绑作废的 waiting 用户端 Run 不因客户端工具超时而被改写，被拒绝的输入也不提交作废", async () => {
    const parked = await parkClientToolRun(`superseded-timeout-${suffix}`);
    const { f, persistence } = parked;
    const provider = fakeThreadSandboxProvider(new FakeSandboxGateway());
    const connect = vi.fn(provider.connect);
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      runtime,
      { ...provider, connect },
      {
        pausedRetentionSeconds: 600,
        transitionWaitMs: 1_000,
      },
    );
    const acquire = (scope: ExecutionScope, attemptId: string) =>
      lifecycle.acquire({
        scope,
        attemptId,
        owner: "timeout-sandbox",
        leaseDurationMs: 30_000,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      });
    try {
      const oldSandbox = await acquire(parked.scope, parked.attemptId);
      if (oldSandbox.outcome !== "ready") throw new Error("旧运行环境未创建");
      const sequence = parked.claimed.snapshot.attempt.nextEventSequence;
      await expect(parked.wait(`${parked.attemptId}/wait`, 1, sequence)).resolves.toMatchObject({
        outcome: "applied",
        run: { status: "waiting" },
      });
      await bindUserApp("agent_default");
      const audit = () =>
        admin.query(
          `SELECT call.outcome,input.answer_text,run.status
             FROM "${schema}".client_tool_calls call
             JOIN "${schema}".runs run ON run.tenant_id=call.tenant_id AND run.id=call.run_id
             JOIN "${schema}".run_execution_inputs input
               ON input.tenant_id=call.tenant_id AND input.run_id=call.run_id
            WHERE call.tenant_id=$1 AND call.run_id=$2`,
          [parked.scope.tenantId, parked.scope.runId],
        );
      const rejected = submitUserAppInput(f, `superseded-reject-${suffix}`, "只尝试转向", {
        mode: "steer",
      });
      await expect(rejected.result).resolves.toMatchObject({
        outcome: "accepted",
        receipt: { disposition: "rejected" },
      });
      expect((await audit()).rows).toEqual([
        { outcome: null, answer_text: null, status: "waiting" },
      ]);
      await admin.query(
        `UPDATE "${schema}".client_tool_calls SET deadline=clock_timestamp()-interval '1 second'
          WHERE tenant_id=$1 AND run_id=$2`,
        [parked.scope.tenantId, parked.scope.runId],
      );
      await rebindDispatch(f.tenantScope.tenantId, "superseded-timeout");
      expect((await audit()).rows).toEqual([
        { outcome: null, answer_text: null, status: "cancelled" },
      ]);
      await bindUserApp(f.thread.agentDefinitionId);
      await expect(rebindDispatch(f.tenantScope.tenantId, "timeout-after-rebind")).resolves.toEqual(
        [],
      );
      await admin.query(
        `UPDATE "${schema}".thread_sandbox_leases SET expires_at=created_at+interval '1 millisecond'
          WHERE tenant_id=$1 AND run_id=$2`,
        [parked.scope.tenantId, parked.scope.runId],
      );
      const next = submitUserAppInput(f, `timeout-rebound-${suffix}`, "从头规划行程");
      await expect(next.result).resolves.toMatchObject({ outcome: "accepted" });
      const [dispatched] = await rebindDispatch(f.tenantScope.tenantId, "timeout-next-run");
      if (dispatched?.scope.runId !== next.next.id) throw new Error("新投递缺失");
      const nextScope = dispatched.scope as ExecutionScope;
      const claimed = await persistence.claim({
        scope: nextScope,
        workerId: "timeout-next-run",
        leaseDurationMs: 30_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("新 Run 领取失败");
      expect(claimed.snapshot.agent).toMatchObject({ definitionId: f.thread.agentDefinitionId });
      await expect(acquire(nextScope, claimed.snapshot.attempt.attemptId)).resolves.toMatchObject({
        outcome: "ready",
        lease: { generation: oldSandbox.lease.generation + 1 },
      });
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await bindUserApp("agent_default");
    }
  });

  it.each(["submit", "timeout", "cancel", "evaluation", "rebind"] as const)(
    "客户端工具 %s 与 waiting、持久事件和再次投递共享同一状态机",
    async (mode) => {
      const label = `client-${mode}-${suffix}`;
      const base = await serialQueueFixture(label, mode === "timeout" ? 1000 : 300_000);
      const run = createRun({
        id: runId(`run-${label}`),
        thread: base.thread,
        now: isoTimestamp("2099-07-26T00:00:00.000Z"),
      });
      const scope: ExecutionScope = {
        tenantId: base.tenantScope.tenantId,
        threadId: base.thread.id,
        runId: run.id,
        rootRunId: run.id,
        workspaceId: base.workspace.id,
      };
      const f = { ...base, scope };
      const actor = base.tenantScope;
      await subscribeWebhook(f, ["run.waiting", "run.requires_action"]);
      const clientToolHistory = new PgClientToolCallHistoryReader(runtime);
      await expect(
        clientToolHistory.hasClientToolHistoryForThread({
          tenantId: scope.tenantId,
          threadId: scope.threadId,
        }),
      ).resolves.toBe(false);
      await new PgRunDispatchCreation(runtime).createQueuedRun({
        scope: actor,
        run,
        thread: base.thread,
        origin: mode === "rebind" ? "normal" : "api",
        inputText: "查询指定城市",
        idempotency: { key: label, requestHash: requestDigest(label) },
      });
      if (mode === "evaluation") {
        await admin.query(
          `UPDATE "${schema}".threads SET is_evaluation=true WHERE tenant_id=$1 AND id=$2`,
          [scope.tenantId, scope.threadId],
        );
        await admin.query(
          `UPDATE "${schema}".runs SET origin='evaluation' WHERE tenant_id=$1 AND id=$2`,
          [scope.tenantId, scope.runId],
        );
      }
      const dispatch = () =>
        runDispatchOutbox.claim({
          tenantId: scope.tenantId,
          dispatcherId: "client-test",
          limit: 1,
          leaseMilliseconds: 30_000,
        });
      const first = (await dispatch())[0];
      if (!first) throw new Error("未领取投递");
      const toolName = "client_lookup";
      const faux = fauxProvider({
        api: `client-${mode}`,
        provider: `client-${mode}`,
        tokensPerSecond: 100_000,
      });
      const credentials = new InMemoryCredentialStore();
      await credentials.modify(faux.provider.id, async () => ({
        type: "api_key",
        key: "placeholder-key",
      }));
      const models = createModels({ credentials });
      models.setProvider(faux.provider);
      const gateway = new FakeSandboxGateway();
      const execute = () => {
        const registry = new PgBackedSandboxSessionRegistry(runtime, {
          acquire: async () => {
            const sandbox = await gateway.create({ templateId: "client-test", ttlSeconds: 120 });
            const id = randomUUID();
            return {
              outcome: "ready",
              session: {
                registryId: id,
                providerKey: "cube",
                providerSandboxId: id,
                mode: "created",
                sandbox,
              },
            };
          },
          settle: async () => ({ outcome: "settled" }),
        });
        const blobs = {} as BlobStore; // 本用例的受控回执和 Thread 历史均为内联正文。
        const observations = createPgDurableObservationSession({
          blobRepository: new PgBlobLifecycleRepository(runtime),
          blobs,
          rolloutRepository: new PgRuntimeRolloutRepository(runtime),
          policy: { maxModelObservationBytes: 4096 },
        });
        return new RunWorker(
          {
            persistence: new PgExecutionPersistence(runtime),
            threadContextBodies: new FakeThreadContextBodies(),
            revisions: new FakeRevisionVerifier(),
            sandboxes: registry,
            orphanSandboxes: registry,
            sessions: new PiWorkerSessionFactory(
              faux.getModel(),
              models,
              observations.createRecorder,
              undefined,
              observations.prepare,
              undefined,
              undefined,
              createThreadHistoryReader(new PgThreadContextHistoryRepository(runtime, blobs), {
                record: async () => undefined,
              }),
            ),
            cancellation: new FakeCancellationPort(),
            clock: new FakeClock(),
            metrics: new FakeRecoveryMetrics(),
          },
          {
            workerId: `client-${randomUUID()}`,
            leaseDurationMs: 30_000,
            heartbeatMs: 10_000,
          },
        ).execute(scope);
      };
      faux.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall(toolName, { city: "上海" }, { id: "lookup-1" }),
            ...(mode === "submit"
              ? [fauxToolCall(toolName, { city: "上海" }, { id: "lookup-2" })]
              : []),
          ],
          {
            stopReason: "toolUse",
          },
        ),
      ]);
      if (mode === "rebind") {
        await admin.query(`UPDATE "${schema}".user_app_settings SET agent_definition_id=$1`, [
          base.thread.agentDefinitionId,
        ]);
      }
      expect(await execute()).toEqual({ outcome: "waiting" });
      expect(await execute()).toMatchObject({ outcome: "ignored", reason: "waiting_for_answer" });
      expect(await dispatch()).toHaveLength(0);
      const outbox = await webhookOutbox(f);
      if (mode === "evaluation") {
        expect(outbox).toHaveLength(0);
        const { rows } = await admin.query(
          `SELECT e.arguments,e.capture_status,e.call_id,call.call_id AS dispatched
          FROM "${schema}".evaluation_tool_argument_evidence e JOIN "${schema}".client_tool_calls call
            USING (tenant_id,run_id,attempt_id,call_id) WHERE e.tenant_id=$1 AND e.run_id=$2`,
          [scope.tenantId, scope.runId],
        );
        expect(rows).toEqual([
          {
            arguments: { city: "上海" },
            capture_status: "available",
            call_id: expect.stringMatching(/^client_/u),
            dispatched: expect.stringMatching(/^client_/u),
          },
        ]);
        return;
      }
      expect(outbox).toHaveLength(mode === "submit" ? 3 : 2);
      const data = outbox.find((e) => e.event_type === "run.requires_action")?.payload.data;
      if (typeof data?.callId !== "string") throw new Error("未发布客户端调用");
      const callId = data.callId;
      expect(callId).toMatch(/^client_[a-f0-9]{64}$/u);
      expect(callId).not.toBe("lookup-1");
      const sourceHasClientToolHistory = await clientToolHistory.hasClientToolHistoryForThread({
        tenantId: scope.tenantId,
        threadId: scope.threadId,
      });
      expect(sourceHasClientToolHistory).toBe(true);
      if (mode === "rebind") {
        await admin.query(
          `UPDATE "${schema}".user_app_settings SET agent_definition_id='agent_default'`,
        );
        const oldResults = new PgClientToolResults(runtime);
        await expect(
          oldResults.submit({
            scope: actor,
            threadId: scope.threadId,
            runId: scope.runId,
            callId,
            outcome: "succeeded",
            result: "上海晴",
          }),
        ).resolves.toBe("conflict");
        const next = createRun({
          id: runId(`rebound-${label}`),
          thread: base.thread,
          now: base.thread.createdAt,
        });
        await expect(
          new PgThreadInputRouting(runtime).submit({
            scope: actor,
            thread: base.thread,
            fallbackRun: next,
            userApp: true,
            inputText: "换成明天的城市行程",
            attachments: [],
            mode: "auto",
            fallbackToFollowUp: false,
            idempotency: { key: next.id, requestHash: requestDigest(next.id) },
          }),
        ).resolves.toMatchObject({ outcome: "accepted", queuedRun: { id: next.id } });
        await expect(repositories.runs.get(actor, run.id)).resolves.toMatchObject({
          entity: { status: "cancelled" },
        });
        const [activated] = await dispatch();
        expect(activated?.scope.runId).toBe(next.id);
        if (!activated) throw new Error("交接投递缺失");
        const persistence = new PgExecutionPersistence(runtime);
        const nextScope = activated.scope as ExecutionScope;
        const claimed = await persistence.claim({
          scope: nextScope,
          workerId: "city-itinerary",
          leaseDurationMs: 30_000,
        });
        if (claimed.outcome !== "claimed") throw new Error("交接领取失败");
        expect(claimed.snapshot.agent).toMatchObject({
          definitionId: "agent_default",
          userApp: true,
        });
        const reader = new PgThreadContextHistoryRepository(runtime, {} as BlobStore);
        const compatibilityDigest = sha256Digest("c".repeat(64));
        const readScope = {
          scope: nextScope,
          attemptId: claimed.snapshot.attempt.attemptId,
          compatibilityDigest,
        };
        const history = await reader.readActiveHistory({
          ...readScope,
          throughSequence: claimed.snapshot.contextThroughSequence ?? 0,
        });
        expect(history).toMatchObject({ outcome: "ready", history: { agentHandoff: true } });
        if (history.outcome !== "ready") throw new Error("改绑历史构造失败");
        expect(history.history.messages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ role: "user", text: "查询指定城市" }),
            expect.objectContaining({
              role: "assistant",
              content: expect.arrayContaining([
                { type: "text", text: expect.stringContaining("历史工具调用记录") },
              ]),
            }),
          ]),
        );
        expect(JSON.stringify(history.history.messages)).not.toContain("toolCallId");
        const checkpointId = `city-itinerary-${suffix}`;
        const throughSequence = history.history.throughSequence;
        const replacement = {
          schemaVersion: 1,
          projectionSchemaVersion: 1,
          throughSequence,
          messages: [
            {
              sequence: throughSequence,
              role: "compactionHandoff",
              checkpointId,
              sourceFromSequence: 1,
              sourceThroughSequence: throughSequence,
              text: "城市查询未返回结果；保留当事人的行程目标。",
              timestamp: Date.now(),
            },
          ],
        } as const;
        const checkpoint = await new PgThreadContextCompactionRepository(
          runtime,
          {} as BlobStore,
        ).commit({
          fence: claimed.fence,
          attemptId: readScope.attemptId,
          operationId: checkpointId,
          checkpointId,
          compatibilityDigest,
          policyDigest: sha256Digest("d".repeat(64)),
          tokenizerIdentity: "city-itinerary-tokenizer",
          tokensBefore: 1000,
          tokensAfter: 80,
          path: "local",
          sourceFromSequence: 1,
          sourceThroughSequence: throughSequence,
          sourceHistoryDigest: sha256Digest(history.history.digest),
          replacement: { ...replacement, digest: threadActiveHistoryDigest(replacement) },
        });
        if (checkpoint.outcome !== "applied")
          throw new Error(`改绑快照压缩未提交：${checkpoint.outcome}`);
        await expect(
          reader.readActiveHistory({
            ...readScope,
            throughSequence: checkpoint.checkpointFactSequence,
          }),
        ).resolves.toMatchObject({
          outcome: "ready",
          history: {
            messages: [replacement.messages[0], { role: "user", text: "换成明天的城市行程" }],
          },
        });
        const audit = await withTenantTransaction(runtime, actor, (client) =>
          client.query(
            "SELECT outcome FROM client_tool_calls WHERE tenant_id=$1 AND run_id=$2 AND call_id=$3",
            [scope.tenantId, scope.runId, callId],
          ),
        );
        expect(audit.rows).toEqual([{ outcome: null }]);
        return;
      }
      if (mode === "submit") {
        const attempt = await withTenantTransaction(
          runtime,
          actor,
          async (client) =>
            await client.query<{ readonly attempt_id: string }>(
              `SELECT attempt_id FROM execution_attempts
              WHERE tenant_id=$1 AND run_id=$2 ORDER BY created_at DESC LIMIT 1`,
              [scope.tenantId, scope.runId],
            ),
        );
        const attemptId = attempt.rows[0]?.attempt_id;
        if (attemptId === undefined) throw new Error("客户端工具 Attempt 缺失");
        await withTenantTransaction(runtime, actor, async (client) => {
          await client.query(
            `INSERT INTO memory_ingestion_outbox(
               tenant_id,run_id,thread_id,attempt_id,subject_user_id,tenant_kind,
               source_through_sequence
             ) SELECT tenant.id,run.id,thread.id,$4,
                      COALESCE(tenant.owner_user_id,thread.created_by_user_id),tenant.kind,1
                 FROM tenants tenant
                 JOIN threads thread ON thread.tenant_id=tenant.id AND thread.id=$2
                 JOIN runs run ON run.tenant_id=tenant.id AND run.id=$3 AND run.thread_id=thread.id
                WHERE tenant.id=$1`,
            [scope.tenantId, scope.threadId, scope.runId, attemptId],
          );
        });
        const memory = new PgMemoryIngestionStore(runtime, {} as BlobStore);
        await expect(
          memory.claimNext({
            tenantId: scope.tenantId,
            workerId: `client-history-memory-${label}`,
            leaseMs: 30_000,
          }),
        ).resolves.toBeUndefined();
        const memoryState = await withTenantTransaction(runtime, actor, (client) =>
          client.query<{ readonly state: string; readonly last_error_code: string | null }>(
            `SELECT state,last_error_code FROM memory_ingestion_outbox
              WHERE tenant_id=$1 AND run_id=$2`,
            [scope.tenantId, scope.runId],
          ),
        );
        expect(memoryState.rows[0]).toEqual({
          state: "skipped",
          last_error_code: null,
        });
      }
      if (mode === "submit") {
        const childThread = createThread({
          id: threadId(`fork-${label}`),
          tenant: base.tenant,
          user: base.user,
          membership: base.membership,
          title: "客户端历史分支集成测试",
          now: isoTimestamp("2099-07-26T00:00:00.000Z"),
        });
        expect(await repositories.threads.create(actor, childThread)).toMatchObject({
          outcome: "created",
        });
        expect(
          await repositories.workspaces.create(
            actor,
            createWorkspace({
              id: workspaceId(`fork-workspace-${label}`),
              thread: childThread,
              now: isoTimestamp("2099-07-26T00:00:00.000Z"),
            }),
          ),
        ).toEqual({ outcome: "created" });
        await expect(
          new PgThreadForkRepository(runtime).seed({
            scope: actor,
            childThreadId: childThread.id,
            sourceTenantId: actor.tenantId,
            sourceThreadId: scope.threadId,
            kind: "branch",
            hasClientToolHistory: sourceHasClientToolHistory,
            messages: [
              {
                role: "user",
                text: "历史客户端工具参数与回执",
                createdAt: isoTimestamp("2099-07-26T00:00:00.000Z"),
              },
            ],
          }),
        ).resolves.toBe("seeded");
        await expect(
          clientToolHistory.hasClientToolHistoryForThread({
            tenantId: scope.tenantId,
            threadId: childThread.id,
          }),
        ).resolves.toBe(true);
      }
      await expect(
        clientToolHistory.hasClientToolHistoryForThread({
          tenantId: scope.tenantId,
          threadId: threadId(`unrelated-${label}`),
        }),
      ).resolves.toBe(true);
      await expect(
        clientToolHistory.hasClientToolHistoryForThread({
          tenantId: tenantId(`unrelated-${label}`),
          threadId: scope.threadId,
        }),
      ).resolves.toBe(true);
      if (mode === "submit") {
        const laterRunId = runId(`run-later-${label}`);
        const laterScope: ExecutionScope = {
          ...scope,
          runId: laterRunId,
          rootRunId: laterRunId,
        };
        const laterFence: ExecutionFence = {
          scope: laterScope,
          runClaim: {
            token: "later-run-claim",
            epoch: 1,
            expiresAt: isoTimestamp("2099-07-27T00:00:00.000Z"),
          },
          workspaceLease: {
            rootRunId: laterRunId,
            epoch: 1,
            expiresAt: isoTimestamp("2099-07-27T00:00:00.000Z"),
          },
        };
        const suppressContent = vi.fn();
        const createRawTrace = vi.fn();
        const laterTrajectory: unknown[] = [];
        const laterSessions = new PiWorkerSessionFactory(
          faux.getModel(),
          models,
          () => ({
            recordStarted: async () => "recorded" as const,
            record: async () => ({
              outcome: "recorded" as const,
              observation: "",
              isTruncated: false,
            }),
          }),
          undefined,
          undefined,
          { createAttempt: createRawTrace } as never,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            persist: async (record: unknown) => {
              laterTrajectory.push(record);
            },
          },
          undefined,
          undefined,
          undefined,
          undefined,
          { suppressAttemptContent: suppressContent } as never,
          undefined,
          async (laterAttemptScope) =>
            await clientToolHistory.hasClientToolHistoryForThread({
              tenantId: laterAttemptScope.tenantId,
              threadId: laterAttemptScope.threadId,
            }),
        );
        const laterSession = await laterSessions.create({
          scope: laterScope,
          attemptId: `attempt-later-${label}`,
          fence: laterFence,
          agentSnapshot: fakeAgentSnapshot(),
          origin: "normal",
          playgroundMocks: {},
          ensureSandboxReady: async () => {
            throw new Error("后续 Session 不应准备 Sandbox");
          },
          rolloutProjection: {
            schemaVersion: 2,
            checkpointId: `later-${label}`,
            items: [],
          },
          authorizeToolEffect: async () => {
            throw new Error("后续 Session 不执行工具");
          },
          writeTodo: async () => {
            throw new Error("后续 Session 不写 Todo");
          },
        });
        expect(suppressContent).toHaveBeenCalledWith(`attempt-later-${label}`);
        expect(createRawTrace).not.toHaveBeenCalled();
        laterSession.dispose();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(laterTrajectory).toHaveLength(0);
      }
      expect(data).toMatchObject({
        threadId: scope.threadId,
        runId: scope.runId,
        callId,
        toolName,
        arguments: { city: "上海" },
        deadline: expect.any(String),
      });
      const page = await new PgRunExperienceReadRepository(runtime).listEvents({
        scope: actor,
        runId: scope.runId,
        after: 0,
        limit: 100,
      });
      expect(page).toMatchObject({
        events: expect.arrayContaining([
          expect.objectContaining({ kind: "run_waiting", payload: expect.objectContaining(data) }),
        ]),
      });
      const results = new PgClientToolResults(runtime);
      const input = {
        scope: actor,
        threadId: scope.threadId,
        runId: scope.runId,
        callId,
        outcome: "succeeded" as const,
        result: "界".repeat(3000),
      };
      expect(await results.submit({ ...input, result: "界".repeat(349_526) })).toBe("bad_request");
      const outsider = await fixture(`outside-${mode}-${suffix}`);
      expect(
        await results.submit({
          ...input,
          scope: { tenantId: outsider.scope.tenantId, userId: outsider.user.id },
        }),
      ).toBe("not_found");
      if (mode === "cancel") {
        const run = await repositories.runs.get(actor, scope.runId);
        if (!run) throw new Error("缺少 Run");
        await repositories.runs.update(
          actor,
          transitionRun(run.entity, "cancelled", isoTimestamp(new Date().toISOString())),
          run.version,
        );
        expect(await results.submit(input)).toBe("conflict");
        return;
      }
      if (mode === "timeout") {
        await new Promise((resolve) => setTimeout(resolve, 1050));
        expect(await results.submit(input)).toBe("conflict");
      } else {
        const alternatives = [`${input.result}A`, `${input.result}B`];
        const accepted = await Promise.all(
          alternatives.map((result) => results.submit({ ...input, result })),
        );
        expect(accepted.toSorted()).toEqual(["accepted", "conflict"]);
        const result = alternatives[accepted.indexOf("accepted")];
        if (result === undefined) throw new Error("没有接受结果");
        const replay = { ...input, result };
        expect(await results.submit(replay)).toBe("accepted");
        expect(await results.submit({ ...replay, outcome: "failed" })).toBe("conflict");
      }
      if (mode === "submit") {
        expect(await dispatch()).toHaveLength(0);
        expect(await execute()).toMatchObject({ outcome: "ignored", reason: "waiting_for_answer" });
        const other = outbox.find(
          (e) => e.event_type === "run.requires_action" && e.payload.data.callId !== callId,
        )?.payload.data.callId;
        if (typeof other !== "string") throw new Error("缺少同轮第二条调用");
        expect(
          await results.submit({
            ...input,
            callId: other,
            outcome: "failed",
            result: "设备不可用",
          }),
        ).toBe("accepted");
      }
      // 原 Worker 的迟到确认不能抹掉最后一个回执或超时安排的恢复投递。
      await runDispatchOutbox.acknowledge({ claim: first, outcome: "waiting" });
      expect(await dispatch()).toHaveLength(1);
      let resumeMessages = "";
      faux.setResponses([
        (ctx) => {
          resumeMessages = JSON.stringify(ctx.messages);
          return fauxAssistantMessage("完成");
        },
      ]);
      expect(await execute()).toEqual({ outcome: "succeeded" });
      expect(resumeMessages).toContain(callId);
      expect(resumeMessages).toContain("lookup-1");
      if (mode === "timeout") expect(resumeMessages).toContain("timeout");
      else {
        expect(resumeMessages).toContain("界".repeat(2730));
        expect(resumeMessages).not.toContain("界".repeat(2731));
      }
      expect(await webhookOutbox(f)).toHaveLength(outbox.length);
    },
  );

  it("waiting 回答使用 Run version 与旧值 CAS，不能无条件覆盖", async () => {
    const f = await fixture(`answer-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "answer-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const running = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/running`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        events: [],
        outbox: [],
      }),
    );
    expect(running.outcome).toBe("applied");
    const waiting = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/waiting`,
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        nextAttemptStatus: "waiting",
        nextStage: "finished",
        nextRunStatus: "waiting",
        events: [],
        outbox: [],
        releaseFences: true,
      }),
    );
    expect(waiting.outcome).toBe("applied");
    const version = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => {
        const result = await client.query<{ version: string }>(
          "SELECT version::text FROM runs WHERE tenant_id=$1 AND id=$2",
          [f.scope.tenantId, f.scope.runId],
        );
        return Number(result.rows[0]?.version);
      },
      { readOnly: true },
    );
    await expect(
      setup.setAnswer({
        scope: f.scope,
        answer: "只处理 Markdown",
        expectedRunVersion: version,
      }),
    ).resolves.toBe("updated");
    await expect(
      setup.setAnswer({
        scope: f.scope,
        answer: "覆盖回答",
        expectedRunVersion: version,
      }),
    ).resolves.toBe("conflict");
    const resumed = await persistence.claim({
      scope: f.scope,
      workerId: "answer-resume-worker",
      leaseDurationMs: 30_000,
    });
    expect(resumed).toMatchObject({ outcome: "claimed", snapshot: { answer: "只处理 Markdown" } });
  });

  it("关闭云盘时仍受理并结算普通对话的自动标题，不新建历史索引", async () => {
    const f = await serialQueueFixture(`title-without-drive-${suffix}`);
    const inputText = "给我一份下周的会议计划";
    const run = createRun({
      id: runId(`title-without-drive-${suffix}`),
      thread: f.thread,
      now: f.thread.createdAt,
    });
    const routing = new PgThreadInputRouting(runtime, {
      historyFilesystemEnabled: true,
      historyTitleGenerationEnabled: true,
    });
    const titles = new PgThreadTitleGenerationStore(runtime);
    await admin.query(`UPDATE "${schema}".threads SET title_source='deterministic' WHERE id=$1`, [
      f.thread.id,
    ]);
    await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false`);
    try {
      await expect(
        routing.submit({
          scope: f.tenantScope,
          thread: f.thread,
          fallbackRun: run,
          userApp: true,
          inputText,
          attachments: [],
          mode: "follow_up",
          fallbackToFollowUp: false,
          idempotency: { key: run.id, requestHash: requestDigest(inputText) },
        }),
      ).resolves.toMatchObject({ outcome: "accepted" });
      const title = await titles.claimNext({
        tenantId: f.tenantScope.tenantId,
        workerId: "title-without-drive",
        leaseMs: 30_000,
      });
      expect(title).toMatchObject({ threadId: f.thread.id, sourceText: inputText });
      if (!title) throw new Error("自动标题没有入队");
      await expect(
        titles.complete(title, {
          title: "下周会议计划",
          modelKey: requestDigest("title-model"),
          durationMs: 1,
        }),
      ).resolves.toBe(true);
      const state = await withTenantTransaction(runtime, f.tenantScope, (client) =>
        client.query(
          `SELECT title,title_source,EXISTS(SELECT 1 FROM thread_history_directories directory
          WHERE directory.tenant_id=thread.tenant_id AND directory.thread_id=thread.id) AS recorded
          FROM threads thread WHERE thread.tenant_id=$1 AND thread.id=$2`,
          [f.tenantScope.tenantId, f.thread.id],
        ),
      );
      expect(state.rows).toEqual([
        { title: "下周会议计划", title_source: "model", recorded: false },
      ]);
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true`);
    }
  });

  it("云盘停用拒绝跨对话版本引用；同一直接上传并发只归属一个对话", async () => {
    const label = `scoped-files-${suffix}`;
    const f = await serialQueueFixture(label, 30_000);
    const other = rehydrateThread(
      { ...f.thread, id: threadId(`other-${label}`), title: "同租户另一对话" },
      f.tenant,
      f.user,
      f.membership,
    );
    expect(await repositories.threads.create(f.tenantScope, other)).toMatchObject({
      outcome: "created",
    });
    expect(
      await repositories.workspaces.create(
        f.tenantScope,
        createWorkspace({
          id: workspaceId(`other-workspace-${label}`),
          thread: other,
          now: other.createdAt,
        }),
      ),
    ).toEqual({ outcome: "created" });
    const uploads = new PgResourceUploadRepository(runtime);
    const upload = async (kind: "history" | "direct") => {
      const id = `${kind}-${label}`;
      const { referenceId, blob } = await seedStableResourceBlob(f.tenant.id, id);
      const attachment = {
        resourceId: resourceId(`${id}-resource`),
        versionId: resourceVersionId(`${id}-version`),
      };
      await expect(
        uploads.commit({
          context: f.tenantScope,
          resourceId: attachment.resourceId,
          versionId: attachment.versionId,
          idempotencyKey: id,
          requestDigest: requestDigest(id),
          now: f.thread.createdAt,
          name: `${kind}.txt`,
          mediaType: blob.mediaType,
          persisted: { referenceId, object: blob },
          ...(kind === "history" ? { source: "cloud-drive" as const } : {}),
        }),
      ).resolves.toMatchObject({ outcome: "committed" });
      return attachment;
    };
    const routing = new PgThreadInputRouting(runtime);
    const submit = (
      target: typeof f.thread,
      attachment: Awaited<ReturnType<typeof upload>>,
      key: string,
    ) =>
      routing.submit({
        scope: f.tenantScope,
        thread: target,
        fallbackRun: createRun({ id: runId(key), thread: target, now: target.createdAt }),
        inputText: "请读取这份附件",
        attachments: [attachment],
        mode: "follow_up",
        fallbackToFollowUp: false,
        idempotency: { key, requestHash: requestDigest(key) },
      });
    const history = await upload("history");
    await expect(submit(f.thread, history, `history-use-${label}`)).resolves.toMatchObject({
      outcome: "accepted",
    });
    await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false`);
    try {
      await expect(submit(other, history, `history-other-${label}`)).rejects.toMatchObject({
        feature: "cloudDrive",
      });
      await expect(submit(f.thread, history, `history-same-${label}`)).resolves.toMatchObject({
        outcome: "accepted",
      });
      const direct = await upload("direct");
      const targets = [f.thread, other] as const;
      const results = await Promise.allSettled(
        targets.map((target, i) => submit(target, direct, `direct-use-${i}-${label}`)),
      );
      expect(results.filter((result) => result.status === "fulfilled")).toMatchObject([
        { value: { outcome: "accepted" } },
      ]);
      expect(results.filter((result) => result.status === "rejected")).toMatchObject([
        { reason: { feature: "cloudDrive" } },
      ]);
      const catalog = new PgResourceFilesystemCatalog(runtime);
      for (const [i, target] of targets.entries()) {
        const resolved = await catalog.resolveCurrentThreadFile({
          tenantId: f.tenant.id,
          threadId: target.id,
          ...direct,
        });
        const listed = await catalog.listCurrentThreadFiles({
          tenantId: f.tenant.id,
          threadId: target.id,
        });
        if (results[i]?.status === "fulfilled") {
          expect(resolved).toMatchObject(direct);
          expect(listed).toEqual(expect.arrayContaining([expect.objectContaining(direct)]));
        } else {
          expect(resolved).toBeUndefined();
          expect(listed).not.toEqual(expect.arrayContaining([expect.objectContaining(direct)]));
        }
        if (target.id === other.id)
          expect(listed).not.toEqual(expect.arrayContaining([expect.objectContaining(history)]));
      }
      await expect(
        withTenantTransaction(
          runtime,
          { tenantId: tenantId(`foreign-${label}`) },
          async (client) => {
            return (
              await client.query(`SELECT * FROM thread_attachment_uploads WHERE resource_id=$1`, [
                direct.resourceId,
              ])
            ).rows;
          },
        ),
      ).resolves.toEqual([]);
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true`);
    }
  });

  it.each([
    { deployment: true, cloudDrive: true, recorded: true, origin: "normal" },
    { deployment: false, cloudDrive: true, recorded: false, origin: "normal" },
    { deployment: true, cloudDrive: false, recorded: false, origin: "normal" },
    { deployment: true, cloudDrive: true, recorded: false, origin: "playground" },
    { deployment: true, cloudDrive: true, recorded: false, origin: "evaluation" },
  ])(
    "deliver_file 按 Run 来源和功能开关登记云盘且重放不补录（$origin / $deployment / $cloudDrive）",
    async ({ deployment, cloudDrive, recorded, origin }) => {
      const label = `delivery-history-${origin}-${deployment}-${cloudDrive}-${suffix}`;
      const f = await fixture(label);
      if (origin === "playground") {
        await admin.query(
          `UPDATE "${schema}".threads SET is_playground=true WHERE tenant_id=$1 AND id=$2`,
          [f.scope.tenantId, f.scope.threadId],
        );
        await admin.query(
          `UPDATE "${schema}".runs SET origin='playground' WHERE tenant_id=$1 AND id=$2`,
          [f.scope.tenantId, f.scope.runId],
        );
      }
      if (origin === "evaluation") {
        await admin.query(
          `UPDATE "${schema}".threads SET is_evaluation=true WHERE tenant_id=$1 AND id=$2`,
          [f.scope.tenantId, f.scope.threadId],
        );
        await admin.query(
          `UPDATE "${schema}".runs SET origin='evaluation' WHERE tenant_id=$1 AND id=$2`,
          [f.scope.tenantId, f.scope.runId],
        );
      }
      const claimed = await persistence.claim({
        scope: f.scope,
        workerId: "delivery-history-worker",
        leaseDurationMs: 30_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("claim 失败");
      const name = "执行报告.txt";
      const call = {
        callId: "history-delivery",
        toolName: "deliver_file",
        argsDigest: sha256Digest(requestDigest(label)),
      };
      await expect(
        persistence.mutate(
          signed({
            idempotencyKey: `${label}/event`,
            fence: claimed.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            nextStage: "model_execution_started",
            events: [
              {
                schemaVersion: 1,
                kind: "agent_event",
                sequence: 0,
                payload: { type: "tool.started", callId: call.callId, name: call.toolName },
              },
            ],
            outbox: [],
            effectInvocation: { callId: call.callId, toolName: call.toolName },
          }),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
      const issued = await persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        effect: "tool_execution",
        call,
        permitDurationMs: 5_000,
      });
      if (issued.outcome !== "authorized") throw new Error("交付许可未签发");
      const consumed = await persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        permit: issued.permit,
      });
      if (consumed.outcome !== "consumed") throw new Error("交付许可未消费");
      const authorization = createArtifactExecutionAuthorizationAuthority({
        now: () => 0,
      }).issuer.issue({
        attemptId: claimed.snapshot.attempt.attemptId,
        consumed: {
          permit: issued.permit,
          consumedAt: consumed.databaseNow,
          consumedAtMonotonicMs: 0,
          maxContinuationDelayMs: 250,
        },
      });

      const { tenantId: tenant } = f.scope;
      const { referenceId, blob } = await seedStableResourceBlob(tenant, label);

      const command = {
        authorization,
        idempotencyKey: call.callId,
        commandDigest: call.argsDigest,
        ids: {
          artifactId: artifactId(`${label}-artifact`),
          resourceId: `${label}-resource`,
          resourceVersionId: resourceVersionId(`${label}-version`),
          deliverableKey: `${label}-deliverable`,
        },
        name,
        sourcePath: name,
        mediaType: blob.mediaType,
        persisted: { referenceId, blob },
      };
      const repository = new PgSimpleDeliveredFileRepository(runtime, {
        historyFilesystemEnabled: deployment,
      });
      if (!cloudDrive)
        await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false`);
      const delivery = await repository.commit(command).finally(async () => {
        if (!cloudDrive)
          await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true`);
      });
      expect(delivery).toMatchObject({ artifactId: command.ids.artifactId, name });
      const files = new PgResourceFilesystemCatalog(runtime);
      const currentFile = await files.resolveCurrentThreadFile({
        tenantId: f.scope.tenantId,
        threadId: f.scope.threadId,
        resourceId: resourceId(command.ids.resourceId),
        versionId: command.ids.resourceVersionId,
      });
      if (origin === "playground") expect(currentFile).toBeUndefined();
      else expect(currentFile).toMatchObject({ name });
      const library = new HistoryFileLibraryService(new PgResourceFilesystemCatalog(runtime));
      const context = { tenantId: tenant, userId: f.user.id };
      const recent = await library.list({ context });
      if (recorded) {
        expect(recent.items).toMatchObject([
          {
            threadId: f.scope.threadId,
            fileCount: 1,
            files: [
              {
                resourceId: command.ids.resourceId,
                versionId: delivery.resourceVersionId,
                entryName: name,
              },
            ],
          },
        ]);
        const foreign = await fixture(`${label}-foreign`);
        const foreignContext = { tenantId: foreign.scope.tenantId, userId: foreign.user.id };
        await expect(library.list({ context: foreignContext })).resolves.toMatchObject({
          items: [],
        });
        await expect(
          library.resolve({
            context: foreignContext,
            resourceId: command.ids.resourceId,
            versionId: delivery.resourceVersionId,
          }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      } else {
        expect(recent.items).toEqual([]);
      }
      // 关闭时已发布的旧交付物，在启用后按原调用重放也不补录。
      const replay = new PgSimpleDeliveredFileRepository(runtime, {
        historyFilesystemEnabled: true,
      });
      await expect(replay.commit(command)).resolves.toEqual(delivery);
      expect((await library.list({ context })).items).toEqual(recent.items);
      if (origin !== "normal") {
        const run = { scope: context, runId: f.scope.runId };
        await expect(
          new PgRunExperienceReadRepository(runtime).listArtifacts(run),
        ).resolves.toEqual({
          outcome: "not_found",
        });
        await admin.query(
          `INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active')`,
          [f.user.id],
        );
        const controlUrl = new URL(adminUrl);
        controlUrl.searchParams.set(
          "options",
          `-c role=${adminControlRole} -c search_path=${schema}`,
        );
        const control = createPostgresPool({ connectionString: controlUrl.toString() });
        try {
          const bytes = new Uint8Array([1, 2, 3]);
          const getBytes = vi.fn(async () => bytes);
          const explorer = new RunExplorerService(
            new PgAdminRunExplorerRepository(control, { getBytes }),
            () => `run_content_${randomBytes(16).toString("hex")}`,
          );
          const { runId } = f.scope;
          expect(await explorer.listArtifacts(f.user.id, tenant, runId)).toEqual({
            items: [{ id: delivery.artifactId, name, sizeBytes: blob.size }],
          });
          await expect(
            explorer.downloadArtifact(f.user.id, tenant, runId, "missing_artifact"),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          await expect(
            explorer.downloadArtifact(f.user.id, "other_tenant", runId, delivery.artifactId),
          ).rejects.toMatchObject({ code: "NOT_FOUND" });
          expect(getBytes).not.toHaveBeenCalled();
          await expect(
            explorer.downloadArtifact(f.user.id, tenant, runId, delivery.artifactId),
          ).resolves.toEqual({ bytes, sizeBytes: blob.size, sha256: blob.sha256 });
          expect(getBytes).toHaveBeenCalledWith({ tenantId: tenant }, blob);
          await expect(control.query("SELECT * FROM admin_run_artifacts")).resolves.toMatchObject({
            rowCount: 0,
          });
          const audit = await admin.query(
            `SELECT query_summary FROM "${schema}".admin_run_content_access_audits
              WHERE tenant_id=$1 AND run_id=$2 AND query_summary->>'reason'='run_artifacts'`,
            [tenant, runId],
          );
          expect(audit.rows).toEqual(
            expect.arrayContaining([
              { query_summary: { reason: "run_artifacts", artifactId: delivery.artifactId } },
            ]),
          );
        } finally {
          await control.end();
        }
      }
    },
  );

  it("评测工具只有消费真实许可才留取受限参数；普通 Run、拒绝、重放和超限不扩权", async () => {
    const f = await fixture(`eval-argument-${suffix}`);
    const ordinary = await fixture(`normal-argument-${suffix}`);
    await admin.query(
      `UPDATE "${schema}".threads SET is_evaluation=true WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, f.scope.threadId],
    );
    await admin.query(
      `UPDATE "${schema}".runs SET origin='evaluation' WHERE tenant_id=$1 AND id=$2`,
      [f.scope.tenantId, f.scope.runId],
    );
    async function consumed(target: typeof f, amounts: number) {
      const claimed = await persistence.claim({
        scope: target.scope,
        workerId: "evidence-worker",
        leaseDurationMs: 30_000,
      });
      if (claimed.outcome !== "claimed") throw new Error("claim 失败");
      const attemptId = claimed.snapshot.attempt.attemptId;
      const parentCallId = "ptc-program";
      expect(
        await persistence.mutate(
          signed({
            idempotencyKey: `${attemptId}/ptc-root`,
            fence: claimed.fence,
            expectedAttemptVersion: 0,
            events: [
              {
                schemaVersion: 1,
                kind: "agent_event",
                sequence: 0,
                payload: { type: "tool.started", callId: parentCallId, name: "run_code" },
              },
            ],
            outbox: [],
            effectInvocation: { callId: parentCallId, toolName: "run_code" },
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
      for (let sequence = 1; sequence <= amounts; sequence++) {
        const callId = `eval-call-${sequence}`;
        const toolName = "write";
        const registered = await persistence.mutate(
          signed({
            idempotencyKey: `${attemptId}/event/${sequence}`,
            fence: claimed.fence,
            expectedAttemptVersion: sequence,
            events: [
              {
                schemaVersion: 1,
                kind: "agent_event",
                sequence,
                payload: { type: "tool.started", callId, name: toolName, parentCallId },
              },
            ],
            outbox: [],
            effectInvocation: { callId, toolName },
          }),
        );
        expect(registered.outcome).toBe("applied");
        const issued = await persistence.issueExternalEffectPermit({
          fence: claimed.fence,
          expectedAttemptVersion: sequence + 1,
          effect: "tool_execution",
          call: { callId, toolName, argsDigest: sha256Digest("a".repeat(64)) },
          permitDurationMs: 3000,
        });
        if (issued.outcome !== "authorized") throw new Error("许可未签发");
        const input = {
          fence: claimed.fence,
          expectedAttemptVersion: sequence + 1,
          permit: issued.permit,
          evaluationArguments:
            sequence === 1
              ? { value: 1, password: "sensitive-placeholder" }
              : { text: "x".repeat(3800) },
        };
        if (sequence === 1) {
          const before = await admin.query(
            `SELECT 1 FROM "${schema}".evaluation_tool_argument_evidence WHERE tenant_id=$1`,
            [target.scope.tenantId],
          );
          expect(before.rowCount).toBe(0);
          await expect(
            persistence.consumeExternalEffectPermit({ ...input, expectedAttemptVersion: sequence }),
          ).resolves.toMatchObject({ outcome: "conflict" });
        }
        await expect(persistence.consumeExternalEffectPermit(input)).resolves.toMatchObject({
          outcome: "consumed",
        });
        if (sequence === 1)
          await expect(
            persistence.consumeExternalEffectPermit({
              ...input,
              evaluationArguments: { value: 2 },
            }),
          ).resolves.toMatchObject({ outcome: "already_consumed" });
      }
      return attemptId;
    }
    const attemptId = await consumed(f, 11);
    await consumed(ordinary, 1);
    const stored = await admin.query<{
      capture_status: string;
      arguments: unknown;
      event_sequence: string;
    }>(
      `SELECT capture_status,arguments,event_sequence FROM "${schema}".evaluation_tool_argument_evidence WHERE attempt_id=$1 ORDER BY event_sequence`,
      [attemptId],
    );
    expect(stored.rows.some(({ event_sequence }) => event_sequence === "0")).toBe(false);
    expect(stored.rows[0]).toEqual({
      capture_status: "partial",
      arguments: { value: 1 },
      event_sequence: "1",
    });
    expect(stored.rows.at(-1)).toMatchObject({ capture_status: "limit", arguments: null });
    const normal = await admin.query(
      `SELECT 1 FROM "${schema}".evaluation_tool_argument_evidence WHERE tenant_id=$1`,
      [ordinary.scope.tenantId],
    );
    expect(normal.rowCount).toBe(0);
    await expect(
      withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (c) =>
        c.query("SELECT arguments FROM evaluation_tool_argument_evidence"),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("事件、EffectInvocation 与 permit 使用同一 Attempt version 栅栏", async () => {
    const f = await fixture(`permit-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "permit-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const event = {
      schemaVersion: 1 as const,
      kind: "agent_event" as const,
      sequence: 0,
      payload: { type: "tool.started" as const, callId: "call-pg", name: "sandbox_write_file" },
    };
    const registered = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/event/0`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        events: [event],
        outbox: [],
        effectInvocation: { callId: "call-pg", toolName: "sandbox_write_file" },
      }),
    );
    expect(registered.outcome).toBe("applied");
    const call = {
      callId: "call-pg",
      toolName: "sandbox_write_file",
      argsDigest: outboxPayloadDigest({
        schemaVersion: 1,
        kind: "runtime_alert",
        idempotencyKey: "digest-only",
        state: "pending",
        payload: { code: "INTERNAL", attemptId: claimed.snapshot.attempt.attemptId },
      }),
    };
    const permit = await persistence.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 1,
      effect: "tool_execution",
      call,
      permitDurationMs: 3_000,
    });
    expect(permit.outcome).toBe("authorized");
    if (permit.outcome !== "authorized") throw new Error("permit 失败");
    const tamperedPermits = [
      {
        ...permit.permit,
        scope: { ...permit.permit.scope, threadId: threadId("forged-permit-thread") },
      },
      { ...permit.permit, runClaimToken: "forged-claim-token" },
      { ...permit.permit, runClaimEpoch: permit.permit.runClaimEpoch + 1 },
      { ...permit.permit, workspaceRootRunId: runId("forged-permit-root") },
      { ...permit.permit, workspaceLeaseEpoch: permit.permit.workspaceLeaseEpoch + 1 },
      { ...permit.permit, attemptVersion: permit.permit.attemptVersion + 1 },
    ];
    for (const tampered of tamperedPermits) {
      await expect(
        persistence.consumeExternalEffectPermit({
          fence: claimed.fence,
          expectedAttemptVersion: 1,
          permit: tampered,
        }),
      ).resolves.toEqual({ outcome: "conflict" });
    }
    await expect(
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        permit: permit.permit,
      }),
    ).resolves.toMatchObject({ outcome: "consumed" });
    await admin.query(
      `UPDATE "${schema}".external_effect_permits SET legacy_args_digest=true WHERE permit_id=$1`,
      [permit.permit.permitId],
    );
    await expect(
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        permit: permit.permit,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      persistence.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        effect: "tool_execution",
        call: { ...call, argsDigest: sha256Digest("b".repeat(64)) },
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "conflict" });
    await expect(
      persistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/duplicate-call`,
          fence: claimed.fence,
          expectedAttemptVersion: 1,
          events: [{ ...event, sequence: 1 }],
          outbox: [],
          effectInvocation: { callId: "call-pg", toolName: "sandbox_write_file" },
        }),
      ),
    ).resolves.toEqual({ outcome: "idempotency_conflict" });
  });

  it("Heartbeat、副作用许可签发和消费自动重试已回滚的 SERIALIZABLE 事务", async () => {
    const f = await fixture(`permit-serializable-retry-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "permit-serializable-retry-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const heartbeatFailure = withOneSerializationFailure(
      runtime,
      "UPDATE run_claims SET expires_at",
    );
    const heartbeatRetrying = new PgExecutionPersistence(heartbeatFailure.pool);
    const renewed = await heartbeatRetrying.inspectAndRenew({
      fence: claimed.fence,
      leaseDurationMs: 30_000,
    });
    expect(renewed.outcome).toBe("active");
    expect(heartbeatFailure.rejectionCount()).toBe(1);
    if (renewed.outcome !== "active") throw new Error("heartbeat 续租失败");
    const activeFence = renewed.fence;
    const call = {
      callId: "call-permit-serializable-retry",
      toolName: "sandbox_write_file",
      argsDigest: sha256Digest("e".repeat(64)),
    };
    const registered = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/permit-serializable-retry/event`,
        fence: activeFence,
        expectedAttemptVersion: 0,
        events: [
          {
            schemaVersion: 1,
            kind: "agent_event",
            sequence: 0,
            payload: { type: "tool.started", callId: call.callId, name: call.toolName },
          },
        ],
        outbox: [],
        effectInvocation: { callId: call.callId, toolName: call.toolName },
      }),
    );
    expect(registered.outcome).toBe("applied");

    const issueFailure = withOneSerializationFailure(
      runtime,
      "INSERT INTO external_effect_permits",
    );
    const issueRetrying = new PgExecutionPersistence(issueFailure.pool);
    const permit = await issueRetrying.issueExternalEffectPermit({
      fence: activeFence,
      expectedAttemptVersion: 1,
      effect: "tool_execution",
      call,
      permitDurationMs: 3_000,
    });
    expect(permit.outcome).toBe("authorized");
    expect(issueFailure.rejectionCount()).toBe(1);
    if (permit.outcome !== "authorized") throw new Error("permit 失败");

    const consumeFailure = withOneSerializationFailure(
      runtime,
      "UPDATE external_effect_permits SET consumed_at",
    );
    const consumeRetrying = new PgExecutionPersistence(consumeFailure.pool);
    await expect(
      consumeRetrying.consumeExternalEffectPermit({
        fence: activeFence,
        expectedAttemptVersion: 1,
        permit: permit.permit,
      }),
    ).resolves.toMatchObject({ outcome: "consumed" });
    expect(consumeFailure.rejectionCount()).toBe(1);
  });

  it("许可消费在瞬时连接失败和 COMMIT 响应丢失后安全收敛，独立重放仍被拒绝", async () => {
    const f = await fixture(`permit-connection-recovery-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "permit-connection-recovery-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const firstCall = {
      callId: "call-permit-transient-connection",
      toolName: "sandbox_write_file",
      argsDigest: sha256Digest("7".repeat(64)),
    };
    expect(
      await persistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/permit-transient/event`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          events: [
            {
              schemaVersion: 1,
              kind: "agent_event",
              sequence: 0,
              payload: { type: "tool.started", callId: firstCall.callId, name: firstCall.toolName },
            },
          ],
          outbox: [],
          effectInvocation: { callId: firstCall.callId, toolName: firstCall.toolName },
        }),
      ),
    ).toMatchObject({ outcome: "applied", attemptVersion: 1 });
    const firstPermit = await persistence.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 1,
      effect: "tool_execution",
      call: firstCall,
      permitDurationMs: 3_000,
    });
    if (firstPermit.outcome !== "authorized") throw new Error("瞬时故障测试许可未签发");
    const transient = withOneTransientStatementFailure(
      runtime,
      "UPDATE external_effect_permits SET consumed_at",
    );
    await expect(
      new PgExecutionPersistence(transient.pool).consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        permit: firstPermit.permit,
      }),
    ).resolves.toMatchObject({ outcome: "consumed" });
    expect(transient.rejectionCount()).toBe(1);

    const secondCall = {
      callId: "call-permit-lost-commit-response",
      toolName: "sandbox_read_file",
      argsDigest: sha256Digest("8".repeat(64)),
    };
    expect(
      await persistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/permit-lost-commit/event`,
          fence: claimed.fence,
          expectedAttemptVersion: 1,
          events: [
            {
              schemaVersion: 1,
              kind: "agent_event",
              sequence: 1,
              payload: {
                type: "tool.started",
                callId: secondCall.callId,
                name: secondCall.toolName,
              },
            },
          ],
          outbox: [],
          effectInvocation: { callId: secondCall.callId, toolName: secondCall.toolName },
        }),
      ),
    ).toMatchObject({ outcome: "applied", attemptVersion: 2 });
    const secondPermit = await persistence.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 2,
      effect: "tool_execution",
      call: secondCall,
      permitDurationMs: 3_000,
    });
    if (secondPermit.outcome !== "authorized") throw new Error("提交未知测试许可未签发");
    await expect(
      new PgExecutionPersistence(withLostCommitResponse(runtime)).consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        permit: secondPermit.permit,
      }),
    ).resolves.toMatchObject({ outcome: "consumed" });
    await expect(
      persistence.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        permit: secondPermit.permit,
      }),
    ).resolves.toEqual({ outcome: "already_consumed" });
  });

  it("COMMIT 响应丢失后按原 scope+key 精确读回不可变 receipt", async () => {
    const f = await fixture(`receipt-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "receipt-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const lossy = new PgExecutionPersistence(withLostCommitResponse(runtime));
    const command = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/checkpoint`,
      fence: claimed.fence,
      expectedAttemptVersion: 0,
      events: [],
      outbox: [],
      nextAttemptStatus: "running",
    });
    await expect(lossy.mutate(command)).resolves.toEqual({ outcome: "response_unknown" });
    const readback = await persistence.readMutation({
      scope: f.scope,
      idempotencyKey: command.idempotencyKey,
    });
    expect(readback).toMatchObject({
      outcome: "applied",
      attemptVersion: 1,
      receipt: { commandDigest: command.commandDigest },
    });
    await expect(
      persistence.mutate({ ...command, commandDigest: "0".repeat(64) as never }),
    ).resolves.toEqual({
      outcome: "idempotency_conflict",
    });
    const sameKeyDifferentCommand = signed({
      ...command,
      expectedAttemptVersion: 1,
      nextAttemptStatus: "running",
      events: [
        {
          schemaVersion: 1,
          kind: "attempt_state_changed",
          sequence: 0,
          payload: { status: "running", stage: "claimed" },
        },
      ],
    });
    await expect(persistence.mutate(sameKeyDifferentCommand)).resolves.toEqual({
      outcome: "idempotency_conflict",
    });
  });

  it("SERIALIZABLE 事务被明确回滚后自动重放同一幂等 mutation", async () => {
    const f = await fixture(`serializable-retry-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "serializable-retry-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const injected = withOneSerializationFailure(runtime, "UPDATE execution_attempts");
    const retrying = new PgExecutionPersistence(injected.pool);
    const command = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/serializable-retry`,
      fence: claimed.fence,
      expectedAttemptVersion: 0,
      nextAttemptStatus: "running",
      events: [],
      outbox: [],
    });

    await expect(retrying.mutate(command)).resolves.toMatchObject({
      outcome: "applied",
      attemptVersion: 1,
    });
    expect(injected.rejectionCount()).toBe(1);
    await expect(
      persistence.readMutation({
        scope: f.scope,
        idempotencyKey: command.idempotencyKey,
      }),
    ).resolves.toMatchObject({ outcome: "applied", attemptVersion: 1 });
  });

  it("实时事件通知只唤醒已提交事实，事务回滚和幂等重放不重复发布", async () => {
    const f = await fixture(`event-stream-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "event-stream-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const listener = new PgRunEventWakeListener(
      createPostgresPool({ connectionString: runtimeConnectionString, schema, maxConnections: 1 }),
    );
    const wake = vi.fn();
    listener.subscribe(f.scope.tenantId, f.scope.runId, wake);
    try {
      await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
      wake.mockClear();
      const client = await runtime.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_notify($1,$2)", [
          RUN_EVENT_WAKE_CHANNEL,
          runEventWakeKey(f.scope.tenantId, f.scope.runId),
        ]);
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(wake).not.toHaveBeenCalled();
      const command = signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/event-stream`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        events: [0, 1].map((sequence) => ({
          schemaVersion: 1 as const,
          kind: "agent_event" as const,
          sequence,
          payload: { type: "message.delta", delta: `实时文字${sequence}` },
        })),
        outbox: [],
      });
      await expect(persistence.mutate(command)).resolves.toMatchObject({ outcome: "applied" });
      await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
      const read = await new PgRunExperienceReadRepository(runtime).listEvents({
        scope: { tenantId: f.scope.tenantId, userId: f.user.id },
        runId: f.scope.runId,
        after: -1,
        limit: 32,
      });
      expect(read).toMatchObject({
        outcome: "found",
        events: [{ sequence: 0 }, { sequence: 1 }],
        hasMore: false,
      });
      await expect(persistence.mutate(command)).resolves.toMatchObject({
        outcome: "already_applied",
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(wake).toHaveBeenCalledOnce();
    } finally {
      await listener.close();
    }
  });

  it("Sandbox acquire UNKNOWN 作为独立恢复事实持久化", async () => {
    const f = await fixture(`lifecycle-unknown-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "unknown-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const uncertainEvent = {
      providerKey: "cube" as const,
      kind: "sandbox_create_outcome_unknown" as const,
      stage: "create_response" as const,
      requestId: "request-unknown-pg",
      actualTtlSeconds: 120,
      occurredAt: "2099-07-26T00:00:01.000Z",
    };
    const persisted = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/acquire-unknown`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "abandoned",
        events: [],
        outbox: [
          {
            schemaVersion: 1,
            kind: "sandbox_lifecycle_unknown",
            idempotencyKey: `${claimed.snapshot.attempt.attemptId}/unknown/request-unknown-pg`,
            state: "unknown",
            payload: {
              requestId: uncertainEvent.requestId,
              actualTtlSeconds: uncertainEvent.actualTtlSeconds,
              stage: uncertainEvent.stage,
              uncertainEvent,
              retryCode: "SANDBOX_UNKNOWN",
            },
          },
        ],
        releaseFences: true,
      }),
    );
    expect(persisted).toMatchObject({
      outcome: "applied",
      attempt: { status: "abandoned" },
      receipt: { outbox: [{ kind: "sandbox_lifecycle_unknown", state: "unknown" }] },
    });
    const fact = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => {
        const result = await client.query<{
          request_id: string;
          provider_sandbox_id: string | null;
        }>(
          `SELECT request_id,provider_sandbox_id FROM sandbox_lifecycle_unknown
            WHERE tenant_id=$1 AND attempt_id=$2`,
          [f.scope.tenantId, claimed.snapshot.attempt.attemptId],
        );
        return result.rows[0];
      },
      { readOnly: true },
    );
    expect(fact).toEqual({ request_id: "request-unknown-pg", provider_sandbox_id: null });
  });

  it("Sandbox ready 先登记 registry，settle 只接受已 started 的 cleanup 身份", async () => {
    const f = await fixture(`registry-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "registry-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    let settleCount = 0;
    const upstream: SandboxSessionRegistryPort = {
      acquire: async () => ({
        outcome: "ready",
        session: {
          registryId: "registry-wrapper-pg",
          providerKey: "cube",
          providerSandboxId: "sandbox-wrapper-pg",
          mode: "created",
          sandbox: {} as never,
        },
      }),
      settle: async () => {
        settleCount += 1;
        return { outcome: "settled" };
      },
    };
    const registry = new PgBackedSandboxSessionRegistry(runtime, upstream, 120);
    const acquired = await registry.acquire({
      scope: f.scope,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    if (acquired.outcome !== "ready") throw new Error("registry acquire 失败");
    const orphanKey = `registry:${acquired.session.registryId}:orphan-cleanup`;
    await expect(
      registry.settle({
        scope: f.scope,
        session: acquired.session,
        cleanupIntentId: `${orphanKey}:forged`,
        disposition: "close",
      }),
    ).rejects.toThrow("cleanup intent");
    await expect(
      registry.settle({
        scope: f.scope,
        session: acquired.session,
        cleanupIntentId: orphanKey,
        disposition: "pause",
      }),
    ).rejects.toThrow("cleanup intent");
    await expect(
      registry.closeOrphan({ scope: f.scope, session: { ...acquired.session } }),
    ).rejects.toThrow("capability");
    await expect(
      registry.closeOrphan({
        scope: { ...f.scope, threadId: threadId("forged-orphan-thread") },
        session: acquired.session,
      }),
    ).rejects.toThrow("scope 或身份不匹配");
    expect(settleCount).toBe(0);
    const cleanupKey = `${claimed.snapshot.attempt.attemptId}/registry-cleanup`;
    const pending: Extract<RuntimeOutboxV1, { kind: "sandbox_cleanup" }> = {
      schemaVersion: 1,
      kind: "sandbox_cleanup",
      idempotencyKey: cleanupKey,
      state: "pending",
      armed: true,
      payload: {
        registryId: acquired.session.registryId,
        providerKey: "cube",
        providerSandboxId: acquired.session.providerSandboxId,
      },
    };
    expect(
      (
        await persistence.mutate(
          signed({
            idempotencyKey: `${claimed.snapshot.attempt.attemptId}/registry-pending`,
            fence: claimed.fence,
            expectedAttemptVersion: 0,
            nextAttemptStatus: "running",
            events: [],
            outbox: [pending],
          }),
        )
      ).outcome,
    ).toBe("applied");
    expect(
      (
        await persistence.mutate(
          signed({
            idempotencyKey: `${claimed.snapshot.attempt.attemptId}/registry-started`,
            fence: claimed.fence,
            expectedAttemptVersion: 1,
            events: [],
            outbox: [
              {
                ...pending,
                state: "started",
                payload: { ...pending.payload, disposition: "close" },
              },
            ],
          }),
        )
      ).outcome,
    ).toBe("applied");
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='closed' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, acquired.session.registryId],
      ),
    );
    await expect(
      registry.settle({
        scope: f.scope,
        session: acquired.session,
        cleanupIntentId: cleanupKey,
        disposition: "close",
      }),
    ).rejects.toThrow("开始态未能原子同步");
    const unchanged = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string; remote_call_started_at: Date | null }>(
          `SELECT state,remote_call_started_at FROM cleanup_outbox
          WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key=$3`,
          [f.scope.tenantId, claimed.snapshot.attempt.attemptId, cleanupKey],
        ),
    );
    expect(unchanged.rows[0]).toEqual({ state: "started", remote_call_started_at: null });
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='ready' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, acquired.session.registryId],
      ),
    );
    await expect(
      registry.settle({
        scope: f.scope,
        session: acquired.session,
        cleanupIntentId: cleanupKey,
        disposition: "close",
      }),
    ).resolves.toEqual({ outcome: "settled" });
    expect(settleCount).toBe(1);
    const state = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => {
        const result = await client.query<{ state: string }>(
          "SELECT state FROM sandbox_registry WHERE tenant_id=$1 AND registry_id=$2",
          [f.scope.tenantId, acquired.session.registryId],
        );
        return result.rows[0]?.state;
      },
      { readOnly: true },
    );
    expect(state).toBe("closed");
  });

  it("孤儿关闭仅接受成功登记返回的 session capability 并固定使用 close", async () => {
    const f = await fixture(`orphan-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "orphan-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const upstreamCalls: Array<Parameters<SandboxSessionRegistryPort["settle"]>[0]> = [];
    const upstream: SandboxSessionRegistryPort = {
      acquire: async () => ({
        outcome: "ready",
        session: {
          registryId: "registry-orphan-pg",
          providerKey: "cube",
          providerSandboxId: "sandbox-orphan-pg",
          mode: "created",
          sandbox: {} as never,
        },
      }),
      settle: async (input) => {
        upstreamCalls.push(input);
        return { outcome: "settled" };
      },
    };
    const registry = new PgBackedSandboxSessionRegistry(runtime, upstream, 120);
    const acquired = await registry.acquire({
      scope: f.scope,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    if (acquired.outcome !== "ready") throw new Error("registry acquire 失败");

    await expect(
      registry.closeOrphan({ scope: f.scope, session: acquired.session }),
    ).resolves.toEqual({ outcome: "settled" });
    expect(upstreamCalls).toEqual([
      expect.objectContaining({
        cleanupIntentId: `registry:${acquired.session.registryId}:orphan-cleanup`,
        disposition: "close",
        session: acquired.session,
      }),
    ]);
  });

  it("cleanup 与 Revision 终态同事务，COMMIT 响应丢失后按幂等键重放", async () => {
    const f = await fixture(`final-${suffix}`);
    await subscribeWebhook(f, ["run.succeeded"]);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "final-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO sandbox_registry(
           tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,
           provider_sandbox_id,request_id,state,actual_ttl_seconds
         ) VALUES ($1,'registry-pg',$2,$3,$4,$5,$6,'sandbox-pg','request-pg','ready',120)`,
        [
          f.scope.tenantId,
          claimed.snapshot.attempt.attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.workspaceId,
          f.scope.rootRunId,
        ],
      );
    });
    const pending: Extract<RuntimeOutboxV1, { kind: "sandbox_cleanup" }> = {
      schemaVersion: 1,
      kind: "sandbox_cleanup",
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/sandbox/registry-pg/cleanup`,
      state: "pending",
      armed: true,
      payload: { registryId: "registry-pg", providerKey: "cube", providerSandboxId: "sandbox-pg" },
    };
    const first = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/intent`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        expectedProjectionVersion: 0,
        events: [],
        outbox: [pending],
        nextAttemptStatus: "running",
        rolloutProjection: { schemaVersion: 2, checkpointId: "projection-updated", items: [] },
      }),
    );
    expect(first).toMatchObject({
      outcome: "applied",
      receipt: { outbox: [{ armed: true, state: "pending" }], projection: { version: 1 } },
    });
    const started: Extract<RuntimeOutboxV1, { kind: "sandbox_cleanup" }> = {
      ...pending,
      state: "started",
      payload: { ...pending.payload, disposition: "close" },
    };
    const cleanupStarted = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/cleanup-started`,
        fence: claimed.fence,
        expectedAttemptVersion: 1,
        events: [],
        outbox: [started],
      }),
    );
    expect(cleanupStarted).toMatchObject({
      outcome: "applied",
      receipt: { outbox: [{ state: "started", disposition: "close" }] },
    });
    const finalizing = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/finalizing`,
        fence: claimed.fence,
        expectedAttemptVersion: 2,
        nextAttemptStatus: "finalizing",
        nextStage: "finalizing",
        events: [],
        outbox: [],
      }),
    );
    expect(finalizing.outcome).toBe("applied");
    const revision = workspaceRevisionId(`rw-revision-${suffix}`);
    const lifecycleId = randomUUID();
    const incarnationId = randomUUID();
    const referenceId = `candidate-final-ref-${suffix}`;
    const blobOperationId = `candidate-final-${suffix}`.slice(0, 120);
    const contentSha256 = "b".repeat(64);
    const physicalObjectKey = `runtime/stable/${f.scope.tenantId}/workspace/sha256/${contentSha256}/incarnations/${incarnationId}`;
    const manifest = createWorkspaceManifest(
      {
        tenantId: f.scope.tenantId,
        entries: [
          {
            type: "file",
            path: "final.txt",
            content: { sha256: contentSha256, size: 1 },
            object: {
              tenantId: f.scope.tenantId,
              purpose: "workspace",
              incarnationId,
              physicalObjectKey,
            },
          },
        ],
      },
      { maxFiles: 1, maxTotalBytes: 1 },
    );
    const candidateUnsigned = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
      attemptId: claimed.snapshot.attempt.attemptId,
      runId: f.scope.runId,
      rootRunId: f.scope.rootRunId,
      revisionId: revision,
      operationKey: `${claimed.snapshot.attempt.attemptId}/workspace/final`,
    };
    const candidate = {
      ...candidateUnsigned,
      operationDigest: workspaceCandidateOperationDigest(candidateUnsigned),
    };
    const handoff = new PgWorkspaceCandidateHandoff(runtime, {
      maxEntries: 1,
      maxFiles: 1,
      maxTotalBytes: 1,
      maxSingleFileBytes: 1,
      maxChunkBytes: 1,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 1, maxTotalBytes: 1 },
    });
    await handoff.begin(candidate);
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO blob_lifecycles(
           tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id
         ) VALUES ($1,$2,'workspace',$3,1,'active',$4)`,
        [f.scope.tenantId, lifecycleId, contentSha256, incarnationId],
      );
      await client.query(
        `INSERT INTO blob_incarnations(
           tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state
         ) VALUES ($1,$2,'workspace',$3,1,$4,$5,'active')`,
        [f.scope.tenantId, lifecycleId, contentSha256, incarnationId, physicalObjectKey],
      );
      await client.query(
        `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
         VALUES ($1,$2,'completed',1,'{}'::jsonb)`,
        [f.scope.tenantId, blobOperationId],
      );
      await client.query(
        `INSERT INTO blob_references(
           tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
           staging_upload_id,lifecycle_id,incarnation_id,physical_object_key
         ) VALUES ($1,$2,$3,'stable','workspace',$4,1,'application/octet-stream',
                   'candidate-final-upload',$5,$6,$7)`,
        [
          f.scope.tenantId,
          referenceId,
          blobOperationId,
          contentSha256,
          lifecycleId,
          incarnationId,
          physicalObjectKey,
        ],
      );
      await client.query(
        `INSERT INTO workspace_revision_candidate_files(
           tenant_id,workspace_id,attempt_id,run_id,thread_id,root_run_id,parent_revision_id,
           revision_id,operation_key,operation_digest,relative_path,source,content_sha256,size,
           blob_lifecycle_id,blob_incarnation_id,physical_object_key,blob_reference_id
         ) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,'final.txt','uploaded',$10,1,$11,$12,$13,$14)`,
        [
          f.scope.tenantId,
          f.scope.workspaceId,
          claimed.snapshot.attempt.attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.rootRunId,
          revision,
          candidate.operationKey,
          candidate.operationDigest,
          contentSha256,
          lifecycleId,
          incarnationId,
          physicalObjectKey,
          referenceId,
        ],
      );
    });
    await handoff.prepare({ identity: candidate, manifest });
    const lossyFinal = new PgExecutionPersistence(runtime, {
      afterCommit: () => {
        throw new Error("模拟 Revision 终态 COMMIT 响应丢失");
      },
    });
    const finalCommand = signed({
      idempotencyKey: `${claimed.snapshot.attempt.attemptId}/final`,
      fence: claimed.fence,
      expectedAttemptVersion: 3,
      nextAttemptStatus: "succeeded",
      nextStage: "finished",
      nextRunStatus: "succeeded",
      events: [],
      outbox: [],
      workspaceChange: {
        tenantId: f.scope.tenantId,
        threadId: f.scope.threadId,
        workspaceId: f.scope.workspaceId,
        rootRunId: f.scope.rootRunId,
        revisionId: revision,
        candidateOperationKey: candidate.operationKey,
        candidateOperationDigest: sha256Digest(candidate.operationDigest),
        manifest,
      },
      releaseFences: true,
    });
    await expect(lossyFinal.mutate(finalCommand)).resolves.toEqual({
      outcome: "response_unknown",
    });
    const final = await persistence.readMutation({
      scope: f.scope,
      idempotencyKey: finalCommand.idempotencyKey,
    });
    expect(final).toMatchObject({
      outcome: "applied",
      run: { status: "succeeded" },
      workspace: { currentRevisionId: revision },
      receipt: { workspace: { currentHead: revision } },
    });
    // 终态与 Artifact 事件和业务事实同事务提交；COMMIT 响应丢失后的重放不重复入队，
    // Artifact 载荷不包含文件名。
    const webhookEvents = await webhookOutbox(f);
    expect(webhookEvents.map((event) => event.event_type)).toEqual(["run.succeeded"]);
    for (const event of webhookEvents)
      expect(Object.keys(event.payload.data).sort()).toEqual(["runId", "status"]);
    await persistence.mutate(finalCommand);
    expect(await webhookOutbox(f)).toHaveLength(1);
    const committedFacts = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => ({
        candidate: await client.query<{ readonly status: string }>(
          `SELECT status FROM workspace_revision_candidates
            WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 AND operation_key=$4`,
          [
            f.scope.tenantId,
            f.scope.workspaceId,
            claimed.snapshot.attempt.attemptId,
            candidate.operationKey,
          ],
        ),
        reference: await client.query<{ readonly state: string }>(
          `SELECT state FROM blob_references WHERE tenant_id=$1 AND reference_id=$2`,
          [f.scope.tenantId, referenceId],
        ),
        file: await client.query<{ readonly relative_path: string }>(
          `SELECT relative_path FROM workspace_revision_files
            WHERE tenant_id=$1 AND workspace_id=$2 AND revision_id=$3`,
          [f.scope.tenantId, f.scope.workspaceId, revision],
        ),
      }),
      { readOnly: true },
    );
    expect(committedFacts.candidate.rows[0]?.status).toBe("committed");
    expect(committedFacts.reference.rows[0]?.state).toBe("released");
    expect(committedFacts.file.rows).toEqual([{ relative_path: "final.txt" }]);
    const stableAccess = new PgWorkspaceStableBlobAccess(runtime, {} as BlobStore);
    const authorizationInput = {
      scope: {
        tenantId: f.scope.tenantId,
        threadId: f.scope.threadId,
        workspaceId: f.scope.workspaceId,
      },
      purpose: "workspace_materialization" as const,
      revisionId: revision,
      relativePath: "final.txt",
      content: { sha256: contentSha256, size: 1 },
      object: {
        tenantId: f.scope.tenantId,
        purpose: "workspace" as const,
        incarnationId,
        physicalObjectKey,
      },
    };
    await expect(stableAccess.authorize(authorizationInput)).resolves.toMatchObject({
      status: "authorized",
      receipt: {
        threadId: f.scope.threadId,
        workspaceId: f.scope.workspaceId,
        revisionId: revision,
        relativePath: "final.txt",
      },
    });
    await expect(
      stableAccess.authorize({ ...authorizationInput, relativePath: "other.txt" }),
    ).resolves.toEqual({ status: "denied" });
  });

  it("终态 mutation 原子释放 building candidate 与 uploaded stable 引用", async () => {
    const f = await fixture(`candidate-release-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "candidate-release-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("candidate release claim 失败");
    const revision = workspaceRevisionId(`candidate-release-revision-${suffix}`);
    const unsignedCandidate = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
      attemptId: claimed.snapshot.attempt.attemptId,
      runId: f.scope.runId,
      rootRunId: f.scope.rootRunId,
      revisionId: revision,
      operationKey: `${claimed.snapshot.attempt.attemptId}/workspace/release`,
    };
    const candidate = {
      ...unsignedCandidate,
      operationDigest: workspaceCandidateOperationDigest(unsignedCandidate),
    };
    const handoff = new PgWorkspaceCandidateHandoff(runtime, {
      maxEntries: 1,
      maxFiles: 1,
      maxTotalBytes: 8,
      maxSingleFileBytes: 8,
      maxChunkBytes: 8,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 1, maxTotalBytes: 8 },
    });
    await handoff.begin(candidate);
    const lifecycleId = randomUUID();
    const incarnationId = randomUUID();
    const referenceId = `candidate-release-ref-${suffix}`;
    const blobOperationId = `candidate-release-${suffix}`.slice(0, 120);
    const sha256 = "c".repeat(64);
    const physicalObjectKey = `runtime/stable/${f.scope.tenantId}/workspace/sha256/${sha256}/incarnations/${incarnationId}`;
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO blob_lifecycles(
           tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id
         ) VALUES ($1,$2,'workspace',$3,1,'active',$4)`,
        [f.scope.tenantId, lifecycleId, sha256, incarnationId],
      );
      await client.query(
        `INSERT INTO blob_incarnations(
           tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state
         ) VALUES ($1,$2,'workspace',$3,1,$4,$5,'active')`,
        [f.scope.tenantId, lifecycleId, sha256, incarnationId, physicalObjectKey],
      );
      await client.query(
        `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
         VALUES ($1,$2,'completed',1,'{}'::jsonb)`,
        [f.scope.tenantId, blobOperationId],
      );
      await client.query(
        `INSERT INTO blob_references(
           tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
           staging_upload_id,lifecycle_id,incarnation_id,physical_object_key
         ) VALUES ($1,$2,$3,'stable','workspace',$4,1,'application/octet-stream',
                   'candidate-release-upload',$5,$6,$7)`,
        [
          f.scope.tenantId,
          referenceId,
          blobOperationId,
          sha256,
          lifecycleId,
          incarnationId,
          physicalObjectKey,
        ],
      );
      await client.query(
        `INSERT INTO workspace_revision_candidate_files(
           tenant_id,workspace_id,attempt_id,run_id,thread_id,root_run_id,parent_revision_id,
           revision_id,operation_key,operation_digest,relative_path,source,content_sha256,size,
           blob_lifecycle_id,blob_incarnation_id,physical_object_key,blob_reference_id
         ) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,'new.txt','uploaded',$10,1,$11,$12,$13,$14)`,
        [
          f.scope.tenantId,
          f.scope.workspaceId,
          claimed.snapshot.attempt.attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.rootRunId,
          revision,
          candidate.operationKey,
          candidate.operationDigest,
          sha256,
          lifecycleId,
          incarnationId,
          physicalObjectKey,
          referenceId,
        ],
      );
    });
    const terminal = await persistence.mutate(
      signed({
        idempotencyKey: `${claimed.snapshot.attempt.attemptId}/terminal/release-candidate`,
        fence: claimed.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "failed",
        nextRunStatus: "failed",
        events: [],
        outbox: [],
        releaseFences: true,
      }),
    );
    expect(terminal.outcome).toBe("applied");
    const released = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => ({
        candidate: await client.query<{ readonly status: string; readonly release_reason: string }>(
          `SELECT status,release_reason FROM workspace_revision_candidates
            WHERE tenant_id=$1 AND workspace_id=$2 AND attempt_id=$3 AND operation_key=$4`,
          [
            f.scope.tenantId,
            f.scope.workspaceId,
            claimed.snapshot.attempt.attemptId,
            candidate.operationKey,
          ],
        ),
        reference: await client.query<{ readonly state: string }>(
          `SELECT state FROM blob_references WHERE tenant_id=$1 AND reference_id=$2`,
          [f.scope.tenantId, referenceId],
        ),
      }),
      { readOnly: true },
    );
    expect(released.candidate.rows[0]).toEqual({ status: "released", release_reason: "terminal" });
    expect(released.reference.rows[0]?.state).toBe("released");
  });

  it("未过期的 claim 与工作区写租约不能被恢复协调器清理", async () => {
    const f = await fixture(`recover-active-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "active-recovery-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    await expect(
      persistence.recoverExpiredAttempt({ scope: f.scope, decision: "safe_fail" }),
    ).resolves.toBe("not_expired");
    const lease = await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query<{ root_run_id: string; epoch: string }>(
        `SELECT root_run_id, epoch::text AS epoch FROM workspace_write_leases
          WHERE tenant_id=$1 AND workspace_id=$2`,
        [f.scope.tenantId, f.scope.workspaceId],
      ),
    );
    expect(lease.rows).toEqual([
      { root_run_id: f.scope.rootRunId, epoch: String(claimed.fence.workspaceLease.epoch) },
    ]);
  });

  it("租约过期由恢复协调器收敛，普通 claim 不越过 running Run", async () => {
    const f = await fixture(`recover-${suffix}`);
    await subscribeWebhook(f, ["run.failed"]);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "recover-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const recoveryRevision = workspaceRevisionId(`recover-candidate-revision-${suffix}`);
    const recoveryCandidateUnsigned = {
      tenantId: f.scope.tenantId,
      threadId: f.scope.threadId,
      workspaceId: f.scope.workspaceId,
      attemptId: claimed.snapshot.attempt.attemptId,
      runId: f.scope.runId,
      rootRunId: f.scope.rootRunId,
      revisionId: recoveryRevision,
      operationKey: `${claimed.snapshot.attempt.attemptId}/workspace/recovery`,
    };
    const recoveryCandidate = {
      ...recoveryCandidateUnsigned,
      operationDigest: workspaceCandidateOperationDigest(recoveryCandidateUnsigned),
    };
    await new PgWorkspaceCandidateHandoff(runtime, {
      maxEntries: 1,
      maxFiles: 1,
      maxTotalBytes: 1,
      maxSingleFileBytes: 1,
      maxChunkBytes: 1,
      maxPathUtf8Bytes: 128,
      historicalManifest: { maxFiles: 1, maxTotalBytes: 1 },
    }).begin(recoveryCandidate);
    await admin.query(
      `UPDATE "${schema}".run_claims
          SET expires_at=acquired_at+interval '1 millisecond'
        WHERE tenant_id=$1 AND attempt_id=$2`,
      [f.scope.tenantId, claimed.snapshot.attempt.attemptId],
    );
    await admin.query(
      `UPDATE "${schema}".workspace_write_leases
          SET expires_at=clock_timestamp()-interval '1 second'
        WHERE tenant_id=$1 AND workspace_id=$2`,
      [f.scope.tenantId, f.scope.workspaceId],
    );
    await expect(
      persistence.claim({ scope: f.scope, workerId: "other-worker", leaseDurationMs: 30_000 }),
    ).resolves.toEqual({ outcome: "expired" });
    await expect(
      persistence.recoverExpiredAttempt({ scope: f.scope, decision: "safe_fail" }),
    ).resolves.toBe("recovered");
    await expect(
      persistence.claim({ scope: f.scope, workerId: "late-worker", leaseDurationMs: 30_000 }),
    ).resolves.toEqual({ outcome: "busy" });
    const state = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => {
        const result = await client.query<{
          run_status: string;
          attempt_status: string;
          candidate_status: string;
          release_reason: string;
        }>(
          `SELECT run.status AS run_status,attempt.status AS attempt_status,
                  candidate.status AS candidate_status,candidate.release_reason
             FROM runs run JOIN execution_attempts attempt
               ON attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
             JOIN workspace_revision_candidates candidate
               ON candidate.tenant_id=attempt.tenant_id AND candidate.attempt_id=attempt.attempt_id
            WHERE run.tenant_id=$1 AND run.id=$2`,
          [f.scope.tenantId, f.scope.runId],
        );
        return result.rows[0];
      },
      { readOnly: true },
    );
    expect(state).toEqual({
      run_status: "failed",
      attempt_status: "failed",
      candidate_status: "released",
      release_reason: "expired_recovery",
    });
    // 过期 Attempt 的安全失败同样是 Run 终态转换，必须与转换同事务入队。
    expect((await webhookOutbox(f)).map((event) => [event.event_type, event.payload.data])).toEqual(
      [["run.failed", { runId: f.scope.runId, status: "failed" }]],
    );

    const unsafe = await fixture(`recover-model-${suffix}`);
    const unsafeClaim = await persistence.claim({
      scope: unsafe.scope,
      workerId: "recover-model-worker",
      leaseDurationMs: 30_000,
    });
    if (unsafeClaim.outcome !== "claimed") throw new Error("claim 失败");
    const modelStarted = await persistence.mutate(
      signed({
        idempotencyKey: `${unsafeClaim.snapshot.attempt.attemptId}/model-started`,
        fence: unsafeClaim.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
        events: [],
        outbox: [],
      }),
    );
    expect(modelStarted.outcome).toBe("applied");
    await admin.query(
      `UPDATE "${schema}".run_claims
          SET expires_at=acquired_at+interval '1 millisecond'
        WHERE tenant_id=$1 AND attempt_id=$2`,
      [unsafe.scope.tenantId, unsafeClaim.snapshot.attempt.attemptId],
    );
    await admin.query(
      `UPDATE "${schema}".workspace_write_leases
          SET expires_at=clock_timestamp()-interval '1 second'
        WHERE tenant_id=$1 AND workspace_id=$2`,
      [unsafe.scope.tenantId, unsafe.scope.workspaceId],
    );
    await expect(
      persistence.recoverExpiredAttempt({ scope: unsafe.scope, decision: "safe_fail" }),
    ).resolves.toBe("recovered");
    const unsafeState = await withTenantTransaction(
      runtime,
      { tenantId: unsafe.scope.tenantId },
      async (client) => {
        const result = await client.query<{ run_status: string; attempt_status: string }>(
          `SELECT run.status AS run_status,attempt.status AS attempt_status
             FROM runs run JOIN execution_attempts attempt
               ON attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
            WHERE run.tenant_id=$1 AND run.id=$2`,
          [unsafe.scope.tenantId, unsafe.scope.runId],
        );
        return result.rows[0];
      },
      { readOnly: true },
    );
    expect(unsafeState).toEqual({
      run_status: "running",
      attempt_status: "abandoned",
    });
    await expect(
      repositories.runs.get(
        { tenantId: unsafe.scope.tenantId, userId: unsafe.user.id },
        unsafe.scope.runId,
      ),
    ).resolves.toMatchObject({
      entity: { status: "running" },
    });
  });

  it("用户在 Thread 沙箱创建途中停止，Run 仍已取消且同一对话下一条消息成功", async () => {
    const { ProviderSandboxSessionRegistry, SandboxSessionRegistryRouter } = await import(
      "../../runtime-ts/apps/agent-worker/src/production-worker-runtime.js"
    );
    const { thread, tenantScope } = await serialQueueFixture(`stop-create-${suffix}`);
    const dispatch = async (message: string) => {
      const run = createRun({
        id: runId(`stop-create-${message}-${suffix}`),
        thread,
        now: thread.createdAt,
      });
      await new PgRunDispatchCreation(runtime).createQueuedRun({
        scope: tenantScope,
        run,
        thread,
        inputText: message,
        idempotency: { key: run.id, requestHash: requestDigest(run.id) },
      });
      const [delivery] = await rebindDispatch(tenantScope.tenantId, run.id);
      if (!delivery) throw new Error("未派发消息");
      expect(delivery.scope.runId).toBe(run.id);
      await runDispatchOutbox.acknowledge({ claim: delivery, outcome: "dispatched" });
      return delivery.scope as ExecutionScope;
    };
    const first = await dispatch("first");
    const cancellation = new FakeCancellationPort();
    const create = vi
      .fn()
      .mockImplementationOnce(async () => {
        cancellation.cancel(first);
        throw new Error("创建响应中断");
      })
      .mockResolvedValue({ sandboxId: `next-${suffix}` });
    const gateway = new E2BSandboxGateway(
      { apiKey: "test-placeholder" },
      { create, connect: vi.fn(), list: vi.fn(), getInfo: vi.fn() },
    );
    const router = new SandboxSessionRegistryRouter("e2b", [
      new ProviderSandboxSessionRegistry(gateway, "test-template", 600, 30_000, {
        materialize: vi.fn(),
      }),
    ]);
    const sandboxes = new FakeSandboxRegistry();
    const threadSandboxes = new PgThreadSandboxSessionLifecycle(runtime, router, {
      pausedRetentionSeconds: 600,
      transitionWaitMs: 1000,
    });
    const sessions = new FakeSessionFactory(
      [
        new ScriptedAgentSession([]),
        new ScriptedAgentSession([
          { type: "agent.started" },
          { type: "message.delta", delta: "完成" },
          { type: "message.completed", stopReason: "stop" },
          { type: "agent.settled" },
        ]),
      ],
      true,
    );
    const worker = new RunWorker(
      {
        persistence: new PgExecutionPersistence(runtime, {
          threadSandboxSessionReuseEnabled: true,
          threadSandboxHandoffLeaseMs: 30_000,
        }),
        revisions: new FakeRevisionVerifier(),
        sandboxes,
        orphanSandboxes: sandboxes,
        threadSandboxes,
        sessions,
        cancellation,
        clock: new FakeClock(),
        metrics: new FakeRecoveryMetrics(),
        threadContextBodies: new FakeThreadContextBodies(),
      },
      {
        workerId: "stop-create",
        leaseDurationMs: 30_000,
        heartbeatMs: 10_000,
        threadSandboxSessionReuseEnabled: true,
      },
    );
    expect(await worker.execute(first)).toEqual({ outcome: "cancelled" });
    expect(await repositories.runs.get(tenantScope, first.runId)).toMatchObject({
      entity: { status: "cancelled" },
    });
    const pending = await admin.query(
      `SELECT state FROM "${schema}".sandbox_lifecycle_effects WHERE tenant_id=$1 AND create_request_id IS NOT NULL`,
      [tenantScope.tenantId],
    );
    expect(pending.rows).toEqual([{ state: "unknown" }]);
    const next = await dispatch("second");
    expect(await worker.execute(next)).toEqual({ outcome: "succeeded" });
    expect(await repositories.runs.get(tenantScope, next.runId)).toMatchObject({
      entity: { status: "succeeded" },
    });
    expect(create).toHaveBeenCalledTimes(2);
  });

  async function deferredThread(
    label: string,
    pool: Pool = runtime,
    lost: boolean | "write-error" = false,
  ) {
    const { scope } = await fixture(`deferred-${label}-${suffix}`);
    const claimed = await persistence.claim({
      scope,
      workerId: "deferred-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("创建测试 claim 失败");
    const attemptId = claimed.snapshot.attempt.attemptId;
    const provider = fakeThreadSandboxProvider(new FakeSandboxGateway());
    const settle = vi.fn(provider.settle);
    const received = Promise.withResolvers<string>();
    const deliver = Promise.withResolvers<boolean>();
    const lifecycle = new PgThreadSandboxSessionLifecycle(
      pool,
      {
        ...provider,
        settle,
        prepareCreate: async () => ({ providerKey: "aliyun", createVersion: "42:placeholder" }),
        create: async (input) => {
          const tracking = input.tracking;
          if (!tracking) throw new Error("创建 UUID 缺失");
          const intent = await admin.query(
            `SELECT provider_key,create_version,create_registry_id,create_request_id,provider_sandbox_id
          FROM "${schema}".sandbox_lifecycle_effects WHERE tenant_id=$1 AND attempt_id=$2`,
            [scope.tenantId, attemptId],
          );
          expect(intent.rows).toEqual([
            {
              provider_key: "aliyun",
              create_version: "42:placeholder",
              create_registry_id: input.registryId,
              create_request_id: tracking.requestId,
              provider_sandbox_id: null,
            },
          ]);
          const created = await provider.create(input);
          if (created.outcome !== "ready") throw new Error("模拟创建失败");
          const id = created.session.providerSandboxId;
          if (lost !== true) expect(await tracking.recordId(id)).toBe(!lost);
          received.resolve(id);
          if (await deliver.promise)
            return { ...created, session: { ...created.session, providerKey: "aliyun" } };
          return {
            outcome: "unknown",
            event: {
              providerKey: "aliyun",
              kind: "sandbox_create_outcome_unknown",
              stage: "create_response",
              requestId: tracking.requestId,
              actualTtlSeconds: 300,
              occurredAt: new Date().toISOString(),
            },
          };
        },
      },
      { pausedRetentionSeconds: 600, transitionWaitMs: 1000 },
    );
    const acquisition = lifecycle.acquire({
      scope,
      attemptId,
      owner: "deferred-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    const id = await Promise.race([
      received.promise,
      acquisition.then(() => {
        throw new Error("未进入创建");
      }),
    ]);
    const update = (columns: string) =>
      admin.query(
        `UPDATE "${schema}".sandbox_lifecycle_effects SET ${columns} WHERE tenant_id=$1`,
        [scope.tenantId],
      );
    const read = async () =>
      (
        await admin.query(
          `SELECT effect.state,effect.provider_sandbox_id,
      (SELECT count(*)::int FROM "${schema}".thread_sandbox_sessions WHERE tenant_id=$1) AS sessions,
      (SELECT payload->>'reason' FROM "${schema}".runtime_alert_outbox WHERE tenant_id=$1) AS reason
      FROM "${schema}".sandbox_lifecycle_effects effect WHERE tenant_id=$1`,
          [scope.tenantId],
        )
      ).rows[0];
    const next = { tenantId: scope.tenantId, workerId: "scheduler-a", leaseMs: 30_000 };
    const store = new PgThreadSandboxLifecycleConsumerStore(runtime, 600, false);
    return { id, acquisition, deliver, settle, update, read, next, store, attemptId, scope };
  }

  it.each(["free", "session", "run", "deadline", "authentication"])(
    "Thread 丢响应后由租户轮询按 UUID 补回 ID，检查使用状态和期限：%s",
    async (scenario) => {
      const { ThreadSandboxLifecycleConsumer, ThreadSandboxLifecycleRouterResolver } = await import(
        "../../runtime-ts/apps/scheduler/src/thread-sandbox-lifecycle-consumer.js"
      );
      const test = await deferredThread(`lost-${scenario}`, runtime, true);
      test.deliver.resolve(false);
      expect((await test.acquisition).outcome).toBe("unknown");
      const { tenantId, threadId, runId, workspaceId } = test.scope;
      expect(await test.read()).toMatchObject({ state: "unknown", provider_sandbox_id: null });
      let visible = false;
      const kill = vi.fn();
      const reconcileCreate = vi.fn(
        async (input: { requestId: string }, authorize: (id: string) => Promise<boolean>) => {
          expect(input.requestId).toMatch(/^[a-f0-9-]{36}$/);
          if (!visible) return scenario === "authentication" ? "authentication" : "retry";
          if (!(await authorize(test.id))) return "in_use";
          expect(await test.read()).toMatchObject({
            state: "unknown",
            provider_sandbox_id: test.id,
          });
          kill(test.id);
          return "confirmed";
        },
      );
      const registry = vi.fn(async () => ({
        gateway: { reconcileCreate } as never,
        timeoutMs: 30000,
      }));
      const consumer = new ThreadSandboxLifecycleConsumer(
        test.store,
        new ThreadSandboxLifecycleRouterResolver({ require: vi.fn() }, 30000, {
          session: vi.fn(),
          registry,
        }),
        "scheduler-test",
        30000,
      );
      await test.update("updated_at=clock_timestamp()-interval '16 seconds'");
      expect(await consumer.drainTenant(tenantId)).toBe(1);
      expect(registry).toHaveBeenCalledWith(
        expect.objectContaining({ providerKey: "aliyun", version: "42:placeholder", tenantId }),
      );
      expect(kill).not.toHaveBeenCalled();
      visible = true;
      if (scenario === "session")
        await admin.query(
          `INSERT INTO "${schema}".thread_sandbox_sessions
      (tenant_id,session_id,thread_id,workspace_id,registry_id,provider_key,provider_sandbox_id,generation,state)
      VALUES($1,'another-session',$2,$3,'another-registry','aliyun',$4,2,'running')`,
          [tenantId, threadId, workspaceId, test.id],
        );
      if (scenario === "run")
        await admin.query(
          `INSERT INTO "${schema}".sandbox_registry
      (tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,provider_key,provider_sandbox_id,request_id,state,actual_ttl_seconds)
      VALUES($1,'run-registry',$2,$3,$4,$5,$3,'aliyun',$6,'other-request','ready',300)`,
          [tenantId, test.attemptId, runId, threadId, workspaceId, test.id],
        );
      await test.update(
        scenario === "deadline"
          ? "created_at=clock_timestamp()-interval '16 minutes'"
          : "updated_at=clock_timestamp()-interval '46 seconds'",
      );
      if (scenario === "deadline") {
        expect(await consumer.drainTenant(tenantId)).toBe(0);
        await admin.query(
          `UPDATE "${schema}".run_claims SET expires_at=acquired_at+interval '1 millisecond' WHERE attempt_id=$1`,
          [test.attemptId],
        );
      }
      expect(await consumer.drainTenant(tenantId)).toBe(1);
      expect(reconcileCreate).toHaveBeenCalledTimes(scenario === "deadline" ? 1 : 2);
      const free = scenario === "free" || scenario === "authentication";
      expect(kill).toHaveBeenCalledTimes(free ? 1 : 0);
      const reason = free ? "confirmed" : scenario === "deadline" ? "deadline" : "in_use";
      expect(await test.read()).toMatchObject({
        state: `cleanup_${reason}`,
        reason: free ? null : reason,
      });
      expect(await consumer.drainTenant(tenantId)).toBe(0);
    },
  );

  it("Thread 补记 ID 短暂失败由登记补齐，超过 15 分钟仍持有 Run 租约时允许交付", async () => {
    const { pool, rejectionCount } = withOneTransientStatementFailure(
      runtime,
      "UPDATE sandbox_lifecycle_effects SET provider_sandbox_id=$3",
    );
    const test = await deferredThread("write-error", pool, "write-error");
    expect(rejectionCount()).toBe(1);
    expect(await test.read()).toMatchObject({ provider_sandbox_id: null });
    await test.update(
      "created_at=clock_timestamp()-interval '16 minutes',claim_expires_at=clock_timestamp()-interval '16 seconds'",
    );
    expect(await test.store.claimNext(test.next)).toBeUndefined();
    test.deliver.resolve(true);
    expect((await test.acquisition).outcome).toBe("ready");
    expect(await test.read()).toMatchObject({
      state: "succeeded",
      provider_sandbox_id: test.id,
      sessions: 1,
    });
  });

  it("Thread 登记不能覆盖已经补记的不同 ID", async () => {
    const test = await deferredThread("id-conflict", runtime, true);
    await test.update("provider_sandbox_id='other'");
    test.deliver.resolve(true);
    expect((await test.acquisition).outcome).toBe("unknown");
    expect(await test.read()).toMatchObject({ provider_sandbox_id: "other", sessions: 0 });
  });

  it("Thread 会话登记的 COMMIT 响应丢失不直接销毁已交付实例", async () => {
    const lost = withLostCommitResponse(runtime);
    let registering = false;
    const pool = { connect: () => (registering ? lost : runtime).connect() } as Pool;
    const test = await deferredThread("lost-commit", pool);
    registering = true;
    test.deliver.resolve(true);
    expect((await test.acquisition).outcome).toBe("unknown");
    expect(test.settle).not.toHaveBeenCalled();
    expect(await test.read()).toMatchObject({ state: "succeeded", sessions: 1 });
    await test.update("updated_at=clock_timestamp()-interval '20 minutes'");
    expect(await test.store.claimNext(test.next)).toBeUndefined();
  });

  it.each(["registration", "cleanup"])(
    "Thread 创建登记和销毁权争用同一行，%s 先提交",
    async (winner) => {
      const waiting = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const held = beforeFirstStatement(runtime, /^COMMIT$/, async () => {
        waiting.resolve();
        await release.promise;
      });
      let delivering = false;
      const workerPool = {
        connect: () => (delivering && winner === "registration" ? held : runtime).connect(),
      } as Pool;
      const test = await deferredThread(winner, workerPool);
      await test.update(`state='unknown',completed_at=clock_timestamp(),claim_token=NULL,claimed_by=NULL,
      claim_expires_at=NULL,updated_at=clock_timestamp()-interval '16 seconds'`);
      const claim = await test.store.claimNext(test.next);
      if (claim?.effectKind !== "create") throw new Error("未领取创建");
      expect(claim.sandboxId).toBe(test.id);
      const cleaner = new PgThreadSandboxLifecycleConsumerStore(
        winner === "cleanup" ? held : runtime,
        600,
        false,
      );
      const authorize = () => cleaner.authorizeCreateCleanup(claim, test.id);
      delivering = true;
      let authorization: Promise<boolean>;
      try {
        if (winner === "registration") {
          test.deliver.resolve(true);
          await waiting.promise;
          authorization = authorize();
        } else {
          authorization = authorize();
          await waiting.promise;
          test.deliver.resolve(true);
        }
        await vi.waitFor(
          async () => {
            const blocked = await runtime.query(
              `SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock'
                 AND query LIKE '%UPDATE sandbox_lifecycle_effects%' AND cardinality(pg_blocking_pids(pid))>0`,
              [runtimeRole],
            );
            expect(blocked.rowCount).toBe(1);
          },
          { timeout: 3000 },
        );
      } finally {
        release.resolve();
      }
      expect(await authorization).toBe(winner === "cleanup");
      expect((await test.acquisition).outcome).toBe(
        winner === "registration" ? "ready" : "unknown",
      );
      expect(test.settle).not.toHaveBeenCalled();
      expect(await test.store.resolveCreate(claim, "confirmed")).toBe(winner === "cleanup");
      expect(await test.read()).toMatchObject(
        winner === "registration"
          ? { state: "succeeded", sessions: 1 }
          : { state: "cleanup_confirmed", sessions: 0 },
      );
    },
  );

  it.each(["retry", "authentication"] as const)(
    "Thread 创建未知按 15、45、120、300 秒退避，用完后只写一条告警：%s",
    async (outcome) => {
      const test = await deferredThread(`budget-${outcome}`);
      test.deliver.resolve(false);
      expect((await test.acquisition).outcome).toBe("unknown");
      for (const seconds of [15, 45, 120, 300]) {
        await test.update(`updated_at=clock_timestamp()-interval '${seconds - 3} seconds'`);
        expect(await test.store.claimNext(test.next)).toBeUndefined();
        await test.update(`updated_at=clock_timestamp()-interval '${seconds + 1} seconds'`);
        const claim = await test.store.claimNext(test.next);
        if (claim?.effectKind !== "create") throw new Error("未按时领取创建");
        expect(await test.store.resolveCreate(claim, "confirmed")).toBe(false);
        expect(await test.store.resolveCreate(claim, outcome)).toBe(true);
        expect(await test.store.resolveCreate(claim, outcome)).toBe(false);
      }
      await test.update("updated_at=clock_timestamp()-interval '1 hour'");
      expect(await test.store.claimNext(test.next)).toBeUndefined();
      const reason = outcome === "retry" ? "exhausted" : outcome;
      expect(await test.read()).toMatchObject({ state: `cleanup_${reason}`, reason });
    },
  );

  it("Thread 创建失去 Worker 租约后只有一个 Scheduler 领取，销毁后重启延续已核验 ID", async () => {
    const test = await deferredThread("restart");
    const other = new PgThreadSandboxLifecycleConsumerStore(runtime, 600, false);
    await test.update("claim_expires_at=clock_timestamp()-interval '16 seconds'");
    expect(await other.claimNext(test.next)).toBeUndefined();
    await admin.query(
      `UPDATE "${schema}".run_claims SET expires_at=acquired_at+interval '1 millisecond' WHERE attempt_id=$1`,
      [test.attemptId],
    );
    const results = await Promise.all([
      test.store.claimNext(test.next),
      other.claimNext({ ...test.next, workerId: "scheduler-b" }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const claim = results.find(Boolean);
    if (claim?.effectKind !== "create") throw new Error("未领取中断创建");
    expect(await other.authorizeCreateCleanup(claim, test.id)).toBe(true);
    await test.update(
      "claim_expires_at=clock_timestamp()-interval '1 second',updated_at=clock_timestamp()-interval '46 seconds'",
    );
    const restarted = await other.claimNext(test.next);
    expect(restarted).toMatchObject({ verified: true, sandboxId: test.id, claimGeneration: 3 });
    expect(await test.store.authorizeCreateCleanup(claim, test.id)).toBe(false);
    expect(await test.store.resolveCreate(claim, "confirmed")).toBe(false);
    test.deliver.resolve(false);
    await test.acquisition;
    if (restarted?.effectKind !== "create") throw new Error("未恢复清理");
    expect(await other.resolveCreate(restarted, "confirmed")).toBe(true);
  });

  it("过期 finalizing Attempt 原子隔离 Thread Sandbox 并登记唯一 terminate effect", async () => {
    const f = await serialQueueFixture(`expired-finalizing-${suffix}`);
    const creation = new PgRunDispatchCreation(runtime);
    const sandboxPersistence = new PgExecutionPersistence(runtime, {
      threadSandboxSessionReuseEnabled: true,
      threadSandboxHandoffLeaseMs: 30_000,
    });
    const baseProvider = fakeThreadSandboxProvider(new FakeSandboxGateway());
    const uniqueProvider: ThreadSandboxProviderPort = {
      ...baseProvider,
      create: async (input) => {
        const result = await baseProvider.create(input);
        return result.outcome !== "ready"
          ? result
          : {
              ...result,
              session: {
                ...result.session,
                providerSandboxId: `expired-finalizing-provider-${randomUUID()}`,
              },
            };
      },
    };
    const lifecycle = new PgThreadSandboxSessionLifecycle(runtime, uniqueProvider, {
      pausedRetentionSeconds: 600,
      transitionWaitMs: 1_000,
    });
    const run = createRun({
      id: runId(`expired-finalizing-run-${suffix}`),
      thread: f.thread,
      now: isoTimestamp("2099-07-26T00:00:00.000Z"),
    });
    await expect(
      creation.createQueuedRun({
        scope: f.tenantScope,
        run,
        thread: f.thread,
        inputText: "构造 finalizing 恢复",
        idempotency: {
          key: `expired-finalizing-key-${suffix}`,
          requestHash: requestDigest("构造 finalizing 恢复"),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const dispatch = (
      await runDispatchOutbox.claim({
        tenantId: f.tenantScope.tenantId,
        dispatcherId: "expired-finalizing-dispatcher",
        limit: 10,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (dispatch === undefined) throw new Error("恢复测试 dispatch 缺失");
    const claimed = await sandboxPersistence.claim({
      scope: dispatch.scope as ExecutionScope,
      workerId: "expired-finalizing-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("恢复测试 claim 失败");
    await runDispatchOutbox.acknowledge({ claim: dispatch, outcome: "dispatched" });
    const acquired = await lifecycle.acquire({
      scope: claimed.fence.scope,
      attemptId: claimed.snapshot.attempt.attemptId,
      owner: "expired-finalizing-worker",
      leaseDurationMs: 30_000,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    if (acquired.outcome !== "ready") {
      throw new Error(`恢复测试 Sandbox acquire 失败：${JSON.stringify(acquired)}`);
    }
    expect(
      await sandboxPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/model-started`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "running",
          nextStage: "model_execution_started",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
    expect(
      await sandboxPersistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/finalizing`,
          fence: claimed.fence,
          expectedAttemptVersion: 1,
          nextAttemptStatus: "finalizing",
          nextStage: "finalizing",
          events: [],
          outbox: [],
        }),
      ),
    ).toMatchObject({ outcome: "applied" });
    await admin.query(
      `UPDATE "${schema}".run_claims
          SET expires_at=acquired_at+interval '1 millisecond'
        WHERE tenant_id=$1 AND attempt_id=$2`,
      [f.tenantScope.tenantId, claimed.snapshot.attempt.attemptId],
    );
    await admin.query(
      `UPDATE "${schema}".workspace_write_leases
          SET expires_at=clock_timestamp()-interval '1 second'
        WHERE tenant_id=$1 AND workspace_id=$2`,
      [f.tenantScope.tenantId, f.workspace.id],
    );

    await expect(
      sandboxPersistence.claim({
        scope: claimed.fence.scope,
        workerId: "expired-finalizing-late-worker",
        leaseDurationMs: 30_000,
      }),
    ).resolves.toEqual({ outcome: "expired" });
    await expect(
      sandboxPersistence.recoverExpiredAttempt({
        scope: claimed.fence.scope,
        decision: "abandon",
      }),
    ).resolves.toBe("recovered");
    await expect(
      sandboxPersistence.recoverExpiredAttempt({
        scope: claimed.fence.scope,
        decision: "abandon",
      }),
    ).resolves.toBe("recovered");

    const recovered = await withTenantTransaction(
      runtime,
      f.tenantScope,
      async (client) => {
        const attempt = await client.query<{ readonly status: string }>(
          `SELECT status FROM execution_attempts WHERE tenant_id=$1 AND attempt_id=$2`,
          [f.tenantScope.tenantId, claimed.snapshot.attempt.attemptId],
        );
        const session = await client.query<{ readonly state: string }>(
          `SELECT state FROM thread_sandbox_sessions WHERE tenant_id=$1 AND session_id=$2`,
          [f.tenantScope.tenantId, acquired.lease.sessionId],
        );
        const lease = await client.query<{ readonly released: boolean }>(
          `SELECT released_at IS NOT NULL AS released FROM thread_sandbox_leases
            WHERE tenant_id=$1 AND session_id=$2 AND lease_id=$3`,
          [f.tenantScope.tenantId, acquired.lease.sessionId, acquired.lease.leaseId],
        );
        const effects = await client.query<{
          readonly state: string;
          readonly effect_kind: string;
        }>(
          `SELECT state,effect_kind FROM sandbox_lifecycle_effects
            WHERE tenant_id=$1 AND attempt_id=$2 AND effect_kind='terminate'`,
          [f.tenantScope.tenantId, claimed.snapshot.attempt.attemptId],
        );
        return {
          attempt: attempt.rows[0],
          session: session.rows[0],
          lease: lease.rows[0],
          effects: effects.rows,
        };
      },
      { readOnly: true },
    );
    expect(recovered).toEqual({
      attempt: { status: "abandoned" },
      session: { state: "unknown" },
      lease: { released: true },
      effects: [{ state: "pending", effect_kind: "terminate" }],
    });

    const effectStore = new PgThreadSandboxLifecycleConsumerStore(runtime, 600, true);
    const effectClaim = await effectStore.claimNext({
      tenantId: f.tenantScope.tenantId,
      workerId: "expired-finalizing-effect-worker",
      leaseMs: 30_000,
    });
    if (effectClaim?.effectKind !== "terminate") throw new Error("恢复测试 terminate effect 缺失");
    expect(effectClaim).toMatchObject({ effectKind: "terminate", mode: "execute" });
    expect(await effectStore.markRemoteStarted(effectClaim)).toBe(true);
    expect(await effectStore.resolve(effectClaim, "terminated")).toBe(true);
    const terminated = await withTenantTransaction(
      runtime,
      f.tenantScope,
      (client) =>
        client.query<{ readonly state: string }>(
          `SELECT state FROM thread_sandbox_sessions WHERE tenant_id=$1 AND session_id=$2`,
          [f.tenantScope.tenantId, acquired.lease.sessionId],
        ),
      { readOnly: true },
    );
    expect(terminated.rows[0]?.state).toBe("terminated");
  });

  it("RLS 对跨租户读写均 fail closed", async () => {
    const left = await fixture(`rls-left-${suffix}`);
    const right = await fixture(`rls-right-${suffix}`);
    const visible = await withTenantTransaction(
      runtime,
      { tenantId: left.scope.tenantId },
      async (client) =>
        client.query("SELECT run_id FROM run_execution_inputs WHERE tenant_id=$1", [
          right.scope.tenantId,
        ]),
      { readOnly: true },
    );
    expect(visible.rows).toEqual([]);
    await expect(
      withTenantTransaction(runtime, { tenantId: left.scope.tenantId }, (client) =>
        client.query(
          `UPDATE run_execution_inputs SET answer_text='越权'
            WHERE tenant_id=$1 AND run_id=$2`,
          [right.scope.tenantId, right.scope.runId],
        ),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });
  });

  it("存储端口与数据库 CHECK 双重拒绝超过 64KiB 的协议 payload", async () => {
    const f = await fixture(`size-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "size-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    const oversized = "中".repeat(70_000);
    await expect(
      persistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/oversized`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          events: [],
          outbox: [
            {
              schemaVersion: 1,
              kind: "runtime_alert",
              idempotencyKey: "oversized-alert",
              state: "pending",
              payload: { code: "INTERNAL", attemptId: oversized },
            },
          ],
        }),
      ),
    ).resolves.toEqual({ outcome: "protocol_invalid" });
    await expect(
      withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
        client.query(
          `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
           VALUES ($1,$2,0,1,'attempt_state_changed',$3::jsonb)`,
          [f.scope.tenantId, claimed.snapshot.attempt.attemptId, JSON.stringify({ oversized })],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("紧凑 JSON 不再伪造 64KiB 上限，持久化以 jsonb::text 作为唯一事实", async () => {
    const f = await fixture(`canonical-size-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "canonical-size-worker",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("claim 失败");
    // 数组元素在 jsonb::text 中会增加分隔空白；紧凑 JSON 小于 64KiB 仍可能超限。
    const payload = {
      type: "queue.updated" as const,
      steering: Array.from({ length: 20_000 }, () => ""),
      followUp: [],
    };
    const compact = Buffer.byteLength(JSON.stringify(payload), "utf8");
    const canonical = await migrator.query<{ bytes: number }>(
      "SELECT octet_length($1::jsonb::text) AS bytes",
      [JSON.stringify(payload)],
    );
    expect(compact).toBeLessThanOrEqual(65_536);
    expect(Number(canonical.rows[0]?.bytes)).toBeGreaterThan(65_536);
    const event = {
      schemaVersion: 1 as const,
      kind: "agent_event" as const,
      sequence: 0,
      payload,
    };
    // 应用层不再以紧凑 JSON 误判；真正的 64KiB 由同一 PG 事务收敛。
    expect(() => assertProtocolSize(event)).not.toThrow();
    await expect(
      persistence.mutate(
        signed({
          idempotencyKey: `${claimed.snapshot.attempt.attemptId}/canonical-size`,
          fence: claimed.fence,
          expectedAttemptVersion: 0,
          events: [event],
          outbox: [],
        }),
      ),
    ).resolves.toEqual({ outcome: "protocol_invalid" });
  });

  it("Runtime 最小权限、FORCE RLS 与无 routine 均生效", async () => {
    const privilege = await admin.query<{ can_delete_event: boolean; can_update_call: boolean }>(
      `SELECT has_table_privilege($1,$2||'.run_events','DELETE') AS can_delete_event,
              has_column_privilege($1,$2||'.effect_invocations','call_id','UPDATE') AS can_update_call`,
      [runtimeRole, schema],
    );
    expect(privilege.rows[0]).toEqual({ can_delete_event: false, can_update_call: false });
    const routines = await admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_proc
        WHERE pronamespace=$1::regnamespace`,
      [schema],
    );
    expect(routines.rows[0]?.count).toBe("0");
  });

  it("Cleanup 领取者的快照落后于另一领取者的提交时，不抛串行化错误也不重复领取", async () => {
    const f = await fixture(`cleanup-late-snapshot-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "cleanup-seed",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Cleanup fixture 未能取得 Attempt");
    const attemptId = claimed.snapshot.attempt.attemptId;
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO sandbox_registry(tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,provider_sandbox_id,request_id,state,actual_ttl_seconds)
         VALUES ($1,'late-snapshot-registry',$2,$3,$4,$5,$6,'late-snapshot-sandbox','late-snapshot-request','ready',120)`,
        [
          f.scope.tenantId,
          attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.workspaceId,
          f.scope.rootRunId,
        ],
      );
      await client.query(
        `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,state,armed,identity_digest,payload,payload_digest)
         VALUES ($1,$2,'late-snapshot-key','late-snapshot-registry','late-snapshot-sandbox','pending',true,$3,$4::jsonb,$5)`,
        [
          f.scope.tenantId,
          attemptId,
          "e".repeat(64),
          JSON.stringify({ schemaVersion: 1 }),
          "f".repeat(64),
        ],
      );
      await client.query(
        `UPDATE run_claims SET released_at=clock_timestamp() WHERE tenant_id=$1 AND attempt_id=$2`,
        [f.scope.tenantId, attemptId],
      );
    });
    const rival = new PgSandboxCleanupConsumerStore(runtime);
    let rivalClaim: Awaited<ReturnType<typeof rival.claimNext>>;
    // 固定交错：落后者已经取得快照、尚未锁定候选时，另一领取者完成领取并提交。
    const late = new PgSandboxCleanupConsumerStore(
      beforeFirstStatement(runtime, "SELECT c.*,a.status", async () => {
        rivalClaim = await rival.claimNext({
          tenantId: f.scope.tenantId,
          workerId: "cleanup-rival",
          leaseMs: 210_000,
        });
      }),
    );
    await expect(
      late.claimNext({ tenantId: f.scope.tenantId, workerId: "cleanup-late", leaseMs: 210_000 }),
    ).resolves.toBeUndefined();
    expect(rivalClaim?.generation).toBe(1);
  });

  it("Cleanup Store 在真实 PostgreSQL 保持领取、栅栏、RLS 与恢复事实", async () => {
    const f = await fixture(`cleanup-store-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "cleanup-seed",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("Cleanup Store fixture 未能取得 Attempt");
    const attemptId = claimed.snapshot.attempt.attemptId;
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO sandbox_registry(tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,provider_sandbox_id,request_id,state,actual_ttl_seconds)
         VALUES ($1,'cleanup-store-registry',$2,$3,$4,$5,$6,'cleanup-store-sandbox','cleanup-store-request','ready',120)`,
        [
          f.scope.tenantId,
          attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.workspaceId,
          f.scope.rootRunId,
        ],
      );
      await client.query(
        `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,state,armed,identity_digest,payload,payload_digest)
         VALUES ($1,$2,'cleanup-store-key','cleanup-store-registry','cleanup-store-sandbox','pending',true,$3,$4::jsonb,$5)`,
        [
          f.scope.tenantId,
          attemptId,
          "a".repeat(64),
          JSON.stringify({ schemaVersion: 1 }),
          "b".repeat(64),
        ],
      );
    });
    const left = new PgSandboxCleanupConsumerStore(runtime);
    const right = new PgSandboxCleanupConsumerStore(runtime);
    // 两条真实 PG 连接并发时，heartbeat 续租和 Cleanup 必须遵守同一把 Attempt 栅栏。
    // 无论调度顺序如何，续租成功后 Cleanup 都不能越过仍在使用 Sandbox 的 Attempt。
    const [renewedFence, blockedCleanup] = await Promise.all([
      persistence.inspectAndRenew({ fence: claimed.fence, leaseDurationMs: 30_000 }),
      left.claimNext({
        tenantId: f.scope.tenantId,
        workerId: "cleanup-left",
        leaseMs: 210_000,
      }),
    ]);
    expect(renewedFence.outcome).toBe("active");
    expect(blockedCleanup).toBeUndefined();
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `UPDATE run_claims SET released_at=clock_timestamp() WHERE tenant_id=$1 AND attempt_id=$2`,
        [f.scope.tenantId, attemptId],
      );
      await client.query(
        `UPDATE workspace_write_leases SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE tenant_id=$1 AND workspace_id=$2`,
        [f.scope.tenantId, f.scope.workspaceId],
      );
    });
    const races = await Promise.all([
      left.claimNext({ tenantId: f.scope.tenantId, workerId: "cleanup-left", leaseMs: 210_000 }),
      right.claimNext({ tenantId: f.scope.tenantId, workerId: "cleanup-right", leaseMs: 210_000 }),
    ]);
    let winner = races.find((value) => value !== undefined);
    expect(races.filter((value) => value !== undefined)).toHaveLength(1);
    if (winner === undefined) throw new Error("Cleanup Store 没有唯一领取者");
    // 未越过远端边界的过期 claim 可重领，generation 递增，旧 token/generation 立即失效。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE cleanup_outbox SET claim_lease_expires_at=clock_timestamp()-interval '1 millisecond'
          WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-key'`,
        [f.scope.tenantId, attemptId],
      ),
    );
    const previous = winner;
    winner = await right.claimNext({
      tenantId: f.scope.tenantId,
      workerId: "cleanup-right",
      leaseMs: 210_000,
    });
    if (winner === undefined) throw new Error("过期 Cleanup claim 未能重领");
    expect(winner.generation).toBe(previous.generation + 1);
    expect(await left.markRemoteStarted(previous)).toBe(false);
    // lease 已过期时即使 token 正确也不能跨远端边界。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE cleanup_outbox SET claim_lease_expires_at=clock_timestamp()-interval '1 millisecond'
          WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-key'`,
        [f.scope.tenantId, attemptId],
      ),
    );
    expect(await left.markRemoteStarted(winner)).toBe(false);
    winner = await left.claimNext({
      tenantId: f.scope.tenantId,
      workerId: "cleanup-left",
      leaseMs: 210_000,
    });
    if (winner === undefined) throw new Error("过期租约后未能取得下一代 claim");
    // 完整身份、generation、token 任一篡改都不能跨越远端边界。
    expect(await left.markRemoteStarted({ ...winner, token: `${winner.token}-forged` })).toBe(
      false,
    );
    expect(await left.markRemoteStarted({ ...winner, registryId: "forged-registry" })).toBe(false);
    // token 与完整身份都正确但 generation 不正确，仍不能跨越远端边界或结束 Cleanup。
    // 这防止旧 Worker 在同一 token 被新一代领取后写回状态。
    const wrongGeneration = { ...winner, generation: winner.generation + 1 };
    expect(await left.markRemoteStarted(wrongGeneration)).toBe(false);
    expect(await left.unknown(wrongGeneration)).toBe(false);
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='closed' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, winner.registryId],
      ),
    );
    await expect(left.markRemoteStarted(winner)).rejects.toThrow("状态同步失败");
    const beforeRetry = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string; remote_call_started_at: Date | null }>(
          `SELECT state,remote_call_started_at FROM cleanup_outbox WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-key'`,
          [f.scope.tenantId, attemptId],
        ),
    );
    expect(beforeRetry.rows[0]).toEqual({ state: "started", remote_call_started_at: null });
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='ready' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, winner.registryId],
      ),
    );
    expect(await left.markRemoteStarted(winner)).toBe(true);
    // marker 之后租约过期只会 unknown；不会再次 claim 或重复远端调用。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE cleanup_outbox SET claim_lease_expires_at=clock_timestamp()-interval '1 millisecond' WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-key'`,
        [f.scope.tenantId, attemptId],
      ),
    );
    expect(
      await right.claimNext({
        tenantId: f.scope.tenantId,
        workerId: "cleanup-right",
        leaseMs: 210_000,
      }),
    ).toBeUndefined();
    const recovered = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string }>(
          `SELECT state FROM cleanup_outbox WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-key'`,
          [f.scope.tenantId, attemptId],
        ),
    );
    expect(recovered.rows[0]?.state).toBe("unknown");
    // 已决定的 pause 在过期恢复时必须保持，不得被默认 close 覆盖；完成后 registry 同步 paused。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `UPDATE sandbox_registry SET state='ready' WHERE tenant_id=$1 AND registry_id='cleanup-store-registry'`,
        [f.scope.tenantId],
      );
      await client.query(
        `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,state,armed,identity_digest,disposition,payload,payload_digest,claim_token,claim_generation,claimed_by,claim_lease_expires_at)
         VALUES ($1,$2,'cleanup-store-pause','cleanup-store-registry','cleanup-store-sandbox','started',true,$3,'pause',$4::jsonb,$5,'old-pause',1,'old-worker',clock_timestamp()-interval '1 millisecond')`,
        [
          f.scope.tenantId,
          attemptId,
          "c".repeat(64),
          JSON.stringify({ schemaVersion: 1, disposition: "pause" }),
          "d".repeat(64),
        ],
      );
    });
    const paused = await left.claimNext({
      tenantId: f.scope.tenantId,
      workerId: "cleanup-left",
      leaseMs: 210_000,
    });
    if (paused === undefined) throw new Error("pause Cleanup 未能重领");
    expect(paused.disposition).toBe("pause");
    expect(await left.markRemoteStarted(paused)).toBe(true);
    // complete 先更新 cleanup 再更新 registry；registry 不匹配时两个事实必须一起回滚。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='closed' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, paused.registryId],
      ),
    );
    await expect(left.complete(paused)).rejects.toThrow("状态同步失败");
    const completeRollback = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string; claim_token: string | null }>(
          `SELECT state,claim_token FROM cleanup_outbox
            WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-pause'`,
          [f.scope.tenantId, attemptId],
        ),
    );
    expect(completeRollback.rows[0]).toEqual({ state: "started", claim_token: paused.token });
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='pausing' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, paused.registryId],
      ),
    );
    expect(await left.complete(paused)).toBe(true);
    const pausedRegistry = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string }>(
          `SELECT state FROM sandbox_registry WHERE tenant_id=$1 AND registry_id='cleanup-store-registry'`,
          [f.scope.tenantId],
        ),
    );
    expect(pausedRegistry.rows[0]?.state).toBe("paused");
    // unknown 同样必须与 registry 原子同步，避免远端结果未知时留下半完成 Cleanup。
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `UPDATE sandbox_registry SET state='ready' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, paused.registryId],
      );
      await client.query(
        `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,state,armed,identity_digest,disposition,payload,payload_digest,claim_token,claim_generation,claimed_by,claim_lease_expires_at)
         VALUES ($1,$2,'cleanup-store-unknown','cleanup-store-registry','cleanup-store-sandbox','started',true,$3,'close',$4::jsonb,$5,'old-unknown',1,'old-worker',clock_timestamp()-interval '1 millisecond')`,
        [
          f.scope.tenantId,
          attemptId,
          "e".repeat(64),
          JSON.stringify({ schemaVersion: 1, disposition: "close" }),
          "f".repeat(64),
        ],
      );
    });
    const unknownClaim = await left.claimNext({
      tenantId: f.scope.tenantId,
      workerId: "cleanup-left",
      leaseMs: 210_000,
    });
    if (unknownClaim === undefined) throw new Error("unknown Cleanup 未能重领");
    expect(await left.markRemoteStarted(unknownClaim)).toBe(true);
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='closed' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, unknownClaim.registryId],
      ),
    );
    await expect(left.unknown(unknownClaim)).rejects.toThrow("状态同步失败");
    const unknownRollback = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string; claim_token: string | null }>(
          `SELECT state,claim_token FROM cleanup_outbox
            WHERE tenant_id=$1 AND attempt_id=$2 AND idempotency_key='cleanup-store-unknown'`,
          [f.scope.tenantId, attemptId],
        ),
    );
    expect(unknownRollback.rows[0]).toEqual({ state: "started", claim_token: unknownClaim.token });
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, (client) =>
      client.query(
        `UPDATE sandbox_registry SET state='closing' WHERE tenant_id=$1 AND registry_id=$2`,
        [f.scope.tenantId, unknownClaim.registryId],
      ),
    );
    expect(await left.unknown(unknownClaim)).toBe(true);
    const unknownRegistry = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      (client) =>
        client.query<{ state: string }>(
          `SELECT state FROM sandbox_registry WHERE tenant_id=$1 AND registry_id=$2`,
          [f.scope.tenantId, unknownClaim.registryId],
        ),
    );
    expect(unknownRegistry.rows[0]?.state).toBe("unknown");
    // Runtime 连接也受 FORCE RLS 约束：即使猜中同一个 registry id，错误 Tenant 直接 SELECT
    // 仍不可见；不能只依赖 claimNext 的 tenant_id 参数作为隔离证明。
    const otherTenant = tenantId("other-cleanup-tenant");
    const hiddenRegistry = await withTenantTransaction(
      runtime,
      { tenantId: otherTenant },
      (client) =>
        client.query<{ registry_id: string }>(
          `SELECT registry_id FROM sandbox_registry WHERE registry_id=$1`,
          [unknownClaim.registryId],
        ),
    );
    expect(hiddenRegistry.rowCount).toBe(0);
    // 明确 Tenant scope 下，其他 Tenant 不能看到或领取此事实。
    expect(
      await left.claimNext({
        tenantId: otherTenant,
        workerId: "cleanup-other",
        leaseMs: 210_000,
      }),
    ).toBeUndefined();
  });

  it("Cleanup 在数据库时钟的短租约边界与 heartbeat 交错后不领取", async () => {
    const f = await fixture(`cleanup-heartbeat-edge-${suffix}`);
    const claimed = await persistence.claim({
      scope: f.scope,
      workerId: "cleanup-heartbeat-seed",
      leaseDurationMs: 30_000,
    });
    if (claimed.outcome !== "claimed") throw new Error("短租约 Cleanup fixture 未能取得 Attempt");
    const attemptId = claimed.snapshot.attempt.attemptId;
    await withTenantTransaction(runtime, { tenantId: f.scope.tenantId }, async (client) => {
      await client.query(
        `INSERT INTO sandbox_registry(tenant_id,registry_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,provider_sandbox_id,request_id,state,actual_ttl_seconds)
         VALUES ($1,'cleanup-heartbeat-registry',$2,$3,$4,$5,$6,'cleanup-heartbeat-sandbox','cleanup-heartbeat-request','ready',120)`,
        [
          f.scope.tenantId,
          attemptId,
          f.scope.runId,
          f.scope.threadId,
          f.scope.workspaceId,
          f.scope.rootRunId,
        ],
      );
      await client.query(
        `INSERT INTO cleanup_outbox(tenant_id,attempt_id,idempotency_key,registry_id,provider_sandbox_id,state,armed,identity_digest,payload,payload_digest)
         VALUES ($1,$2,'cleanup-heartbeat-key','cleanup-heartbeat-registry','cleanup-heartbeat-sandbox','pending',true,$3,$4::jsonb,$5)`,
        [
          f.scope.tenantId,
          attemptId,
          "1".repeat(64),
          JSON.stringify({ schemaVersion: 1 }),
          "2".repeat(64),
        ],
      );
    });
    // 不使用 claim 的默认 30 秒租约：以 PostgreSQL 时钟收紧至 250ms，之后跨过“旧租约”边界。
    const edge = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) => {
        const claimExpiry = await client.query<{ expires_at: Date }>(
          `UPDATE run_claims SET expires_at=clock_timestamp()+interval '250 milliseconds'
            WHERE tenant_id=$1 AND attempt_id=$2 RETURNING expires_at`,
          [f.scope.tenantId, attemptId],
        );
        await client.query(
          `UPDATE workspace_write_leases SET expires_at=$3
            WHERE tenant_id=$1 AND workspace_id=$2`,
          [f.scope.tenantId, f.scope.workspaceId, claimExpiry.rows[0]?.expires_at],
        );
        const expiresAt = claimExpiry.rows[0]?.expires_at;
        if (expiresAt === undefined) throw new Error("短租约边界未写入");
        return expiresAt;
      },
    );
    const blocker = await runtime.connect();
    let blockerCommitted = false;
    try {
      // 第三条连接只承担 barrier：它先锁住 run claim，使 heartbeat 与 Cleanup 必须按
      // attempt → run claim → workspace lease 的既定顺序交错，避免把普通 active 路径冒充竞态。
      await blocker.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await blocker.query("SELECT set_config('app.tenant_id',$1,true)", [f.scope.tenantId]);
      await blocker.query(
        `SELECT 1 FROM run_claims WHERE tenant_id=$1 AND attempt_id=$2 FOR UPDATE`,
        [f.scope.tenantId, attemptId],
      );
      const heartbeat = persistence.inspectAndRenew({
        fence: claimed.fence,
        leaseDurationMs: 30_000,
      });
      const cleanupDuringBarrier = new PgSandboxCleanupConsumerStore(runtime).claimNext({
        tenantId: f.scope.tenantId,
        workerId: "cleanup-heartbeat-worker",
        leaseMs: 210_000,
      });
      // 给两条业务连接进入各自的锁等待点；时钟仍远早于 250ms 短租约到期。
      await blocker.query("SELECT pg_sleep(0.03)");
      await blocker.query("COMMIT");
      blockerCommitted = true;
      const [renewed, duringBarrier] = await Promise.all([heartbeat, cleanupDuringBarrier]);
      expect(renewed.outcome).toBe("active");
      expect(duringBarrier).toBeUndefined();
    } finally {
      if (!blockerCommitted) await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }
    // 以数据库时钟等待旧短租约真正到期。若 heartbeat 没有胜出，这里会成为 Cleanup 候选。
    const afterEdge = await withTenantTransaction(
      runtime,
      { tenantId: f.scope.tenantId },
      async (client) =>
        client.query<{ database_now: Date }>(
          `SELECT clock_timestamp() AS database_now
             FROM pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM ($1::timestamptz-clock_timestamp()))+0.01))`,
          [edge],
        ),
    );
    expect(afterEdge.rows[0]?.database_now.getTime()).toBeGreaterThan(
      Date.parse(edge.toISOString()),
    );
    expect(
      await new PgSandboxCleanupConsumerStore(runtime).claimNext({
        tenantId: f.scope.tenantId,
        workerId: "cleanup-heartbeat-worker",
        leaseMs: 210_000,
      }),
    ).toBeUndefined();
  });

  it("同租户小批续租按稳定锁序独立判定每条 Run：过期/取消/跨租户各自失败且有效兄弟项正常续租，旧 Attempt 不可提交", async () => {
    const f1 = await serialQueueFixture("batch-renew-1");
    const foreign = await fixture("batch-renew-foreign");
    const now = isoTimestamp("2099-07-26T00:00:00.000Z");

    async function addSiblingRun(suffix: string): Promise<ExecutionScope> {
      const thread = createThread({
        id: threadId(`rw-thread-batch-${suffix}`),
        tenant: f1.tenant,
        user: f1.user,
        membership: f1.membership,
        title: `Batch ${suffix}`,
        now,
      });
      await repositories.threads.create(f1.tenantScope, thread);
      const run = createRun({ id: runId(`rw-run-batch-${suffix}`), thread, now });
      await repositories.runs.create(f1.tenantScope, run);
      const workspace = createWorkspace({ id: workspaceId(`rw-ws-batch-${suffix}`), thread, now });
      await repositories.workspaces.create(f1.tenantScope, workspace);
      const scope: ExecutionScope = {
        tenantId: f1.tenant.id,
        threadId: thread.id,
        runId: run.id,
        rootRunId: run.id,
        workspaceId: workspace.id,
      };
      const input = `batch-${suffix}`;
      await withTenantTransaction(runtime, f1.tenantScope, (client) =>
        enqueueThreadFollowUp(client, {
          tenantId: scope.tenantId,
          threadId: scope.threadId,
          runId: scope.runId,
          clientRequestId: `batch-${run.id}`,
          requestDigest: requestDigest(input),
          inputText: input,
          inputDigest: requestDigest(input),
        }),
      );
      return scope;
    }

    const validScope = await addSiblingRun("valid");
    const expiredScope = await addSiblingRun("expired");
    const cancelledScope = await addSiblingRun("cancelled");

    const persistence = new PgExecutionPersistence(runtime, { heartbeatPool: runtime });
    const cValid = await persistence.claim({
      scope: validScope,
      workerId: "worker-batch",
      leaseDurationMs: 30_000,
    });
    const cExpired = await persistence.claim({
      scope: expiredScope,
      workerId: "worker-batch",
      leaseDurationMs: 30_000,
    });
    const cCancelled = await persistence.claim({
      scope: cancelledScope,
      workerId: "worker-batch",
      leaseDurationMs: 30_000,
    });
    const cForeign = await persistence.claim({
      scope: foreign.scope,
      workerId: "worker-batch",
      leaseDurationMs: 30_000,
    });
    expect(cValid.outcome).toBe("claimed");
    expect(cExpired.outcome).toBe("claimed");
    expect(cCancelled.outcome).toBe("claimed");
    expect(cForeign.outcome).toBe("claimed");
    if (
      cValid.outcome !== "claimed" ||
      cExpired.outcome !== "claimed" ||
      cCancelled.outcome !== "claimed" ||
      cForeign.outcome !== "claimed"
    ) {
      return;
    }

    // 让 expiredScope 的租约在数据库时钟上自然过期（保持 expires_at > claimed_at 约束），
    // 并将 cancelledScope 标记为 cancelled。
    await withTenantTransaction(runtime, { tenantId: validScope.tenantId }, async (client) => {
      await client.query(
        `UPDATE run_claims SET expires_at=clock_timestamp() + interval '40 milliseconds'
          WHERE tenant_id=$1 AND attempt_id=$2`,
        [validScope.tenantId, cExpired.snapshot.attempt.attemptId],
      );
      await client.query(
        `UPDATE runs SET status='cancelled',version=version+1,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND id=$2`,
        [validScope.tenantId, cancelledScope.runId],
      );
      await client.query("SELECT pg_sleep(0.06)");
    });

    // 故意乱序传入，验证内部稳定锁序与结果按调用顺序对齐。
    const results = await persistence.inspectAndRenewBatch({
      tenantId: validScope.tenantId,
      items: [
        { fence: cCancelled.fence, leaseDurationMs: 30_000 },
        { fence: cValid.fence, leaseDurationMs: 30_000 },
        { fence: cExpired.fence, leaseDurationMs: 30_000 },
        { fence: cForeign.fence, leaseDurationMs: 30_000 },
      ],
    });

    expect(results[0]).toEqual({ outcome: "cancelled" });
    expect(results[1]?.outcome).toBe("active");
    if (results[1]?.outcome === "active") {
      expect(Date.parse(results[1].fence.runClaim.expiresAt)).toBeGreaterThan(
        Date.parse(cValid.fence.runClaim.expiresAt),
      );
    }
    expect(results[2]).toEqual({ outcome: "fence_lost" });
    expect(results[3]).toEqual({ outcome: "scope_mismatch" });

    // 过期旧 Attempt 永远不可提交 mutation。
    const staleMutation = {
      schemaVersion: 1 as const,
      idempotencyKey: `${cExpired.snapshot.attempt.attemptId}/stale-after-expiry`,
      fence: cExpired.fence,
      expectedAttemptVersion: cExpired.snapshot.attempt.version,
      events: [],
      outbox: [],
    };
    const mutated = await persistence.mutate({
      ...staleMutation,
      commandDigest: runtimeMutationDigest(staleMutation),
    });
    expect(mutated).toEqual({ outcome: "fence_lost" });
  });

  it("过期租约恢复优先于普通新任务，同时严格保持单用户跨 Thread 并发上限与 Thread FIFO", async () => {
    const f1 = await serialQueueFixture(`fairness-primary-${suffix}`);
    const f2 = await serialQueueFixture(`fairness-fresh-${suffix}`);

    // 同一用户在 4 个不同 Thread 提交 Run，验证 userMaxConcurrentRunsPerTenant=2 仍严格生效。
    const extraThreads = [1, 2, 3].map((index) =>
      createThread({
        id: threadId(`fairness-thread-${index}-${suffix}`),
        tenant: f1.tenant,
        user: f1.user,
        membership: f1.membership,
        title: `公平性验证 Thread ${index}`,
        now: f1.thread.createdAt,
      }),
    );
    for (const thread of extraThreads) {
      await repositories.threads.create(f1.tenantScope, thread);
      await repositories.workspaces.create(
        f1.tenantScope,
        createWorkspace({
          id: workspaceId(`fairness-ws-${thread.id}`),
          thread,
          now: thread.createdAt,
        }),
      );
    }
    const allThreads = [f1.thread, ...extraThreads];
    for (const [index, thread] of allThreads.entries()) {
      await expect(
        runDispatchCreation.createQueuedRun({
          scope: f1.tenantScope,
          thread,
          run: createRun({
            id: runId(`fairness-run-${index}-${suffix}`),
            thread,
            now: thread.createdAt,
          }),
          inputText: `公平性测试输入 ${index}`,
          idempotency: {
            key: `fairness-req-${index}-${suffix}`,
            requestHash: requestDigest(`fairness-${index}`),
          },
        }),
      ).resolves.toMatchObject({ outcome: "created" });
    }
    // 同一 Thread 提交第 2 条跟进 Run，验证 Thread 队首 FIFO 不被打破。
    const followUpRunId = runId(`fairness-followup-${suffix}`);
    await expect(
      runDispatchCreation.createQueuedRun({
        scope: f1.tenantScope,
        thread: f1.thread,
        run: createRun({ id: followUpRunId, thread: f1.thread, now: f1.thread.createdAt }),
        inputText: "同 Thread 跟进输入",
        idempotency: {
          key: `fairness-followup-${suffix}`,
          requestHash: requestDigest("fairness-followup"),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });

    // 先领取 1 条并将 dispatch 租约设为已过期，验证恢复时优先于其他未领取的新 Run。
    const firstClaim = await runDispatchOutbox.claim({
      tenantId: f1.tenantScope.tenantId,
      dispatcherId: "worker-fairness-old",
      limit: 1,
      leaseMilliseconds: 30_000,
      userMaxConcurrentRunsPerTenant: 2,
    });
    expect(firstClaim).toHaveLength(1);
    const [initialClaim] = firstClaim;
    if (initialClaim === undefined) return;
    const expiredRunId = initialClaim.scope.runId;
    await withTenantTransaction(runtime, f1.tenantScope, (client) =>
      client.query(
        `UPDATE run_dispatch_outbox
            SET lease_expires_at=clock_timestamp() - interval '1 second'
          WHERE tenant_id=$1 AND outbox_id=$2`,
        [f1.tenantScope.tenantId, initialClaim.outboxId],
      ),
    );

    const recoveredClaims = await runDispatchOutbox.claim({
      tenantId: f1.tenantScope.tenantId,
      dispatcherId: "worker-fairness-new",
      limit: 4,
      leaseMilliseconds: 30_000,
      userMaxConcurrentRunsPerTenant: 2,
    });
    // 单用户上限为 2，且过期租约任务必须排在第一位被优先重领，同 Thread 跟进 Run 不得越队。
    expect(recoveredClaims).toHaveLength(2);
    expect(recoveredClaims[0]).toMatchObject({
      outboxId: initialClaim.outboxId,
      generation: initialClaim.generation + 1,
      scope: { runId: expiredRunId },
    });
    expect(recoveredClaims.map((claim) => claim.scope.runId)).not.toContain(followUpRunId);

    // 验证较晚到期的旧租约排在已经就绪的普通租户之前，并携带 recovered: true。
    await expect(
      runDispatchCreation.createQueuedRun({
        scope: f2.tenantScope,
        thread: f2.thread,
        run: createRun({
          id: runId(`fairness-fresh-run-${suffix}`),
          thread: f2.thread,
          now: f2.thread.createdAt,
        }),
        inputText: "普通新租户输入",
        idempotency: {
          key: `fairness-fresh-${suffix}`,
          requestHash: requestDigest("fairness-fresh"),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });

    await withTransaction(admin, async (client) => {
      // 把两个测试租户之外的既有 assignment 置为 idle，避免受前面用例遗留影响。
      await client.query(
        `UPDATE "${schema}".worker_tenant_assignments
            SET state='idle',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL
          WHERE tenant_id NOT IN ($1, $2)`,
        [f1.tenant.id, f2.tenant.id],
      );
      // f2 为更早的 ready，f1 为已过期的 claimed；过期租约必须排在第一位被重领。
      await client.query(
        `UPDATE "${schema}".worker_tenant_assignments
            SET state='ready',claim_token=NULL,claimed_by=NULL,lease_expires_at=NULL,
                next_attempt_at=clock_timestamp() - interval '10 seconds',
                updated_at=clock_timestamp() - interval '10 seconds'
          WHERE tenant_id=$1`,
        [f2.tenant.id],
      );
      await client.query(
        `UPDATE "${schema}".worker_tenant_assignments
            SET state='claimed',generation=generation+1,claim_token='stale-token',
                claimed_by='dead-worker',lease_expires_at=clock_timestamp() - interval '1 second',
                updated_at=clock_timestamp()
          WHERE tenant_id=$1`,
        [f1.tenant.id],
      );
    });

    const claimedTenants = await workerTenantAssignments.claimBatch({
      workerId: "worker-fairness-recover",
      leaseMilliseconds: 30_000,
      limit: 2,
    });
    expect(claimedTenants.map((item) => item.tenantId)).toEqual([f1.tenant.id, f2.tenant.id]);
    expect(claimedTenants[0]?.recovered).toBe(true);
    expect(claimedTenants[1]?.recovered).toBeUndefined();
  });

  it("用户轮次请求时间按定时任务时区持久化，对公开列表隐藏并在分支对话中保持原值", async () => {
    const source = await serialQueueFixture(`request-time-source-${suffix}`);
    const target = await serialQueueFixture(`request-time-fork-${suffix}`);
    const taskRepo = new PgScheduledTaskRepository(runtime);
    const mutation = {
      action: "create",
      sourceThreadId: source.thread.id,
      targetThreadId: source.thread.id,
      name: "美西早报",
      instruction: "整理早报",
      timezone: "America/Los_Angeles",
      firstRunAt: "2099-12-27T17:00:00.000Z",
    } as const;
    await expect(
      taskRepo.mutate({
        scope: source.tenantScope,
        commandId: `request-time-tz-${suffix}`,
        requestDigest: digestCanonical(mutation),
        mutation,
      }),
    ).resolves.toMatchObject({ outcome: "applied" });

    const createdAt = isoTimestamp("2025-12-27T01:30:00.000Z");
    const run = createRun({
      id: runId(`request-time-run-${suffix}`),
      thread: source.thread,
      now: source.thread.createdAt,
    });
    await expect(
      runDispatchCreation.createQueuedRun({
        scope: source.tenantScope,
        thread: source.thread,
        run,
        inputText: "今天几号？",
        idempotency: {
          key: `request-time-run-${suffix}`,
          requestHash: requestDigest(`request-time-run-${suffix}`),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    await withTransaction(admin, async (client) => {
      await client.query(`UPDATE "${schema}".runs SET created_at=$3 WHERE tenant_id=$1 AND id=$2`, [
        source.tenant.id,
        run.id,
        createdAt,
      ]);
    });

    const scope: ExecutionScope = {
      tenantId: source.tenant.id,
      threadId: source.thread.id,
      runId: run.id,
      rootRunId: run.id,
      workspaceId: source.workspace.id,
    };
    const claimed = await new PgExecutionPersistence(runtime, {
      historyDirectoryTimeZone: "Asia/Shanghai",
    }).claim({
      scope,
      workerId: `worker-request-time-${suffix}`,
      leaseDurationMs: 30_000,
    });
    expect(claimed.outcome).toBe("claimed");
    if (claimed.outcome !== "claimed") return;
    expect(claimed.snapshot.requestTime).toEqual({
      date: "2025-12-26",
      weekday: "Friday",
      timeZone: "America/Los_Angeles",
    });

    const blobs = {} as BlobStore;
    const reader = new PgThreadContextReadRepository(runtime, blobs);
    const publicMessages = await reader.listMessages({
      scope: source.tenantScope,
      threadId: source.thread.id,
      after: 0,
      limit: 20,
    });
    expect(publicMessages.outcome).toBe("found");
    if (publicMessages.outcome !== "found") return;
    const firstPublicMessage = publicMessages.items[0];
    expect(firstPublicMessage).toMatchObject({ role: "user", text: "今天几号？" });
    expect(firstPublicMessage && "requestTime" in firstPublicMessage).toBe(false);

    const forkSource = await reader.listMessages({
      scope: source.tenantScope,
      threadId: source.thread.id,
      after: 0,
      limit: 20,
      includeRequestTime: true,
    });
    expect(forkSource.outcome).toBe("found");
    if (forkSource.outcome !== "found") return;
    await expect(
      new PgThreadForkRepository(runtime).seed({
        scope: target.tenantScope,
        childThreadId: target.thread.id,
        sourceTenantId: source.tenant.id,
        sourceThreadId: source.thread.id,
        kind: "branch",
        hasClientToolHistory: false,
        messages: forkSource.items
          .filter(
            (item): item is typeof item & { role: "user" | "assistant" } => item.role !== "runtime",
          )
          .map((item) => ({
            role: item.role,
            text: item.text,
            createdAt: item.createdAt,
            ...(item.requestTime === undefined ? {} : { requestTime: item.requestTime }),
          })),
      }),
    ).resolves.toBe("seeded");

    const forkRun = createRun({
      id: runId(`request-time-fork-run-${suffix}`),
      thread: target.thread,
      now: target.thread.createdAt,
    });
    await expect(
      runDispatchCreation.createQueuedRun({
        scope: target.tenantScope,
        thread: target.thread,
        run: forkRun,
        inputText: "明天几号？",
        idempotency: {
          key: `request-time-fork-run-${suffix}`,
          requestHash: requestDigest(`request-time-fork-run-${suffix}`),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const forkScope: ExecutionScope = {
      tenantId: target.tenant.id,
      threadId: target.thread.id,
      runId: forkRun.id,
      rootRunId: forkRun.id,
      workspaceId: target.workspace.id,
    };
    const claimedFork = await new PgExecutionPersistence(runtime, {
      historyDirectoryTimeZone: "Asia/Shanghai",
    }).claim({
      scope: forkScope,
      workerId: `worker-request-time-fork-${suffix}`,
      leaseDurationMs: 30_000,
    });
    expect(claimedFork.outcome).toBe("claimed");
    if (claimedFork.outcome !== "claimed") return;
    const historyRead = await new PgThreadContextHistoryRepository(
      runtime,
      blobs,
    ).readActiveHistory({
      scope: forkScope,
      attemptId: claimedFork.snapshot.attempt.attemptId,
      throughSequence: claimedFork.snapshot.contextThroughSequence ?? 0,
      compatibilityDigest: sha256Digest("0".repeat(64)),
    });
    expect(historyRead.outcome).toBe("ready");
    if (historyRead.outcome !== "ready") return;
    expect(historyRead.history.messages[0]).toMatchObject({
      role: "user",
      text: "今天几号？",
      requestTime: {
        date: "2025-12-26",
        weekday: "Friday",
        timeZone: "America/Los_Angeles",
      },
    });
  });
});
