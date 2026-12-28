import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeControlledToolReceipt } from "@hoox/context-policy";
import {
  archiveThread,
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
  type Run,
  rehydrateThread,
  rehydrateWorkspace,
  rehydrateWorkspaceRevision,
  runId,
  sha256Digest,
  type Tenant,
  type Thread,
  tenantId,
  threadId,
  transitionRun,
  type User,
  userId,
  validateExternalToolVersion,
  type Workspace,
  type WorkspaceRevisionCommit,
  workspaceId,
  workspaceRevisionId,
} from "@hoox/domain";
import { PgAdminWebToolsConfigurationRepository } from "@hoox/persistence/admin";
import type {
  CoreRepositories,
  TenantScope,
  WorkspaceWriteScope,
} from "@hoox/persistence/postgres";
import { PgRuntimeWebToolsConfigurationRepository } from "@hoox/persistence/run-execution";
import type { ExecutionFence, RuntimeMutation } from "@hoox/run-contracts";
import { milestoneId } from "@hoox/run-contracts/milestone";
import { cancelledToolResult, runtimeMutationDigest } from "@hoox/run-contracts/mutation-protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AdminControlApiDependencies } from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../../runtime-ts/apps/api/src/capabilities.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import { WebhookDispatcher } from "../../runtime-ts/apps/scheduler/src/webhook-dispatcher.js";
import { AdminControlService } from "../../runtime-ts/packages/admin-control/src/index.js";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import {
  createEmbeddedBetterAuth,
  emptyIdentityConfiguration,
} from "../../runtime-ts/packages/identity/src/index.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
import {
  assertEvaluationRoleSafe,
  bootstrapEvaluationRole,
  evaluationRoleName,
  setLocalEvaluationRole,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import {
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
} from "../../runtime-ts/packages/persistence/src/external-tool-credential.js";
import { ExternalToolCredentialDecryptor } from "../../runtime-ts/packages/persistence/src/external-tool-credential-reader.js";
import { insertExternalToolVersion } from "../../runtime-ts/packages/persistence/src/external-tool-version-write.js";
import {
  loadMigrations,
  migrateDown,
  migrateUp,
  migrateUpWithReport,
} from "../../runtime-ts/packages/persistence/src/migrations.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import {
  PgAdminControlRepository,
  PgRuntimeControlConfigurationRepository,
} from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import {
  PgArchiveThreadCommand,
  PgCoreRepositories,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgEvaluationRepository } from "../../runtime-ts/packages/persistence/src/pg-evaluation.js";
import { PgEvaluationCommand } from "../../runtime-ts/packages/persistence/src/pg-evaluation-command.js";
import { PgEvaluationDriver } from "../../runtime-ts/packages/persistence/src/pg-evaluation-driver.js";
import { PgExternalToolAdminRepository } from "../../runtime-ts/packages/persistence/src/pg-external-tool-admin.js";
import { PgExternalToolSnapshotReader } from "../../runtime-ts/packages/persistence/src/pg-external-tool-snapshot-reader.js";
import { PgIntegrationAdminRepository } from "../../runtime-ts/packages/persistence/src/pg-integration-admin.js";
import { reconcileInterruptedRunHeads } from "../../runtime-ts/packages/persistence/src/pg-interrupted-run.js";
import { PgPersonalizationSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-personalization-settings.js";
import { readRunAgentSnapshot } from "../../runtime-ts/packages/persistence/src/pg-run-agent-snapshot.js";
import {
  inputDigest,
  PgRunDispatchCreation,
  PgRunDispatchOutbox,
} from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import {
  PgExecutionPersistence,
  PgRunExecutionSetup,
} from "../../runtime-ts/packages/persistence/src/pg-run-worker-state.js";
import {
  PgSandboxConfigurationResolver,
  PgSandboxControlRepository,
} from "../../runtime-ts/packages/persistence/src/pg-sandbox-configuration.js";
import {
  PgScheduledTaskDueConsumer,
  PgScheduledTaskRepository,
  scheduledTaskInputText,
} from "../../runtime-ts/packages/persistence/src/pg-scheduled-tasks.js";
import { PgSkillCenterRepository } from "../../runtime-ts/packages/persistence/src/pg-skill-center.js";
import { PgSkillFilesystemCatalog } from "../../runtime-ts/packages/persistence/src/pg-skill-filesystem.js";
import { readRunSkillSnapshotForExecution } from "../../runtime-ts/packages/persistence/src/pg-skill-runtime.js";
import {
  PgTeamCollaborationRepository,
  PgThreadForkRepository,
} from "../../runtime-ts/packages/persistence/src/pg-team-collaboration.js";
import { PgTeamInvitationMailOutbox } from "../../runtime-ts/packages/persistence/src/pg-team-invitation-mail-outbox.js";
import { PgTeamLinkInvitationRepository } from "../../runtime-ts/packages/persistence/src/pg-team-link-invitations.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgThreadInputRouting } from "../../runtime-ts/packages/persistence/src/pg-thread-input.js";
import { enqueueThreadFollowUp } from "../../runtime-ts/packages/persistence/src/pg-thread-run-queue.js";
import { PgThreadSearchRepository } from "../../runtime-ts/packages/persistence/src/pg-thread-search.js";
import {
  PgPublicUserAppRepository,
  PgUserAppRepository,
} from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import {
  lockUserAppFeatures,
  PgTeamRuntimeAccess,
  PgUserAppFeatureSettingsRepository,
  readSandboxResourceAccess,
  readSkillCenterGate,
  readUserAppFeatures,
} from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import {
  enqueueRunStatusWebhook,
  enqueueWebhookEvent,
  PgWebhookOutboxStore,
  PgWebhookRepository,
  runWebhookPayload,
} from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import {
  createPostgresPool,
  type Pool,
  type PoolClient,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import {
  bootstrapRuntimeAccess,
  bootstrapRuntimeAccessOnClient,
} from "../../runtime-ts/packages/persistence/src/role-bootstrap.js";
import { PgThreadContextReadRepository } from "../../runtime-ts/packages/persistence/src/thread-context.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import {
  buildRuntimeSystemPrompt,
  DEFAULT_AGENT_HARNESS_PROMPT,
  DEFAULT_AGENT_OPERATOR_INSTRUCTIONS,
} from "../../runtime-ts/packages/prompt-builder/src/index.js";
import type { EvaluationCase } from "../../runtime-ts/packages/protocol/src/admin-evaluation.js";
import {
  parseAgentConfiguration,
  serializeAgentConfiguration,
} from "../../runtime-ts/packages/protocol/src/agent-configuration.js";
import { ATTACHMENT_FACT_MARKER } from "../../runtime-ts/packages/protocol/src/attachment-facts.js";
import {
  FILE_REFERENCES_END_MARKER,
  FILE_REFERENCES_MARKER,
} from "../../runtime-ts/packages/protocol/src/file-references.js";
import type { ThreadSearchResponse } from "../../runtime-ts/packages/protocol/src/thread-search.js";
import { assertRunSkillSnapshot } from "../../runtime-ts/packages/skill/src/runtime.js";
import { apiEndUserTests } from "./postgres-api-end-users.js";
import { externalToolRegistryTests } from "./postgres-external-tool-registry.js";
import {
  loadPostgreSqlMigrationContract,
  type PostgreSqlMigrationContract,
} from "./postgres-migration-contract.js";

function skillSnapshotBlobRef(sha256: string, size: number, mediaType: string): string {
  const tenantId = "tenant_test_publisher";
  const incarnationId = "00000000-0000-4000-8000-000000000001";
  return JSON.stringify({
    kind: "stable",
    tenantId,
    purpose: "skill",
    sha256,
    size,
    mediaType,
    incarnationId,
    physicalObjectKey: `test/stable/${tenantId}/skill/sha256/${sha256}/incarnations/${incarnationId}`,
  });
}

function sqlStateFromCause(error: unknown): string | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { readonly code?: unknown; readonly cause?: unknown };
    if (typeof candidate.code === "string" && /^[0-9A-Z]{5}$/.test(candidate.code)) {
      return candidate.code;
    }
    current = candidate.cause;
  }
  return undefined;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`PostgreSQL 集成测试缺少 ${name}；不会输出配置值`);
  }
  return value;
}

const runtimeDatabaseUrl = requiredEnvironment("DATABASE_URL");
const bootstrapDatabaseUrl = requiredEnvironment("DATABASE_BOOTSTRAP_URL");
const migrationDatabaseUrl = requiredEnvironment("MIGRATION_DATABASE_URL");
const runtimeRole = requiredEnvironment("DATABASE_RUNTIME_ROLE");
const configuredMigratorRole = requiredEnvironment("DATABASE_MIGRATOR_ROLE");

const schema = `it_${process.pid}_${Date.now()}`;
const databaseOwnerRole = new URL(bootstrapDatabaseUrl).username;
const databaseName = new URL(bootstrapDatabaseUrl).pathname.slice(1);
const migratorRole = `it_mg_${process.pid}_${Date.now().toString(36)}`;
const migratorPassword = randomBytes(24).toString("hex");
const skillPublisherRole = `it_pub_${process.pid}_${Date.now().toString(36)}`;
const skillPublisherPassword = randomBytes(24).toString("hex");
const workerCoordinatorRole = `it_coord_${process.pid}_${Date.now().toString(36)}`;
const teamCoordinatorRole = workerCoordinatorRole.replace("_coord_", "_team_");
const adminControlRole = workerCoordinatorRole.replace("_coord_", "_control_");
const workerCoordinatorPassword = randomBytes(24).toString("hex");
const teamCoordinatorPassword = randomBytes(24).toString("hex");
const adminControlPassword = randomBytes(24).toString("hex");
const testMigrationUrl = new URL(migrationDatabaseUrl);
const workerCoordinatorDatabaseUrl = new URL(migrationDatabaseUrl);
const teamCoordinatorDatabaseUrl = new URL(migrationDatabaseUrl);
const adminControlDatabaseUrl = new URL(migrationDatabaseUrl);
if (testMigrationUrl.username !== configuredMigratorRole) {
  throw new Error("MIGRATION_DATABASE_URL 与 DATABASE_MIGRATOR_ROLE 不一致");
}
testMigrationUrl.username = migratorRole;
testMigrationUrl.password = migratorPassword;
workerCoordinatorDatabaseUrl.username = workerCoordinatorRole;
workerCoordinatorDatabaseUrl.password = workerCoordinatorPassword;
teamCoordinatorDatabaseUrl.username = teamCoordinatorRole;
teamCoordinatorDatabaseUrl.password = teamCoordinatorPassword;
adminControlDatabaseUrl.username = adminControlRole;
adminControlDatabaseUrl.password = adminControlPassword;
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseOwnerRole)) {
  throw new Error("数据库 Owner 角色名称无效");
}
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(databaseName)) throw new Error("测试数据库名称无效");
const migrationSecurity = {
  runtimeRole,
  migratorRole,
  skillPublisherRole,
  workerCoordinatorRole,
  teamCoordinatorRole,
  adminControlRole,
  schema,
} as const;
const sourceMigrationDirectory = fileURLToPath(
  new URL("../../runtime-ts/packages/persistence/migrations/", import.meta.url),
);
let administrativePool!: Pool;
let migratorPool!: Pool;
let runtimePool!: Pool;
let workerCoordinatorPool!: Pool;
let teamCoordinatorPool!: Pool;
let adminControlPool!: Pool;
let repositories!: CoreRepositories;
let schemaCreated = false;
let migratorCreated = false;
let evaluationRoleCreated = false;
let concurrentMigrationVersions: readonly number[] = [];
let migrationContract!: PostgreSqlMigrationContract;
let isolatedMigrationCounter = 0;

apiEndUserTests(() => ({
  administrativePool,
  schema,
  runtimePool,
  migratorPool,
  adminControlPool,
  repositories,
  createFixture,
}));

interface Fixture {
  readonly scope: TenantScope;
  readonly writeScope: WorkspaceWriteScope;
  readonly tenant: Tenant;
  readonly user: User;
  readonly membership: Membership;
  readonly thread: Thread;
  readonly run: Run;
  readonly workspace: Workspace;
}

async function readDefaultAgentRevision() {
  const repository = new PgAgentDefinitionRepository(runtimePool);
  return repository.readRevisionById(
    tenantId("tenant_seed_contract"),
    "agent_default_revision_platform_memory",
  );
}

function timestamp(second: number): ReturnType<typeof isoTimestamp> {
  return isoTimestamp(`2099-07-26T08:00:${second.toString().padStart(2, "0")}.000Z`);
}

async function createTenantFixture(
  suffix: string,
  fixtureRepositories: CoreRepositories,
): Promise<Pick<Fixture, "scope" | "tenant" | "user" | "membership">> {
  const user = createUser(userId(`user_${suffix}`), timestamp(0));
  const personal = createPersonalTenant({
    id: tenantId(`tenant_${suffix}`),
    ownerMembershipId: membershipId(`membership_${suffix}`),
    owner: user,
    createdAt: timestamp(0),
  });
  const scope: TenantScope = { tenantId: personal.tenant.id, userId: user.id };
  expect(
    await fixtureRepositories.tenants.createPersonal({
      user,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    }),
  ).toEqual({ outcome: "created" });
  return { scope, tenant: personal.tenant, user, membership: personal.ownerMembership };
}

async function createThreadFixture(suffix: string, fixtureRepositories: CoreRepositories) {
  const { scope, tenant, user, membership } = await createTenantFixture(
    suffix,
    fixtureRepositories,
  );
  const thread = createThread({
    id: threadId(`thread_${suffix}`),
    tenant,
    user,
    membership,
    title: `任务 ${suffix}`,
    now: timestamp(1),
  });
  expect(await fixtureRepositories.threads.create(scope, thread)).toEqual({
    outcome: "created",
    version: 0n,
  });
  return { scope, tenant, user, membership, thread };
}

async function createFixture(
  suffix: string,
  fixtureRepositories: CoreRepositories = repositories,
): Promise<Fixture> {
  const { scope, tenant, user, membership, thread } = await createThreadFixture(
    suffix,
    fixtureRepositories,
  );
  const queued = createRun({ id: runId(`run_${suffix}`), thread, now: timestamp(2) });
  const run = transitionRun(queued, "running", timestamp(3));
  expect(await fixtureRepositories.runs.create(scope, run)).toEqual({
    outcome: "created",
    version: 0n,
  });
  const workspace = createWorkspace({
    id: workspaceId(`workspace_${suffix}`),
    thread,
    now: timestamp(4),
  });
  expect(await fixtureRepositories.workspaces.create(scope, workspace)).toEqual({
    outcome: "created",
  });
  return {
    scope,
    writeScope: { tenantId: scope.tenantId, rootRunId: run.id },
    tenant,
    user,
    membership,
    thread,
    run,
    workspace,
  };
}

async function evaluationFixture(suffix: string, globalLimit: number) {
  const target = await createIsolatedMigrationTarget(`eval_${suffix}`);
  const schema = target.context.schema;
  const controlUrl = new URL(target.connectionString);
  controlUrl.username = target.context.adminControlRole;
  const adminControlPool = createPostgresPool({ connectionString: controlUrl.toString(), schema }),
    runtimePool = createPostgresPool({ connectionString: target.runtimeConnectionString, schema });
  onTestFinished(async () => {
    await Promise.all([runtimePool.end(), adminControlPool.end()]);
    await target.close();
  });
  await migrateUp(target.pool, target.context);
  const evaluationProjectionGrant = await adminControlPool.query<{
    allowed: boolean;
    role: string;
  }>(
    "SELECT current_user AS role,has_table_privilege(current_user,'admin_evaluation_case_projection','SELECT') AS allowed",
  );
  if (!evaluationProjectionGrant.rows[0]?.allowed) {
    const acl = await target.pool.query<{ relacl: string | null }>(
      "SELECT relacl::text FROM pg_class WHERE oid='admin_evaluation_case_projection'::regclass",
    );
    throw new Error(
      `评测结构投影视图未授权给 ${evaluationProjectionGrant.rows[0]?.role}: ${acl.rows[0]?.relacl}`,
    );
  }
  const repositories = new PgCoreRepositories(runtimePool);
  const { scope } = await createFixture(`evaluation_${suffix}`, repositories);
  await administrativePool.query(
    `INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active')`,
    [scope.userId],
  );
  await administrativePool.query(
    `INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at) VALUES($1,$2,$3,$3,'评测管理员','scrypt-v1',decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),now(),now())`,
    [scope.userId, scope.tenantId, `${suffix}@example.invalid`],
  );
  await administrativePool.query(
    `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by) SELECT $1,r.definition_id,1000+$2::int,'draft',r.content,r.content_digest,$3 FROM "${schema}".agent_definitions d JOIN "${schema}".agent_revisions r ON r.id=d.current_revision_id WHERE d.id='agent_default'`,
    [`eval_revision_${suffix}`, suffix === "limits" ? 1 : 2, scope.userId],
  );
  const repo = new PgEvaluationRepository(adminControlPool),
    command = new PgEvaluationCommand(runtimePool),
    explorer = new PgAdminRunExplorerRepository(adminControlPool);
  const driver = new PgEvaluationDriver(
    adminControlPool,
    (c) => command.execute(c),
    (a, t, r) => explorer.evaluationEvidence(a, t, r),
    { globalLimit, leaseMs: 30000, pollMs: 60000 },
  );
  return {
    repo,
    command,
    driver,
    actor: scope.userId,
    sql: administrativePool,
    schema,
    adminControlPool,
    runtimePool,
    repositories,
    target,
  };
}

async function reviewFixture(assertionCount = 1) {
  const fixture = await evaluationFixture("review", 1);
  const { actor, repo, sql, schema, adminControlPool } = fixture;
  const digest = "a".repeat(64);
  const cipher = new ModelProviderCredentialCipher("placeholder-test-key-at-least-32-characters");
  const config = new PgAdminControlRepository(adminControlPool, cipher);
  const provider = {
    providerKey: "provider_review",
    displayName: "评审 Provider",
    protocol: "openai-completions",
    baseUrl: "https://review.example.invalid/v1",
    defaultModelId: "model_review",
    credential: cipher.encrypt("provider_review", "placeholder-key-v1"),
    models: [
      {
        id: "model_review",
        name: "评审模型",
        enabled: true,
        reasoning: false,
        input: ["text"],
        contextWindow: 8192,
        maxTokens: 256,
      },
    ],
  };
  await sql.query(
    `INSERT INTO "${schema}".admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
       VALUES('model_provider','provider_review',1,$1::jsonb,$2,$3)`,
    [JSON.stringify(provider), digest, actor],
  );
  await sql.query(
    `INSERT INTO "${schema}".admin_control_active_configs(object_kind,object_key,revision,generation,activated_by,reason)
       VALUES('model_provider','provider_review',1,1,$1,'评测测试发布')`,
    [actor],
  );
  const reviewerModel = {
    mode: "pinned" as const,
    providerKey: "provider_review",
    providerRevision: 1,
    providerDigest: digest,
    modelId: "model_review",
  };
  await expect(repo.listReviewerModels(actor)).resolves.toMatchObject({
    contentAccess: true,
    models: [reviewerModel],
  });
  const suite = {
    id: "eval_review",
    definitionId: "agent_default",
    name: "模型评分",
    description: "",
    reviewerModel,
    reviewerRubric: "判断回复是否完成订单查询",
    cases: [
      {
        id: "eval_review_case",
        name: "评分用例",
        inputText: "查询订单",
        attachments: [],
        assertions: Array.from({ length: assertionCount }, () => ({
          kind: "model_score" as const,
          minimumScore: 0.8,
        })),
      },
    ],
  };
  await repo.saveSuite(actor, suite);
  const batch = {
    id: "eval_review_batch",
    definitionId: "agent_default",
    suiteId: "eval_review",
    revisionId: "eval_revision_review",
    maxConcurrency: 1,
  };
  await sql.query(
    `INSERT INTO "${schema}".admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
      VALUES('model_provider','provider_review',2,$1::jsonb,$2,$3)`,
    [
      JSON.stringify({
        ...provider,
        credential: cipher.encrypt("provider_review", "placeholder-key-v2"),
      }),
      "b".repeat(64),
      actor,
    ],
  );
  const rotate = () =>
    sql.query(
      `UPDATE "${schema}".admin_control_active_configs SET revision=2,generation=2 WHERE object_key='provider_review'`,
    );
  return { ...fixture, suite, batch, reviewerModel, config, digest, rotate };
}

type LeaseTiming = {
  readonly epoch: number;
  readonly expiresAt: ReturnType<typeof isoTimestamp>;
  readonly now: ReturnType<typeof isoTimestamp>;
};

// 夹具只构造待比较的持久化快照，经 rehydrate 入口恢复；租约授权由 SQL 条件写决定，不在这里复刻。
function leasedWorkspace(fixture: Fixture, base: Workspace, timing: LeaseTiming): Workspace {
  return rehydrateWorkspace(
    {
      ...base,
      leaseEpoch: timing.epoch,
      writerLease: {
        rootRunId: fixture.run.id,
        epoch: timing.epoch,
        expiresAt: timing.expiresAt,
      },
      updatedAt: timing.now,
    },
    fixture.thread,
    fixture.run,
  );
}

function releasedWorkspace(
  fixture: Fixture,
  leased: Workspace,
  now: ReturnType<typeof isoTimestamp>,
): Workspace {
  return rehydrateWorkspace({ ...leased, writerLease: undefined, updatedAt: now }, fixture.thread);
}

function revisionCommit(
  fixture: Fixture,
  leased: Workspace,
  input: {
    readonly revisionId: string;
    readonly objectKey: string;
    readonly digest: ReturnType<typeof sha256Digest>;
    readonly now: ReturnType<typeof isoTimestamp>;
  },
): WorkspaceRevisionCommit {
  const revisionNumber = leased.currentRevisionNumber + 1;
  const workspace = rehydrateWorkspace(
    {
      ...leased,
      currentRevisionNumber: revisionNumber,
      currentRevisionId: input.revisionId,
      updatedAt: input.now,
    },
    fixture.thread,
    fixture.run,
  );
  const revision = rehydrateWorkspaceRevision(
    {
      id: input.revisionId,
      workspaceId: leased.id,
      tenantId: leased.tenantId,
      threadId: leased.threadId,
      revisionNumber,
      ...(leased.currentRevisionId === undefined
        ? {}
        : { parentRevisionId: leased.currentRevisionId }),
      createdByRunId: fixture.run.id,
      leaseEpoch: leased.leaseEpoch,
      objectKey: input.objectKey,
      digest: input.digest,
      createdAt: input.now,
    },
    workspace,
  );
  return {
    expectedCurrentRevisionNumber: leased.currentRevisionNumber,
    expectedLeaseEpoch: leased.leaseEpoch,
    workspace,
    revision,
  };
}

async function acquireLease(fixture: Fixture): Promise<Workspace> {
  const leased = leasedWorkspace(fixture, fixture.workspace, {
    epoch: 1,
    expiresAt: timestamp(50),
    now: timestamp(5),
  });
  expect(
    await repositories.workspaces.compareAndSetLease(fixture.writeScope, fixture.workspace, leased),
  ).toEqual({ outcome: "committed" });
  return leased;
}

const externalToolFixtureDraftIds = new Set<string>();

afterEach(async () => {
  if (externalToolFixtureDraftIds.size === 0) return;
  const draftIds = [...externalToolFixtureDraftIds];
  await withTransaction(migratorPool, async (client) => {
    await client.query(
      `DELETE FROM external_tool_publish_batch_versions WHERE batch_id IN
         (SELECT batch_id FROM external_tool_publish_batches WHERE draft_id=ANY($1::text[]))`,
      [draftIds],
    );
    await client.query("DELETE FROM external_tool_publish_batches WHERE draft_id=ANY($1::text[])", [
      draftIds,
    ]);
    await client.query(
      "DELETE FROM external_tool_registration_drafts WHERE draft_id=ANY($1::text[])",
      [draftIds],
    );
  });
  externalToolFixtureDraftIds.clear();
});

async function createExternalToolFixture(suffix: string, registered = false) {
  const manager = await createFixture(`external_${suffix}`);
  await migratorPool.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
    [manager.user.id],
  );
  const credentialKey = "b5-placeholder-credential-key".repeat(2);
  const versionCipher = new ExternalToolCredentialCipher(credentialKey);
  // 撤销走生产管理仓储的批次撤销（同一撤销锁与审计）；版本写入与生产共用 insertExternalToolVersion。
  const adminTools = new PgExternalToolAdminRepository(
    adminControlPool,
    versionCipher,
    new ExternalToolDraftCredentialCipher(credentialKey),
  );
  const inputSchema = normalizeExternalToolSchema({
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  });
  const versionId = `external-${suffix}-v1`;
  const outsideVersionId = `external-${suffix}-v2`;
  const toolName = "http__b5_lookup";
  const draftId = `external-${suffix}-draft`;
  await migratorPool.query(
    `INSERT INTO external_tool_registration_drafts(draft_id,source,display_name,server_name,endpoint,timeout_ms,max_response_bytes,side_effect,idempotent,created_by,updated_by)
       VALUES($1,'mcp','测试外部工具','b5_lookup','https://tools.example.invalid/lookup',1000,512,'write',false,$2,$2)`,
    [draftId, manager.user.id],
  );
  externalToolFixtureDraftIds.add(draftId);
  let sequence = 0;
  for (const toolVersionId of [versionId, outsideVersionId]) {
    await withTransaction(adminControlPool, async (client) => {
      await client.query("SELECT set_config('app.user_id',$1,true)", [manager.user.id]);
      await insertExternalToolVersion(
        client,
        manager.user.id,
        validateExternalToolVersion({
          toolVersionId,
          source: "http",
          ...(registered
            ? {
                endpoint: "https://tools.example.invalid",
                httpMethod: "PATCH",
                httpSpec: {
                  format: 1,
                  method: "PATCH",
                  description: "测试外部工具",
                  pathTemplate: "/lookup/{id}",
                  parameters: [
                    { source: "fixed", location: "path", name: "id", type: "integer", value: 17 },
                  ],
                  auth: { kind: "bearer" },
                  resultPaths: ["data.status"],
                },
                resultPolicy: "content",
              }
            : { endpoint: "https://tools.example.invalid/lookup", httpMethod: "POST" }),
          modelToolName: toolName,
          remoteToolName: null,
          description: "测试外部工具",
          inputSchema: inputSchema.schema,
          inputSchemaDigest: inputSchema.digest,
          timeoutMs: 1000,
          maxResponseBytes: 512,
          sideEffect: "write",
          idempotent: false,
          credentialRef: "b5-placeholder-reference",
        }),
        "b5-placeholder-credential",
        versionCipher,
      );
    });
    const batchId = `${toolVersionId}-batch`;
    await migratorPool.query(
      `INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by)
         VALUES($1,$2,$3,$3::integer,'测试外部工具','http','b5_lookup','https://tools.example.invalid/lookup',$4)`,
      [batchId, draftId, ++sequence, manager.user.id],
    );
    await migratorPool.query(
      "INSERT INTO external_tool_publish_batch_versions(batch_id,tool_version_id) VALUES($1,$2)",
      [batchId, toolVersionId],
    );
  }
  const defaults = await readDefaultAgentRevision();
  if (defaults === undefined) throw new Error("默认 Agent Revision 不可见");
  const agents = new PgAgentDefinitionRepository(adminControlPool);
  const draft = await agents.createDraft({
    actorUserId: manager.user.id,
    id: `agent_external_${suffix}`,
    content: {
      ...defaults.content,
      tools: {
        mode: "configured",
        builtinTools: [],
        externalTools: [{ kind: "http", versionId }],
        clientTools: [],
        toolCallingMode: "native",
      },
    },
    revisionId: `agent_external_${suffix}_v1`,
    idempotencyKey: `external-${suffix}-draft`,
    expectedGeneration: 0,
  });
  await agents.publish({
    actorUserId: manager.user.id,
    definitionId: draft.definition.id,
    revisionId: draft.revision.id,
    idempotencyKey: `external-${suffix}-publish`,
    expectedGeneration: draft.definition.generation,
  });
  const thread = rehydrateThread(
    {
      ...manager.thread,
      id: threadId(`thread_external_${suffix}_bound`),
      agentDefinitionId: draft.definition.id,
    },
    manager.tenant,
    manager.user,
    manager.membership,
  );
  expect(await repositories.threads.create(manager.scope, thread)).toMatchObject({
    outcome: "created",
  });
  const workspace = createWorkspace({
    id: workspaceId(`workspace_external_${suffix}_bound`),
    thread,
    now: timestamp(4),
  });
  expect(await repositories.workspaces.create(manager.scope, workspace)).toEqual({
    outcome: "created",
  });
  const run = createRun({ id: runId(`run_external_${suffix}_bound`), thread, now: timestamp(5) });
  expect(
    await new PgRunDispatchCreation(runtimePool).createQueuedRun({
      scope: manager.scope,
      thread,
      run,
      inputText: "执行外部工具",
      idempotency: { key: `external-${suffix}-run`, requestHash: sha256Digest("0".repeat(64)) },
    }),
  ).toMatchObject({ outcome: "created" });
  const scope = {
    tenantId: manager.scope.tenantId,
    threadId: thread.id,
    runId: run.id,
    rootRunId: run.id,
    workspaceId: workspace.id,
  };
  const worker = new PgExecutionPersistence(runtimePool);
  const claimed = await worker.claim({
    scope,
    workerId: `external-${suffix}`,
    leaseDurationMs: 120_000,
  });
  if (claimed.outcome !== "claimed") throw new Error(`外部工具测试领取失败：${claimed.outcome}`);
  const reader = new PgExternalToolSnapshotReader(
    workerCoordinatorPool,
    new ExternalToolCredentialDecryptor(credentialKey),
  );
  const call = {
    callId: `external-${suffix}-call`,
    toolName,
    toolVersionId: versionId,
    argsDigest: sha256Digest("a".repeat(64)),
  };
  const issue = async (toolVersionId = versionId) => {
    const unsigned = {
      schemaVersion: 1 as const,
      idempotencyKey: `external-${suffix}-started`,
      fence: claimed.fence,
      expectedAttemptVersion: 0,
      events: [
        {
          schemaVersion: 1 as const,
          kind: "agent_event" as const,
          sequence: 0,
          payload: { type: "tool.started" as const, callId: call.callId, name: toolName },
        },
      ],
      outbox: [],
      effectInvocation: { callId: call.callId, toolName },
    };
    expect(
      await worker.mutate({ ...unsigned, commandDigest: runtimeMutationDigest(unsigned) }),
    ).toMatchObject({ outcome: "applied" });
    const authorized = await worker.issueExternalEffectPermit({
      fence: claimed.fence,
      expectedAttemptVersion: 1,
      effect: "tool_execution",
      call: { ...call, toolVersionId },
      permitDurationMs: 60_000,
    });
    if (authorized.outcome !== "authorized")
      throw new Error(`外部工具测试许可失败：${authorized.outcome}`);
    return authorized.permit;
  };
  return {
    manager,
    adminTools,
    versionId,
    outsideVersionId,
    toolName,
    revokeVersion: (reason: string) =>
      adminTools
        .revokeBatch({
          adminSession: true,
          actorUserId: manager.user.id,
          batchId: `${versionId}-batch`,
          idempotencyKey: `${versionId}-revoke`,
          reason,
        })
        .then(() => undefined),
    worker,
    reader,
    fence: claimed.fence,
    attemptId: claimed.snapshot.attempt.attemptId,
    issue,
  };
}

async function waitForDatabaseBlocker(blockerPid: number): Promise<number> {
  for (let retry = 0; retry < 200; retry += 1) {
    const result = await administrativePool.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) LIMIT 1",
      [blockerPid],
    );
    if (result.rows[0]) return result.rows[0].pid;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("未观察到预期的 PostgreSQL 行锁等待");
}

interface IsolatedMigrationTarget {
  readonly pool: Pool;
  readonly connectionString: string;
  readonly context: {
    readonly runtimeRole: string;
    readonly migratorRole: string;
    readonly skillPublisherRole: string;
    readonly workerCoordinatorRole: string;
    readonly teamCoordinatorRole: string;
    readonly adminControlRole: string;
    readonly webhookDispatcherRole: string;
    readonly schema: string;
    readonly directory?: string;
  };
  readonly webhookDispatcherConnectionString: string;
  readonly runtimeConnectionString: string;
  close(): Promise<void>;
}

async function createIsolatedMigrationTarget(
  suffix: string,
  options: { readonly throughVersion?: number } = {},
): Promise<IsolatedMigrationTarget> {
  isolatedMigrationCounter += 1;
  const migrationDirectory =
    options.throughVersion === undefined
      ? undefined
      : await mkdtemp(join(tmpdir(), "hoox-isolated-migrations-through-"));
  const migrations = await loadMigrations();
  if (migrationDirectory !== undefined) {
    for (const migration of migrations.filter(
      (entry) => entry.version <= options.throughVersion!,
    )) {
      const prefix = String(migration.version).padStart(4, "0");
      for (const direction of ["up", "down"] as const) {
        await copyFile(
          join(sourceMigrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
          join(migrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
        );
      }
    }
  }
  const isolatedSuffix = `${process.pid}_${isolatedMigrationCounter}`;
  const isolatedRole = `it_mg_${isolatedSuffix}`;
  const isolatedPublisherRole = `it_pub_${isolatedSuffix}`;
  const isolatedCoordinatorRole = `it_coord_${isolatedSuffix}`;
  const isolatedTeamCoordinatorRole = `it_team_${isolatedSuffix}`;
  const isolatedAdminControlRole = `it_control_${isolatedSuffix}`;
  const isolatedWebhookDispatcherRole = `it_webhook_${isolatedSuffix}`;
  const isolatedRuntimeRole = `it_runtime_${isolatedSuffix}`;
  const password = randomBytes(24).toString("hex");
  const isolatedRuntimeUrl = new URL(runtimeDatabaseUrl);
  isolatedRuntimeUrl.username = isolatedRuntimeRole;
  isolatedRuntimeUrl.password = password;
  const isolatedWebhookDispatcherUrl = new URL(migrationDatabaseUrl);
  isolatedWebhookDispatcherUrl.username = isolatedWebhookDispatcherRole;
  isolatedWebhookDispatcherUrl.password = password;
  const isolatedSchema = `it_${suffix}_${isolatedSuffix}`;
  const url = new URL(migrationDatabaseUrl);
  url.username = isolatedRole;
  url.password = password;
  await administrativePool.query(
    `CREATE ROLE "${isolatedRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedRuntimeRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedPublisherRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedCoordinatorRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedTeamCoordinatorRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedAdminControlRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${isolatedWebhookDispatcherRole}" LOGIN PASSWORD '${password}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     GRANT CONNECT ON DATABASE "${databaseName}" TO "${isolatedRole}", "${isolatedRuntimeRole}", "${isolatedPublisherRole}", "${isolatedCoordinatorRole}", "${isolatedTeamCoordinatorRole}", "${isolatedAdminControlRole}", "${isolatedWebhookDispatcherRole}";
     CREATE SCHEMA "${isolatedSchema}" AUTHORIZATION "${isolatedRole}"`,
  );
  await withTransaction(administrativePool, (client) =>
    bootstrapEvaluationRole(client, isolatedRuntimeRole),
  );
  const pool = createPostgresPool({
    connectionString: url.toString(),
    schema: isolatedSchema,
    maxConnections: 2,
  });
  let closed = false;
  return {
    pool,
    connectionString: url.toString(),
    context: {
      runtimeRole: isolatedRuntimeRole,
      migratorRole: isolatedRole,
      skillPublisherRole: isolatedPublisherRole,
      workerCoordinatorRole: isolatedCoordinatorRole,
      teamCoordinatorRole: isolatedTeamCoordinatorRole,
      adminControlRole: isolatedAdminControlRole,
      webhookDispatcherRole: isolatedWebhookDispatcherRole,
      schema: isolatedSchema,
      ...(migrationDirectory === undefined ? {} : { directory: migrationDirectory }),
    },
    webhookDispatcherConnectionString: isolatedWebhookDispatcherUrl.toString(),
    runtimeConnectionString: isolatedRuntimeUrl.toString(),
    close: async () => {
      if (closed) return;
      closed = true;
      await pool.end();
      await administrativePool.query(
        `DROP SCHEMA "${isolatedSchema}" CASCADE;
         REVOKE "${evaluationRoleName(isolatedRuntimeRole)}" FROM "${isolatedRuntimeRole}";
         REVOKE CONNECT ON DATABASE "${databaseName}" FROM "${isolatedRole}", "${isolatedRuntimeRole}", "${isolatedPublisherRole}", "${isolatedCoordinatorRole}", "${isolatedTeamCoordinatorRole}", "${isolatedAdminControlRole}", "${isolatedWebhookDispatcherRole}";
         DROP ROLE "${isolatedWebhookDispatcherRole}";
         DROP ROLE "${isolatedAdminControlRole}";
         DROP ROLE "${isolatedTeamCoordinatorRole}";
         DROP ROLE "${isolatedCoordinatorRole}";
         DROP ROLE "${isolatedPublisherRole}";
         DROP ROLE "${isolatedRole}";
         DROP ROLE "${evaluationRoleName(isolatedRuntimeRole)}";
         DROP ROLE "${isolatedRuntimeRole}"`,
      );
      if (migrationDirectory !== undefined)
        await rm(migrationDirectory, { recursive: true, force: true });
    },
  };
}

beforeAll(async () => {
  migrationContract = await loadPostgreSqlMigrationContract();
  administrativePool = createPostgresPool({
    connectionString: bootstrapDatabaseUrl,
    maxConnections: 2,
  });
  await administrativePool.query(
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
     GRANT CONNECT ON DATABASE "${databaseName}" TO "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
     CREATE SCHEMA "${schema}" AUTHORIZATION "${migratorRole}"`,
  );
  migratorCreated = true;
  schemaCreated = true;
  const existingEvaluationRole = await administrativePool.query(
    "SELECT 1 FROM pg_roles WHERE rolname=$1",
    [evaluationRoleName(runtimeRole)],
  );
  evaluationRoleCreated = existingEvaluationRole.rowCount === 0;
  if (evaluationRoleCreated) {
    await withTransaction(administrativePool, (client) =>
      bootstrapEvaluationRole(client, runtimeRole),
    );
  }
  migratorPool = createPostgresPool({
    connectionString: testMigrationUrl.toString(),
    schema,
    maxConnections: 4,
  });
  runtimePool = createPostgresPool({
    connectionString: runtimeDatabaseUrl,
    schema,
    maxConnections: 8,
  });
  workerCoordinatorPool = createPostgresPool({
    connectionString: workerCoordinatorDatabaseUrl.toString(),
    schema,
    maxConnections: 4,
  });
  teamCoordinatorPool = createPostgresPool({
    connectionString: teamCoordinatorDatabaseUrl.toString(),
    schema,
    maxConnections: 4,
  });
  adminControlPool = createPostgresPool({
    connectionString: adminControlDatabaseUrl.toString(),
    schema,
    maxConnections: 4,
  });
  const concurrent = await Promise.all([
    migrateUpWithReport(migratorPool, migrationSecurity),
    migrateUpWithReport(migratorPool, migrationSecurity),
  ]);
  expect(concurrent.map(({ appliedCount }) => appliedCount).sort((a, b) => a - b)).toEqual([
    0,
    concurrent[0].records.length,
  ]);
  concurrentMigrationVersions = concurrent.flatMap(({ records }) =>
    records.map((record) => record.version),
  );
  repositories = new PgCoreRepositories(runtimePool);
});

afterAll(async () => {
  if (runtimePool !== undefined) await runtimePool.end();
  if (workerCoordinatorPool !== undefined) await workerCoordinatorPool.end();
  if (teamCoordinatorPool !== undefined) await teamCoordinatorPool.end();
  if (adminControlPool !== undefined) await adminControlPool.end();
  if (migratorPool !== undefined) await migratorPool.end();
  if (!schema.startsWith(`it_${process.pid}_`)) throw new Error("拒绝删除非测试 Schema");
  if (schemaCreated) await administrativePool.query(`DROP SCHEMA "${schema}" CASCADE`);
  if (migratorCreated) {
    await administrativePool.query(
      `${evaluationRoleCreated ? `REVOKE "${evaluationRoleName(runtimeRole)}" FROM "${runtimeRole}"; DROP ROLE "${evaluationRoleName(runtimeRole)}";` : ""}
       REVOKE CONNECT ON DATABASE "${databaseName}" FROM "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
       DROP ROLE "${adminControlRole}";
       DROP ROLE "${teamCoordinatorRole}";
       DROP ROLE "${workerCoordinatorRole}";
       DROP ROLE "${skillPublisherRole}";
       DROP ROLE "${migratorRole}"`,
    );
  }
  if (administrativePool !== undefined) await administrativePool.end();
});

function webhookSecret(tag: string) {
  return { version: 1 as const, nonce: `n_${tag}`, ciphertext: `c_${tag}`, authTag: `t_${tag}` };
}

async function asTenant<T>(
  pool: Pool,
  tenant: string,
  user: string,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTenantTransaction(pool, { tenantId: tenant, userId: user }, operation);
}

async function agentLifecycleFixture(suffix: string) {
  const target = await createIsolatedMigrationTarget(suffix);
  const { schema, adminControlRole } = target.context;
  const controlUrl = new URL(target.connectionString);
  controlUrl.username = adminControlRole;
  const adminControlPool = createPostgresPool({ connectionString: controlUrl.toString(), schema });
  const runtimePool = createPostgresPool({
    connectionString: target.runtimeConnectionString,
    schema,
  });
  onTestFinished(async () => {
    await Promise.all([adminControlPool.end(), runtimePool.end()]);
    await target.close();
  });
  const migrations = await migrateUp(target.pool, target.context);
  const repositories = new PgCoreRepositories(runtimePool);
  return {
    migrationTarget: target,
    migrations,
    schema,
    adminControlRole,
    adminControlPool,
    runtimePool,
    repositories,
  };
}

async function webhookIsolatedPools(target: IsolatedMigrationTarget) {
  const teamUrl = new URL(target.webhookDispatcherConnectionString);
  teamUrl.username = target.context.teamCoordinatorRole;
  const pools = {
    dispatcher: createPostgresPool({
      connectionString: target.webhookDispatcherConnectionString,
      schema: target.context.schema,
      maxConnections: 2,
    }),
    runtime: createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
      maxConnections: 2,
    }),
    team: createPostgresPool({
      connectionString: teamUrl.toString(),
      schema: target.context.schema,
      maxConnections: 1,
    }),
  };
  return {
    ...pools,
    close: async () => {
      await Promise.all([pools.dispatcher.end(), pools.runtime.end(), pools.team.end()]);
    },
  };
}

async function seedWebhookTenant(target: IsolatedMigrationTarget, label: string) {
  const tenant = tenantId(`tenant_webhook_${label}_${process.pid}`);
  const user = userId(`user_webhook_${label}_${process.pid}`);
  await administrativePool.query(
    `INSERT INTO "${target.context.schema}".app_users(id,created_at) VALUES($1,clock_timestamp())`,
    [user],
  );
  await administrativePool.query(
    `INSERT INTO "${target.context.schema}".tenants(id,kind,owner_user_id,created_at) VALUES($1,'personal',$2,clock_timestamp())`,
    [tenant, user],
  );
  await administrativePool.query(
    `INSERT INTO "${target.context.schema}".memberships(tenant_id,id,user_id,role,status,created_at)
     VALUES($1,$2,$3,'owner','active',clock_timestamp())`,
    [tenant, `membership_${label}_${process.pid}`, user],
  );
  return { tenant, user };
}

async function seedWebhookRun(
  target: IsolatedMigrationTarget,
  tenant: string,
  user: string,
  runId: string,
  origin: "normal" | "evaluation" = "normal",
) {
  const threadId = `thread_${runId}`;
  await administrativePool.query(
    `INSERT INTO "${target.context.schema}".threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,created_at,updated_at)
     VALUES($1,$2,$3,'Webhook fixture','active',$4,clock_timestamp(),clock_timestamp())`,
    [tenant, threadId, user, origin === "evaluation"],
  );
  await administrativePool.query(
    `INSERT INTO "${target.context.schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
     VALUES($1,$2,$3,'succeeded',clock_timestamp(),clock_timestamp(),$4)`,
    [tenant, runId, threadId, origin],
  );
}

describe("PostgreSQL 迁移与强权限边界", () => {
  it("共享连接池在默认和隔离 schema 下都关闭 JIT", async () => {
    for (const pool of [administrativePool, adminControlPool, runtimePool]) {
      expect((await pool.query("SHOW jit")).rows).toEqual([{ jit: "off" }]);
    }
    expect((await adminControlPool.query("SHOW search_path")).rows).toEqual([
      { search_path: schema },
    ]);
  });

  it("追加迁移删除退役连续性表，保留回填明细与指标权限", async () => {
    const target = await createIsolatedMigrationTarget("thread_continuity_schema_retirement");
    const previous = await mkdtemp(join(tmpdir(), "hoox-thread-continuity-retirement-"));
    try {
      const migrations = await loadMigrations();
      const cutoff = 78;
      for (const migration of migrations.filter((item) => item.version <= cutoff)) {
        const prefix = String(migration.version).padStart(4, "0");
        for (const direction of ["up", "down"] as const) {
          await copyFile(
            join(sourceMigrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
            join(previous, `${prefix}_${migration.name}.${direction}.sql`),
          );
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: previous });
      // 模拟旧版本遗留授权，确认退役后对象自身被删除而非仅撤权。
      await target.pool.query(`
        GRANT SELECT, INSERT ON TABLE thread_context_legacy_anchors,
          thread_context_legacy_backfill_items, tenant_thread_continuity_policies,
          thread_continuity_profiles TO "${target.context.runtimeRole}";
      `);
      const upgraded = await migrateUpWithReport(target.pool, target.context);
      const applied = upgraded.records.filter((record) => record.version > cutoff);
      expect(upgraded.appliedCount).toBe(migrations.filter((item) => item.version > cutoff).length);
      expect(applied).toContainEqual(expect.objectContaining({ version: 79 }));
      const state = await target.pool.query<{ name: string; present: boolean }>(
        `SELECT name, to_regclass(format('%I.%I', current_schema(), name)) IS NOT NULL AS present
           FROM unnest($1::text[]) WITH ORDINALITY AS tables(name, ordinal)
          ORDER BY ordinal`,
        [
          [
            "tenant_thread_continuity_policies",
            "thread_context_legacy_anchors",
            "thread_continuity_profiles",
            "thread_context_legacy_backfill_items",
            "thread_continuity_metric_observations",
          ],
        ],
      );
      expect(state.rows).toEqual([
        { name: "tenant_thread_continuity_policies", present: false },
        { name: "thread_context_legacy_anchors", present: false },
        { name: "thread_continuity_profiles", present: false },
        { name: "thread_context_legacy_backfill_items", present: true },
        { name: "thread_continuity_metric_observations", present: true },
      ]);
      const grants = await target.pool.query(
        `SELECT has_table_privilege($1, 'thread_context_legacy_backfill_items', 'SELECT') AS backfill_read,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'SELECT') AS metric_read,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'INSERT') AS metric_write`,
        [target.context.runtimeRole],
      );
      expect(grants.rows[0]).toEqual({
        backfill_read: false,
        metric_read: true,
        metric_write: true,
      });
      await expect(migrateUpWithReport(target.pool, target.context)).resolves.toEqual({
        records: upgraded.records,
        appliedCount: 0,
      });
    } finally {
      await target.close();
      await rm(previous, { recursive: true, force: true });
    }
  });

  it("退役迁移回退重建空结构并可再次升级", async () => {
    const target = await createIsolatedMigrationTarget("thread_continuity_retirement_replay");
    try {
      await migrateUp(target.pool, target.context);
      const rolledBack = await migrateDown(target.pool, {
        ...target.context,
        targetVersion: 78,
        allowDestructive: true,
        environment: "test",
      });
      expect(rolledBack.at(-1)?.version).toBe(78);
      const restored = await target.pool.query(
        `SELECT (SELECT count(*)::text FROM tenant_thread_continuity_policies) AS policies,
                (SELECT count(*)::text FROM thread_context_legacy_anchors) AS anchors,
                (SELECT count(*)::text FROM thread_continuity_profiles) AS profiles`,
      );
      expect(restored.rows[0]).toEqual({ policies: "0", anchors: "0", profiles: "0" });
      const downAcl = await target.pool.query(
        `SELECT has_table_privilege($1, 'tenant_thread_continuity_policies', 'SELECT') AS policy_read,
                has_table_privilege($1, 'thread_context_legacy_anchors', 'SELECT') AS anchor_read,
                has_table_privilege($1, 'thread_continuity_profiles', 'INSERT') AS profile_write,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'SELECT') AS metric_read,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'INSERT') AS metric_write,
                (SELECT NOT convalidated FROM pg_constraint
                  WHERE conname = 'thread_context_legacy_backfill_items_tenant_id_anchor_id_fkey'
                    AND connamespace = current_schema()::regnamespace) AS backfill_fk_not_validated`,
        [target.context.runtimeRole],
      );
      expect(downAcl.rows[0]).toEqual({
        policy_read: true,
        anchor_read: false,
        profile_write: true,
        metric_read: true,
        metric_write: true,
        backfill_fk_not_validated: true,
      });

      const replayed = await migrateUp(target.pool, target.context);
      expect(replayed).toContainEqual(expect.objectContaining({ version: 79 }));
      const afterReplay = await target.pool.query(
        `SELECT to_regclass(format('%I.tenant_thread_continuity_policies', current_schema())) IS NULL AS policies_absent,
                to_regclass(format('%I.thread_context_legacy_anchors', current_schema())) IS NULL AS anchors_absent,
                to_regclass(format('%I.thread_continuity_profiles', current_schema())) IS NULL AS profiles_absent,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'SELECT') AS metric_read,
                has_table_privilege($1, 'thread_continuity_metric_observations', 'INSERT') AS metric_write`,
        [target.context.runtimeRole],
      );
      expect(afterReplay.rows[0]).toEqual({
        policies_absent: true,
        anchors_absent: true,
        profiles_absent: true,
        metric_read: true,
        metric_write: true,
      });
    } finally {
      await target.close();
    }
  });

  it("追加迁移删除孤立资源与交付表，保留资源目录的授权", async () => {
    const target = await createIsolatedMigrationTarget("orphan_resource_delivery_tables");
    const previous = await mkdtemp(join(tmpdir(), "hoox-orphan-resource-delivery-"));
    try {
      const migrations = await loadMigrations();
      const cutoff = 82;
      for (const migration of migrations.filter((item) => item.version <= cutoff)) {
        const prefix = String(migration.version).padStart(4, "0");
        for (const direction of ["up", "down"] as const) {
          await copyFile(
            join(sourceMigrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
            join(previous, `${prefix}_${migration.name}.${direction}.sql`),
          );
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: previous });
      const upgraded = await migrateUpWithReport(target.pool, target.context);
      const applied = upgraded.records.filter((record) => record.version > cutoff);
      expect(upgraded.appliedCount).toBe(migrations.filter((item) => item.version > cutoff).length);
      expect(applied).toContainEqual(expect.objectContaining({ version: 83 }));
      const state = await target.pool.query<{ name: string; present: boolean }>(
        `SELECT name, to_regclass(format('%I.%I', current_schema(), name)) IS NOT NULL AS present
           FROM unnest($1::text[]) WITH ORDINALITY AS tables(name, ordinal)
          ORDER BY ordinal`,
        [
          [
            "resource_promotion_authorizations",
            "resource_promotion_idempotency",
            "artifact_deliverable_commands",
            "workspace_artifact_publication_intents",
            "resources",
            "resource_versions",
          ],
        ],
      );
      expect(state.rows).toEqual([
        { name: "resource_promotion_authorizations", present: false },
        { name: "resource_promotion_idempotency", present: false },
        { name: "artifact_deliverable_commands", present: false },
        { name: "workspace_artifact_publication_intents", present: false },
        { name: "resources", present: true },
        { name: "resource_versions", present: true },
      ]);
      const grants = await target.pool.query(
        `SELECT has_table_privilege($1, 'resources', 'SELECT') AS resource_read,
                has_table_privilege($1, 'resource_versions', 'INSERT') AS version_write`,
        [target.context.runtimeRole],
      );
      expect(grants.rows[0]).toEqual({ resource_read: true, version_write: true });
      await expect(migrateUpWithReport(target.pool, target.context)).resolves.toEqual({
        records: upgraded.records,
        appliedCount: 0,
      });
    } finally {
      await target.close();
      await rm(previous, { recursive: true, force: true });
    }
  });

  it("孤表删除迁移回退重建空结构并可再次升级", async () => {
    const target = await createIsolatedMigrationTarget("orphan_resource_delivery_replay");
    try {
      await migrateUp(target.pool, target.context);
      const rolledBack = await migrateDown(target.pool, {
        ...target.context,
        targetVersion: 82,
        allowDestructive: true,
        environment: "test",
      });
      expect(rolledBack.at(-1)?.version).toBe(82);
      const restored = await target.pool.query(
        `SELECT (SELECT count(*)::text FROM resource_promotion_authorizations) AS authorizations,
                (SELECT count(*)::text FROM resource_promotion_idempotency) AS idempotency,
                (SELECT count(*)::text FROM artifact_deliverable_commands) AS deliverables,
                (SELECT count(*)::text FROM workspace_artifact_publication_intents) AS intents`,
      );
      expect(restored.rows[0]).toEqual({
        authorizations: "0",
        idempotency: "0",
        deliverables: "0",
        intents: "0",
      });
      const replayed = await migrateUp(target.pool, target.context);
      expect(replayed).toContainEqual(expect.objectContaining({ version: 83 }));
      const afterReplay = await target.pool.query(
        `SELECT to_regclass(format('%I.resource_promotion_authorizations', current_schema())) IS NULL AS authorizations_absent,
                to_regclass(format('%I.resource_promotion_idempotency', current_schema())) IS NULL AS idempotency_absent,
                to_regclass(format('%I.artifact_deliverable_commands', current_schema())) IS NULL AS deliverables_absent,
                to_regclass(format('%I.workspace_artifact_publication_intents', current_schema())) IS NULL AS intents_absent`,
      );
      expect(afterReplay.rows[0]).toEqual({
        authorizations_absent: true,
        idempotency_absent: true,
        deliverables_absent: true,
        intents_absent: true,
      });
    } finally {
      await target.close();
    }
  });

  it.each([75, 77])("从迁移 %i 升级时删除退役连续性结构", async (cutoff) => {
    const target = await createIsolatedMigrationTarget("retired_thread_continuity");
    const previous = await mkdtemp(join(tmpdir(), "hoox-retired-thread-continuity-"));
    try {
      const migrations = await loadMigrations();
      for (const migration of migrations.filter((item) => item.version <= cutoff)) {
        const prefix = String(migration.version).padStart(4, "0");
        for (const direction of ["up", "down"] as const) {
          await copyFile(
            join(sourceMigrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
            join(previous, `${prefix}_${migration.name}.${direction}.sql`),
          );
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: previous });
      const upgraded = await migrateUpWithReport(target.pool, target.context);
      expect(upgraded.appliedCount).toBe(migrations.filter((item) => item.version > cutoff).length);
      expect(upgraded.records).toContainEqual(expect.objectContaining({ version: 79 }));
      const result = await target.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM unnest($1::text[]) AS tables(name)
          WHERE to_regclass(format('%I.%I', current_schema(), name)) IS NOT NULL`,
        [
          [
            "tenant_thread_continuity_policies",
            "thread_context_legacy_anchors",
            "thread_continuity_profiles",
          ],
        ],
      );
      expect(result.rows[0]?.count).toBe("0");
    } finally {
      await target.close();
      await rm(previous, { recursive: true, force: true });
    }
  });

  it("评测迁移核对 0048 列授权与 0050 升级、重复部署、锁超时和回退", async () => {
    const target = await createIsolatedMigrationTarget("creator_name_acl", { throughVersion: 78 });
    const legacyDirectory = await mkdtemp(join(tmpdir(), "hoox-migrations-before-0048-"));
    const cutoverDirectory = await mkdtemp(join(tmpdir(), "hoox-migrations-through-0050-"));
    try {
      const migrations = await loadMigrations(target.context);
      const expectedHead = migrations.map(({ version, name, checksum }) => ({
        version,
        name,
        checksum,
      }));
      for (const migration of migrations.filter((item) => item.version <= 47)) {
        const prefix = String(migration.version).padStart(4, "0");
        for (const direction of ["up", "down"] as const) {
          const fileName = `${prefix}_${migration.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, fileName), join(legacyDirectory, fileName));
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: legacyDirectory });
      await target.pool.query(
        `REVOKE SELECT(display_name) ON TABLE "${target.context.schema}".user_accounts FROM "${target.context.adminControlRole}"`,
      );

      await expect(migrateUp(target.pool, target.context)).resolves.toEqual(expectedHead);
      const privileges = await target.pool.query<{ display_name: boolean; email: boolean }>(
        `SELECT has_column_privilege($1,format('%I.user_accounts',$2::text),'display_name','SELECT') AS display_name,
                has_column_privilege($1,format('%I.user_accounts',$2::text),'email','SELECT') AS email`,
        [target.context.adminControlRole, target.context.schema],
      );
      expect(privileges.rows).toEqual([{ display_name: true, email: false }]);
      const verifyArtifactAccess = () =>
        target.pool.query(
          `SELECT has_table_privilege($1,format('%I.admin_evaluation_cell_artifacts',$3::text),'SELECT') AS detail_control,
                has_table_privilege($2,format('%I.admin_evaluation_cell_artifacts',$3::text),'SELECT') AS detail_runtime,
                has_table_privilege($1,format('%I.artifact_publications',$3::text),'SELECT') AS raw_control`,
          [target.context.adminControlRole, target.context.runtimeRole, target.context.schema],
        );
      await expect(verifyArtifactAccess()).resolves.toMatchObject({
        rows: [{ detail_control: true, detail_runtime: false, raw_control: false }],
      });
      await expect(migrateUp(target.pool, target.context)).resolves.toEqual(expectedHead);
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: 50,
          allowDestructive: true,
          environment: "test",
        }),
      ).resolves.toHaveLength(50);
      await expect(
        target.pool.query("SELECT to_regclass($1) AS projection", [
          `${target.context.schema}.admin_evaluation_cell_artifacts`,
        ]),
      ).resolves.toMatchObject({ rows: [{ projection: null }] });
      const verifyGatePolicy = (present: boolean) =>
        expect(
          target.pool.query(
            "SELECT EXISTS(SELECT FROM pg_policies WHERE schemaname=current_schema() AND policyname='agent_bound_gate_publication') AS present",
          ),
        ).resolves.toMatchObject({ rows: [{ present }] });
      await verifyGatePolicy(false);
      const rollBackTo48 = () =>
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: 48,
          allowDestructive: true,
          environment: "test",
        });
      const recordsThrough = (version: number) =>
        expectedHead.filter((record) => record.version <= version);
      await expect(rollBackTo48()).resolves.toEqual(recordsThrough(48));
      await verifyGatePolicy(true);
      for (const migration of migrations.filter((item) => item.version <= 50)) {
        const prefix = String(migration.version).padStart(4, "0");
        for (const direction of ["up", "down"] as const) {
          const fileName = `${prefix}_${migration.name}.${direction}.sql`;
          await copyFile(
            join(sourceMigrationDirectory, fileName),
            join(cutoverDirectory, fileName),
          );
        }
      }
      const cutover = { ...target.context, directory: cutoverDirectory };
      const limitedMigrator = createPostgresPool({
        connectionString: target.connectionString,
        schema: target.context.schema,
        statementTimeoutMs: 1_500,
      });
      try {
        await withTransaction(administrativePool, async (client) => {
          await client.query(
            `LOCK TABLE "${target.context.schema}".agent_definition_audits IN ACCESS EXCLUSIVE MODE`,
          );
          await expect(migrateUpWithReport(limitedMigrator, cutover)).rejects.toMatchObject({
            cause: { code: "57014" },
          });
        });
      } finally {
        await limitedMigrator.end();
      }
      await verifyGatePolicy(true);

      await expect(migrateUpWithReport(target.pool, cutover)).resolves.toEqual({
        records: recordsThrough(50),
        appliedCount: 2,
      });
      await verifyGatePolicy(false);
      await expect(migrateUpWithReport(target.pool, cutover)).resolves.toEqual({
        records: recordsThrough(50),
        appliedCount: 0,
      });
      await expect(rollBackTo48()).resolves.toEqual(recordsThrough(48));
      await verifyGatePolicy(true);
      await expect(migrateUp(target.pool, target.context)).resolves.toEqual(expectedHead);
      await expect(verifyArtifactAccess()).resolves.toMatchObject({
        rows: [{ detail_control: true, detail_runtime: false, raw_control: false }],
      });
    } finally {
      await rm(cutoverDirectory, { recursive: true, force: true });
      await rm(legacyDirectory, { recursive: true, force: true });
      await target.close();
    }
  });

  it("评测角色只允许 Runtime 显式切换，并拒绝危险属性、越权成员与权限继承", async () => {
    const runtime = `it_eval_${process.pid}_`.padEnd(63, "x");
    const evaluation = evaluationRoleName(runtime);
    const stranger = `it_eval_stranger_${process.pid}`;
    await administrativePool.query(`CREATE ROLE "${runtime}" NOLOGIN NOINHERIT;
      CREATE ROLE "${stranger}" NOLOGIN NOINHERIT`);
    try {
      await withTransaction(administrativePool, (client) =>
        bootstrapEvaluationRole(client, runtime),
      );
      await withTransaction(administrativePool, (client) =>
        bootstrapEvaluationRole(client, runtime),
      );
      const privileges = await administrativePool.query<{
        can_set: boolean;
        inherits: boolean;
        name: string;
      }>(
        `SELECT pg_has_role($1,$2,'SET') AS can_set,pg_has_role($1,$2,'USAGE') AS inherits,
          (CASE WHEN length($1::text)<=52 THEN $1::text ELSE left($1::text,43)||'_'||left(md5($1::text),8) END || '_evaluation') AS name`,
        [runtime, evaluation],
      );
      expect(privileges.rows).toEqual([{ can_set: true, inherits: false, name: evaluation }]);
      for (const [unsafe, restore] of [
        [`ALTER ROLE "${evaluation}" LOGIN`, `ALTER ROLE "${evaluation}" NOLOGIN`],
        [`ALTER ROLE "${evaluation}" INHERIT`, `ALTER ROLE "${evaluation}" NOINHERIT`],
        [`ALTER ROLE "${evaluation}" BYPASSRLS`, `ALTER ROLE "${evaluation}" NOBYPASSRLS`],
        [
          `GRANT "${evaluation}" TO "${runtime}" WITH INHERIT TRUE`,
          `GRANT "${evaluation}" TO "${runtime}" WITH INHERIT FALSE`,
        ],
        [
          `GRANT "${evaluation}" TO "${runtime}" WITH ADMIN TRUE`,
          `GRANT "${evaluation}" TO "${runtime}" WITH ADMIN FALSE`,
        ],
        [
          `GRANT "${evaluation}" TO "${runtime}" WITH SET FALSE`,
          `GRANT "${evaluation}" TO "${runtime}" WITH SET TRUE`,
        ],
        [`GRANT "${evaluation}" TO "${stranger}"`, `REVOKE "${evaluation}" FROM "${stranger}"`],
        [`GRANT "${stranger}" TO "${evaluation}"`, `REVOKE "${stranger}" FROM "${evaluation}"`],
      ] as const) {
        await administrativePool.query(unsafe);
        try {
          await expect(
            withTransaction(administrativePool, (client) =>
              assertEvaluationRoleSafe(client, runtime),
            ),
          ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
        } finally {
          await administrativePool.query(restore);
        }
      }
    } finally {
      await administrativePool.query(`DROP ROLE IF EXISTS "${evaluation}";
        DROP ROLE "${runtime}"; DROP ROLE "${stranger}"`);
    }
  });

  it("拒绝已有评测角色携带同库其他 Schema 的有效对象权限", async () => {
    const schema = `it_eval_sensitive_${process.pid}`;
    const target = await createIsolatedMigrationTarget("eval_cross_schema");
    try {
      await migrateUp(target.pool, target.context);
      const evaluation = evaluationRoleName(target.context.runtimeRole);
      await administrativePool.query(`CREATE SCHEMA "${schema}"; CREATE TABLE "${schema}".secret(value text);
        GRANT USAGE ON SCHEMA "${schema}" TO "${evaluation}";
        GRANT SELECT ON "${schema}".secret TO "${evaluation}"`);
      await expect(
        withTransaction(target.pool, (client) =>
          bootstrapRuntimeAccessOnClient(client, target.context),
        ),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    } finally {
      await administrativePool.query(`DROP SCHEMA "${schema}" CASCADE`);
      await target.close();
    }
  });

  it("拒绝评测角色及 PUBLIC 的大对象 SELECT 与 UPDATE 权限", async () => {
    const target = await createIsolatedMigrationTarget("eval_large_object");
    let largeObjectId: string | undefined;
    try {
      await migrateUp(target.pool, target.context);
      const evaluation = evaluationRoleName(target.context.runtimeRole);
      const created = await administrativePool.query<{ oid: string }>(
        "SELECT lo_create(0)::text AS oid",
      );
      largeObjectId = created.rows[0]?.oid;
      if (!largeObjectId) throw new Error("未创建测试大对象");
      for (const [privilege, grantee] of [
        ["SELECT", `"${evaluation}"`],
        ["UPDATE", `"${evaluation}"`],
        ["SELECT", "PUBLIC"],
        ["UPDATE", "PUBLIC"],
      ] as const) {
        await administrativePool.query(
          `GRANT ${privilege} ON LARGE OBJECT ${largeObjectId} TO ${grantee}`,
        );
        await expect(
          withTransaction(administrativePool, (client) =>
            assertEvaluationRoleSafe(client, target.context.runtimeRole),
          ),
        ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
        await administrativePool.query(
          `REVOKE ${privilege} ON LARGE OBJECT ${largeObjectId} FROM ${grantee}`,
        );
      }
    } finally {
      if (largeObjectId)
        await administrativePool.query("SELECT lo_unlink($1::oid)", [largeObjectId]);
      await target.close();
    }
  });

  it("在对象创建前拒绝全局及 Schema 局部默认 ACL", async () => {
    const target = await createIsolatedMigrationTarget("eval_default_acl");
    const futureSchema = `it_eval_future_${process.pid}_${isolatedMigrationCounter}`;
    let evaluation: string | undefined;
    try {
      await migrateUp(target.pool, target.context);
      evaluation = evaluationRoleName(target.context.runtimeRole);
      await administrativePool.query(
        `CREATE SCHEMA "${futureSchema}" AUTHORIZATION "${target.context.migratorRole}"`,
      );
      await expect(
        withTransaction(administrativePool, (client) =>
          assertEvaluationRoleSafe(client, target.context.runtimeRole),
        ),
      ).resolves.toBeUndefined();

      await administrativePool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           GRANT SELECT ON TABLES TO "${evaluation}"`,
      );
      await expect(
        withTransaction(administrativePool, (client) =>
          assertEvaluationRoleSafe(client, target.context.runtimeRole),
        ),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      await target.pool.query(`CREATE TABLE "${futureSchema}".future_global(value integer)`);
      await expect(
        target.pool.query<{ allowed: boolean }>(
          "SELECT has_table_privilege($1,$2,'SELECT') AS allowed",
          [evaluation, `${futureSchema}.future_global`],
        ),
      ).resolves.toMatchObject({ rows: [{ allowed: true }] });
      await administrativePool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           REVOKE SELECT ON TABLES FROM "${evaluation}"`,
      );

      await administrativePool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           IN SCHEMA "${futureSchema}" GRANT SELECT ON TABLES TO PUBLIC`,
      );
      await expect(
        withTransaction(administrativePool, (client) =>
          assertEvaluationRoleSafe(client, target.context.runtimeRole),
        ),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      await target.pool.query(`CREATE TABLE "${futureSchema}".future_public(value integer)`);
      await expect(
        target.pool.query<{ allowed: boolean }>(
          "SELECT has_table_privilege($1,$2,'SELECT') AS allowed",
          [evaluation, `${futureSchema}.future_public`],
        ),
      ).resolves.toMatchObject({ rows: [{ allowed: true }] });
    } finally {
      await administrativePool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           REVOKE SELECT ON TABLES FROM "${evaluation}";
         ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           REVOKE SELECT ON TABLES FROM PUBLIC;
         ALTER DEFAULT PRIVILEGES FOR ROLE "${target.context.migratorRole}"
           IN SCHEMA "${futureSchema}" REVOKE SELECT ON TABLES FROM PUBLIC;
         DROP SCHEMA IF EXISTS "${futureSchema}" CASCADE`,
      );
      await target.close();
    }
  });

  it("仅允许受控超级用户预置评测角色", async () => {
    const admin = `it_eval_admin_${process.pid}`;
    const runtime = `it_eval_runtime_${process.pid}`;
    const evaluation = evaluationRoleName(runtime);
    await administrativePool.query(`CREATE ROLE "${admin}" NOLOGIN CREATEROLE NOINHERIT;
      CREATE ROLE "${runtime}" NOLOGIN NOINHERIT`);
    try {
      await withTransaction(administrativePool, async (client) => {
        await client.query(`SET LOCAL ROLE "${admin}"`);
        await expect(bootstrapEvaluationRole(client, runtime)).rejects.toThrow(
          "受控 PostgreSQL 超级用户",
        );
      });
      const role = await administrativePool.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [
        evaluation,
      ]);
      expect(role.rowCount).toBe(0);
    } finally {
      await administrativePool.query(`DROP ROLE IF EXISTS "${evaluation}";
        DROP ROLE "${runtime}"; DROP ROLE "${admin}"`);
    }
  });

  it("迁移前置检查对缺失评测角色给出生产预置步骤", async () => {
    await expect(
      withTransaction(administrativePool, (client) =>
        assertEvaluationRoleSafe(client, `it_eval_missing_${process.pid}`),
      ),
    ).rejects.toThrow("先按生产数据库升级步骤预置评测角色");
  });

  it("迁移缺少派生评测角色时在任何 DDL 前指向生产预置入口", async () => {
    const target = await createIsolatedMigrationTarget("missing_evaluation_role");
    const evaluation = evaluationRoleName(target.context.runtimeRole);
    await administrativePool.query(`REVOKE "${evaluation}" FROM "${target.context.runtimeRole}";
      DROP ROLE "${evaluation}"`);
    try {
      await expect(migrateUp(target.pool, target.context)).rejects.toThrow(
        "pnpm db:evaluation-role:bootstrap",
      );
      const migrationTable = await target.pool.query<{ readonly exists: boolean }>(
        "SELECT to_regclass('runtime_schema_migrations') IS NOT NULL AS exists",
      );
      expect(migrationTable.rows[0]?.exists).toBe(false);
    } finally {
      await withTransaction(administrativePool, (client) =>
        bootstrapEvaluationRole(client, target.context.runtimeRole),
      );
      await target.close();
    }
  });

  it("评测 SET LOCAL ROLE 在提交、应用异常、SQL 错误与 stale 命令后不泄漏到池中下一事务", async () => {
    const target = await createIsolatedMigrationTarget("eval_pool");
    const pool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
      maxConnections: 1,
      preparedStatements: true,
    });
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("eval_pool", new PgCoreRepositories(pool));
      const identity = () =>
        withTransaction(pool, (client) =>
          client.query<{ pid: number; role: string; login: string }>(
            "SELECT pg_backend_pid() AS pid,current_user AS role,session_user AS login",
          ),
        );
      const original = (await identity()).rows;
      expect(original[0]).toMatchObject({
        role: target.context.runtimeRole,
        login: target.context.runtimeRole,
      });
      for (const outcome of ["commit", "application_error", "sql_error"] as const) {
        const transaction = withTenantTransaction(pool, fixture.scope, async (client) => {
          await setLocalEvaluationRole(client);
          const privileges = await client.query<{ safe: boolean }>(
            `SELECT NOT has_table_privilege(current_user,'external_tool_credentials','SELECT')
              AND NOT has_table_privilege(current_user,'agent_evaluation_cases','SELECT')
              AND NOT has_table_privilege(current_user,'runs','DELETE')
              AND NOT has_column_privilege(current_user,'run_agent_snapshots','content','UPDATE')
              AND NOT has_column_privilege(current_user,'threads','status','UPDATE')
              AND NOT has_column_privilege(current_user,'workspaces','current_revision_id','UPDATE')
              AND NOT has_column_privilege(current_user,'memberships','status','UPDATE') AS safe`,
          );
          expect(privileges.rows).toEqual([{ safe: true }]);
          for (let iteration = 0; iteration < 7; iteration++) {
            const identity = await client.query<{ role: string; login: string }>(
              "SELECT current_user AS role,session_user AS login,$1::text AS marker",
              ["role_cache"],
            );
            expect(identity.rows[0]).toMatchObject({
              role: evaluationRoleName(target.context.runtimeRole),
              login: target.context.runtimeRole,
            });
          }
          if (outcome === "application_error") throw new Error("测试应用异常");
          if (outcome === "sql_error") await client.query("SELECT 1/0");
        });
        if (outcome === "commit") await transaction;
        else await expect(transaction).rejects.toThrow();
        expect((await identity()).rows).toEqual(original);
      }
      await expect(
        new PgEvaluationCommand(pool).execute({
          ...fixture.scope,
          batchId: "missing_batch",
          token: "00000000-0000-0000-0000-000000000000",
          generation: "1",
          plannedRunId: "missing_run",
        }),
      ).resolves.toBe("stale");
      expect((await identity()).rows).toEqual(original);
      await expect(
        withTenantTransaction(pool, fixture.scope, (client) =>
          client.query("SELECT * FROM evaluation_run_command"),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      expect((await identity()).rows).toEqual(original);
    } finally {
      await pool.end();
      await target.close();
    }
  });

  it("评测策略不进入普通 custom/generic 计划，且可回滚重放", async () => {
    const target = await createIsolatedMigrationTarget("eval_plan", { throughVersion: 78 });
    const pool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
    });
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("eval_plan", new PgCoreRepositories(pool));
      interface PlanNode {
        readonly "Relation Name"?: string;
        readonly "Parent Relationship"?: string;
        readonly "Actual Loops": number;
        readonly "Actual Rows": number;
        readonly Plans?: readonly PlanNode[];
      }
      const evaluationNodes = (node: PlanNode): readonly PlanNode[] => {
        if (node["Relation Name"]?.startsWith("agent_evaluation_")) {
          return [node];
        }
        return (node.Plans ?? []).flatMap((child) => evaluationNodes(child));
      };
      const planningTimes = { isolated: [] as number[], runtime: [] as number[] };
      const assertFastPath = async (isolated = true) => {
        for (const scope of [fixture.scope, { tenantId: fixture.scope.tenantId }]) {
          for (const mode of ["force_custom_plan", "force_generic_plan"]) {
            await withTenantTransaction(pool, scope, async (client) => {
              await client.query("SELECT set_config('plan_cache_mode',$1,true)", [mode]);
              for (const batch of [undefined, "", "forged_batch"]) {
                if (batch !== undefined) {
                  await client.query("SELECT set_config('app.evaluation_batch',$1,true)", [batch]);
                }
                const statements = [
                  ["threads", "SELECT id FROM threads WHERE tenant_id=$1 AND id=$2"],
                  ["runs", "SELECT id FROM runs WHERE tenant_id=$1 AND thread_id=$2"],
                  [
                    "revisions",
                    "SELECT id FROM agent_revisions WHERE definition_id=$1 AND status=$2",
                  ],
                  ["definitions", "SELECT id FROM agent_definitions WHERE id=$1 AND status=$2"],
                  [
                    "snapshot_read",
                    "SELECT run_id FROM run_agent_snapshots WHERE tenant_id=$1 AND thread_id=$2",
                  ],
                  [
                    "snapshot",
                    `INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content)
                  SELECT t.tenant_id,t.id,t.id,d.id,r.id,r.content_digest,r.content FROM threads t
                  JOIN agent_definitions d ON d.id=t.agent_definition_id AND d.status='published'
                  JOIN agent_revisions r ON r.definition_id=d.id AND r.id=d.current_revision_id AND r.status='published'
                  WHERE t.tenant_id=$1 AND t.id=$2 RETURNING run_id`,
                  ],
                ] as const;
                for (const [name, statement] of statements) {
                  const values =
                    name === "revisions" || name === "definitions"
                      ? "'agent_default','published'"
                      : `'${fixture.scope.tenantId}','${fixture.thread.id}'`;
                  await client.query(`PREPARE eval_plan_${name}(text,text) AS ${statement}`);
                  try {
                    await client.query("SAVEPOINT evaluation_plan");
                    const plan = await client.query<{
                      "QUERY PLAN": readonly { Plan: PlanNode; "Planning Time": number }[];
                    }>(
                      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE eval_plan_${name}(${values})`,
                    );
                    const root = plan.rows[0]?.["QUERY PLAN"][0]?.Plan;
                    expect(root).toBeDefined();
                    if (!root) throw new Error("缺少执行计划");
                    expect(root["Actual Rows"]).toBeGreaterThan(0);
                    if (isolated)
                      expect(evaluationNodes(root), `${mode}/${name}/${batch ?? "unset"}`).toEqual(
                        [],
                      );
                    if (isolated)
                      expect(JSON.stringify(root)).not.toMatch(
                        /agent_evaluation_|evaluation_run_command|app\.evaluation_/u,
                      );
                    if (mode === "force_custom_plan" && name === "snapshot") {
                      const planning = plan.rows[0]?.["QUERY PLAN"][0]?.["Planning Time"];
                      if (planning !== undefined)
                        planningTimes[isolated ? "isolated" : "runtime"].push(planning);
                    }
                    await client.query("ROLLBACK TO SAVEPOINT evaluation_plan");
                    await client.query("RELEASE SAVEPOINT evaluation_plan");
                  } finally {
                    await client.query(`DEALLOCATE eval_plan_${name}`);
                  }
                }
              }
            });
          }
        }
      };
      await assertFastPath();
      const migration = (await loadMigrations(target.context)).find(
        (migration) => migration.name === "evaluation_role",
      );
      if (!migration) throw new Error("缺少评测策略迁移");
      await migrateDown(target.pool, {
        ...target.context,
        targetVersion: migration.version - 1,
        allowDestructive: true,
        environment: "test",
      });
      const restored = await target.pool.query<{ predicate: string }>(
        `SELECT pg_get_expr(polqual,polrelid) AS predicate FROM pg_policy
          WHERE polrelid='agent_revisions'::regclass AND polname='evaluation_revision_read'`,
      );
      expect(restored.rows[0]?.predicate).toContain("CASE");
      await expect(assertFastPath()).rejects.toThrow();
      await assertFastPath(false);
      await migrateUp(target.pool, target.context);
      await assertFastPath();
      const median = (values: readonly number[]) =>
        [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
      console.info(
        `快照 INSERT Planning Time 中位数(ms)：Runtime 策略=${median(planningTimes.runtime)} (n=${planningTimes.runtime.length})，专用评测角色=${median(planningTimes.isolated)} (n=${planningTimes.isolated.length})`,
      );
    } finally {
      await pool.end();
      await target.close();
    }
  });

  it("评测命令只授权租约的 planned Run，并拒绝伪造来源与快照", async () => {
    const { actor, repo, command, driver, sql, schema, runtimePool } = await evaluationFixture(
      "rls_scope",
      2,
    );
    await repo.saveSuite(actor, {
      id: "eval_rls_scope",
      definitionId: "agent_default",
      name: "命令范围",
      description: "",
      cases: ["first", "second"].map((id) => ({
        id,
        name: id,
        inputText: "输入",
        attachments: [],
        assertions: [],
      })),
    });
    await repo.startRun(actor, {
      id: "eval_rls_scope_batch",
      definitionId: "agent_default",
      suiteId: "eval_rls_scope",
      revisionId: "eval_revision_rls_scope",
      maxConcurrency: 2,
    });
    const first = await driver.claim();
    const second = await driver.claim();
    if (!first || !second) throw new Error("缺少并发评测租约");
    expect(await command.execute(first)).toBe("active");
    expect(await command.execute(second)).toBe("active");
    await sql.query(
      `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
       SELECT 'eval_revision_rls_other',definition_id,1003,'draft',content,content_digest,$1
         FROM "${schema}".agent_revisions WHERE id='eval_revision_rls_scope'`,
      [actor],
    );
    const scope = { tenantId: tenantId(first.tenantId), userId: userId(actor) };
    const inCommand = <Result>(action: (client: PoolClient) => Promise<Result>, lease = first) =>
      withTenantTransaction(runtimePool, scope, async (client) => {
        await setLocalEvaluationRole(client);
        await client.query(
          "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.evaluation_token',$2,true),set_config('app.evaluation_generation',$3,true)",
          [lease.batchId, lease.token, lease.generation],
        );
        return action(client);
      });
    await expect(
      withTenantTransaction(runtimePool, scope, async (client) => {
        await setLocalEvaluationRole(client);
        return client.query(
          `INSERT INTO worker_tenant_assignments(tenant_id,state,next_attempt_at)
           VALUES($1,'ready',clock_timestamp())`,
          [scope.tenantId],
        );
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      inCommand((client) =>
        client.query(
          `INSERT INTO worker_tenant_assignments(tenant_id,state,next_attempt_at)
           VALUES('other_tenant','ready',clock_timestamp())`,
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    for (const table of ["threads", "runs"] as const) {
      const statement = `SELECT id FROM ${table} WHERE id=ANY($1::text[]) ORDER BY id`;
      const ids = [first.plannedRunId, second.plannedRunId];
      expect(
        (
          await withTenantTransaction(runtimePool, scope, (client) =>
            client.query(statement, [ids]),
          )
        ).rows,
      ).toEqual([]);
      expect((await inCommand((client) => client.query(statement, [ids]))).rows).toEqual([
        { id: first.plannedRunId },
      ]);
      for (const lease of [
        { ...first, batchId: "another_batch" },
        { ...first, token: "00000000-0000-0000-0000-000000000000" },
        { ...first, generation: String(Number(first.generation) + 1) },
      ]) {
        expect((await inCommand((client) => client.query(statement, [ids]), lease)).rows).toEqual(
          [],
        );
      }
    }
    const snapshot = (
      await sql.query<{
        definition_id: string;
        revision_id: string;
        revision_digest: string;
        content: unknown;
      }>(
        `SELECT definition_id,revision_id,revision_digest,content FROM "${schema}".run_agent_snapshots WHERE run_id=$1`,
        [first.plannedRunId],
      )
    ).rows[0];
    if (!snapshot) throw new Error("缺少评测快照");
    const insertSnapshot = (
      client: PoolClient,
      id: string,
      revisionId: string,
      digest: string,
      content: unknown,
    ) =>
      client.query(
        `INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content)
       VALUES($1,$2,$2,$3,$4,$5,$6)`,
        [scope.tenantId, id, snapshot.definition_id, revisionId, digest, content],
      );
    for (const [id, revisionId, digest, content] of [
      [second.plannedRunId, snapshot.revision_id, snapshot.revision_digest, snapshot.content],
      [first.plannedRunId, "eval_revision_rls_other", snapshot.revision_digest, snapshot.content],
      [first.plannedRunId, snapshot.revision_id, "0".repeat(64), snapshot.content],
      [first.plannedRunId, snapshot.revision_id, snapshot.revision_digest, {}],
    ] as const) {
      await expect(
        inCommand((client) => insertSnapshot(client, id, revisionId, digest, content)),
      ).rejects.toMatchObject({ code: "42501" });
    }
    await sql.query(`DELETE FROM "${schema}".run_agent_snapshots WHERE run_id=$1`, [
      first.plannedRunId,
    ]);
    const alternateContent = { alternate: "已发布 B" };
    const alternateDigest = "b".repeat(64);
    await sql.query(
      `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
       VALUES('eval_revision_rls_published_b',$1,1004,'published',$2,$3,$4)`,
      [snapshot.definition_id, alternateContent, alternateDigest, actor],
    );
    await sql.query(
      `UPDATE "${schema}".agent_definitions SET status='published',current_revision_id='eval_revision_rls_published_b'
        WHERE id=$1`,
      [snapshot.definition_id],
    );
    await expect(
      inCommand((client) =>
        insertSnapshot(
          client,
          first.plannedRunId,
          "eval_revision_rls_published_b",
          alternateDigest,
          alternateContent,
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      inCommand((client) =>
        insertSnapshot(
          client,
          first.plannedRunId,
          snapshot.revision_id,
          snapshot.revision_digest,
          snapshot.content,
        ),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      inCommand((client) =>
        client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,created_at,updated_at)
       VALUES($1,'forged_evaluation_thread',$2,'伪造评测','active',true,now(),now())`,
          [scope.tenantId, actor],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      inCommand(
        (client) =>
          client.query(
            `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,agent_definition_id,created_at,updated_at)
             VALUES($1,$2,$3,'伪装普通 Thread','active',false,$4,now(),now())`,
            [scope.tenantId, second.plannedRunId, actor, snapshot.definition_id],
          ),
        second,
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      inCommand((client) =>
        client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
       VALUES($1,'forged_evaluation_run',$2,'queued','evaluation',now(),now())`,
          [scope.tenantId, first.plannedRunId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("评测正文列仅经身份投影开放，结果只允许追加写入", async () => {
    const { actor, repo, adminControlPool, sql, schema } = await evaluationFixture("acl", 1);
    await repo.saveSuite(actor, {
      id: "eval_acl",
      definitionId: "agent_default",
      name: "权限投影",
      description: "",
      cases: [
        {
          id: "eval_acl_case",
          name: "正文",
          inputText: "不得给 operator 的正文",
          attachments: [],
          assertions: [{ kind: "text_contains", value: "通过" }],
        },
      ],
    });
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
      [actor],
    );
    const suites = await repo.listSuites(actor, "agent_default");
    expect(suites[0]).toMatchObject({
      contentAccess: false,
      cases: [{ inputText: "", attachments: [], assertions: [] }],
    });
    await expect(
      repo.saveSuite(actor, {
        id: "eval_acl",
        definitionId: "agent_default",
        name: "权限投影",
        description: "operator 不得修改评测结构",
        reviewerModel: {
          mode: "pinned",
          providerKey: "attacker_provider",
          providerRevision: 99,
          modelId: "attacker_model",
        },
        reviewerRubric: "operator 不得写入的 rubric",
        cases: [],
      }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(repo.deleteSuite(actor, "agent_default", "eval_acl")).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='admin' WHERE user_id=$1`,
      [actor],
    );
    const unchanged = await repo.listSuites(actor, "agent_default");
    expect(unchanged[0]?.reviewerModel).toBeUndefined();
    expect(unchanged[0]?.reviewerRubric).toBeUndefined();
    expect(unchanged[0]).toMatchObject({
      cases: [
        {
          inputText: "不得给 operator 的正文",
          assertions: [{ kind: "text_contains", value: "通过" }],
        },
      ],
    });
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
      [actor],
    );
    await expect(
      withTransaction(adminControlPool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
        return client.query(
          `SELECT input_text FROM agent_evaluation_cases WHERE id='eval_acl_case'`,
        );
      }),
    ).rejects.toMatchObject({ code: "42501" });
    const resultPrivileges = await adminControlPool.query<{
      update_allowed: boolean;
      delete_allowed: boolean;
      case_snapshot_select: boolean;
      review_attempt_insert: boolean;
      review_attempt_update: boolean;
      review_attempt_delete: boolean;
      model_usage_insert: boolean;
      model_usage_update: boolean;
      model_usage_delete: boolean;
      review_result_insert: boolean;
      review_result_update: boolean;
      review_result_delete: boolean;
    }>(
      `SELECT has_table_privilege(current_user,'agent_evaluation_results','UPDATE') AS update_allowed,
              has_table_privilege(current_user,'agent_evaluation_results','DELETE') AS delete_allowed,
              has_column_privilege(current_user,'agent_evaluation_case_jobs','case_snapshot','SELECT') AS case_snapshot_select,
              has_table_privilege(current_user,'agent_evaluation_model_review_attempts','INSERT') AS review_attempt_insert,
              has_table_privilege(current_user,'agent_evaluation_model_review_attempts','UPDATE') AS review_attempt_update,
              has_table_privilege(current_user,'agent_evaluation_model_review_attempts','DELETE') AS review_attempt_delete,
              has_table_privilege(current_user,'agent_evaluation_model_usage','INSERT') AS model_usage_insert,
              has_table_privilege(current_user,'agent_evaluation_model_usage','UPDATE') AS model_usage_update,
              has_table_privilege(current_user,'agent_evaluation_model_usage','DELETE') AS model_usage_delete,
              has_table_privilege(current_user,'agent_evaluation_model_review_results','INSERT') AS review_result_insert,
              has_table_privilege(current_user,'agent_evaluation_model_review_results','UPDATE') AS review_result_update,
              has_table_privilege(current_user,'agent_evaluation_model_review_results','DELETE') AS review_result_delete`,
    );
    expect(resultPrivileges.rows[0]).toEqual({
      update_allowed: false,
      delete_allowed: false,
      case_snapshot_select: false,
      review_attempt_insert: true,
      review_attempt_update: false,
      review_attempt_delete: false,
      model_usage_insert: true,
      model_usage_update: false,
      model_usage_delete: false,
      review_result_insert: true,
      review_result_update: false,
      review_result_delete: false,
    });
  });

  it("评测集保存后用例保持创建顺序", async () => {
    const { actor, repo } = await evaluationFixture("case_order", 1);
    // 标识按字典序倒排，创建时间并列时会暴露为反序。
    const cases = ["c", "b", "a"].map((key) => ({
      id: `eval_order_${key}`,
      name: `用例 ${key}`,
      inputText: "正文",
      attachments: [],
      assertions: [{ kind: "text_contains" as const, value: "完成" }],
    }));
    const suite = {
      id: "eval_order",
      definitionId: "agent_default",
      name: "顺序",
      description: "",
      cases,
    };
    const names = async () =>
      (await repo.listSuites(actor, "agent_default"))
        .find((item) => item.id === suite.id)
        ?.cases.map((item) => item.id);
    await repo.saveSuite(actor, suite);
    expect(await names()).toEqual(cases.map((item) => item.id));
    await repo.saveSuite(actor, suite);
    expect(await names()).toEqual(cases.map((item) => item.id));
  });

  it("逐批添加的用例按提交顺序列出，翻页与结果矩阵一致", async () => {
    const { actor, repo, adminControlPool } = await evaluationFixture("case_sequence", 1);
    const revisionId = (
      await new PgAgentDefinitionRepository(adminControlPool).listRevisions(actor, "agent_default")
    )?.definition.currentRevisionId;
    if (!revisionId) throw new Error("缺少已发布版本");
    const suite = await repo.independent.createSuite(actor, { name: "提交顺序", description: "" });
    const add = (version: number, names: readonly string[]) =>
      repo.independent.updateCases(actor, suite.suiteId, {
        expectedContentVersion: version,
        operations: names.map((name) => ({
          op: "add" as const,
          value: { name, inputText: "合成输入", assertions: [], attachments: [] },
        })),
      });
    const names = Array.from({ length: 9 }, (_, index) => `用例 ${index + 1}`);
    const first = await add(suite.contentVersion, names.slice(0, 6));
    const second = await add(first.contentVersion, names.slice(6));
    const caseIds = [...first.changedCaseIds, ...second.changedCaseIds];
    // 修改用例不改变它的位置。
    const updated = await repo.independent.updateCases(actor, suite.suiteId, {
      expectedContentVersion: second.contentVersion,
      operations: [{ op: "update", caseId: caseIds[0] ?? "", changes: { inputText: "改过" } }],
    });

    const listed: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await repo.independent.listCases(actor, suite.suiteId, {
        limit: 4,
        ...(cursor ? { cursor } : {}),
      });
      listed.push(...page.items.map((item) => item.caseId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(listed).toEqual(caseIds);

    await repo.launchBatches(
      actor,
      suite.suiteId,
      {
        expectedContentVersion: updated.contentVersion,
        targets: [{ definitionId: "agent_default", revisionId }],
        maxConcurrency: 1,
      },
      "case-sequence-launch",
    );
    const rows: string[] = [];
    cursor = undefined;
    do {
      const matrix = await repo.getMatrix(actor, suite.suiteId, {
        limit: 4,
        ...(cursor ? { cursor } : {}),
      });
      rows.push(...matrix.rows.map((row) => row.caseId));
      cursor = matrix.nextCursor;
    } while (cursor);
    expect(rows).toEqual(caseIds);
  });

  it("评测身份失效仍可取消和清理，且用例版本固定并校验路径归属", async () => {
    const { actor, repo, command, driver, sql, schema } = await evaluationFixture("revoked", 1);
    const suite = {
      id: "eval_revoked",
      definitionId: "agent_default",
      name: "固定版本",
      description: "",
      cases: [
        {
          id: "eval_revoked_case",
          name: "待运行",
          inputText: "原正文",
          attachments: [],
          assertions: [{ kind: "text_contains" as const, value: "完成" }],
        },
      ],
    };
    await repo.saveSuite(actor, suite);
    await sql.query(`UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id=$1`, [
      actor,
    ]);
    await expect(
      repo.startRun(actor, {
        id: "eval_disabled_account",
        definitionId: "agent_default",
        suiteId: suite.id,
        revisionId: "eval_revision_revoked",
        maxConcurrency: 1,
      }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await sql.query(`UPDATE "${schema}".user_accounts SET status='active' WHERE user_id=$1`, [
      actor,
    ]);
    expect(await repo.deleteSuite(actor, "agent_other", suite.id)).toBe(false);
    await expect(
      repo.startRun(actor, {
        id: "eval_wrong_agent",
        definitionId: "agent_other",
        suiteId: suite.id,
        revisionId: "eval_revision_revoked",
        maxConcurrency: 1,
      }),
    ).resolves.toBeUndefined();
    await repo.startRun(actor, {
      id: "eval_revoked_batch",
      definitionId: "agent_default",
      suiteId: suite.id,
      revisionId: "eval_revision_revoked",
      maxConcurrency: 1,
    });
    const lease = await driver.claim();
    if (!lease) throw new Error("缺少评测租约");
    expect(await command.execute(lease)).toBe("active");
    const snapshot = await sql.query<{ suite_version: string; content_version: string }>(
      `SELECT batch.suite_version::text,suite.content_version::text
         FROM "${schema}".agent_evaluation_runs batch
         JOIN "${schema}".agent_evaluation_suites suite ON suite.id=batch.suite_id
        WHERE batch.id='eval_revoked_batch'`,
    );
    expect(snapshot.rows[0]).toEqual({ suite_version: "1", content_version: "1" });

    await repo.independent.updateCases(actor, suite.id, {
      expectedContentVersion: 1,
      operations: [
        { op: "update", caseId: "eval_revoked_case", changes: { inputText: "更新后正文" } },
      ],
    });
    const changed = await sql.query<{ suite_version: string; content_version: string }>(
      `SELECT batch.suite_version::text,suite.content_version::text
         FROM "${schema}".agent_evaluation_runs batch
         JOIN "${schema}".agent_evaluation_suites suite ON suite.id=batch.suite_id
        WHERE batch.id='eval_revoked_batch'`,
    );
    expect(changed.rows[0]).toEqual({ suite_version: "1", content_version: "2" });

    await sql.query(`UPDATE "${schema}".memberships SET status='revoked' WHERE user_id=$1`, [
      actor,
    ]);
    await sql.query(`UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id=$1`, [
      actor,
    ]);
    expect(await repo.cancelIndependentBatch(actor, suite.id, "eval_revoked_batch")).toMatchObject({
      cancellation: "requested",
    });
    await sql.query(`UPDATE "${schema}".user_accounts SET status='active' WHERE user_id=$1`, [
      actor,
    ]);
    await driver.process(lease);
    expect(await command.execute(lease)).toBe("stale");
    expect(await repo.getBatch(actor, suite.id, "eval_revoked_batch")).toMatchObject({
      status: "cancelled",
      cancelledCases: 1,
    });
    await expect(
      repo.getBatchCase(actor, {
        suiteId: suite.id,
        batchId: "eval_revoked_batch",
        caseId: "eval_revoked_case",
      }),
    ).resolves.toMatchObject({
      outcome: "cancelled",
      assertions: [{ outcome: "unknown", reasonCode: "case_cancelled" }],
    });
    expect(
      (await sql.query(`SELECT status FROM "${schema}".runs WHERE id=$1`, [lease.plannedRunId]))
        .rows,
    ).toEqual([{ status: "cancelled" }]);
  });

  it("评测调度：并发占位、取消和租约换代重放不复制 Run", async () => {
    const { actor, repo, command, driver, sql, schema, adminControlPool, repositories } =
      await evaluationFixture("limits", 1);
    const makeSuite = async (id: string, count: number) =>
      repo.saveSuite(actor, {
        id,
        definitionId: "agent_default",
        description: "",
        name: id,
        cases: Array.from({ length: count }, (_, i) => ({
          id: `${id}_${i}`,
          name: "测试",
          inputText: "输入",
          attachments: [],
          assertions: [],
        })),
      });
    await makeSuite("eval_limits", 2);
    await makeSuite("eval_more", 1);
    const start = (id: string, suiteId: string) =>
      repo.startRun(actor, {
        id,
        definitionId: "agent_default",
        suiteId,
        revisionId: "eval_revision_limits",
        maxConcurrency: 1,
      });
    await start("eval_batch", "eval_limits");
    await start("eval_batch2", "eval_more");
    const pendingQueue = await adminControlPool.query(
      "SELECT batch_id,case_id,status FROM admin_evaluation_queue ORDER BY batch_id,case_id",
    );
    const rawJobs = await sql.query(
      `SELECT evaluation_run_id,status FROM "${schema}".agent_evaluation_case_jobs ORDER BY evaluation_run_id,case_id`,
    );
    expect(rawJobs.rows, JSON.stringify(pendingQueue.rows)).toHaveLength(3);
    expect(pendingQueue.rows).toHaveLength(3);
    const claims = await Promise.all([driver.claim(), driver.claim(), driver.claim()]);
    const leases = claims.filter((l) => l !== undefined);
    expect(leases).toHaveLength(1);
    const first = leases[0];
    if (!first) throw new Error("缺少首个租约");
    expect(first.batchId).toBe("eval_batch");
    expect(await command.execute({ ...first, userId: "another_user" })).toBe("stale");
    expect(await command.execute({ ...first, tenantId: "other_tenant" })).toBe("stale");
    expect(await command.execute(first)).toBe("active");
    await sql.query(
      `UPDATE "${schema}".agent_evaluation_case_jobs SET lease_until=now()-interval '1 second' WHERE claim_token=$1`,
      [first.token],
    );
    const retry = await driver.claim();
    expect(retry?.plannedRunId).toBe(first.plannedRunId);
    if (!retry) throw new Error("未重领");
    expect(retry.token !== first.token).toBe(true);
    expect(Number(retry.generation)).toBe(Number(first.generation) + 1);
    expect(await command.execute(first)).toBe("stale");
    // 模拟旧执行者在失去租约后才收到失败响应，不能结算新一代的任务。
    const late = new PgEvaluationDriver(
      adminControlPool,
      async () => "failed",
      async () => {
        throw new Error("不读取正文");
      },
      { globalLimit: 1, leaseMs: 30000, pollMs: 60000 },
    );
    await late.process(first);
    expect((await repo.getBatch(actor, "eval_limits", first.batchId)).failedCases).toBe(0);
    await driver.process(retry);
    const snapshot = await sql.query(
      `SELECT t.is_evaluation,s.revision_id,r.origin FROM "${schema}".runs r JOIN "${schema}".threads t ON t.tenant_id=r.tenant_id AND t.id=r.thread_id JOIN "${schema}".run_agent_snapshots s ON s.run_id=r.id WHERE r.id=$1`,
      [first.plannedRunId],
    );
    expect(snapshot.rows).toEqual([
      { is_evaluation: true, revision_id: "eval_revision_limits", origin: "evaluation" },
    ]);
    expect(
      (
        await sql.query(`SELECT 1 FROM "${schema}".run_playground_mocks WHERE run_id=$1`, [
          first.plannedRunId,
        ])
      ).rowCount,
    ).toBe(0);
    expect(
      await repositories.runs.get(
        { tenantId: tenantId(first.tenantId), userId: userId(actor) },
        runId(first.plannedRunId),
      ),
    ).toBeUndefined();
    // 排队原因：只有用户执行名额确实占满、且本批没有 Run 在执行时才给出。
    const waitReason = async (suiteId: string, viewer = actor) =>
      (await repo.listBatches(viewer, suiteId, {})).items[0]?.waitReason;
    const runStatus = (status: string) =>
      sql.query(`UPDATE "${schema}".runs SET status=$2 WHERE id=$1`, [first.plannedRunId, status]);
    const control = new PgAdminControlRepository(
      adminControlPool,
      new ModelProviderCredentialCipher("placeholder-test-key-at-least-32-characters"),
    );
    const publishUserLimit = async (limit: number) =>
      control.saveRuntimeSettingsConfiguration({
        actorUserId: actor,
        idempotencyKey: `eval-wait-limit-${limit}`,
        requestDigest: String(limit).repeat(64),
        command: {
          expectedGeneration: await control.generation(actor),
          workerMaxConcurrentRuns: 7,
          userMaxConcurrentRunsPerTenant: limit,
          compactionSoftLimitPercent: 90,
          compactionTargetPercent: 65,
          compactionRecentUserTokens: 2048,
          compactionMaxOutputTokens: 1024,
          compactionTimeoutMs: 45000,
          reason: "评测排队原因",
        },
      });
    // 尚未发布运行设置时原因未知。
    await runStatus("running");
    expect(await waitReason("eval_more")).toBeUndefined();
    // 此时用户空间里执行中的是夹具自带的 Run 与本批首个评测 Run。
    await publishUserLimit(3);
    expect(await waitReason("eval_more")).toBeUndefined();
    await publishUserLimit(2);
    expect(await waitReason("eval_more")).toEqual({ code: "user_run_limit", limit: 2 });
    expect(await waitReason("eval_limits")).toBeUndefined();
    const viewer = (await createFixture("evaluation_limits_viewer", repositories)).scope.userId;
    await sql.query(
      `INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES($1,'admin','active')`,
      [viewer],
    );
    expect(await waitReason("eval_more", viewer)).toBeUndefined();
    await runStatus("queued");
    expect(await waitReason("eval_more")).toBeUndefined();
    const wider = new PgEvaluationDriver(
      adminControlPool,
      (c) => command.execute(c),
      async () => {
        throw new Error("不应结算");
      },
      { globalLimit: 2, leaseMs: 30000, pollMs: 60000 },
    );
    const other = await wider.claim();
    expect(other?.batchId).toBe("eval_batch2");
    if (!other) throw new Error("缺少第二批");
    await wider.process(other);
    await repo.cancelIndependentBatch(actor, "eval_limits", "eval_batch");
    await repo.cancelIndependentBatch(actor, "eval_more", "eval_batch2");
    while (await wider.tick()) {}
    expect(await repo.getBatch(actor, "eval_limits", "eval_batch")).toMatchObject({
      status: "cancelled",
      cancelledCases: 2,
    });
    expect(
      (await sql.query(`SELECT status FROM "${schema}".runs WHERE id=$1`, [first.plannedRunId]))
        .rows,
    ).toEqual([{ status: "cancelled" }]);
  });

  it("独立评测 API 拒绝失效账号读取正文、允许操作员取消且校验套件归属", async () => {
    const { actor, repo, sql, schema } = await evaluationFixture("http_auth", 1);
    const { createAdminControlApiApp } = await import(
      "../../runtime-ts/apps/admin-control-api/src/app.js"
    );
    const app = createAdminControlApiApp({
      independentEvaluations: repo,
      auth: { resolve: async () => ({ userId: actor }) },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    try {
      await repo.saveSuite(actor, {
        id: "http_suite",
        definitionId: "agent_default",
        name: "取消",
        description: "",
        cases: [
          { id: "http_case", name: "取消", inputText: "正文", assertions: [], attachments: [] },
        ],
      });
      await repo.startRun(actor, {
        id: "http_batch",
        definitionId: "agent_default",
        suiteId: "http_suite",
        revisionId: "eval_revision_http_auth",
        maxConcurrency: 1,
      });
      const cancel = (suiteId: string) =>
        app.inject({
          method: "DELETE",
          url: `/v1/admin/control/evaluation-suites/${suiteId}/batches/http_batch`,
          headers: { authorization: "Bearer placeholder" },
        });
      const get = () =>
        app.inject({
          url: "/v1/admin/control/evaluation-suites/http_suite/batches/http_batch/cases/http_case",
          headers: { authorization: "Bearer placeholder" },
        });
      const active = await get();
      expect(active.statusCode).toBe(200);
      expect(active.json().data).toMatchObject({ contentAccess: true });
      await sql.query(`UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id=$1`, [
        actor,
      ]);
      const redacted = await get();
      expect(redacted.statusCode).toBe(200);
      expect(redacted.json().data).toMatchObject({ contentAccess: false });
      expect(redacted.json().data).not.toHaveProperty("content");
      await sql.query(
        `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
        [actor],
      );
      expect((await cancel("wrong_suite")).statusCode).toBe(404);
      const cancelled = await cancel("http_suite");
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json().data).toEqual({ batchId: "http_batch", cancellation: "requested" });
      expect((await cancel("http_suite")).json().data).toEqual({
        batchId: "http_batch",
        cancellation: "already_settled",
      });

      await sql.query(`UPDATE "${schema}".user_accounts SET status='active' WHERE user_id=$1`, [
        actor,
      ]);
      await sql.query(`DELETE FROM "${schema}".platform_control_operators WHERE user_id=$1`, [
        actor,
      ]);
      expect((await get()).statusCode).toBe(403);
      expect((await cancel("http_suite")).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("评测旧镜像仅绑定 user_id 时仍可在评审数据库创建批次及用例任务", async () => {
    const { repo, actor, adminControlPool, sql, schema, target } = await evaluationFixture(
      "legacy",
      1,
    );
    const input = {
      id: "eval_old_batch",
      definitionId: "agent_default",
      suiteId: "eval_legacy",
      revisionId: "eval_revision_legacy",
      maxConcurrency: 1,
    };
    await repo.saveSuite(actor, {
      id: input.suiteId,
      definitionId: input.definitionId,
      name: "旧版",
      description: "",
      cases: [
        { id: "case_legacy", name: "用例", inputText: "旧输入", attachments: [], assertions: [] },
      ],
    });
    const reviewVersion = (await loadMigrations()).find(
      (m) => m.name === "evaluation_model_review",
    )?.version;
    if (reviewVersion === undefined) throw new Error("缺少评审迁移");
    await expect(
      adminControlPool.query("SELECT case_name FROM agent_evaluation_case_jobs"),
    ).rejects.toMatchObject({ code: "42501" });
    await migrateDown(target.pool, {
      ...target.context,
      targetVersion: reviewVersion,
      allowDestructive: true,
      environment: "test",
    });
    await withTransaction(adminControlPool, async (client) => {
      // 旧镜像发起事务的 SQL：读取个人空间前不设置 app.tenant_id，也不写评审快照列。
      await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
      expect(
        (await client.query("SELECT nullif(current_setting('app.tenant_id',true),'') AS tenant"))
          .rows[0]?.tenant,
      ).toBeNull();
      const executor = await client.query<{ tenant_id: string }>(
        "SELECT tenant_id FROM admin_evaluation_executor_scope WHERE user_id=$1",
        [actor],
      );
      const tenantId = executor.rows[0]?.tenant_id;
      if (!tenantId) throw new Error("评测执行空间不可用");
      const lockedSuite = await client.query(
        "SELECT id FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2 FOR SHARE",
        [input.suiteId, input.definitionId],
      );
      if (!lockedSuite.rowCount) return undefined;
      const target = await client.query<{
        definition_id: string;
        content_version: string;
        total_cases: number;
      }>(
        `SELECT suite.definition_id,suite.content_version,count(test_case.id)::int AS total_cases
           FROM agent_evaluation_suites suite
           JOIN agent_revisions revision ON revision.definition_id=suite.definition_id
             AND revision.id=$3 AND revision.status IN ('draft','published')
           LEFT JOIN admin_evaluation_case_projection test_case ON test_case.suite_id=suite.id
          WHERE suite.id=$1 AND suite.definition_id=$2
          GROUP BY suite.definition_id,suite.content_version`,
        [input.suiteId, input.definitionId, input.revisionId],
      );
      const row = target.rows[0];
      if (!row) throw new Error("评测集或目标 Revision 不存在");
      const inserted = await client.query(
        `INSERT INTO agent_evaluation_runs(
           id,definition_id,suite_id,suite_version,revision_id,tenant_id,status,max_concurrency,total_cases,created_by,finished_at
         ) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $8::integer=0 THEN 'completed' ELSE 'queued' END,$7,$8,$9,CASE WHEN $8=0 THEN clock_timestamp() END)`,
        [
          input.id,
          row.definition_id,
          input.suiteId,
          row.content_version,
          input.revisionId,
          tenantId,
          input.maxConcurrency,
          row.total_cases,
          actor,
        ],
      );
      if (!inserted.rowCount) throw new TypeError("评测运行未写入");
      await client.query(
        `INSERT INTO agent_evaluation_case_jobs(
           evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot
         ) SELECT $1,$2,id,'queued',$3,
                  jsonb_build_object('id',id,'name',name,'inputText',input_text,'attachments',attachments,'assertions',assertions),
                  name,assertions
             FROM admin_evaluation_case_projection WHERE suite_id=$2`,
        [input.id, input.suiteId, tenantId],
      );
    });
    expect(
      (
        await sql.query(
          `SELECT b.status,j.case_id,j.reviewer_model FROM "${schema}".agent_evaluation_runs b JOIN "${schema}".agent_evaluation_case_jobs j ON j.evaluation_run_id=b.id WHERE b.id=$1`,
          [input.id],
        )
      ).rows,
    ).toEqual([{ status: "queued", case_id: "case_legacy", reviewer_model: null }]);
  });

  it("评测领取：账号行被锁时两个批次仍能独立领取", async () => {
    const { actor, repo, driver, sql, schema } = await evaluationFixture("claim_lock", 2);
    await repo.saveSuite(actor, {
      id: "claim_suite",
      definitionId: "agent_default",
      name: "并发",
      description: "",
      cases: [
        { id: "claim_case", name: "并发", inputText: "输入", attachments: [], assertions: [] },
      ],
    });
    for (const id of ["claim_a", "claim_b"])
      await repo.startRun(actor, {
        id,
        definitionId: "agent_default",
        suiteId: "claim_suite",
        revisionId: "eval_revision_claim_lock",
        maxConcurrency: 1,
      });
    const claims = await withTransaction(sql, async (client) => {
      await client.query(`SELECT 1 FROM "${schema}".user_accounts WHERE user_id=$1 FOR UPDATE`, [
        actor,
      ]);
      return await Promise.race([
        Promise.all([driver.claim(), driver.claim()]),
        new Promise<never>((_, reject) =>
          AbortSignal.timeout(3000).addEventListener(
            "abort",
            () => reject(new Error("账号行阻塞全局领取")),
            { once: true },
          ),
        ),
      ]);
    });
    expect(claims.map((lease) => lease?.batchId).sort()).toEqual(["claim_a", "claim_b"]);
  });

  it("评审配置：发起等待保存提交后校验新 Revision，并固定全部 job 的同一快照", async () => {
    const { actor, repo, sql, schema, suite, batch, rotate, reviewerModel } = await reviewFixture();
    const model = { ...reviewerModel, providerRevision: 2, providerDigest: "b".repeat(64) };
    const rubric = "更新后的标准";
    await rotate();
    // 让真实保存事务在写用例时等待：它已修改套件及评分标准，但尚未提交。
    const pending = await withTransaction(sql, async (client) => {
      await client.query(`LOCK TABLE "${schema}".agent_evaluation_cases IN SHARE MODE`);
      const {
        rows: [owner],
      } = await client.query("SELECT pg_backend_pid() AS pid");
      const saving = repo.saveSuite(actor, {
        ...suite,
        reviewerModel: model,
        reviewerRubric: rubric,
        cases: suite.cases.flatMap((item) => [item, { ...item, id: `${item.id}_second` }]),
      });
      const writer = await Promise.race([
        waitForDatabaseBlocker(owner.pid),
        saving.then(() => {
          throw new Error("保存未等待用例锁");
        }),
      ]);
      const starting = repo.startRun(actor, batch);
      await Promise.race([
        waitForDatabaseBlocker(writer),
        starting.then(() => {
          throw new Error("发起未等待套件锁");
        }),
      ]);
      return { saving, starting };
    });
    await pending.saving;
    expect(await pending.starting).toMatchObject({ id: batch.id, totalCases: 2 });
    const jobs = await sql.query(
      `SELECT reviewer_model,reviewer_rubric FROM "${schema}".agent_evaluation_case_jobs WHERE evaluation_run_id=$1`,
      [batch.id],
    );
    expect(jobs.rows).toEqual(
      Array.from({ length: 2 }, () => ({ reviewer_model: model, reviewer_rubric: rubric })),
    );
    // 有批次引用时，删除父行失败也必须回滚受限配置的删除。
    await expect(repo.deleteSuite(actor, batch.definitionId, suite.id)).rejects.toMatchObject({
      code: "23503",
    });
    expect((await repo.listSuites(actor, batch.definitionId))[0]?.reviewerRubric).toBe(rubric);
  });

  it("评审配置：旧镜像 operator 不得借删除套件级联删除标准，新版管理员可显式清理", async () => {
    const { actor, repo, adminControlPool, sql, schema, suite } = await reviewFixture();
    expect(await repo.deleteSuite(actor, "wrong_agent", suite.id)).toBe(false);
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
      [actor],
    );
    // 旧镜像直接删除套件；0041 的 RLS 在外键检查前过滤 operator 无权删除的行。
    const deletion = await withTransaction(adminControlPool, async (client) => {
      await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
      expect(
        (
          await client.query(
            "SELECT role FROM platform_control_operators WHERE user_id=$1 AND status='active' AND role IN ('admin','operator')",
            [actor],
          )
        ).rows,
      ).toEqual([{ role: "operator" }]);
      return client.query("DELETE FROM agent_evaluation_suites WHERE id=$1 AND definition_id=$2", [
        suite.id,
        suite.definitionId,
      ]);
    });
    expect(deletion.rowCount).toBe(0);
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='admin' WHERE user_id=$1`,
      [actor],
    );
    expect(await repo.listSuites(actor, suite.definitionId)).toMatchObject([
      { id: suite.id, reviewerModel: suite.reviewerModel, reviewerRubric: suite.reviewerRubric },
    ]);
    expect(await repo.deleteSuite(actor, suite.definitionId, suite.id)).toBe(true);
    expect(await repo.listSuites(actor, suite.definitionId)).toEqual([]);
  });

  it.each([
    "正常",
    "提交后降权",
    "提交后取消",
    "提交后轮换",
    "预留前轮换",
    "无效评分",
    "结算凭证不符",
    "首笔写账锁超时",
    "写账提交未知且结算失败",
    "第二条响应中断",
    "在途重领",
    "伪造预留",
  ])("评审预留与在途结算：%s", async (scenario) => {
    const multiple = [
      "第二条响应中断",
      "结算凭证不符",
      "首笔写账锁超时",
      "写账提交未知且结算失败",
    ].includes(scenario);
    const {
      actor,
      repo,
      command,
      sql,
      schema,
      adminControlPool,
      target,
      digest,
      config,
      reviewerModel,
      rotate,
      batch,
    } = await reviewFixture(multiple ? 2 : 1);
    await repo.startRun(actor, batch);
    const interrupted = Promise.withResolvers<void>();
    const reachedSecond = Promise.withResolvers<void>();
    let successor: Awaited<ReturnType<PgEvaluationDriver["claim"]>>;
    let concurrent: Promise<unknown> | undefined,
      blocked = false,
      sent = 0;
    const scopedPool = {
      connect: async () => {
        const client = await adminControlPool.connect();
        let firstLedgerWrite = false;
        await client.query("SELECT set_config('app.user_id',$1,false)", [actor]);
        return {
          release: (error?: Error) => client.release(error ?? true),
          query: async (text: string, params?: unknown[]) => {
            if (
              scenario === "结算凭证不符" &&
              params?.[2] === 0 &&
              text.includes("INSERT INTO agent_evaluation_model_usage")
            )
              await client.query("SELECT set_config('app.evaluation_token','',true)");
            if (
              scenario === "写账提交未知且结算失败" &&
              text.includes("INSERT INTO agent_evaluation_results(")
            )
              return client.query("SELECT 1/0");
            const result = await client.query(text, params);
            if (scenario === "写账提交未知且结算失败") {
              if (text.includes("INSERT INTO agent_evaluation_model_usage") && params?.[2] === 0)
                firstLedgerWrite = true;
              // 数据库已经提交，只让回执悬挂，必须以 commit_unknown 报告而非误判回滚。
              if (firstLedgerWrite && text === "COMMIT") await interrupted.promise;
            }
            if (
              text.startsWith("INSERT INTO agent_evaluation_model_review_attempts") &&
              scenario.startsWith("提交后")
            ) {
              const pid = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
              concurrent =
                scenario === "提交后降权"
                  ? sql.query(
                      `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
                      [actor],
                    )
                  : scenario === "提交后取消"
                    ? repo.cancelIndependentBatch(actor, batch.suiteId, batch.id)
                    : rotate();
              await waitForDatabaseBlocker(pid);
              blocked = true;
            }
            return result;
          },
        };
      },
    };
    const driver = new PgEvaluationDriver(
      scopedPool as never,
      async (input) => command.execute(input),
      async () => ({
        finalText: "订单查询已完成",
        toolCalls: [{ toolName: "orders.lookup", status: "succeeded" }],
        artifacts: [],
      }),
      { globalLimit: 1, leaseMs: 30000, pollMs: 1000 },
      async (input) => {
        const resolved = await config.resolveEvaluationReviewerProvider(
          actor,
          input.model,
          input.deadline,
        );
        if (resolved?.apiKey !== "placeholder-key-v1") throw new Error("未能准备旧凭据");
        if (scenario === "预留前轮换") await rotate();
        return async () => {
          sent++;
          if (scenario === "首笔写账锁超时" && input.assertionIndex === 1) {
            reachedSecond.resolve();
            await interrupted.promise;
          }
          if (scenario === "第二条响应中断" && input.assertionIndex === 1) {
            reachedSecond.resolve();
            await interrupted.promise;
            throw new Error("响应中断，无可确认用量");
          }
          if (scenario === "在途重领") {
            await sql.query(
              `UPDATE "${schema}".agent_evaluation_case_jobs SET lease_until=now()-interval '1 second' WHERE evaluation_run_id='eval_review_batch'`,
            );
            successor = await driver.claim();
          }
          await concurrent;
          return {
            ...(scenario === "无效评分" ? {} : { score: 0.91, reason: "回复明确说明查询已完成" }),
            inputTokens: 40,
            outputTokens: 12,
            pricing: { currency: "USD", inputPerMillion: 2, outputPerMillion: 8 },
          };
        };
      },
    );
    const claimed = await driver.claim();
    if (!claimed) throw new Error("缺少评审租约");
    expect(claimed).not.toHaveProperty("reviewerRubric");
    expect(await command.execute(claimed)).toBe("active");
    await sql.query(`UPDATE "${schema}".runs SET status='succeeded' WHERE id=$1`, [
      claimed.plannedRunId,
    ]);
    if (scenario === "伪造预留") {
      const forged = (
        token: string,
        generation: string,
        model: string,
        index = 0,
        actorId: string = actor,
      ) =>
        withTransaction(adminControlPool, async (client) => {
          await client.query(
            "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.evaluation_token',$2,true),set_config('app.user_id',$3,true),set_config('app.tenant_id',$4,true)",
            [claimed.batchId, token, actorId, claimed.tenantId],
          );
          return client.query(
            `INSERT INTO agent_evaluation_model_review_attempts(evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,claim_token,provider_key,provider_revision,provider_digest,model_id) VALUES($1,'eval_review',$2,$9,$3,$4,$5,$6,'provider_review',1,$7,$8)`,
            [
              claimed.batchId,
              claimed.caseId,
              generation,
              claimed.tenantId,
              claimed.plannedRunId,
              token,
              digest,
              model,
              index,
            ],
          );
        });
      const model = reviewerModel.modelId;
      for (const [token, generation, modelId, index, who] of [
        ["11111111-1111-4111-8111-111111111111", claimed.generation, model, 0, actor],
        [claimed.token, "999", model, 0, actor],
        [claimed.token, claimed.generation, "other", 0, actor],
        [claimed.token, claimed.generation, model, 1, actor],
        [claimed.token, claimed.generation, model, 0, "other_admin"],
      ] as const)
        await expect(forged(token, generation, modelId, index, who)).rejects.toMatchObject({
          code: "42501",
        });
      await sql.query(
        `UPDATE "${schema}".agent_evaluation_case_jobs SET lease_until=now()-interval '1 second' WHERE claim_token=$1`,
        [claimed.token],
      );
      await expect(forged(claimed.token, claimed.generation, model)).rejects.toMatchObject({
        code: "42501",
      });
      await sql.query(
        `UPDATE "${schema}".agent_evaluation_case_jobs SET lease_until=now()+interval '1 minute' WHERE claim_token=$1`,
        [claimed.token],
      );
      await repo.cancelIndependentBatch(actor, batch.suiteId, claimed.batchId);
      await expect(forged(claimed.token, claimed.generation, model)).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        withTransaction(adminControlPool, async (client) => {
          await client.query(
            "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.evaluation_token',$2,true)",
            [claimed.batchId, claimed.token],
          );
          return client.query(
            `INSERT INTO agent_evaluation_model_usage(evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,provider_key,provider_revision,model_id,input_tokens,output_tokens) VALUES($1,'eval_review',$2,0,$3,$4,$5,'provider_review',1,$6,1,1)`,
            [
              claimed.batchId,
              claimed.caseId,
              claimed.generation,
              claimed.tenantId,
              claimed.plannedRunId,
              model,
            ],
          );
        }),
      ).rejects.toMatchObject({ code: "42501" });
      return;
    }
    if (scenario === "首笔写账锁超时") {
      const processing = await withTransaction(sql, async (client) => {
        await client.query(`LOCK TABLE "${schema}".agent_evaluation_model_usage IN SHARE MODE`);
        const {
          rows: [owner],
        } = await client.query("SELECT pg_backend_pid() AS pid");
        const outcome = driver.process(claimed).then(
          () => {
            throw new Error("写账超时未报告");
          },
          (error) => error,
        );
        try {
          await waitForDatabaseBlocker(owner.pid);
          await Promise.race([
            reachedSecond.promise,
            outcome.then(() => {
              throw new Error("第二条评审未发送");
            }),
            new Promise<never>((_, reject) =>
              AbortSignal.timeout(3500).addEventListener(
                "abort",
                () => reject(new Error("首笔写账超时仍阻塞后续断言")),
                { once: true },
              ),
            ),
          ]);
        } catch (error) {
          interrupted.resolve();
          throw error;
        }
        return { outcome };
      });
      interrupted.resolve();
      expect(await processing.outcome).toMatchObject({
        failures: [{ assertionIndex: 0, outcome: "write_failed" }],
      });
      expect(
        (await sql.query(`SELECT assertion_index FROM "${schema}".agent_evaluation_model_usage`))
          .rows,
      ).toEqual([{ assertion_index: 1 }]);
      expect((await repo.getBatch(actor, batch.suiteId, claimed.batchId)).status).toBe("completed");
      return;
    }
    if (scenario === "写账提交未知且结算失败") {
      try {
        await expect(driver.process(claimed)).rejects.toMatchObject({
          batchId: claimed.batchId,
          caseId: claimed.caseId,
          generation: claimed.generation,
          failures: [{ assertionIndex: 0, outcome: "commit_unknown" }],
          settlementFailure: "write_failed",
        });
      } finally {
        interrupted.resolve();
      }
      expect(sent).toBe(2);
      expect(
        (
          await sql.query(
            `SELECT assertion_index FROM "${schema}".agent_evaluation_model_usage ORDER BY 1`,
          )
        ).rows,
      ).toEqual([{ assertion_index: 0 }, { assertion_index: 1 }]);
      expect((await repo.getBatch(actor, batch.suiteId, claimed.batchId)).status).toBe("running");
      return;
    }
    if (scenario === "结算凭证不符") {
      await expect(driver.process(claimed)).rejects.toMatchObject({
        message: "evaluation_review_usage_append_failed",
        failures: [{ assertionIndex: 0, outcome: "attempt_denied" }],
      });
      expect(sent).toBe(2);
      expect(
        (await sql.query(`SELECT assertion_index FROM "${schema}".agent_evaluation_model_usage`))
          .rows,
      ).toEqual([{ assertion_index: 1 }]);
      expect((await repo.getBatch(actor, batch.suiteId, claimed.batchId)).status).toBe("completed");
      return;
    }
    if (scenario === "第二条响应中断") {
      const processing = driver.process(claimed);
      try {
        await Promise.race([
          reachedSecond.promise,
          processing.then(() => {
            throw new Error("第二条未发出");
          }),
        ]);
        expect(
          (await sql.query(`SELECT assertion_index FROM "${schema}".agent_evaluation_model_usage`))
            .rows,
        ).toEqual([{ assertion_index: 0 }]);
        const append = (index: number, modelId: string) =>
          withTransaction(adminControlPool, async (client) => {
            await client.query(
              "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.evaluation_token',$2,true)",
              [claimed.batchId, claimed.token],
            );
            return client.query(
              `INSERT INTO agent_evaluation_model_usage(evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,provider_key,provider_revision,model_id,input_tokens,output_tokens)
            SELECT evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,provider_key,provider_revision,$2,40,12 FROM agent_evaluation_model_review_attempts WHERE assertion_index=$1
            ON CONFLICT DO NOTHING`,
              [index, modelId],
            );
          });
        expect((await append(0, reviewerModel.modelId)).rowCount).toBe(0);
        await expect(append(1, "unapproved_model")).rejects.toMatchObject({ code: "23503" });
      } finally {
        interrupted.resolve();
        await processing;
      }
      expect((await repo.getBatch(actor, batch.suiteId, claimed.batchId)).unknownCases).toBe(1);
      return;
    }
    await driver.process(claimed);
    if (scenario === "在途重领") {
      if (!successor) throw new Error("未能重领在途任务");
      expect(Number(successor.generation)).toBe(Number(claimed.generation) + 1);
      await driver.process(successor);
      expect(sent).toBe(1);
      expect(
        (
          await sql.query(
            `SELECT generation::text,provider_key,provider_revision::int,model_id FROM "${schema}".agent_evaluation_model_usage`,
          )
        ).rows,
      ).toEqual([
        {
          generation: claimed.generation,
          provider_key: "provider_review",
          provider_revision: 1,
          model_id: "model_review",
        },
      ]);
      expect(
        JSON.stringify(
          await repo.getBatchCase(actor, {
            suiteId: batch.suiteId,
            batchId: claimed.batchId,
            caseId: claimed.caseId,
          }),
        ),
      ).not.toContain("查询已完成");
      return;
    }
    const summary = await repo.getBatch(actor, batch.suiteId, claimed.batchId);
    const detail = await repo.getBatchCase(actor, {
      suiteId: batch.suiteId,
      batchId: claimed.batchId,
      caseId: claimed.caseId,
    });
    expect(blocked).toBe(scenario.startsWith("提交后"));
    expect(sent).toBe(scenario === "预留前轮换" ? 0 : 1);
    if (scenario === "预留前轮换") {
      expect(summary.unknownCases).toBe(1);
      expect(
        (await sql.query(`SELECT * FROM "${schema}".agent_evaluation_model_review_attempts`))
          .rowCount,
      ).toBe(0);
      return;
    }
    if (scenario === "无效评分") expect(summary.unknownCases).toBe(1);
    else expect(detail.score).toBe(0.91);
    if (scenario === "提交后降权") {
      expect(detail).not.toHaveProperty("content");
      expect(JSON.stringify(detail)).not.toContain("查询已完成");
    } else if (scenario !== "无效评分") {
      expect(detail).toMatchObject({
        contentAccess: true,
        content: { explanations: [{ reason: expect.stringContaining("查询已完成") }] },
      });
    }
    const facts = await sql.query(
      `SELECT (SELECT count(*)::int FROM "${schema}".agent_evaluation_model_review_attempts) AS attempts,
              (SELECT count(*)::int FROM "${schema}".agent_evaluation_model_usage) AS usage,
              (SELECT count(*)::int FROM "${schema}".agent_evaluation_model_review_results) AS results,
              (SELECT run_id FROM "${schema}".agent_evaluation_model_usage LIMIT 1) AS usage_run_id,
              (SELECT generation::int FROM "${schema}".agent_evaluation_model_usage LIMIT 1) AS usage_generation`,
    );
    expect(facts.rows[0]).toEqual({
      attempts: 1,
      usage: 1,
      results: 1,
      usage_run_id: claimed.plannedRunId,
      usage_generation: Number(claimed.generation),
    });
    if (scenario === "正常") {
      const migration = (await loadMigrations()).find((m) => m.name === "evaluation_model_review");
      if (!migration) throw new Error("缺少评审迁移");
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: migration.version - 1,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({
        cause: {
          code: "P0001",
        },
      });
      expect((await repo.listSuites(actor, "agent_default"))[0]?.reviewerRubric).toBe(
        "判断回复是否完成订单查询",
      );
      await sql.query(
        `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
        [actor],
      );
      await expect(
        adminControlPool.query("SELECT case_name FROM agent_evaluation_case_jobs"),
      ).rejects.toMatchObject({ code: "42501" });
      await migrateDown(target.pool, {
        ...target.context,
        targetVersion: migration.version,
        allowDestructive: true,
        environment: "test",
      });
      // 只回退导入迁移后，旧镜像仍可读非正文占位，不需向组合版本恢复敏感列授权。
      await withTransaction(adminControlPool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [actor]);
        const list = await client.query(
          `SELECT jsonb_strip_nulls(jsonb_build_object(
           'id',suite.id,'definitionId',suite.definition_id,'name',suite.name,
           'description',suite.description,
           'reviewerModel',suite.reviewer_model,
           'reviewerRubric',suite.reviewer_rubric,
           'cases',COALESCE((SELECT jsonb_agg(jsonb_build_object(
             'id',test_case.id,'name',test_case.name,'inputText',CASE WHEN $2 THEN test_case.input_text ELSE '' END,
             'attachments',CASE WHEN $2 THEN test_case.attachments ELSE '[]'::jsonb END,'assertions',test_case.assertions
           ) ORDER BY test_case.created_at,test_case.id) FROM admin_evaluation_case_projection test_case
             WHERE test_case.suite_id=suite.id),'[]'::jsonb)
         )) AS suite FROM agent_evaluation_suites suite
          WHERE suite.definition_id=$1 ORDER BY suite.created_at,suite.id`,
          ["agent_default", false],
        );
        const batch = await client.query(
          `SELECT run.id,run.definition_id,run.suite_id,run.revision_id,run.status,
                run.max_concurrency,run.total_cases,run.passed_cases,run.failed_cases,
                run.unknown_cases,run.created_at,
                count(*) FILTER (WHERE job.status='cancelled')::int AS cancelled_cases
           FROM agent_evaluation_runs run
           LEFT JOIN agent_evaluation_case_jobs job ON job.evaluation_run_id=run.id
          WHERE run.id=$1 GROUP BY run.id`,
          [claimed.batchId],
        );
        const details = await client.query(
          `SELECT job.case_id,job.case_name,
                COALESCE(result.outcome,job.status) AS outcome,
                job.run_id,job.tenant_id,result.assertion_results,
                result.score,result.reason
           FROM agent_evaluation_case_jobs job
           LEFT JOIN agent_evaluation_results result
             ON result.evaluation_run_id=job.evaluation_run_id AND result.case_id=job.case_id
          WHERE job.evaluation_run_id=$1 ORDER BY job.case_id`,
          [claimed.batchId],
        );
        expect(batch.rows[0]?.id).toBe(claimed.batchId);
        expect(list.rows[0]?.suite.id).toBe("eval_review");
        expect(list.rows[0]?.suite).not.toHaveProperty("reviewerRubric");
        expect(details.rows[0]).toMatchObject({
          score: "0.91",
          reason: "模型评分已记录",
          assertion_results: [{ score: 0.91, passed: true, reason: "模型评分已记录" }],
        });
        expect(
          (await client.query("SELECT reviewer_rubric FROM agent_evaluation_review_configs")).rows,
        ).toEqual([]);
        expect(
          (await client.query("SELECT reason FROM agent_evaluation_model_review_results")).rows,
        ).toEqual([]);
      });
    }
  });

  it("草稿不发布、发布与历史版本回滚记录原因并标记当前线上版本", async () => {
    const { actor, adminControlPool } = await evaluationFixture("decisions", 1);
    const agents = new PgAgentDefinitionRepository(adminControlPool);
    const definitionId = "agent_default";
    const revisionId = "eval_revision_decisions";
    const history = await agents.listRevisions(actor, definitionId);
    const previous = history?.definition.currentRevisionId;
    if (!history || !previous) throw new Error("缺少已发布版本");
    const draft = {
      actorUserId: actor,
      definitionId,
      revisionId,
      expectedGeneration: history.definition.generation,
      idempotencyKey: "revision-decline-decision",
      reason: "待补充覆盖跨时区通知的用例",
    };
    const decision = await agents.decline(draft);
    expect(await agents.decline(draft)).toEqual(decision);
    expect((await agents.listRevisions(actor, definitionId))?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: revisionId,
          status: "draft",
          isCurrent: false,
          publicationDecision: expect.objectContaining({
            outcome: "not_published",
            reason: draft.reason,
          }),
        }),
        expect.objectContaining({ id: previous, isCurrent: true }),
      ]),
    );
    const publish = {
      ...draft,
      idempotencyKey: "revision-publish-decision",
      reason: "补充用例后验证通过",
    };
    const live = await agents.publish(publish);
    expect(live.currentRevisionId).toBe(revisionId);
    const rollback = {
      ...publish,
      revisionId: previous,
      expectedGeneration: live.generation,
      idempotencyKey: "revision-rollback-decision",
      reason: "恢复上一版维护通知模板",
    };
    expect(await agents.publish(rollback)).toMatchObject({ currentRevisionId: previous });
    expect((await agents.listRevisions(actor, definitionId))?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: revisionId,
          isCurrent: false,
          publicationDecision: expect.objectContaining({
            outcome: "published",
            reason: publish.reason,
          }),
        }),
        expect.objectContaining({
          id: previous,
          isCurrent: true,
          publicationDecision: expect.objectContaining({
            outcome: "published",
            reason: rollback.reason,
          }),
        }),
      ]),
    );
  });

  it("评测可按题补跑、限制重复采样，并跨完整采样组计算逐题通过率", async () => {
    const { actor, repo, schema, sql, adminControlPool } = await evaluationFixture("repeat", 5);
    const agents = new PgAgentDefinitionRepository(adminControlPool);
    const history = await agents.listRevisions(actor, "agent_default");
    const prior = history?.definition.currentRevisionId;
    if (!history || !prior) throw new Error("缺少可补跑的旧版本");
    await agents.publish({
      actorUserId: actor,
      definitionId: "agent_default",
      revisionId: "eval_revision_repeat",
      expectedGeneration: history.definition.generation,
      idempotencyKey: "publish-before-repeat-backfill",
    });
    const suite = await repo.independent.createSuite(actor, { name: "重复采样", description: "" });
    const saved = await repo.independent.updateCases(actor, suite.suiteId, {
      expectedContentVersion: suite.contentVersion,
      operations: ["既有用例", "新增边界用例"].map((name) => ({
        op: "add",
        value: { name, inputText: "合成输入", assertions: [], attachments: [] },
      })),
    });
    const selected = saved.changedCaseIds[1];
    if (!selected) throw new Error("缺少新增用例");
    const input = {
      expectedContentVersion: saved.contentVersion,
      targets: [{ definitionId: "agent_default", revisionId: prior }],
      maxConcurrency: 1,
      repeats: 3,
      caseIds: [selected],
    };
    await expect(
      repo.previewBatch(actor, suite.suiteId, { ...input, repeats: 6 }),
    ).rejects.toMatchObject({ validationErrors: [{ path: "/repeats" }] });
    await expect(
      repo.previewBatch(actor, suite.suiteId, { ...input, caseIds: ["missing_case"] }),
    ).rejects.toMatchObject({ validationErrors: [{ path: "/caseIds" }] });
    await expect(repo.previewBatch(actor, suite.suiteId, input)).resolves.toMatchObject({
      totalCases: 1,
      totalRuns: 3,
    });
    const launched = await repo.launchBatches(actor, suite.suiteId, input, "repeat-case-launch");
    expect(await repo.launchBatches(actor, suite.suiteId, input, "repeat-case-launch")).toEqual(
      launched,
    );
    const group = launched.batches[0]?.sampleGroupId;
    if (!group) throw new Error("缺少重复采样组");
    expect(launched.batches).toHaveLength(3);
    expect(launched.batches.every((b) => b.sampleGroupId === group && b.totalCases === 1)).toBe(
      true,
    );
    expect(launched.batches.every(({ target }) => target.revisionId === prior)).toBe(true);
    for (const [index, batch] of launched.batches.entries()) {
      await withTransaction(sql, async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}"`);
        const passed = index === 0;
        const outcome = passed ? "passed" : index === 1 ? "failed" : "unknown";
        await client.query(
          `UPDATE agent_evaluation_case_jobs SET status=$2 WHERE evaluation_run_id=$1`,
          [batch.batchId, passed ? "completed" : outcome],
        );
      });
    }
    const batchesPage = await repo.listBatches(actor, suite.suiteId, {
      sampleGroupId: group,
      limit: 2,
    });
    expect(batchesPage.items).toHaveLength(2);
    expect(batchesPage.nextCursor).toBeDefined();
    const matrix = await repo.getMatrix(actor, suite.suiteId, { sampleGroupId: group });
    expect(matrix.columns).toHaveLength(3);
    expect(matrix.rows).toHaveLength(1);
    expect(matrix.rows[0]).toMatchObject({
      caseId: selected,
      sampleRates: [
        {
          sampleGroupId: group,
          selected: 3,
          passed: 1,
          failed: 1,
          unknown: 1,
          cancelled: 0,
          pending: 0,
          passRate: 0.5,
        },
      ],
    });
    const firstBatch = launched.batches[0];
    if (!firstBatch) throw new Error("缺少首个样本");
    const partialComparison = await repo.getMatrix(actor, suite.suiteId, {
      batchIds: firstBatch.batchId,
    });
    expect(partialComparison.columns).toHaveLength(1);
    expect(partialComparison.rows[0]?.sampleRates).toEqual(matrix.rows[0]?.sampleRates);
  });

  it("评测结算：持久回复、工具和已发布 Artifact 必须经过本人正文审计", async () => {
    const { actor, repo, driver, sql, schema } = await evaluationFixture("evidence", 8);
    const assertions: EvaluationCase["assertions"] = [
      { kind: "text_contains", value: "最终回复" },
      { kind: "tool_called", toolName: "read" },
      { kind: "artifact_exists", name: "结果.txt", type: "text/plain" },
    ];
    await repo.saveSuite(actor, {
      id: "eval_evidence",
      definitionId: "agent_default",
      name: "取证",
      description: "",
      cases: ["pass", "assert_fail", "run_fail", "unknown"].map((id) => ({
        id: `eval_${id}`,
        name: id,
        inputText: "输入",
        attachments: [],
        assertions,
      })),
    });
    await repo.startRun(actor, {
      id: "eval_verdicts",
      definitionId: "agent_default",
      suiteId: "eval_evidence",
      revisionId: "eval_revision_evidence",
      maxConcurrency: 4,
    });
    for (let i = 0; i < 4; i++) expect(await driver.tick()).toBe(true);
    const readCase = (caseId: string) =>
      repo.getBatchCase(actor, { suiteId: "eval_evidence", batchId: "eval_verdicts", caseId });
    const matrix = await repo.getMatrix(actor, "eval_evidence", { batchIds: "eval_verdicts" });
    expect(matrix.rows).toHaveLength(4);
    for (const { caseId } of matrix.rows) {
      const item = await readCase(caseId);
      expect(item.outcome).toBe("running");
      if (!item.run) throw new Error("未创建 Run");
      const { runId: id, tenantId } = item.run;
      await withTransaction(sql, async (c) => {
        await c.query(`SET LOCAL search_path TO "${schema}"`);
        await c.query("UPDATE runs SET status=$2 WHERE id=$1", [
          id,
          item.name === "run_fail" ? "failed" : "succeeded",
        ]);
        if (item.name === "run_fail") return;
        await c.query(
          `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,next_event_sequence,finished_at,created_at,updated_at) SELECT tenant_id,$2,run_id,thread_id,workspace_id,root_run_id,'succeeded','finished',$3,now(),now(),now() FROM run_execution_inputs WHERE run_id=$1`,
          [id, `attempt_${id}`, item.name === "unknown" ? 13 : 12],
        );
        const events = [
          { type: "message.delta", delta: "中间回复" },
          { type: "message.completed", stopReason: "toolUse" },
          { type: "tool.started", callId: "call_1", name: "read" },
          ...Array.from({ length: 6 }, () => ({ type: "thinking.delta", delta: "推理" })),
          { type: "message.delta", delta: "最终" },
          { type: "message.delta", delta: item.name === "unknown" ? "正文开头" : "回复" },
          { type: "message.completed", stopReason: "stop" },
        ];
        for (const [i, event] of events.entries())
          await c.query(
            `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload) VALUES($1,$2,$3,1,'agent_event',$4::jsonb)`,
            [tenantId, `attempt_${id}`, i, JSON.stringify(event)],
          );
        if (item.name === "pass") {
          // 此处只验证已发布元数据投影，不构造对象存储生命周期夹具。
          await c.query("SET LOCAL session_replication_role=replica");
          await c.query(
            `INSERT INTO artifact_publications(tenant_id,id,thread_id,run_id,attempt_id,workspace_id,root_run_id,resource_id,resource_version_id,name,purpose,deliverable_key,blob_reference_id,blob_purpose,blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size) SELECT tenant_id,'artifact_eval',thread_id,run_id,$2,workspace_id,root_run_id,'res','v1','结果.txt','deliverable','result','ref','resource',gen_random_uuid(),gen_random_uuid(),'object',repeat('a',64),'text/plain',1 FROM run_execution_inputs WHERE run_id=$1`,
            [id, `attempt_${id}`],
          );
          await c.query(
            "INSERT INTO artifact_publication_settlements(tenant_id,artifact_id,target) VALUES($1,'artifact_eval','published')",
            [tenantId],
          );
        }
      });
    }
    await sql.query(
      `UPDATE "${schema}".agent_evaluation_case_jobs SET next_poll_at=now() WHERE evaluation_run_id='eval_verdicts'`,
    );
    while (await driver.tick()) {}
    expect(await repo.getBatch(actor, "eval_evidence", "eval_verdicts")).toMatchObject({
      status: "completed",
      passRate: 1 / 3,
      passedCases: 1,
      failedCases: 2,
      unknownCases: 1,
    });
    const pass = await readCase("eval_pass");
    expect((await readCase("eval_assert_fail")).assertions.map((a) => a.outcome)).toEqual([
      "passed",
      "passed",
      "failed",
    ]);
    expect(pass.assertions.map((a) => a.outcome)).toEqual(["passed", "passed", "passed"]);
    expect(await readCase("eval_unknown")).toMatchObject({
      outcome: "unknown",
      assertions: [{ reasonCode: "evidence_unavailable" }, expect.any(Object), expect.any(Object)],
    });
    const stored = await sql.query(
      `SELECT assertion_results FROM "${schema}".agent_evaluation_results WHERE evaluation_run_id='eval_verdicts' AND case_id='eval_unknown'`,
    );
    expect(stored.rows[0]?.assertion_results[0]).toMatchObject({ reason: "评测证据不可用" });
    await sql.query(
      `UPDATE "${schema}".agent_evaluation_results SET score=0.91,reason='管理员可读的理由',
         assertion_results='[{"passed":true,"score":0.91,"reason":"管理员断言理由"}]'::jsonb
        WHERE evaluation_run_id='eval_verdicts' AND case_id='eval_pass'`,
    );
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
      [actor],
    );
    const operatorDetail = await readCase("eval_pass");
    expect(operatorDetail).toMatchObject({ score: 0.91, contentAccess: false });
    expect(operatorDetail.assertions[0]).toMatchObject({ outcome: "passed", score: 0.91 });
    expect(operatorDetail).not.toHaveProperty("reason");
    expect(operatorDetail.assertions[0]).not.toHaveProperty("reason");
    expect(JSON.stringify(operatorDetail)).not.toContain("管理员");
    await sql.query(
      `UPDATE "${schema}".platform_control_operators SET role='admin' WHERE user_id=$1`,
      [actor],
    );
    const audits = await sql.query(
      `SELECT actor_user_id,query_summary->>'reason' AS reason FROM "${schema}".admin_run_content_access_audits WHERE actor_user_id=$1`,
      [actor],
    );
    expect(audits.rows.filter((row) => row.reason === "评测结算")).toEqual(
      Array(3).fill({ actor_user_id: actor, reason: "评测结算" }),
    );
    expect(audits.rows.filter((row) => row.reason === "评测结果详情")).toHaveLength(7);
    expect(audits.rows).toHaveLength(10);
    await repo.independent.updateCases(actor, "eval_evidence", {
      expectedContentVersion: 1,
      operations: [
        {
          op: "update",
          caseId: "eval_pass",
          changes: { name: "内容已变更", inputText: "新增后尚未执行的输入" },
        },
      ],
    });
    const eligible = await sql.query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM "${schema}".agent_evaluation_runs batch
         JOIN "${schema}".agent_evaluation_suites suite ON suite.id=batch.suite_id
        WHERE batch.suite_id='eval_evidence' AND batch.revision_id='eval_revision_evidence'
          AND batch.status='completed' AND batch.suite_version=suite.content_version`,
    );
    expect(eligible.rows[0]?.count).toBe("0");
    const completedCase = pass.run;
    if (!completedCase?.runId || !completedCase.tenantId) throw new Error("缺少完成用例 Run");
    await sql.query(`UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id=$1`, [
      actor,
    ]);
    const explorer = new PgAdminRunExplorerRepository(adminControlPool);
    await expect(
      explorer.evaluationEvidence(actor, completedCase.tenantId, completedCase.runId),
    ).rejects.toThrow();
    await sql.query(`UPDATE "${schema}".user_accounts SET status='active' WHERE user_id=$1`, [
      actor,
    ]);
  });

  it("评测迁移建立 Agent 级资源、后台 RLS，并可单独回滚与重放", async () => {
    const target = await createIsolatedMigrationTarget("agent_evaluation_schema", {
      throughVersion: 78,
    });
    const directory = await mkdtemp(join(tmpdir(), "hoox-review-acl-"));
    try {
      const migrations = await loadMigrations(target.context);
      const reviewVersion = migrations.find((m) => m.name === "evaluation_model_review")?.version;
      if (reviewVersion === undefined) throw new Error("缺少评审迁移");
      for (const m of migrations.filter((m) => m.version < reviewVersion))
        for (const direction of ["up", "down"]) {
          const name = `${String(m.version).padStart(4, "0")}_${m.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, name), join(directory, name));
        }
      const acl = async () =>
        (
          await target.pool.query<{
            relation: string;
            column: string;
            column_acl: string | null;
            table_acl: string | null;
          }>(`SELECT c.relname AS relation,a.attname AS column,a.attacl::text AS column_acl,c.relacl::text AS table_acl
        FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind IN ('r','v','p') AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1,2`)
        ).rows;
      await migrateUp(target.pool, { ...target.context, directory });
      const baseline = await acl();
      const suites = `"${target.context.schema}".agent_evaluation_suites`;
      await administrativePool.query(
        `INSERT INTO ${suites}(id,definition_id,name,created_by,reviewer_model,reviewer_rubric) VALUES('legacy_config','agent_default','迁移前配置','admin','{}','迁移前标准')`,
      );
      for (const m of migrations.filter((m) => m.version === reviewVersion))
        for (const direction of ["up", "down"]) {
          const name = `${String(m.version).padStart(4, "0")}_${m.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, name), join(directory, name));
        }
      await migrateUp(target.pool, { ...target.context, directory });
      expect(
        (
          await administrativePool.query(
            `SELECT s.reviewer_model,s.reviewer_rubric,c.reviewer_rubric AS protected_rubric FROM ${suites} s JOIN "${target.context.schema}".agent_evaluation_review_configs c ON c.suite_id=s.id WHERE s.id='legacy_config'`,
          )
        ).rows,
      ).toEqual([{ reviewer_model: null, reviewer_rubric: null, protected_rubric: "迁移前标准" }]);
      await expect(
        administrativePool.query(
          `UPDATE ${suites} SET reviewer_model='{}',reviewer_rubric='旧版尝试写回正文' WHERE id='legacy_config'`,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: reviewVersion - 1,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({ cause: { code: "P0001" } });
      await administrativePool.query(
        `DELETE FROM "${target.context.schema}".agent_evaluation_review_configs WHERE suite_id='legacy_config'`,
      );
      await administrativePool.query(`DELETE FROM ${suites} WHERE id='legacy_config'`);
      const versions = new Map((await loadMigrations()).map((m) => [m.name, m.version]));
      const versionBefore = (name: string) => {
        const version = versions.get(name);
        if (version === undefined) throw new Error(`缺少迁移：${name}`);
        return version - 1;
      };
      const reviewerView = await target.pool.query<{
        readonly view_present: boolean;
        readonly evaluation_role_select: boolean;
        readonly review_role_direct_provider_select: boolean;
        readonly provider_review_policies: number;
      }>(
        `SELECT to_regclass('evaluation_reviewer_provider_command') IS NOT NULL AS view_present,
                COALESCE(has_table_privilege($1,to_regclass('evaluation_reviewer_provider_command'),'SELECT'),false) AS evaluation_role_select,
                has_table_privilege($1,'admin_control_config_revisions','SELECT') AS review_role_direct_provider_select,
                (SELECT count(*)::int FROM pg_policies WHERE schemaname=current_schema()
                  AND tablename='admin_control_config_revisions'
                  AND policyname='evaluation_reviewer_provider_command') AS provider_review_policies`,
        [evaluationRoleName(target.context.runtimeRole)],
      );
      expect(reviewerView.rows[0]).toEqual({
        view_present: false,
        evaluation_role_select: false,
        review_role_direct_provider_select: false,
        provider_review_policies: 0,
      });
      const grants = await target.pool.query<{
        readonly relation_name: string;
        readonly row_security: boolean;
        readonly force_row_security: boolean;
        readonly control_select: boolean;
        readonly control_insert: boolean;
        readonly runtime_select: boolean;
      }>(
        `SELECT relation.relname AS relation_name,relation.relrowsecurity AS row_security,
                relation.relforcerowsecurity AS force_row_security,
                has_table_privilege($1,relation.oid,'SELECT') AS control_select,
                has_table_privilege($1,relation.oid,'INSERT') AS control_insert,
                has_table_privilege($2,relation.oid,'SELECT') AS runtime_select
           FROM pg_class relation
          WHERE relation.relnamespace=current_schema()::regnamespace
            AND relation.relname IN ('agent_evaluation_suites','agent_evaluation_cases',
              'agent_evaluation_runs','agent_evaluation_results','agent_evaluation_model_review_attempts','agent_evaluation_model_usage','agent_evaluation_model_review_results')
          ORDER BY relation.relname`,
        [target.context.adminControlRole, target.context.runtimeRole],
      );
      expect(grants.rows).toHaveLength(7);
      expect(grants.rows.every((row) => row.row_security && row.force_row_security)).toBe(true);
      expect(
        grants.rows
          .filter(
            (row) =>
              ![
                "agent_evaluation_cases",
                "agent_evaluation_model_usage",
                "agent_evaluation_model_review_results",
              ].includes(row.relation_name),
          )
          .every((row) => row.control_select && row.control_insert),
      ).toBe(true);
      expect(
        grants.rows.find((row) => row.relation_name === "agent_evaluation_cases"),
      ).toMatchObject({ control_select: false, control_insert: true });
      expect(grants.rows.every((row) => !row.runtime_select)).toBe(true);
      const baselineNames = new Set(baseline.map((x) => `${x.relation}.${x.column}`));
      const upgraded = await acl();
      expect(upgraded.filter((x) => baselineNames.has(`${x.relation}.${x.column}`))).toEqual(
        baseline,
      );
      expect(
        upgraded
          .filter(
            (x) =>
              x.relation === "agent_evaluation_case_jobs" &&
              ["case_snapshot", "reviewer_rubric", "reviewer_model"].includes(x.column),
          )
          .map((x) => x.column_acl),
      ).toEqual([null, null, null]);
      const importAcl = async () =>
        (
          await target.pool.query(
            `SELECT
          has_column_privilege($1,'agent_evaluation_cases','name','SELECT') AS case_name,
          has_column_privilege($1,'agent_evaluation_cases','assertions','SELECT') AS assertions,
          has_column_privilege($1,'agent_evaluation_case_jobs','case_name','SELECT') AS job_name,
          has_column_privilege($1,'agent_evaluation_case_jobs','assertions_snapshot','SELECT') AS job_assertions,
          has_column_privilege($1,'agent_evaluation_case_jobs','case_snapshot','SELECT') AS snapshot,
          has_column_privilege($1,'agent_evaluation_case_jobs','reviewer_rubric','SELECT') AS rubric,
          has_table_privilege($1,'admin_evaluation_review_job','SELECT') AS review_projection,
          has_table_privilege($2,'admin_evaluation_review_job','SELECT') AS runtime_review_projection`,
            [target.context.adminControlRole, target.context.runtimeRole],
          )
        ).rows[0];
      const legacyImportAcl = await importAcl();
      expect(legacyImportAcl).toEqual({
        case_name: true,
        assertions: true,
        job_name: true,
        job_assertions: true,
        snapshot: false,
        rubric: false,
        review_projection: true,
        runtime_review_projection: false,
      });
      const reviewProjection = async () =>
        (
          await target.pool.query(
            `SELECT pg_get_viewdef('admin_evaluation_review_job'::regclass) AS definition`,
          )
        ).rows[0]?.definition;
      const reviewJob0039 = await reviewProjection();
      await migrateUp(target.pool, target.context);
      const combined = await acl();
      expect(await importAcl()).toEqual({
        ...legacyImportAcl,
        case_name: false,
        assertions: false,
        job_name: false,
        job_assertions: false,
      });
      expect(await reviewProjection()).toContain("importAuditId");
      await migrateDown(target.pool, {
        ...target.context,
        targetVersion: reviewVersion,
        allowDestructive: true,
        environment: "test",
      });
      expect(await acl()).toEqual(upgraded);
      expect(await importAcl()).toEqual(legacyImportAcl);
      expect(await reviewProjection()).toBe(reviewJob0039);
      const latestVersion = reviewVersion;
      const priorCommandView = await target.pool.query<{ definition: string; acl: string | null }>(
        `SELECT pg_get_viewdef('evaluation_run_command'::regclass,true) AS definition,
                relacl::text AS acl FROM pg_class WHERE oid='evaluation_run_command'::regclass`,
      );
      await migrateDown(target.pool, {
        ...target.context,
        targetVersion: latestVersion - 1,
        allowDestructive: true,
        environment: "test",
      });
      expect(await acl()).toEqual(baseline);
      const down0039 = await target.pool.query(
        `SELECT to_regclass('agent_evaluation_model_review_attempts') AS attempts,
                to_regclass('agent_evaluation_model_usage') AS usage,
                to_regclass('agent_evaluation_model_review_results') AS results`,
      );
      expect(down0039.rows[0]).toEqual({ attempts: null, usage: null, results: null });
      const stillSameCommandView = await target.pool.query<{
        definition: string;
        acl: string | null;
      }>(
        `SELECT pg_get_viewdef('evaluation_run_command'::regclass,true) AS definition,
                relacl::text AS acl FROM pg_class WHERE oid='evaluation_run_command'::regclass`,
      );
      expect(stillSameCommandView.rows).toEqual(priorCommandView.rows);
      await migrateUp(target.pool, target.context);
      expect(await acl()).toEqual(combined);
      const up0039 = await target.pool.query<{
        attempts: string | null;
        usage: string | null;
        results: string | null;
      }>(
        `SELECT to_regclass('agent_evaluation_model_review_attempts')::text AS attempts,
                to_regclass('agent_evaluation_model_usage')::text AS usage,
                to_regclass('agent_evaluation_model_review_results')::text AS results`,
      );
      expect(up0039.rows[0]).toMatchObject({
        attempts: "agent_evaluation_model_review_attempts",
        usage: "agent_evaluation_model_usage",
        results: "agent_evaluation_model_review_results",
      });
      const restoredCommandView = await target.pool.query<{
        definition: string;
        acl: string | null;
      }>(
        `SELECT pg_get_viewdef('evaluation_run_command'::regclass,true) AS definition,
                relacl::text AS acl FROM pg_class WHERE oid='evaluation_run_command'::regclass`,
      );
      expect(restoredCommandView.rows).toEqual(priorCommandView.rows);
      await migrateDown(target.pool, {
        ...target.context,
        runtimeRole: target.context.runtimeRole,
        targetVersion: versionBefore("hide_evaluation_runs"),
        allowDestructive: true,
        environment: "test",
      });
      const visibilityColumn = await target.pool.query<{ readonly present: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='threads' AND column_name='is_evaluation') AS present",
      );
      expect(visibilityColumn.rows[0]?.present).toBe(false);
      const executionTables = await target.pool.query<{ readonly table_name: string | null }>(
        "SELECT to_regclass('agent_evaluation_case_jobs')::text AS table_name",
      );
      expect(executionTables.rows[0]?.table_name).toBe("agent_evaluation_case_jobs");
      await migrateDown(target.pool, {
        ...target.context,
        runtimeRole: target.context.runtimeRole,
        targetVersion: versionBefore("evaluation_execution"),
        allowDestructive: true,
        environment: "test",
      });
      const removedExecution = await target.pool.query<{ readonly table_name: string | null }>(
        "SELECT to_regclass('agent_evaluation_case_jobs')::text AS table_name",
      );
      expect(removedExecution.rows[0]?.table_name).toBeNull();
      const baseTables = await target.pool.query<{ readonly table_name: string | null }>(
        "SELECT to_regclass('agent_evaluation_suites')::text AS table_name",
      );
      expect(baseTables.rows[0]?.table_name).toBe("agent_evaluation_suites");
      await migrateDown(target.pool, {
        ...target.context,
        runtimeRole: target.context.runtimeRole,
        targetVersion: versionBefore("agent_evaluations"),
        allowDestructive: true,
        environment: "test",
      });
      const removed = await target.pool.query<{ readonly table_name: string | null }>(
        "SELECT to_regclass('agent_evaluation_suites')::text AS table_name",
      );
      expect(removed.rows[0]?.table_name).toBeNull();
      await migrateUp(target.pool, target.context);
      const restored = await target.pool.query<{ readonly table_name: string | null }>(
        "SELECT to_regclass('agent_evaluation_suites')::text AS table_name",
      );
      expect(restored.rows[0]?.table_name).toBe("agent_evaluation_suites");
    } finally {
      await rm(directory, { recursive: true, force: true });
      await target.close();
    }
  });

  it("真实 Migrator 跨租户回填客户端工具 Thread 及多级 Fork 后代", async () => {
    const target = await createIsolatedMigrationTarget("client_history_backfill");
    const migrationDir = await mkdtemp(join(tmpdir(), "hoox-client-history-migrations-"));
    const runtime = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
      maxConnections: 4,
    });
    try {
      const migrations = await loadMigrations();
      const markerMigration = migrations.find(
        (migration) => migration.name === "thread_client_tool_history",
      );
      if (markerMigration === undefined) throw new Error("缺少客户端历史标记迁移");
      const previousMigrations = migrations.filter(
        (migration) => migration.version < markerMigration.version,
      );
      for (const migration of previousMigrations) {
        for (const direction of ["up", "down"] as const) {
          const name = `${String(migration.version).padStart(4, "0")}_${migration.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, name), join(migrationDir, name));
        }
      }
      const identity = await target.pool.query<{ readonly current_user: string }>(
        "SELECT current_user",
      );
      expect(identity.rows[0]?.current_user).toBe(target.context.migratorRole);
      await migrateUp(target.pool, { ...target.context, directory: migrationDir });

      const suffix = `client_history_backfill_${process.pid}_${Date.now()}`;
      const source = await createThreadFixture(`${suffix}_source`, new PgCoreRepositories(runtime));
      const child = await createThreadFixture(`${suffix}_child`, new PgCoreRepositories(runtime));
      const grandchild = await createThreadFixture(
        `${suffix}_grandchild`,
        new PgCoreRepositories(runtime),
      );
      const unrelated = await createThreadFixture(
        `${suffix}_unrelated`,
        new PgCoreRepositories(runtime),
      );
      for (const [targetFixture, sourceFixture] of [
        [child, source],
        [grandchild, child],
      ] as const) {
        await asTenant(
          runtime,
          targetFixture.scope.tenantId,
          targetFixture.user.id,
          async (client) => {
            await client.query(
              `INSERT INTO thread_forks(
               tenant_id,child_thread_id,source_tenant_id,source_thread_id,
               fork_kind,created_by_user_id
             ) VALUES($1,$2,$3,$4,'team_publish',$5)`,
              [
                targetFixture.scope.tenantId,
                targetFixture.thread.id,
                sourceFixture.scope.tenantId,
                sourceFixture.thread.id,
                targetFixture.user.id,
              ],
            );
          },
        );
      }

      await withTransaction(administrativePool, async (client) => {
        await client.query("SET LOCAL session_replication_role='replica'");
        await client.query(
          `INSERT INTO "${target.context.schema}".client_tool_calls(
             tenant_id,run_id,thread_id,attempt_id,call_id,tool_name,arguments,deadline
           ) VALUES($1,'legacy_run',$2,'legacy_attempt','legacy_call','lookup',
                    '{"secret":"redacted-fixture"}'::jsonb,clock_timestamp())`,
          [source.scope.tenantId, source.thread.id],
        );
      });

      await migrateUp(target.pool, target.context);
      const observed: boolean[] = [];
      for (const fixture of [source, child, grandchild, unrelated]) {
        const result = await asTenant(
          runtime,
          fixture.scope.tenantId,
          fixture.user.id,
          async (client) =>
            await client.query<{ readonly has_client_tool_history: boolean }>(
              `SELECT has_client_tool_history FROM threads WHERE tenant_id=$1 AND id=$2`,
              [fixture.scope.tenantId, fixture.thread.id],
            ),
        );
        observed.push(result.rows[0]?.has_client_tool_history ?? true);
      }
      expect(observed).toEqual([true, true, true, false]);
      expect(observed.filter(Boolean)).toHaveLength(3);
      const rls = await target.pool.query<{
        readonly relrowsecurity: boolean;
        readonly relforcerowsecurity: boolean;
      }>(
        `SELECT relrowsecurity,relforcerowsecurity FROM pg_class
          WHERE oid=ANY(ARRAY['threads'::regclass,'thread_forks'::regclass,'client_tool_calls'::regclass])
          ORDER BY relname`,
      );
      expect(rls.rows).toHaveLength(3);
      expect(rls.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
      expect(
        (
          await target.pool.query(
            `SELECT policyname FROM pg_policies
              WHERE schemaname=current_schema()
                AND policyname LIKE 'client_tool_history_backfill_%'`,
          )
        ).rows,
      ).toEqual([]);
    } finally {
      await runtime.end();
      await rm(migrationDir, { recursive: true, force: true });
      await target.close();
    }
  });

  it("14→15 升级以真实 Migrator 回填正常 Webhook，并允许 Dispatcher 投递且可回退", async () => {
    const target = await createIsolatedMigrationTarget("webhook_v15_backfill", {
      throughVersion: 78,
    });
    const webhook = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      expect(
        (await target.pool.query<{ readonly current_user: string }>("SELECT current_user")).rows[0]
          ?.current_user,
      ).toBe(target.context.migratorRole);
      const { tenant, user } = await seedWebhookTenant(target, "v15_backfill");
      const runId = `run_webhook_v15_${process.pid}`;
      await seedWebhookRun(target, tenant, user, runId);
      const repository = new PgWebhookRepository(webhook.runtime);
      const subscription = await repository.create({
        scope: { tenantId: tenant, userId: user },
        name: "migration backfill",
        endpointUrl: "https://hooks.example.invalid/migration-backfill",
        eventTypes: ["run.succeeded"],
        secret: webhookSecret("v15_backfill"),
      });
      await asTenant(webhook.runtime, tenant, user, async (client) => {
        await enqueueRunStatusWebhook(client, {
          tenantId: tenant,
          runId,
          status: "succeeded",
          runVersion: 1,
          occurredAt: "2026-11-20T00:00:00.000Z",
        });
      });

      await migrateDown(target.pool, {
        ...target.context,
        runtimeRole: target.context.runtimeRole,
        targetVersion: 14,
        allowDestructive: true,
        environment: "test",
      });
      const atVersion14 = await administrativePool.query<{ readonly present: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema=$1 AND table_name='webhook_outbox' AND column_name='source_run_origin') AS present`,
        [target.context.schema],
      );
      expect(atVersion14.rows[0]?.present).toBe(false);

      // migrateUp 的连接身份是真实、无 BYPASSRLS 的 Migrator；正常 Outbox 必须可见并回填。
      await migrateUp(target.pool, target.context);
      const migrated = await administrativePool.query<{
        readonly event_id: string;
        readonly source_run_id: string;
        readonly source_run_origin: string;
        readonly state: string;
      }>(
        `SELECT event_id,source_run_id,source_run_origin,state FROM "${target.context.schema}".webhook_outbox
          WHERE tenant_id=$1 AND payload->'data'->>'runId'=$2`,
        [tenant, runId],
      );
      expect(migrated.rows).toHaveLength(1);
      expect(migrated.rows[0]).toMatchObject({
        source_run_id: runId,
        source_run_origin: "normal",
        state: "pending",
      });
      const store = new PgWebhookOutboxStore(webhook.dispatcher);
      const delivery = await store.claim({ owner: "migration-backfill" });
      expect(delivery).toMatchObject({
        webhookId: subscription.id,
        eventId: migrated.rows[0]?.event_id,
      });
      if (delivery === undefined) throw new Error("升级后正常投递不可领取");
      await expect(store.startSend(delivery, 0, (secret) => secret)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("v15_backfill"),
      });
    } finally {
      await webhook.close();
      await target.close();
    }
  });

  it("Webhook 角色边界：Dispatcher 只读投递列，Runtime 与 Team Coordinator 不能改写密文或 Outbox", async () => {
    const target = await createIsolatedMigrationTarget("webhook_acl");
    const webhook = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const { tenant, user } = await seedWebhookTenant(target, "acl");
      const repository = new PgWebhookRepository(webhook.runtime);
      await seedWebhookRun(target, tenant, user, "run_team_dissolved");
      const created = await repository.create({
        scope: { tenantId: tenant, userId: user },
        name: "acl",
        endpointUrl: "https://hooks.example.invalid/acl",
        eventTypes: ["run.cancelled"],
        secret: webhookSecret("c1"),
      });

      const managementBindings = await administrativePool.query<{ roles: string[] }>(
        `SELECT ARRAY(SELECT pg_get_userbyid(r)::text FROM unnest(polroles) r) AS roles FROM pg_policy
          WHERE polrelid IN (format('%I.tenant_webhooks',$1::text)::regclass,format('%I.webhook_outbox',$1::text)::regclass)
            AND polname IN ('tenant_webhooks_tenant_policy','webhook_outbox_tenant_policy')`,
        [target.context.schema],
      );
      expect(managementBindings.rows).toEqual([
        { roles: [target.context.runtimeRole] },
        { roles: [target.context.runtimeRole] },
      ]);
      // Dispatcher：只读投递所需列，不能读取订阅名称、业务表或写入 Outbox。
      await expect(
        webhook.dispatcher.query("SELECT id,endpoint_url,secret_ciphertext FROM tenant_webhooks"),
      ).resolves.toMatchObject({ rowCount: 1 });
      for (const sql of [
        "SELECT name FROM tenant_webhooks",
        "SELECT created_by_user_id FROM tenant_webhooks",
        "SELECT last_error_code FROM webhook_outbox",
        "SELECT event_type FROM webhook_outbox",
        "SELECT id FROM runs LIMIT 1",
        "SELECT id FROM tenants LIMIT 1",
        `INSERT INTO webhook_outbox(tenant_id,id,webhook_id,event_id,event_type,payload) VALUES('${tenant}','x','${created.id}','e','run.cancelled','{}')`,
        "UPDATE tenant_webhooks SET secret_ciphertext='{}'::jsonb",
        "DELETE FROM webhook_outbox",
      ])
        await expect(webhook.dispatcher.query(sql), sql).rejects.toMatchObject({ code: "42501" });

      // Runtime：不能改写目的地址，也不能读取或结算 Outbox。
      await expect(
        asTenant(webhook.runtime, tenant, user, (client) =>
          client.query("UPDATE tenant_webhooks SET endpoint_url='https://evil.example.invalid/'"),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      for (const sql of [
        "SELECT id FROM webhook_outbox",
        "UPDATE webhook_outbox SET state='delivered'",
      ])
        await expect(
          asTenant(webhook.runtime, tenant, user, (client) => client.query(sql)),
          sql,
        ).rejects.toMatchObject({ code: "42501" });

      // Team Coordinator：只能为解散批量取消入队，不能读取或改写订阅密文与 Outbox。
      for (const sql of [
        "UPDATE tenant_webhooks SET secret_ciphertext='{}'::jsonb",
        "UPDATE tenant_webhooks SET disabled_at=clock_timestamp(),disabled_reason='x'",
        "SELECT secret_ciphertext FROM tenant_webhooks",
        "SELECT endpoint_url FROM tenant_webhooks",
        "UPDATE webhook_outbox SET state='disabled'",
        "SELECT id FROM webhook_outbox",
      ])
        await expect(
          asTenant(webhook.team, tenant, user, (client) => client.query(sql)),
          sql,
        ).rejects.toMatchObject({ code: "42501" });
      await asTenant(webhook.team, tenant, user, (client) =>
        enqueueRunStatusWebhook(client, {
          tenantId: tenant,
          runId: "run_team_dissolved",
          status: "cancelled",
          runVersion: 3,
          occurredAt: "2026-11-20T00:00:00.000Z",
        }),
      );
      const queued = await administrativePool.query<{ secret: unknown; event_type: string }>(
        `SELECT webhook.secret_ciphertext AS secret,outbox.event_type
           FROM "${target.context.schema}".webhook_outbox outbox
           JOIN "${target.context.schema}".tenant_webhooks webhook
             ON webhook.tenant_id=outbox.tenant_id AND webhook.id=outbox.webhook_id
          WHERE outbox.tenant_id=$1`,
        [tenant],
      );
      expect(queued.rows).toEqual([{ secret: webhookSecret("c1"), event_type: "run.cancelled" }]);

      // Dispatcher 只能停用订阅，不能恢复启用。
      await repository.disable({ tenantId: tenant, userId: user }, created.id);
      const reenabled = await webhook.dispatcher.query(
        "UPDATE tenant_webhooks SET disabled_at=NULL,disabled_reason=NULL WHERE id=$1",
        [created.id],
      );
      expect(reenabled.rowCount).toBe(0);
    } finally {
      await webhook.close();
      await target.close();
    }
  });

  it("Webhook Dispatcher 角色更换后撤销旧角色的 Schema、表与列权限", async () => {
    const target = await createIsolatedMigrationTarget("webhook_rebind");
    const replacementRole = `${target.context.webhookDispatcherRole}_next`;
    const password = randomBytes(24).toString("hex");
    await administrativePool.query(
      `CREATE ROLE "${replacementRole}" LOGIN PASSWORD '${password}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
       GRANT CONNECT ON DATABASE "${databaseName}" TO "${replacementRole}"`,
    );
    const replacementUrl = new URL(migrationDatabaseUrl);
    replacementUrl.username = replacementRole;
    replacementUrl.password = password;
    const oldDispatcher = createPostgresPool({
      connectionString: target.webhookDispatcherConnectionString,
      schema: target.context.schema,
      maxConnections: 1,
    });
    const newDispatcher = createPostgresPool({
      connectionString: replacementUrl.toString(),
      schema: target.context.schema,
      maxConnections: 1,
    });
    try {
      await migrateUp(target.pool, target.context);
      await expect(oldDispatcher.query("SELECT id FROM webhook_outbox")).resolves.toBeDefined();
      await bootstrapRuntimeAccess(target.pool, {
        ...target.context,
        webhookDispatcherRole: replacementRole,
      });
      // 失去 Schema USAGE 后对象解析即失败（42P01），否则为权限拒绝（42501）。
      for (const sql of [
        "SELECT id FROM webhook_outbox",
        "SELECT endpoint_url FROM tenant_webhooks",
        "UPDATE webhook_outbox SET state='pending'",
      ])
        await expect(oldDispatcher.query(sql), sql).rejects.toSatisfy(
          (error: { code?: string }) => error.code === "42501" || error.code === "42P01",
        );
      const residual = await administrativePool.query<{
        readonly usage: boolean;
        readonly outbox: boolean;
        readonly subscriptions: boolean;
      }>(
        `SELECT has_schema_privilege($1,$2,'USAGE') AS usage,
                has_any_column_privilege($1,format('%I.webhook_outbox',$2::text),'SELECT') AS outbox,
                has_any_column_privilege($1,format('%I.tenant_webhooks',$2::text),'SELECT') AS subscriptions`,
        [target.context.webhookDispatcherRole, target.context.schema],
      );
      expect(residual.rows[0]).toEqual({ usage: false, outbox: false, subscriptions: false });
      const policies = await administrativePool.query<{ readonly roles: string[] }>(
        `SELECT ARRAY(SELECT member::regrole::text FROM unnest(polroles) member) AS roles
           FROM pg_policy WHERE polname='webhook_outbox_dispatcher_policy'
            AND polrelid=format('%I.webhook_outbox',$1::text)::regclass`,
        [target.context.schema],
      );
      expect(policies.rows[0]?.roles).toEqual([replacementRole]);
      await expect(newDispatcher.query("SELECT id FROM webhook_outbox")).resolves.toBeDefined();
    } finally {
      await oldDispatcher.end();
      await newDispatcher.end();
      await target.close();
      await administrativePool.query(
        `REVOKE CONNECT ON DATABASE "${databaseName}" FROM "${replacementRole}";
         DROP ROLE "${replacementRole}"`,
      );
    }
  });

  it("Webhook 停用、轮换与次数上限在领取时对整个订阅生效", async () => {
    const target = await createIsolatedMigrationTarget("webhook_claim");
    const webhook = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const { tenant, user } = await seedWebhookTenant(target, "claim");
      const scope = { tenantId: tenant, userId: user };
      const repository = new PgWebhookRepository(webhook.runtime);
      const primary = await repository.create({
        scope,
        name: "primary",
        endpointUrl: "https://hooks.example.invalid/primary",
        eventTypes: ["run.succeeded", "run.failed"],
        secret: webhookSecret("c1"),
      });
      for (const runId of [
        "run_rollback",
        "run_one",
        "run_two",
        "run_after_disable",
        "run_manual_a",
        "run_manual_b",
      ]) {
        await seedWebhookRun(target, tenant, user, runId);
      }
      const event = (runId: string) =>
        runWebhookPayload({
          tenantId: tenant,
          runId,
          status: "succeeded",
          runVersion: 1,
          occurredAt: "2026-11-20T00:00:00.000Z",
        });
      const enqueue = (runId: string, commit = true) =>
        asTenant(webhook.runtime, tenant, user, async (client) => {
          const payload = event(runId);
          if (payload === undefined) throw new Error("事件缺失");
          await enqueueWebhookEvent({ client, tenantId: tenant, payload });
          if (!commit) throw new Error("ROLLBACK_FOR_TEST");
        });
      const outbox = async () =>
        (
          await administrativePool.query<{
            readonly id: string;
            readonly webhook_id: string;
            readonly state: string;
            readonly attempts: number;
            readonly last_error_code: string | null;
          }>(
            `SELECT id,webhook_id,state,attempts,last_error_code
               FROM "${target.context.schema}".webhook_outbox ORDER BY created_at,id`,
          )
        ).rows;

      // 回滚不入队，重放同一事件不重复入队。
      await expect(enqueue("run_rollback", false)).rejects.toThrow("ROLLBACK_FOR_TEST");
      expect(await outbox()).toEqual([]);
      await enqueue("run_one");
      await enqueue("run_one");
      expect(await outbox()).toHaveLength(1);

      // 每次发送前读取当前密钥：轮换后已领取但未发出的投递也使用新密钥。
      const store = new PgWebhookOutboxStore(webhook.dispatcher, {
        maxAttempts: 2,
        leaseMs: 30_000,
      });
      const first = await store.claim({ owner: "it" });
      expect(first?.endpointUrl).toBe("https://hooks.example.invalid/primary");
      if (first === undefined) throw new Error("未领取");
      await expect(store.startSend(first, 0, (secret) => secret)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("c1"),
      });
      // 第二条事件先写入，但在另一连接的轮换提交后才提交，不能固化旧密钥。
      await asTenant(webhook.runtime, tenant, user, async (client) => {
        const payload = event("run_two");
        if (!payload) throw new Error("事件缺失");
        await enqueueWebhookEvent({ client, tenantId: tenant, payload });
        expect(await repository.rotate(scope, primary.id, webhookSecret("c2"))).toBe(true);
      });
      expect(await outbox()).toHaveLength(2);
      await expect(store.startSend(first, 0, (secret) => secret)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("c2"),
      });
      // 剩余租约不足以覆盖发送时限时拒绝发送。
      await expect(store.startSend(first, 60_000, (secret) => secret)).resolves.toEqual({
        outcome: "skip",
      });
      // 同一 Tenant 已在途时，排除该 Tenant 后不再领取。
      await expect(
        store.claim({ owner: "it", excludedTenantIds: [tenant] }),
      ).resolves.toBeUndefined();
      await store.settle(first, { kind: "retry", errorCode: "timeout", delayMs: 0 });

      // 次数上限在领取时强制：最后一次尝试未结算且租约过期后直接进入终态并停用整个订阅。
      const second = await store.claim({ owner: "it" });
      const third = await store.claim({ owner: "it" });
      if (second === undefined || third === undefined) throw new Error("未领取");
      expect([second.attempts, third.attempts].sort()).toEqual([1, 2]);
      const last = second.attempts === 2 ? second : third;
      const other = second.attempts === 2 ? third : second;
      await expect(store.startSend(last, 0, (secret) => secret)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("c2"),
      });
      await expect(store.startSend(other, 0, (secret) => secret)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("c2"),
      });
      await store.settle(other, { kind: "retry", errorCode: "timeout", delayMs: 0 });
      await administrativePool.query(
        `UPDATE "${target.context.schema}".webhook_outbox SET claim_expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND id=$2`,
        [tenant, last.id],
      );
      await expect(store.claim({ owner: "it" })).resolves.toBeUndefined();
      const exhausted = (await outbox()).find((row) => row.id === last.id);
      expect(exhausted).toMatchObject({
        state: "disabled",
        attempts: 2,
        last_error_code: "attempts_exhausted",
      });
      // 迟到的结算不能把已终结的记录拉回。
      await store.settle(last, { kind: "delivered" });
      expect((await outbox()).find((row) => row.id === last.id)?.state).toBe("disabled");
      expect((await repository.list(scope))[0]).toMatchObject({
        id: primary.id,
        disabledReason: "delivery_attempts_exhausted",
      });
      // 自动停用作用于整个订阅：同订阅其余积压不再领取，新事件不再入队。
      expect((await outbox()).find((row) => row.id === other.id)?.state).toBe("pending");
      await enqueue("run_after_disable");
      expect(await outbox()).toHaveLength(2);

      // 手动停用：已领取未发出的投递在复核时结算为 webhook_disabled，积压不再领取。
      const manual = await repository.create({
        scope,
        name: "manual",
        endpointUrl: "https://hooks.example.invalid/manual",
        eventTypes: ["run.succeeded"],
        secret: webhookSecret("m1"),
      });
      await enqueue("run_manual_a");
      await enqueue("run_manual_b");
      const manualStore = new PgWebhookOutboxStore(webhook.dispatcher);
      const claimed = await manualStore.claim({ owner: "it" });
      if (claimed === undefined) throw new Error("未领取");
      expect(claimed.webhookId).toBe(manual.id);
      await repository.disable(scope, manual.id);
      await expect(manualStore.startSend(claimed, 0, (secret) => secret)).resolves.toEqual({
        outcome: "skip",
      });
      expect((await outbox()).find((row) => row.id === claimed.id)).toMatchObject({
        state: "disabled",
        last_error_code: "webhook_disabled",
      });
      await expect(manualStore.claim({ owner: "it" })).resolves.toBeUndefined();

      await seedWebhookRun(target, tenant, user, "run_evaluation", "evaluation");
      await withTransaction(administrativePool, async (client) => {
        await client.query(`SET LOCAL search_path TO "${target.context.schema}"`);
        await client.query(
          "SELECT set_config('app.tenant_id',$1,true),set_config('app.user_id',$2,true)",
          [tenant, user],
        );
        const payload = event("run_evaluation");
        if (!payload) throw new Error("评测事件缺失");
        await enqueueWebhookEvent({ client, tenantId: tenant, payload });
      });
      const evaluationEnqueue = await administrativePool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${target.context.schema}".webhook_outbox
          WHERE tenant_id=$1 AND source_run_id='run_evaluation'`,
        [tenant],
      );
      expect(evaluationEnqueue.rows[0]?.count).toBe("0");

      await administrativePool.query(
        `INSERT INTO "${target.context.schema}".webhook_outbox(
           tenant_id,id,webhook_id,event_id,event_type,payload,source_run_id,source_run_origin
         ) VALUES($1,'outbox_eval_legacy',$2,'event_eval_legacy','run.succeeded',$3::jsonb,
                  'run_evaluation','evaluation')`,
        [tenant, primary.id, JSON.stringify(event("run_evaluation"))],
      );
      await expect(store.claim({ owner: "it" })).resolves.toBeUndefined();
      expect((await outbox()).find((row) => row.id === "outbox_eval_legacy")).toMatchObject({
        state: "disabled",
        last_error_code: "source_not_allowed",
      });

      const sourceGuard = await repository.create({
        scope,
        name: "source-guard",
        endpointUrl: "https://hooks.example.invalid/source-guard",
        eventTypes: ["run.succeeded"],
        secret: webhookSecret("sg"),
      });
      await seedWebhookRun(target, tenant, user, "run_send_guard");
      await asTenant(webhook.runtime, tenant, user, async (client) => {
        const payload = event("run_send_guard");
        if (!payload) throw new Error("普通事件缺失");
        await enqueueWebhookEvent({ client, tenantId: tenant, payload });
      });
      const sendGuard = await store.claim({ owner: "it" });
      if (!sendGuard || sendGuard.webhookId !== sourceGuard.id)
        throw new Error("普通 Webhook 领取失败");
      await administrativePool.query(
        `UPDATE "${target.context.schema}".webhook_outbox
            SET source_run_id='run_evaluation',source_run_origin='evaluation'
          WHERE tenant_id=$1 AND id=$2`,
        [tenant, sendGuard.id],
      );
      await expect(store.startSend(sendGuard, 0, (secret) => secret)).resolves.toEqual({
        outcome: "skip",
      });
      expect((await outbox()).find((row) => row.id === sendGuard.id)).toMatchObject({
        state: "disabled",
        last_error_code: "source_not_allowed",
      });
    } finally {
      await webhook.close();
      await target.close();
    }
  });

  it("Webhook 并发逻辑删除与 Run 取消不会回滚业务状态", async () => {
    const fixture = await createFixture(`webhook_delete_race_${process.pid}`);
    const repository = new PgWebhookRepository(runtimePool);
    const webhook = await repository.create({
      scope: fixture.scope,
      name: "delete-race",
      endpointUrl: "https://hooks.example.invalid/delete-race",
      eventTypes: ["run.cancelled"],
      secret: webhookSecret("race"),
    });
    const current = await repositories.runs.get(fixture.scope, fixture.run.id);
    if (!current) throw new Error("Run 缺失");
    const cancelled = transitionRun(current.entity, "cancelled", timestamp(35));
    const barrier = await administrativePool.connect();
    let cancellation: Promise<unknown> | undefined;
    try {
      const blocker = await barrier.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid,pg_advisory_lock(hashtext($1))",
        [fixture.scope.tenantId],
      );
      // BEFORE INSERT 在订阅快照已选中、外键检查之前暂停，强制覆盖原物理删除会失败的交错。
      await administrativePool.query(`
        CREATE FUNCTION "${schema}".webhook_delete_barrier() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_advisory_xact_lock(hashtext(NEW.tenant_id));
          RETURN NEW;
        END $$;
        CREATE TRIGGER webhook_delete_barrier BEFORE INSERT ON "${schema}".webhook_outbox
          FOR EACH ROW EXECUTE FUNCTION "${schema}".webhook_delete_barrier();
      `);
      cancellation = repositories.runs.update(fixture.scope, cancelled, current.version);
      const completed = cancellation.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await expect
        .poll(async () => {
          const waiting = await administrativePool.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting",
            [blocker.rows[0]?.pid],
          );
          return waiting.rows[0]?.waiting;
        })
        .toBe(true);
      // 两个业务事务使用独立连接；删除必须在取消事务恢复外键检查之前完成。
      expect(await repository.remove(fixture.scope, webhook.id)).toBe(true);
      await barrier.query("SELECT pg_advisory_unlock(hashtext($1))", [fixture.scope.tenantId]);
      expect(await completed).toMatchObject({ value: { outcome: "updated" } });
    } finally {
      await barrier.query("SELECT pg_advisory_unlock_all()");
      await cancellation?.catch(() => undefined);
      barrier.release();
      await administrativePool.query(
        `DROP TRIGGER IF EXISTS webhook_delete_barrier ON "${schema}".webhook_outbox; DROP FUNCTION IF EXISTS "${schema}".webhook_delete_barrier()`,
      );
    }
    expect((await repositories.runs.get(fixture.scope, fixture.run.id))?.entity.status).toBe(
      "cancelled",
    );
    expect(await repository.list(fixture.scope)).toEqual([]);
    expect(await repository.remove(fixture.scope, webhook.id)).toBe(false);
    expect(await repository.disable(fixture.scope, webhook.id)).toBeUndefined();
    expect(await repository.rotate(fixture.scope, webhook.id, webhookSecret("after_delete"))).toBe(
      false,
    );
  });

  it("Webhook 数据库客户端截止时间淘汰悬挂连接后可继续使用连接池", async () => {
    const pool = createPostgresPool({
      connectionString: runtimeDatabaseUrl,
      schema,
      maxConnections: 1,
    });
    try {
      let previousPid: number | undefined;
      await expect(
        withTransaction(
          pool,
          async (client) => {
            const result = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            previousPid = result.rows[0]?.pid;
            await client.query("SELECT pg_sleep(10)");
          },
          { deadlineMs: 100 },
        ),
      ).rejects.toThrow("POSTGRES_TRANSACTION_DEADLINE_EXCEEDED");
      const next = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      expect(next.rows[0]?.pid).not.toBe(previousPid);
      expect(next.rows[0]?.pid).toEqual(expect.any(Number));
    } finally {
      await pool.end();
    }
  });

  it("Webhook 事件随 API 取消在同一事务入队，版本冲突与重放不重复入队", async () => {
    const fixture = await createFixture(`webhook_cancel_${process.pid}`);
    const repository = new PgWebhookRepository(runtimePool);
    await repository.create({
      scope: fixture.scope,
      name: "cancel",
      endpointUrl: "https://hooks.example.invalid/cancel",
      eventTypes: ["run.cancelled", "run.succeeded"],
      secret: webhookSecret("c1"),
    });
    const current = await repositories.runs.get(fixture.scope, fixture.run.id);
    if (current === undefined) throw new Error("Run 缺失");
    const cancelled = transitionRun(current.entity, "cancelled", timestamp(30));
    // 在隔离 Schema 注入入队失败，直接证明取消与事件之间没有独立提交窗口。
    await administrativePool.query(
      `ALTER TABLE "${schema}".webhook_outbox ADD CONSTRAINT it_reject_cancel CHECK (event_type <> 'run.cancelled') NOT VALID`,
    );
    try {
      await expect(
        repositories.runs.update(fixture.scope, cancelled, current.version),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      expect(await repositories.runs.get(fixture.scope, fixture.run.id)).toEqual(current);
    } finally {
      await administrativePool.query(
        `ALTER TABLE "${schema}".webhook_outbox DROP CONSTRAINT it_reject_cancel`,
      );
    }
    await expect(
      repositories.runs.update(fixture.scope, cancelled, current.version),
    ).resolves.toMatchObject({ outcome: "updated" });
    await expect(
      repositories.runs.update(fixture.scope, cancelled, current.version),
    ).resolves.toEqual({ outcome: "conflict" });
    const rows = await administrativePool.query<{
      readonly event_type: string;
      readonly event_id: string;
      readonly payload: { readonly id: string; readonly data: Record<string, unknown> };
    }>(`SELECT event_type,event_id,payload FROM "${schema}".webhook_outbox WHERE tenant_id=$1`, [
      fixture.scope.tenantId,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.event_type).toBe("run.cancelled");
    expect(Object.keys(rows.rows[0]?.payload ?? {}).sort()).toEqual([
      "createdAt",
      "data",
      "id",
      "type",
    ]);
    expect(rows.rows[0]?.payload.data).toEqual({ runId: fixture.run.id, status: "cancelled" });
    expect(rows.rows[0]?.payload.id).toBe(rows.rows[0]?.event_id);
  });

  it("为迁移前已有 Thread 回填不可变默认 Agent 绑定", async () => {
    const target = await createIsolatedMigrationTarget("agent_backfill");
    const oldMigrations = await mkdtemp(join(tmpdir(), "hoox-agent-old-migrations-"));
    const seedPool = createPostgresPool({
      connectionString: bootstrapDatabaseUrl,
      schema: target.context.schema,
      maxConnections: 2,
    });
    try {
      for (const name of [
        "0001_baseline.up.sql",
        "0001_baseline.down.sql",
        "0002_inline_tool_receipts.up.sql",
        "0002_inline_tool_receipts.down.sql",
      ]) {
        await copyFile(join(sourceMigrationDirectory, name), join(oldMigrations, name));
      }
      await migrateUp(target.pool, { ...target.context, directory: oldMigrations });
      const tenant = "tenant_agent_backfill";
      const user = "user_agent_backfill";
      await withTenantTransaction(seedPool, { tenantId: tenant, userId: user }, async (client) => {
        await client.query("INSERT INTO app_users(id,created_at) VALUES($1,clock_timestamp())", [
          user,
        ]);
        await client.query(
          "INSERT INTO tenants(id,kind,owner_user_id,created_at) VALUES($1,'personal',$2,clock_timestamp())",
          [tenant, user],
        );
        await client.query(
          "INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at) VALUES($1,'membership_agent_backfill',$2,'owner','active',clock_timestamp())",
          [tenant, user],
        );
        await client.query(
          "INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at) VALUES($1,'thread_agent_backfill',$2,'既有任务','active',clock_timestamp(),clock_timestamp())",
          [tenant, user],
        );
      });
      try {
        await migrateUp(target.pool, target.context);
      } catch (error) {
        const sqlState = sqlStateFromCause(error) ?? "unknown";
        throw new Error(`升级迁移前 Thread 时失败，SQLSTATE=${sqlState}`);
      }
      const binding = await withTenantTransaction(
        seedPool,
        { tenantId: tenant, userId: user },
        (client) =>
          client.query(
            "SELECT agent_definition_id FROM threads WHERE tenant_id=$1 AND id='thread_agent_backfill'",
            [tenant],
          ),
      );
      expect(binding.rows[0]?.agent_definition_id).toBe("agent_default");
    } finally {
      await seedPool.end();
      await rm(oldMigrations, { recursive: true, force: true });
      await target.close();
    }
  });
  it("带数据旧库升级在即时约束下保留 Agent 与 Thread，未修复 SQL 以 55006 失败", async () => {
    const target = await createIsolatedMigrationTarget("populated_upgrade", {
      throughVersion: 78,
    });
    const migrations = await loadMigrations(target.context);
    const snapshotMigration = migrations.find(
      (migration) => migration.name === "run_agent_snapshots",
    );
    if (snapshotMigration === undefined) throw new Error("缺少 RunAgentSnapshot 迁移");
    const previousMigrations = migrations.filter(
      (migration) => migration.version < snapshotMigration.version,
    );
    const previousVersion = previousMigrations.at(-1)?.version;
    if (previousVersion === undefined) throw new Error("缺少旧库迁移基线");
    const oldMigrations = await mkdtemp(join(tmpdir(), "hoox-populated-migrations-"));
    const seedPool = createPostgresPool({
      connectionString: bootstrapDatabaseUrl,
      schema: target.context.schema,
      maxConnections: 2,
    });
    try {
      for (const migration of previousMigrations) {
        for (const direction of ["up", "down"]) {
          const name = `${String(migration.version).padStart(4, "0")}_${migration.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, name), join(oldMigrations, name));
        }
      }
      const previousRecords = await migrateUp(target.pool, {
        ...target.context,
        directory: oldMigrations,
      });
      await withTransaction(seedPool, async (client) => {
        await client.query(`
          INSERT INTO app_users(id,created_at) VALUES('user_upgrade',clock_timestamp());
          INSERT INTO tenants(id,kind,owner_user_id,created_at)
            VALUES('tenant_upgrade','personal','user_upgrade',clock_timestamp());
          INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
            VALUES('tenant_upgrade','membership_upgrade','user_upgrade','owner','active',clock_timestamp());
          INSERT INTO agent_definitions(id,status,generation,availability_mode)
            VALUES('agent_upgrade','published',1,'all_tenants');
          INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
            SELECT 'agent_upgrade_revision','agent_upgrade',1,'published',content,content_digest,'user_upgrade'
              FROM agent_revisions WHERE id='agent_default_revision_1';
          UPDATE agent_definitions SET current_revision_id='agent_upgrade_revision' WHERE id='agent_upgrade';
          INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id)
            VALUES('tenant_upgrade','thread_upgrade','user_upgrade','既有默认任务','active',clock_timestamp(),clock_timestamp(),'agent_default'),
                  ('tenant_upgrade','thread_custom','user_upgrade','既有自定义任务','active',clock_timestamp(),clock_timestamp(),'agent_upgrade');
          INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
            VALUES('tenant_upgrade','run_upgrade','thread_upgrade','succeeded',clock_timestamp(),clock_timestamp());
        `);
      });
      const originalRevisions = await seedPool.query<{
        id: string;
        content: Record<string, unknown>;
        content_digest: string;
      }>("SELECT id,content,content_digest FROM agent_revisions ORDER BY id");

      // 旧执行器在新事务保留初始延迟属性；直接执行原迁移复现 UPDATE 后 ALTER 的真实失败。
      await expect(
        withTransaction(target.pool, async (client) => {
          await client.query("SELECT set_config('app.runtime_role', $1, true)", [
            target.context.runtimeRole,
          ]);
          await client.query("SET CONSTRAINTS ALL DEFERRED");
          await client.query(snapshotMigration.upSql);
        }),
      ).rejects.toMatchObject({ code: "55006" });
      expect(
        (await target.pool.query("SELECT to_regclass('run_agent_snapshots') AS relation")).rows,
      ).toEqual([{ relation: null }]);

      const expectedRecords = migrations.map(({ version, name, checksum }) => ({
        version,
        name,
        checksum,
      }));
      expect(await migrateUp(target.pool, target.context)).toEqual(expectedRecords);
      const definitions = await seedPool.query(
        "SELECT id,current_revision_id,generation::text FROM agent_definitions ORDER BY id",
      );
      expect(definitions.rows).toEqual([
        {
          id: "agent_default",
          current_revision_id: "agent_default_revision_platform_memory",
          generation: "2",
        },
        { id: "agent_upgrade", current_revision_id: "agent_upgrade_revision", generation: "1" },
      ]);
      const revision = await seedPool.query(
        "SELECT content,content_digest FROM agent_revisions WHERE id='agent_default_revision_platform_memory'",
      );
      const originalContent = originalRevisions.rows.find(
        (row) => row.id === "agent_default_revision_1",
      )?.content;
      if (originalContent === undefined) throw new Error("缺少默认 Agent 原始 Revision");
      const { longTermMemoryEnabled: _oldMemory, ...unchangedContent } = originalContent;
      expect(revision.rows[0]?.content).toEqual({
        ...unchangedContent,
        memory: { mode: "platform_default" },
      });
      expect(revision.rows[0]?.content_digest).toBe(digestCanonical(revision.rows[0]?.content));
      expect(
        (
          await seedPool.query(
            "SELECT id,content,content_digest FROM agent_revisions WHERE id=ANY($1::text[]) ORDER BY id",
            [originalRevisions.rows.map((row) => row.id)],
          )
        ).rows,
      ).toEqual(
        originalRevisions.rows.map((row) => ({
          ...row,
          content_digest: digestCanonical(row.content),
        })),
      );
      expect(
        (
          await seedPool.query(
            "SELECT id,agent_definition_id FROM threads WHERE tenant_id='tenant_upgrade' ORDER BY id",
          )
        ).rows,
      ).toEqual([
        { id: "thread_custom", agent_definition_id: "agent_upgrade" },
        { id: "thread_upgrade", agent_definition_id: "agent_default" },
      ]);
      expect(
        (
          await seedPool.query(
            "SELECT id,thread_id,status FROM runs WHERE tenant_id='tenant_upgrade'",
          )
        ).rows,
      ).toEqual([{ id: "run_upgrade", thread_id: "thread_upgrade", status: "succeeded" }]);
      expect(
        (
          await target.pool.query(
            `SELECT condeferrable,condeferred FROM pg_constraint
            WHERE conrelid='agent_definitions'::regclass AND conname='agent_definitions_current_revision_fk'`,
          )
        ).rows,
      ).toEqual([{ condeferrable: true, condeferred: true }]);
      expect(
        await migrateDown(target.pool, {
          ...target.context,
          targetVersion: previousVersion,
          allowDestructive: true,
          environment: "test",
        }),
      ).toEqual(previousRecords);
      expect(
        (
          await seedPool.query(
            "SELECT current_revision_id FROM agent_definitions WHERE id='agent_default'",
          )
        ).rows,
      ).toEqual([{ current_revision_id: "agent_default_revision_1" }]);
      expect(await migrateUp(target.pool, target.context)).toEqual(expectedRecords);
    } finally {
      await seedPool.end();
      await rm(oldMigrations, { recursive: true, force: true });
      await target.close();
    }
  });

  it("历史默认 Agent Revision 校验原始摘要后忽略回复语言", async () => {
    const revision = await readDefaultAgentRevision();
    expect(revision).toBeDefined();
    if (revision === undefined) throw new Error("默认 Agent Revision 不可见");

    expect(revision.content.operatorInstructions).toBe(DEFAULT_AGENT_OPERATOR_INSTRUCTIONS);
    expect(revision.content).not.toHaveProperty("replyLanguage");
    expect(revision.content).not.toHaveProperty("harnessPrompt");
    const stored = await administrativePool.query<{ readonly content: Record<string, unknown> }>(
      `SELECT content FROM "${schema}".agent_revisions WHERE id=$1`,
      [revision.id],
    );
    expect(stored.rows[0]?.content).toMatchObject({ replyLanguage: "zh-CN" });
    expect(digestCanonical(stored.rows[0]?.content)).toBe(revision.digest);
  });

  it("默认 Agent Revision 的工具配置跟随平台运行设置", async () => {
    const revision = await readDefaultAgentRevision();
    expect(revision?.content.tools).toEqual({ mode: "platform_default" });
    expect(revision?.content.memory).toEqual({ mode: "platform_default" });
    const seed = await administrativePool.query<{ readonly content: Record<string, unknown> }>(
      `SELECT content FROM "${schema}".agent_revisions WHERE id='agent_default_revision_1'`,
    );
    expect(seed.rows[0]?.content).toMatchObject({ longTermMemoryEnabled: false });
    expect(seed.rows[0]?.content).not.toHaveProperty("memory");
  });

  function pinnedModelFixture() {
    const cipher = new ModelProviderCredentialCipher(
      "integration-pinned-model-root-at-least-32-bytes",
    );
    const config = new PgAdminControlRepository(adminControlPool, cipher);
    const service = new AdminControlService(
      config,
      config,
      { async probeModel() {}, async probeMemory() {} },
      [],
    );
    const providerKey = "agent-pinned-model";
    const configurations = {
      providerKey,
      displayName: "Agent 固定模型测试供应商",
      protocol: "openai-completions",
      baseUrl: "https://pinned.example.invalid/v1",
      defaultModelId: "model-default",
      models: [
        {
          id: "model-default",
          name: "默认",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 65536,
          maxTokens: 4096,
        },
        {
          id: "model-selected",
          name: "固定",
          enabled: true,
          reasoning: false,
          input: ["text", "image"],
          contextWindow: 32768,
          maxTokens: 2048,
        },
        {
          id: "model-disabled",
          name: "停用",
          enabled: false,
          reasoning: false,
          input: ["text"],
          contextWindow: 32768,
          maxTokens: 1024,
        },
      ],
    } as const;
    const context = (actorUserId: string, idempotencyKey: string) => ({
      actorUserId,
      idempotencyKey,
      requestDigest: createHash("sha256").update(idempotencyKey).digest("hex"),
    });
    return { cipher, config, service, providerKey, configurations, context };
  }

  it("RunAgentSnapshot 只读解析精确的固定模型，不采用 active、默认条目或部署凭据", async () => {
    const manager = await createFixture("pinned_runtime_model");
    const other = await createFixture("pinned_other_tenant");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [manager.user.id],
    );
    const { cipher, config, service, providerKey, configurations, context } = pinnedModelFixture();
    const key = "placeholder-agent-pinned-api-key";
    // 发布要求固定的 Provider Revision 处于 active，因此先保存并激活 provider；
    // 发布后再保存一个更新的 active 版本，使固定版本成为非 active，运行时仍必须精确解析它。
    const provider = await service.saveModelConfiguration(
      context(manager.user.id, "pinned-model-runtime-pinned"),
      {
        ...configurations,
        expectedGeneration: await config.generation(manager.user.id),
        apiKey: key,
      },
    );
    try {
      const defaults = await readDefaultAgentRevision();
      if (!defaults) throw new Error("默认 Agent Revision 不可见");
      const reference = {
        mode: "pinned",
        providerKey,
        providerRevision: provider.revision,
        modelId: "model-selected",
      } as const;
      const agents = new PgAgentDefinitionRepository(adminControlPool);
      const draft = await agents.createDraft({
        actorUserId: manager.user.id,
        id: "agent_pinned_runtime_model",
        revisionId: "agent_pinned_runtime_revision",
        expectedGeneration: 0,
        idempotencyKey: "pinned-runtime-agent-draft",
        content: { ...defaults.content, model: reference },
      });
      await agents.publish({
        actorUserId: manager.user.id,
        definitionId: draft.definition.id,
        revisionId: draft.revision.id,
        expectedGeneration: 0,
        idempotencyKey: "pinned-runtime-agent-publish",
      });
      const active = await service.saveModelConfiguration(
        context(manager.user.id, "pinned-model-runtime-active"),
        {
          ...configurations,
          expectedGeneration: await config.generation(manager.user.id),
          apiKey: "placeholder-distinct-active-model-key",
        },
      );
      expect(active.revision).toBeGreaterThan(provider.revision);
      const thread = rehydrateThread(
        {
          ...manager.thread,
          id: "thread_agent_pinned_runtime",
          agentDefinitionId: draft.definition.id,
        },
        manager.tenant,
        manager.user,
        manager.membership,
      );
      expect(await repositories.threads.create(manager.scope, thread)).toMatchObject({
        outcome: "created",
      });
      const workspace = createWorkspace({
        id: workspaceId("workspace_agent_pinned_runtime"),
        thread,
        now: timestamp(4),
      });
      expect(await repositories.workspaces.create(manager.scope, workspace)).toEqual({
        outcome: "created",
      });
      const run = createRun({ id: runId("run_agent_pinned_runtime"), thread, now: timestamp(5) });
      expect(
        await new PgRunDispatchCreation(runtimePool).createQueuedRun({
          scope: manager.scope,
          thread,
          run,
          origin: "api",
          inputText: "执行",
          idempotency: {
            key: "pinned-runtime-create-run",
            requestHash: sha256Digest("0".repeat(64)),
          },
        }),
      ).toMatchObject({ outcome: "created" });
      const createdOrigin = await withTenantTransaction(runtimePool, manager.scope, (client) =>
        client.query<{ readonly origin: string }>("SELECT origin FROM runs WHERE id=$1", [run.id]),
      );
      expect(createdOrigin.rows[0]?.origin).toBe("api");
      const scope = { tenantId: manager.tenant.id, runId: run.id };
      const runtime = new PgRuntimeControlConfigurationRepository(
        runtimePool,
        cipher,
        "placeholder-deployment-key",
      );
      const readVisible = (tenantId: string, runId?: string) =>
        withTenantTransaction(runtimePool, { tenantId }, async (client) => {
          if (runId)
            await client.query("SELECT set_config('app.pinned_model_run_id',$1,true)", [runId]);
          return (
            await client.query(
              "SELECT 1 FROM admin_control_config_revisions WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2",
              [providerKey, provider.revision],
            )
          ).rowCount;
        });
      expect(await readVisible(scope.tenantId)).toBe(0);
      expect(await readVisible(other.tenant.id, run.id)).toBe(0);
      expect(await readVisible(scope.tenantId, run.id)).toBe(1);
      const resolved = await runtime.resolvePinnedModelConfiguration(scope, reference);
      expect(resolved.model).toMatchObject({
        revision: provider.revision,
        configuration: {
          providerKey,
          defaultModelId: reference.modelId,
          models: expect.arrayContaining([
            expect.objectContaining({ id: reference.modelId, maxTokens: 2048 }),
          ]),
        },
      });
      expect(resolved.apiKey === key).toBe(true);
      const countSnapshots = async () =>
        Number(
          (
            await migratorPool.query<{ count: string }>(
              "SELECT count(*) AS count FROM run_runtime_config_snapshots WHERE tenant_id=$1 AND run_id=$2",
              [scope.tenantId, scope.runId],
            )
          ).rows[0]?.count,
        );
      expect(await countSnapshots()).toBe(0);
      await expect(
        runtime.resolvePinnedModelConfiguration(scope, {
          ...reference,
          providerRevision: active.revision,
        }),
      ).rejects.toThrow("PINNED_MODEL_CONFIGURATION_UNAVAILABLE");
      await expect(
        runtime.resolvePinnedModelConfiguration(scope, { ...reference, modelId: "model-default" }),
      ).rejects.toThrow("PINNED_MODEL_CONFIGURATION_UNAVAILABLE");
      await expect(
        runtime.resolvePinnedModelConfiguration({ ...scope, tenantId: other.tenant.id }, reference),
      ).rejects.toThrow("PINNED_MODEL_CONFIGURATION_UNAVAILABLE");
      const wrongCipher = new ModelProviderCredentialCipher(
        "integration-wrong-pinned-root-at-least-32-bytes",
      );
      await expect(
        new PgRuntimeControlConfigurationRepository(
          runtimePool,
          wrongCipher,
          "placeholder-deployment-key",
        ).resolvePinnedModelConfiguration(scope, reference),
      ).rejects.toThrow("PINNED_MODEL_CONFIGURATION_UNAVAILABLE");
      expect((await runtime.resolveActiveModelConfiguration())?.configuration.defaultModelId).toBe(
        "model-default",
      );
      expect((await runtime.resolveForRun(scope))?.model).toEqual(resolved.model);
      expect(await countSnapshots()).toBe(1);
      await migratorPool.query("DELETE FROM admin_control_active_configs WHERE activated_by=$1", [
        manager.user.id,
      ]);
      expect(
        (
          await new PgRuntimeControlConfigurationRepository(runtimePool, cipher).resolveForRun(
            scope,
          )
        )?.model,
      ).toEqual(resolved.model);
      // 固定版本曾经激活，激活事件受外键保护；测试夹具只清理其激活审计以模拟版本缺失。
      await migratorPool.query(
        "DELETE FROM admin_control_activation_events WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2",
        [providerKey, provider.revision],
      );
      await migratorPool.query(
        "DELETE FROM admin_control_config_revisions WHERE object_kind='model_provider' AND object_key=$1 AND revision=$2",
        [providerKey, provider.revision],
      );
      await expect(runtime.resolveForRun(scope)).rejects.toThrow(
        "PINNED_MODEL_CONFIGURATION_UNAVAILABLE",
      );
    } finally {
      await migratorPool.query("DELETE FROM admin_control_active_configs WHERE activated_by=$1", [
        manager.user.id,
      ]);
      await administrativePool.query(
        `UPDATE "${schema}".runs SET origin='normal' WHERE tenant_id=$1 AND id=$2`,
        [manager.tenant.id, "run_agent_pinned_runtime"],
      );
    }
  });

  it("AgentDefinition 发布可引用任意已保存且启用的模型 Provider，pinnedModelOptions 仅返回各供应商最新修订", async () => {
    const manager = await createFixture("pinned_publish_guard");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [manager.user.id],
    );
    const { service, providerKey, configurations, context, config } = pinnedModelFixture();
    const defaults = await readDefaultAgentRevision();
    if (!defaults) throw new Error("默认 Agent Revision 不可见");
    const agents = new PgAgentDefinitionRepository(adminControlPool);
    // 先保存供应商 A（rev 1），再更新供应商 A（rev 2），随后把全局 active 切到供应商 B。
    const draftProvider = await service.createModelDraft(
      context(manager.user.id, "pinned-guard-draft-provider"),
      { ...configurations, apiKey: "placeholder-guard-draft-key" },
    );
    const latestProviderA = await service.saveModelConfiguration(
      context(manager.user.id, "pinned-guard-active-provider"),
      {
        ...configurations,
        displayName: "供应商 A 最新配置",
        expectedGeneration: await config.generation(manager.user.id),
        apiKey: "placeholder-guard-active-key",
      },
    );
    const secondProviderKey = `${providerKey}_second`;
    await service.saveModelConfiguration(context(manager.user.id, "pinned-guard-second-provider"), {
      ...configurations,
      providerKey: secondProviderKey,
      displayName: "供应商 B",
      expectedGeneration: await config.generation(manager.user.id),
      apiKey: "placeholder-guard-second-key",
    });
    // pinnedModelOptions 仅列出各供应商的最新 revision，不再暴露历史 revision。
    const listed = await agents.listDefinitions(manager.user.id);
    const providerAOptions = listed.pinnedModelOptions.filter(
      (item) => item.providerKey === providerKey,
    );
    expect(providerAOptions.length).toBeGreaterThan(0);
    expect(
      providerAOptions.every((item) => item.providerRevision === latestProviderA.revision),
    ).toBe(true);
    expect(providerAOptions.some((item) => item.providerRevision === draftProvider.revision)).toBe(
      false,
    );
    // 即使全局 active 已切换到供应商 B，Agent 仍可绑定供应商 A（含未激活的历史已保存修订）并发布。
    const draftReference = {
      mode: "pinned",
      providerKey,
      providerRevision: draftProvider.revision,
      modelId: "model-selected",
    } as const;
    const draftAgent = await agents.createDraft({
      actorUserId: manager.user.id,
      id: "agent_pinned_guard_draft",
      revisionId: "agent_pinned_guard_draft_revision",
      expectedGeneration: 0,
      idempotencyKey: "pinned-guard-draft-agent",
      content: { ...defaults.content, model: draftReference },
    });
    const publishedDraft = await agents.publish({
      actorUserId: manager.user.id,
      definitionId: draftAgent.definition.id,
      revisionId: draftAgent.revision.id,
      expectedGeneration: 0,
      idempotencyKey: "pinned-guard-draft-publish",
    });
    expect(publishedDraft.status).toBe("published");

    const pinnedReference = {
      mode: "pinned",
      providerKey,
      providerRevision: latestProviderA.revision,
      modelId: "model-selected",
    } as const;
    const pinnedAgent = await agents.createDraft({
      actorUserId: manager.user.id,
      id: "agent_pinned_guard_active",
      revisionId: "agent_pinned_guard_active_revision",
      expectedGeneration: 0,
      idempotencyKey: "pinned-guard-active-agent",
      content: { ...defaults.content, model: pinnedReference },
    });
    const publishedPinned = await agents.publish({
      actorUserId: manager.user.id,
      definitionId: pinnedAgent.definition.id,
      revisionId: pinnedAgent.revision.id,
      expectedGeneration: 0,
      idempotencyKey: "pinned-guard-active-publish",
    });
    expect(publishedPinned.status).toBe("published");
  });

  it("后台 Agent 管理拒绝草稿越权并验证停用和撤销", async () => {
    const operator = await createFixture("agent_admin_operator");
    const viewer = await createFixture("agent_admin_viewer");
    const outsider = await createFixture("agent_admin_outsider");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active'),($2,'viewer','active')",
      [operator.user.id, viewer.user.id],
    );
    const repository = new PgAgentDefinitionRepository(adminControlPool);
    const actors = new Map([
      ["Bearer operator", operator.user.id],
      ["Bearer viewer", viewer.user.id],
      ["Bearer outsider", outsider.user.id],
    ]);
    const { createAdminControlApiApp } = await import(
      "../../runtime-ts/apps/admin-control-api/src/app.js"
    );
    const app = createAdminControlApiApp({
      agents: repository,
      auth: {
        async resolve(input) {
          const id = actors.get(input.authorization ?? "");
          return id === undefined ? undefined : { userId: id };
        },
      },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    const route = "/v1/admin/control/agent-definitions";
    const id = "agent_admin_integration";
    const definition = `${route}/${id}`;
    const revisions = `${definition}/revisions`;
    const first = "agent_admin_draft_1";
    const second = "agent_admin_draft_2";
    const content = {
      displayName: "后台创建的草稿",
      description: "隔离测试",
      operatorInstructions: "只提供测试说明。",
      suggestedQuestions: [],
      model: { mode: "platform_default" },
      tools: { mode: "platform_default" },
      skillVersions: [],
      includeTenantSkills: true,
      sandboxIdleAction: "pause",
      memory: { mode: "platform_default" },
    };
    const write = (
      url: string,
      key: string,
      payload: object,
      authorization = "Bearer operator",
      method: "POST" | "PUT" = "POST",
    ) => app.inject({ method, url, headers: { authorization, "idempotency-key": key }, payload });
    const read = (url: string, authorization = "Bearer operator") =>
      app.inject({ method: "GET", url, headers: { authorization } });
    try {
      const draft = {
        id,
        revisionId: first,
        content,
        versionNotes: "首个草稿说明",
        expectedGeneration: 0,
      };
      expect((await read(route, "Bearer outsider")).statusCode).toBe(401);
      expect((await write(route, "agent-admin-create", draft, "Bearer viewer")).statusCode).toBe(
        401,
      );
      expect((await write(route, "short", draft)).statusCode).toBe(400);
      const oversized = await write(route, "agent-admin-create", {
        ...draft,
        content: { ...content, operatorInstructions: "字".repeat(11_000) },
      });
      expect(oversized.statusCode).toBe(400);
      expect(oversized.json().error.message).toContain("operatorInstructions");
      const harnessPrompt = "按证据作答。\n必要时请求用户补充信息。";
      const oversizedHarness = await write(route, "agent-admin-create", {
        ...draft,
        content: { ...content, harnessPrompt: "字".repeat(5462) },
      });
      expect(oversizedHarness.statusCode).toBe(400);
      expect(oversizedHarness.json().error.message).toContain("harnessPrompt");
      const oldLanguage = await write(route, "agent-admin-create", {
        ...draft,
        content: { ...content, replyLanguage: "zh-CN" },
      });
      expect(oldLanguage.statusCode).toBe(400);
      const oversizedNotes = await write(route, "agent-admin-create", {
        ...draft,
        versionNotes: "说".repeat(2001),
      });
      expect(oversizedNotes.statusCode).toBe(400);
      const { service, configurations, context, providerKey } = pinnedModelFixture();
      const provider = await service.createModelDraft(
        context(operator.user.id, "pinned-model-admin-draft"),
        {
          ...configurations,
          apiKey: "placeholder-admin-pinned-api-key",
        },
      );
      const pinned = {
        mode: "pinned",
        providerKey,
        providerRevision: provider.revision,
        modelId: "model-selected",
      };
      for (const model of [
        { ...pinned, providerRevision: provider.revision + 100 },
        { ...pinned, modelId: "model-disabled" },
        { ...pinned, modelId: "model-missing" },
      ]) {
        const invalid = await write(route, "agent-invalid-pinned-model", {
          ...draft,
          content: { ...content, model },
        });
        expect(invalid.statusCode).toBe(400);
        expect(invalid.json().error.message).toContain("已保存、已启用");
      }
      const invalidTool = await write(route, "agent-admin-create", {
        ...draft,
        content: {
          ...content,
          tools: {
            mode: "configured",
            builtinTools: ["unknown"],
            externalTools: [],
            clientTools: [],
            toolCallingMode: "native",
          },
        },
      });
      expect(invalidTool.statusCode).toBe(400);
      expect(invalidTool.json().error.message).toContain("内置工具");
      const created = await write(route, "agent-admin-create", draft);
      expect(created.statusCode).toBe(201);
      expect(created.json().data).toMatchObject({
        definition: { id, generation: 0 },
        revision: { id: first },
      });
      expect((await write(route, "agent-admin-create", draft)).json().data).toEqual(
        created.json().data,
      );
      expect(
        (await write(route, "agent-admin-create", { ...draft, revisionId: second })).statusCode,
      ).toBe(409);
      const runtimeDraft = await withTenantTransaction(
        runtimePool,
        operator.scope,
        async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [operator.user.id]);
          return client.query("SELECT id FROM agent_revisions WHERE id=$1", [first]);
        },
      );
      expect(runtimeDraft.rows).toEqual([]);
      const managerList = await read(route);
      expect(managerList.statusCode).toBe(200);
      expect(managerList.json().data).toMatchObject({
        canManage: true,
        defaultHarnessPrompt: DEFAULT_AGENT_HARNESS_PROMPT,
        pinnedModelOptions: expect.arrayContaining([pinned]),
      });
      expect(managerList.body).not.toContain("placeholder-admin-pinned-api-key");
      expect(managerList.body).not.toContain("ciphertext");
      expect((await read(route, "Bearer viewer")).json().data.pinnedModelOptions).toEqual([]);
      const listItem = managerList
        .json()
        .data.items.find((item: { definition: { id: string } }) => item.definition.id === id);
      expect(listItem).toMatchObject({
        definition: { id },
        revision: { id: first, displayName: content.displayName },
      });
      expect(listItem.revision).not.toHaveProperty("content");
      expect((await read(route, "Bearer viewer")).body).not.toContain(id);
      expect((await read(revisions, "Bearer viewer")).statusCode).toBe(404);
      expect((await read(`${revisions}/${first}`, "Bearer viewer")).statusCode).toBe(404);
      const saved = await write(revisions, "agent-admin-save", {
        expectedGeneration: 0,
        revisionId: second,
        content: { ...content, displayName: "草稿第二版", model: pinned, harnessPrompt },
        versionNotes: "固定专用模型",
      });
      expect(saved.statusCode).toBe(201);
      expect(saved.json().data).toMatchObject({
        id: second,
        revision: 2,
        status: "draft",
        content: { model: pinned, harnessPrompt },
      });
      expect(
        (
          await write(`${revisions}/${first}/publish`, "agent-admin-publish", {
            expectedGeneration: 0,
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await write(`${revisions}/${first}/publish`, "agent-admin-publish", {
            expectedGeneration: 1,
          })
        ).statusCode,
      ).toBe(200);
      await expect(
        withTransaction(adminControlPool, async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [operator.user.id]);
          await client.query(
            "UPDATE agent_revisions SET version_notes='发布后不可改' WHERE id=$1",
            [first],
          );
        }),
      ).rejects.toThrow();
      const adminHistory = await read(revisions);
      expect(adminHistory.json().data.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: second,
            versionNotes: "固定专用模型",
            changedSections: expect.arrayContaining(["instructions", "model", "display"]),
          }),
        ]),
      );
      const history = await read(revisions, "Bearer viewer");
      expect(history.statusCode).toBe(200);
      expect(history.json().data.items.map((item: { id: string }) => item.id)).toEqual([first]);
      expect(history.json().data.items[0].versionNotes).toBe("首个草稿说明");
      expect((await read(`${revisions}/${first}`, "Bearer viewer")).json().data.content).toEqual(
        content,
      );
      expect((await read(`${revisions}/${first}`, "Bearer viewer")).json().data.versionNotes).toBe(
        "首个草稿说明",
      );
      expect((await read(`${revisions}/${second}`, "Bearer viewer")).statusCode).toBe(404);
      expect((await read(`${revisions}/${second}`)).json().data.content.displayName).toBe(
        "草稿第二版",
      );
      expect((await read(`${route}/agent_default/revisions/${first}`)).statusCode).toBe(404);
      const seed = await read(`${route}/agent_default/revisions/agent_default_revision_1`);
      expect(seed.statusCode).toBe(200);
      expect(seed.json().data.content.memory).toEqual({
        mode: "configured",
        longTermEnabled: false,
      });
      expect(seed.json().data.content).not.toHaveProperty("longTermMemoryEnabled");

      expect(
        (
          await write(
            `${definition}/availability`,
            "agent-admin-scope",
            {},
            "Bearer operator",
            "PUT",
          )
        ).statusCode,
      ).toBe(404);
      expect((await read(revisions)).json().data.definition).not.toHaveProperty("availability");
      for (const tenant of [operator.tenant.id, viewer.tenant.id]) {
        expect(
          (await repository.listAvailable(tenant)).map((item) => item.definition.id),
        ).toContain(id);
      }
      expect(
        (
          await write(`${definition}/deactivate`, "agent-admin-disable", { expectedGeneration: 2 })
        ).json().data,
      ).toMatchObject({ status: "disabled", generation: 3 });
      expect(
        (
          await write(`${revisions}/${first}/revoke`, "agent-admin-revoke", {
            expectedGeneration: 3,
            reason: "撤销不合规的配置",
          })
        ).json().data.status,
      ).toBe("revoked");
      expect((await read(revisions, "Bearer viewer")).json().data.items).toMatchObject([
        { id: first, status: "revoked" },
      ]);
      expect((await read(`${revisions}/${first}`, "Bearer viewer")).json().data.status).toBe(
        "revoked",
      );
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `${route}/agent_default`,
            headers: { authorization: "Bearer operator" },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await repository.listAvailable(operator.tenant.id)).map((item) => item.definition.id),
      ).not.toContain(id);
      const audit = await administrativePool.query(
        `SELECT action,generation::text FROM "${schema}".agent_definition_audits WHERE definition_id=$1 ORDER BY audit_id`,
        [id],
      );
      expect(audit.rows).toEqual([
        { action: "created", generation: "0" },
        { action: "created", generation: "1" },
        { action: "published", generation: "2" },
        { action: "disabled", generation: "3" },
        { action: "revoked", generation: "4" },
      ]);
    } finally {
      await app.close();
    }
  });

  it("AgentDefinition 用户端与品牌公开视图只允许 Runtime 读取，重复部署拒绝授权漂移", async () => {
    const target = await createIsolatedMigrationTarget("public_views_acl");
    const { schema, runtimeRole } = target.context;
    try {
      const records = await migrateUp(target.pool, target.context);
      for (const [view, column] of [
        ["public_branding", "configuration"],
        ["public_user_app_settings", "enabled"],
        ["public_user_app_features", "teams"],
      ] as const) {
        const relation = `"${schema}".${view}`;
        await target.pool.query(`REVOKE SELECT ON ${relation} FROM "${runtimeRole}"`);
        await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
          code: "CONSTRAINT_VIOLATION",
          message: `Runtime 公开视图权限偏离白名单：${view}`,
        });
        await target.pool.query(`GRANT SELECT ON ${relation} TO "${runtimeRole}"`);
        await target.pool.query(`GRANT UPDATE(${column}) ON ${relation} TO "${runtimeRole}"`);
        await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
          code: "CONSTRAINT_VIOLATION",
          message: `Runtime 公开视图权限偏离白名单：${view}`,
        });
        await target.pool.query(`REVOKE UPDATE(${column}) ON ${relation} FROM "${runtimeRole}"`);
      }
      await target.pool.query(
        `GRANT SELECT ON "${schema}".feature_team_creator_accounts TO "${runtimeRole}"`,
      );
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
        message: "团队创建者检索视图权限偏离白名单",
      });
      await target.pool.query(
        `REVOKE SELECT ON "${schema}".feature_team_creator_accounts FROM "${runtimeRole}"`,
      );
      await expect(migrateUp(target.pool, target.context)).resolves.toEqual(records);
    } finally {
      await target.close();
    }
  });

  it("AgentDefinition 用户端迁移移除旧范围限制，回退只恢复升级前的范围", async () => {
    const target = await createIsolatedMigrationTarget("user_app_scope_migration", {
      throughVersion: 78,
    });
    const schema = target.context.schema;
    const runtimePool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema,
    });
    const migrations = await loadMigrations(target.context);
    const current = migrations.find((entry) => entry.name === "user_app_settings");
    if (!current) throw new Error("缺少用户端迁移");
    const down = () =>
      migrateDown(target.pool, {
        ...target.context,
        targetVersion: current.version - 1,
        allowDestructive: true,
        environment: "test",
      });
    try {
      await migrateUp(target.pool, target.context);
      await down();
      const tenants = new PgCoreRepositories(runtimePool);
      const warehouse = await createTenantFixture("scope_warehouse", tenants);
      const service = await createTenantFixture("scope_service", tenants);
      await administrativePool.query(
        `UPDATE "${schema}".agent_definitions SET availability_mode='selected_tenants' WHERE id='agent_default'`,
      );
      await administrativePool.query(
        `INSERT INTO "${schema}".agent_definition_tenants(definition_id,tenant_id,available)
         VALUES('agent_default',$1,true),('agent_default',$2,false)`,
        [warehouse.tenant.id, service.tenant.id],
      );
      const ids = (scope: typeof warehouse.scope) =>
        withTenantTransaction(runtimePool, scope, async (client) =>
          (
            await client.query<{ id: string }>("SELECT id FROM agent_definitions ORDER BY id")
          ).rows.map(({ id }) => id),
        );
      expect(await ids(warehouse.scope)).toEqual(["agent_default"]);
      expect(await ids(service.scope)).toEqual([]);
      await migrateUp(target.pool, target.context);
      expect(await ids(warehouse.scope)).toEqual(["agent_default"]);
      expect(await ids(service.scope)).toEqual(["agent_default"]);
      expect(await new PgPublicUserAppRepository(runtimePool).read()).toMatchObject({
        enabled: true,
      });
      await down();
      expect(await ids(warehouse.scope)).toEqual(["agent_default"]);
      expect(await ids(service.scope)).toEqual([]);
      const scope = await administrativePool.query(
        `SELECT tenant_id,available FROM "${schema}".agent_definition_tenants WHERE definition_id='agent_default' ORDER BY available`,
      );
      expect(scope.rows).toEqual([
        { tenant_id: service.tenant.id, available: false },
        { tenant_id: warehouse.tenant.id, available: true },
      ]);
    } finally {
      await runtimePool.end();
      await target.close();
    }
  });

  it("后台 Agent 管理绑定用户端，用户端受理使用当前 Agent 且不影响 API Key", async () => {
    const target = await createIsolatedMigrationTarget("user_app_binding");
    const controlUrl = new URL(target.connectionString);
    controlUrl.username = target.context.adminControlRole;
    const schema = target.context.schema;
    const adminControlPool = createPostgresPool({
      connectionString: controlUrl.toString(),
      schema,
    });
    const runtimePool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema,
    });
    onTestFinished(async () => {
      await Promise.all([runtimePool.end(), adminControlPool.end()]);
      await target.close();
    });
    await migrateUp(target.pool, target.context);
    const repositories = new PgCoreRepositories(runtimePool);
    const operator = await createFixture("binding_manager", repositories);
    const viewer = await createFixture("binding_viewer", repositories);
    await administrativePool.query(
      `INSERT INTO "${schema}".platform_control_operators(user_id,role,status)
       VALUES($1,'operator','active'),($2,'viewer','active')`,
      [operator.user.id, viewer.user.id],
    );
    const repository = new PgAgentDefinitionRepository(adminControlPool);
    const userApp = new PgUserAppRepository(adminControlPool);
    const publicUserApp = new PgPublicUserAppRepository(runtimePool);
    const defaultRevision = await repository.readAdminRevision(
      operator.user.id,
      "agent_default",
      "agent_default_revision_1",
    );
    if (!defaultRevision) throw new Error("缺少内置助手初始版本");
    const content = {
      ...defaultRevision.content,
      displayName: "经销商补货助手",
      description: "跟进月度采购与物流",
      suggestedQuestions: [],
    };
    const id = "agent_dealer_restock";
    const first = "revision_dealer_restock_first";
    await repository.createDraft({
      actorUserId: operator.user.id,
      id,
      revisionId: first,
      expectedGeneration: 0,
      idempotencyKey: "create-restock-agent",
      content,
    });
    await repository.publish({
      actorUserId: operator.user.id,
      definitionId: id,
      revisionId: first,
      expectedGeneration: 0,
      idempotencyKey: "publish-restock-agent",
    });
    const { createAdminControlApiApp } = await import(
      "../../runtime-ts/apps/admin-control-api/src/app.js"
    );
    const app = createAdminControlApiApp({
      agents: repository,
      userApp,
      auth: {
        async resolve({ authorization }) {
          if (authorization === "Bearer operator") return { userId: operator.user.id };
          if (authorization === "Bearer viewer") return { userId: viewer.user.id };
          return undefined;
        },
      },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    const definition = `/v1/admin/control/agent-definitions/${id}`;
    const revisions = `${definition}/revisions`;
    const write = (
      url: string,
      key: string,
      payload: object,
      authorization = "Bearer operator",
      method: "POST" | "PUT" = "POST",
    ) => app.inject({ method, url, headers: { authorization, "idempotency-key": key }, payload });
    const read = (url: string, authorization = "Bearer operator") =>
      app.inject({ method: "GET", url, headers: { authorization } });
    try {
      const settingsRoute = "/v1/admin/control/user-app";
      const initial = await read(settingsRoute);
      expect(initial.json().data).toMatchObject({
        enabled: true,
        agentDefinitionId: "agent_default",
      });
      expect((await read(settingsRoute, "Bearer viewer")).statusCode).toBe(403);
      await expect(
        runtimePool.query("SELECT enabled FROM user_app_settings"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        runtimePool.query("SELECT response FROM user_app_settings_audits"),
      ).rejects.toMatchObject({ code: "42501" });
      for (const pool of [runtimePool, adminControlPool]) {
        await expect(
          pool.query("SELECT payload FROM migration_0055_rollback_payload"),
        ).rejects.toMatchObject({ code: "42501" });
      }
      const generation = initial.json().data.generation as number;
      const settingsWrite = (
        body: {
          enabled: boolean;
          agentDefinitionId: string;
          expectedGeneration: number;
          requestId: string;
        },
        authorization = "Bearer operator",
      ) => write(settingsRoute, body.requestId, body, authorization, "PUT");
      const bind = {
        enabled: true,
        agentDefinitionId: id,
        expectedGeneration: generation,
        requestId: "bind-user-app-assistant",
      };
      expect((await settingsWrite(bind, "Bearer viewer")).statusCode).toBe(403);
      const bound = await settingsWrite(bind);
      expect(bound.statusCode).toBe(200);
      expect((await settingsWrite(bind)).json().data).toEqual(bound.json().data);
      expect((await settingsWrite({ ...bind, enabled: false })).statusCode).toBe(409);
      expect((await settingsWrite({ ...bind, requestId: "bind-user-app-stale" })).statusCode).toBe(
        409,
      );
      expect(await publicUserApp.read()).toEqual({
        enabled: true,
        agent: {
          id,
          displayName: content.displayName,
          description: content.description,
          suggestedQuestions: [],
        },
      });
      const deactivateBound = await write(`${definition}/deactivate`, "agent-deactivate-bound", {
        expectedGeneration: 1,
      });
      expect(deactivateBound.statusCode).toBe(409);
      expect(deactivateBound.json().error.code).toBe("AGENT_BOUND_TO_USER_APP");
      const revokeBound = await write(`${revisions}/${first}/revoke`, "agent-revoke-bound", {
        expectedGeneration: 1,
        reason: "替换旧配置",
      });
      expect(revokeBound.statusCode).toBe(409);
      expect(revokeBound.json().error.code).toBe("AGENT_BOUND_TO_USER_APP");
      const creation = new PgThreadCreation(runtimePool);
      const browserThread = createThread({
        id: threadId("thread_browser_binding"),
        tenant: operator.tenant,
        user: operator.user,
        membership: operator.membership,
        title: "跟进经销商补货",
        now: timestamp(5),
      });
      const threadCommand = {
        scope: operator.scope,
        tenant: operator.tenant,
        user: operator.user,
        membership: operator.membership,
        thread: browserThread,
        workspace: createWorkspace({
          id: workspaceId("workspace_browser_binding"),
          thread: browserThread,
          now: timestamp(5),
        }),
        userApp: true as const,
        idempotency: { key: "create-browser-binding", requestHash: sha256Digest("0".repeat(64)) },
      };
      await expect(creation.createThread(threadCommand)).resolves.toMatchObject({
        outcome: "created",
        entity: { agentDefinitionId: id },
      });
      const dispatch = new PgRunDispatchCreation(runtimePool);
      const inconsistentRun = createRun({
        id: runId("run_api_with_browser_mark"),
        thread: operator.thread,
        now: timestamp(5),
      });
      await expect(
        dispatch.createQueuedRun({
          scope: operator.scope,
          thread: operator.thread,
          run: inconsistentRun,
          origin: "api",
          userApp: true,
          idempotency: { key: inconsistentRun.id, requestHash: sha256Digest("0".repeat(64)) },
          inputText: "检查经销商发货状态",
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      for (const source of ["user_app", "api"] as const) {
        const run = createRun({
          id: runId(`run_binding_${source}`),
          thread: operator.thread,
          now: timestamp(5),
        });
        await expect(
          dispatch.createQueuedRun({
            scope: operator.scope,
            thread: operator.thread,
            run,
            ...(source === "user_app" ? { userApp: true } : { origin: "api" }),
            idempotency: { key: run.id, requestHash: sha256Digest("0".repeat(64)) },
            inputText: "整理季度发货记录",
          }),
        ).resolves.toMatchObject({ outcome: "created" });
        const snapshot = await withTenantTransaction(runtimePool, operator.scope, (client) =>
          readRunAgentSnapshot(client, {
            ...operator.scope,
            threadId: operator.thread.id,
            runId: run.id,
          }),
        );
        if (source === "user_app")
          expect(snapshot).toMatchObject({ userApp: true, definitionId: id, revisionId: first });
        else {
          expect(snapshot).toMatchObject({ definitionId: "agent_default" });
          expect(snapshot).not.toHaveProperty("userApp");
        }
      }
      const closed = await settingsWrite({
        ...bind,
        enabled: false,
        expectedGeneration: generation + 1,
        requestId: "close-user-app-assistant",
      });
      expect(closed.statusCode).toBe(200);
      expect(await publicUserApp.read()).toBeUndefined();
      await expect(
        creation.createThread({
          ...threadCommand,
          idempotency: { ...threadCommand.idempotency, key: "create-while-closed" },
        }),
      ).rejects.toMatchObject({ kind: "disabled" });
      const rebound = await settingsWrite({
        ...bind,
        agentDefinitionId: "agent_default",
        expectedGeneration: generation + 2,
        requestId: "restore-default-user-app-binding",
      });
      expect(rebound.statusCode).toBe(200);
      const queued = createRun({
        id: runId("run_candidate_after_rebinding"),
        thread: browserThread,
        now: timestamp(6),
      });
      await expect(
        new PgThreadInputRouting(runtimePool).submit({
          scope: operator.scope,
          thread: browserThread,
          fallbackRun: queued,
          userApp: true,
          inputText: "整理下一批月度采购订单",
          attachments: [],
          mode: "follow_up",
          fallbackToFollowUp: false,
          idempotency: { key: queued.id, requestHash: sha256Digest("0".repeat(64)) },
        }),
      ).resolves.toMatchObject({ outcome: "accepted" });
      await expect(
        withTenantTransaction(runtimePool, operator.scope, (client) =>
          readRunAgentSnapshot(client, {
            ...operator.scope,
            threadId: browserThread.id,
            runId: queued.id,
          }),
        ),
      ).resolves.toMatchObject({ userApp: true, definitionId: "agent_default" });
      expect(
        (
          await write(`${definition}/deactivate`, "deactivate-restock-agent", {
            expectedGeneration: 1,
          })
        ).statusCode,
      ).toBe(200);
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: 54,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({ cause: { code: "55000" } });
      expect((await publicUserApp.read())?.agent.id).toBe("agent_default");
    } finally {
      await app.close();
    }
  });

  it("网页配置仅平台管理员可更改，凭据加密且 Runtime 实时读取", async () => {
    const manager = await createFixture("web_tool_manager");
    const operator = await createFixture("web_tool_operator");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active'),($2,'operator','active')",
      [manager.user.id, operator.user.id],
    );
    const cipher = new ModelProviderCredentialCipher(
      "placeholder-web-encryption-root-at-least-32-bytes",
    );
    const admin = new PgAdminWebToolsConfigurationRepository(adminControlPool, cipher);
    const runtime = new PgRuntimeWebToolsConfigurationRepository(runtimePool, cipher);
    const key = "placeholder-web-provider-secret";
    const config = { enabled: true, searchProvider: "deepseek" as const, fetchProvider: null };
    try {
      await expect(admin.get(operator.user.id)).rejects.toThrow();
      await expect(admin.save(operator.user.id, config)).rejects.toThrow();
      await expect(
        runtimePool.query("UPDATE web_tools_configuration SET enabled=true"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(admin.save(manager.user.id, config)).rejects.toThrow("API Key");
      const saved = await admin.save(manager.user.id, { ...config, apiKeys: { deepseek: key } });
      expect(saved).toEqual({
        ...config,
        defaultResultCount: 5,
        configuredProviders: { deepseek: true, baidu: false, tavily: false },
      });
      const row = await runtimePool.query("SELECT credentials FROM web_tools_configuration");
      expect(JSON.stringify(row.rows).includes(key)).toBe(false);
      expect(row.rows[0]?.credentials.deepseek).toMatchObject({
        version: 1,
        ciphertext: expect.any(String),
      });
      expect((await runtime.resolveConnection("search")).apiKey === key).toBe(true);
      expect((await runtime.resolveConnection("fetch")).apiKey).toBeUndefined();
      await admin.save(manager.user.id, { ...config, defaultResultCount: 2 });
      const updated = await runtime.resolveConnection("search");
      expect(updated.defaultResultCount).toBe(2);
      expect(updated.apiKey === key).toBe(true);
      await admin.save(manager.user.id, { ...config, enabled: false, apiKeys: { deepseek: null } });
      expect(await admin.resolveKey(manager.user.id, "deepseek")).toBeUndefined();
      expect(await runtime.resolveConnection("search")).toMatchObject({ enabled: false });
    } finally {
      await admin.save(manager.user.id, {
        enabled: false,
        searchProvider: null,
        fetchProvider: null,
        apiKeys: { deepseek: null },
      });
    }
  });

  it("后台 Agent 管理在发布时重新校验平台内置工具上限", async () => {
    const manager = await createFixture("agent_tool_manager");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [manager.user.id],
    );
    const agents = new PgAgentDefinitionRepository(adminControlPool);
    const control = new PgAdminControlRepository(
      adminControlPool,
      new ModelProviderCredentialCipher("integration-agent-tool-root-at-least-32-bytes"),
    );
    const service = new AdminControlService(
      control,
      control,
      {
        probeModel: async () => undefined,
        probeMemory: async () => undefined,
      },
      [],
    );
    const existing = await agents.readAdminRevision(
      manager.user.id,
      "agent_default",
      "agent_default_revision_1",
    );
    if (!existing) throw new Error("默认版本不存在");
    const created = await agents.createDraft({
      actorUserId: manager.user.id,
      id: "agent_with_builtin_tools",
      revisionId: "agent_with_builtin_tools_1",
      expectedGeneration: 0,
      idempotencyKey: "agent-tool-create-draft",
      content: {
        ...existing.content,
        tools: {
          mode: "configured",
          builtinTools: ["read"],
          externalTools: [],
          clientTools: [],
          toolCallingMode: "native",
        },
      },
    });
    try {
      await service.saveRuntimeSettingsConfiguration(
        {
          actorUserId: manager.user.id,
          idempotencyKey: "agent-tool-set-ceiling",
          requestDigest: "1".repeat(64),
        },
        {
          expectedGeneration: await control.generation(manager.user.id),
          enabledTools: [],
          workerMaxConcurrentRuns: 7,
          userMaxConcurrentRunsPerTenant: 3,
          compactionSoftLimitPercent: 90,
          compactionTargetPercent: 65,
          compactionRecentUserTokens: 2048,
          compactionMaxOutputTokens: 1024,
          compactionTimeoutMs: 45000,
        },
      );
      expect((await agents.listDefinitions(manager.user.id)).builtinToolLimit).toEqual([
        "web_search",
        "web_fetch",
      ]);
      await expect(
        agents.publish({
          actorUserId: manager.user.id,
          definitionId: created.definition.id,
          revisionId: created.revision.id,
          expectedGeneration: 0,
          idempotencyKey: "agent-tool-publish-denied",
        }),
      ).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
        message: expect.stringContaining("内置工具"),
      });
      expect(
        (await agents.listRevisions(manager.user.id, created.definition.id))?.definition,
      ).toMatchObject({ generation: 0, status: "draft" });
    } finally {
      await migratorPool.query(
        "DELETE FROM admin_control_activation_events WHERE actor_user_id=$1",
        [manager.user.id],
      );
      await migratorPool.query("DELETE FROM admin_control_active_configs WHERE activated_by=$1", [
        manager.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_audits WHERE actor_user_id=$1", [
        manager.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_commands WHERE actor_user_id=$1", [
        manager.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_config_revisions WHERE created_by=$1", [
        manager.user.id,
      ]);
    }
  });

  it("已撤销 Agent 只能显式恢复，恢复与撤销共享版本栅栏", async () => {
    const fixture = await agentLifecycleFixture("agent_restore");
    const { schema, adminControlRole, adminControlPool, runtimePool, repositories } = fixture;
    const operator = await createFixture("agent_restore_operator", repositories);
    const viewer = await createFixture("agent_restore_viewer", repositories);
    await administrativePool.query(
      `INSERT INTO "${schema}".platform_control_operators(user_id,role,status)
       VALUES($1,'operator','active'),($2,'viewer','active')`,
      [operator.user.id, viewer.user.id],
    );
    const repository = new PgAgentDefinitionRepository(adminControlPool);
    const runtime = new PgAgentDefinitionRepository(runtimePool);
    const seed = await runtime.readRevisionById(
      operator.tenant.id,
      "agent_default_revision_platform_memory",
    );
    if (!seed) throw new Error("缺少默认 Agent Revision");
    const definitionId = "agent_explicit_restore";
    const historical = "agent_explicit_restore_v1";
    const previousCurrent = "agent_explicit_restore_v2";
    const savedDraft = "agent_explicit_restore_v3";
    const actor = { actorUserId: operator.user.id, definitionId };
    const current = () => runtime.readCurrentPublished(operator.tenant.id, definitionId);
    const command = (revisionId: string, expectedGeneration: number, idempotencyKey: string) => ({
      ...actor,
      revisionId,
      expectedGeneration,
      idempotencyKey,
    });
    await repository.createDraft({
      ...command(historical, 0, "restore-create-agent"),
      id: definitionId,
      content: seed.content,
    });
    await repository.publish(command(historical, 0, "restore-publish-v1"));
    await repository.createDraftRevision({
      ...command(previousCurrent, 1, "restore-create-v2"),
      content: seed.content,
    });
    await repository.publish(command(previousCurrent, 2, "restore-publish-v2"));
    await repository.createDraftRevision({
      ...command(savedDraft, 3, "restore-create-v3"),
      content: seed.content,
    });
    const revoke = (revisionId: string, generation: number, key: string) =>
      repository.revoke({ ...command(revisionId, generation, key), reason: "撤销测试" });
    const { createAdminControlApiApp } = await import(
      "../../runtime-ts/apps/admin-control-api/src/app.js"
    );
    const app = createAdminControlApiApp({
      agents: repository,
      auth: {
        async resolve({ authorization }) {
          if (authorization === "Bearer operator") return { userId: operator.user.id };
          if (authorization === "Bearer viewer") return { userId: viewer.user.id };
          return undefined;
        },
      },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    onTestFinished(() => app.close());
    const base = `/v1/admin/control/agent-definitions/${definitionId}`;
    const write = (
      path: string,
      payload: object,
      key?: string,
      authorization: string | null = "Bearer operator",
    ) =>
      app.inject({
        method: "POST",
        url: `${base}${path}`,
        payload,
        headers: {
          ...(authorization === null ? {} : { authorization }),
          ...(key === undefined ? {} : { "idempotency-key": key }),
        },
      });
    const restore = (
      revisionId: string,
      expectedGeneration: number,
      key?: string,
      auth?: string | null,
    ) => write("/restore", { revisionId, expectedGeneration }, key, auth);
    const nonRevoked = await restore(savedDraft, 4, "restore-non-revoked");
    expect(nonRevoked.statusCode).toBe(409);
    expect(nonRevoked.json().error.code).toBe("AGENT_NOT_REVOKED");
    await expect(revoke(previousCurrent, 4, "restore-revoke-v2")).resolves.toMatchObject({
      status: "revoked",
      generation: 5,
    });
    for (const revisionId of [savedDraft, historical]) {
      const denied = await write(
        `/revisions/${revisionId}/publish`,
        { expectedGeneration: 5 },
        `restore-deny-${revisionId}`,
      );
      expect(denied.statusCode).toBe(409);
      expect(denied.json().error).toMatchObject({
        code: "AGENT_REVOKED",
        message: expect.stringContaining("恢复"),
        retryable: false,
      });
    }
    expect(await current()).toBeUndefined();
    expect((await restore(savedDraft, 5)).statusCode).toBe(400);
    const unauthenticated = await restore(savedDraft, 5, "restore-anonymous", null);
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json().error.code).toBe("UNAUTHORIZED");
    const forbidden = await restore(savedDraft, 5, "restore-viewer", "Bearer viewer");
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe("FORBIDDEN");
    const missing = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_missing_restore/restore",
      payload: { revisionId: savedDraft, expectedGeneration: 5 },
      headers: { authorization: "Bearer operator", "idempotency-key": "restore-missing" },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("NOT_FOUND");
    const stale = await restore(savedDraft, 4, "restore-stale-generation");
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe("CONFLICT");
    const foreign = await restore(seed.id, 5, "restore-foreign-revision");
    expect(foreign.statusCode).toBe(400);
    expect(foreign.json().error.code).toBe("INVALID_REQUEST");
    const revokedVersion = await restore(previousCurrent, 5, "restore-reject-revoked-version");
    expect(revokedVersion.statusCode).toBe(400);
    expect(revokedVersion.json().error.message).toContain("Revision 已撤销");

    const recovered = await restore(savedDraft, 5, "restore-draft-success");
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().data).toMatchObject({
      id: definitionId,
      status: "published",
      currentRevisionId: savedDraft,
      generation: 6,
    });
    expect((await restore(savedDraft, 5, "restore-draft-success")).json().data).toEqual(
      recovered.json().data,
    );
    const wrongAction = await write(
      `/revisions/${savedDraft}/publish`,
      { expectedGeneration: 5 },
      "restore-draft-success",
    );
    expect(wrongAction.statusCode).toBe(409);
    expect(wrongAction.json().error.code).toBe("CONFLICT");
    expect(await current()).toMatchObject({ id: savedDraft, status: "published" });
    expect(
      await repository.readAdminRevision(operator.user.id, definitionId, previousCurrent),
    ).toMatchObject({ status: "revoked" });
    await expect(
      administrativePool.query(
        `SELECT action,revision_id,generation::text,actor_user_id
       FROM "${schema}".agent_definition_audits WHERE definition_id=$1 AND generation>=5 ORDER BY audit_id`,
        [definitionId],
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          action: "revoked",
          revision_id: previousCurrent,
          generation: "5",
          actor_user_id: operator.user.id,
        },
        {
          action: "restored",
          revision_id: savedDraft,
          generation: "6",
          actor_user_id: operator.user.id,
        },
      ],
    });

    await revoke(savedDraft, 6, "restore-revoke-v3");
    const { competing } = await withTransaction(administrativePool, async (client) => {
      await client.query(`SELECT 1 FROM "${schema}".agent_definitions WHERE id=$1 FOR UPDATE`, [
        definitionId,
      ]);
      const competing = Promise.allSettled([
        repository.restore(command(historical, 7, "restore-race")),
        revoke(historical, 7, "revoke-race-against-restore"),
      ]);
      await expect
        .poll(
          async () =>
            (
              await administrativePool.query(
                `SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock'
         AND query LIKE '%FROM agent_definitions WHERE id=$1 FOR UPDATE'`,
                [adminControlRole],
              )
            ).rowCount,
          { timeout: 3000 },
        )
        .toBe(2);
      return { competing };
    });
    const [restoreRace, revokeRace] = await competing;
    if (restoreRace.status === "fulfilled") {
      expect(restoreRace.value).toMatchObject({ status: "published", generation: 8 });
      expect(revokeRace).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
      expect(await current()).toMatchObject({ id: historical });
    } else {
      expect(revokeRace).toMatchObject({
        status: "fulfilled",
        value: { status: "revoked", generation: 8 },
      });
      expect(restoreRace.reason).toMatchObject({ code: "CONFLICT" });
      expect(await current()).toBeUndefined();
      await expect(
        repository.restore(command(historical, 8, "restore-race")),
      ).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
        message: expect.stringContaining("撤销"),
      });
    }
    const migration = fixture.migrations.find(({ name }) => name === "agent_definition_restore");
    if (!migration) throw new Error("缺少 Agent 恢复审计迁移");
    await expect(
      migrateDown(fixture.migrationTarget.pool, {
        ...fixture.migrationTarget.context,
        targetVersion: migration.version - 1,
        allowDestructive: true,
        environment: "test",
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION", cause: { code: "23514" } });
  });

  it("AgentDefinition 发布、撤销与 Thread 绑定 ACL", async () => {
    const {
      migrationTarget,
      schema,
      adminControlRole,
      adminControlPool,
      runtimePool,
      repositories,
    } = await agentLifecycleFixture("agent_lifecycle_acl");
    const migratorPool = migrationTarget.pool;
    const manager = await createFixture("agent_manager", repositories);
    const other = await createFixture("agent_other_tenant", repositories);
    const viewer = await createFixture("agent_viewer", repositories);
    await administrativePool.query(
      `INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
       VALUES($1,$2,$3,$3,'Agent 管理者','scrypt-v1',decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),now(),now())`,
      [manager.user.id, manager.tenant.id, `${manager.user.id}@example.invalid`],
    );
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active'),($2,'viewer','active')",
      [manager.user.id, viewer.user.id],
    );
    const repository = new PgAgentDefinitionRepository(adminControlPool);
    await withTenantTransaction(migratorPool, manager.scope, (client) =>
      client.query("UPDATE user_accounts SET display_name='Agent 管理者' WHERE user_id=$1", [
        manager.user.id,
      ]),
    );
    const control = new PgAdminControlRepository(
      adminControlPool,
      new ModelProviderCredentialCipher("placeholder-test-key-at-least-32-characters"),
    );
    await administrativePool.query(
      `INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
       VALUES($1,$2,$3,$3,'另一位成员','scrypt-v1',decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),now(),now())`,
      [other.user.id, other.tenant.id, `${other.user.id}@example.invalid`],
    );
    const requested = [manager.user.id, other.user.id];
    await expect(control.resolveDisplayNames(manager.user.id, requested)).resolves.toEqual(
      new Map([
        [manager.user.id, "Agent 管理者"],
        [other.user.id, "另一位成员"],
      ]),
    );
    // 非管理员按账号资料的行级策略读不到他人姓名。
    await expect(control.resolveDisplayNames(viewer.user.id, requested)).resolves.toEqual(
      new Map(),
    );
    const content = {
      displayName: "测试助手",
      description: "测试用途",
      suggestedQuestions: [],
      operatorInstructions: "仅用于隔离 PostgreSQL 测试。",
      harnessPrompt: "先核对事实。\n再回答。",
      model: { mode: "platform_default" as const },
      tools: {
        mode: "configured" as const,
        builtinTools: [],
        externalTools: [],
        clientTools: [],
        toolCallingMode: "native" as const,
      },
      skillVersions: [],
      includeTenantSkills: true,
      sandboxIdleAction: "pause" as const,
      memory: { mode: "configured" as const, longTermEnabled: false },
    };
    await expect(
      repository.createDraft({
        actorUserId: viewer.user.id,
        id: "agent_viewer_denied",
        content,
        revisionId: "agent_viewer_revision",
        idempotencyKey: "agent-viewer-create",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    const draft = await repository.createDraft({
      actorUserId: manager.user.id,
      id: "agent_scope_test",
      content: { ...content, operatorInstructions: ` \n${content.operatorInstructions}\n` },
      revisionId: "agent_scope_revision_1",
      idempotencyKey: "agent-create-scope-1",
      expectedGeneration: 0,
    });
    expect(draft.definition.status).toBe("draft");
    expect(draft.revision.content).toEqual(content);
    expect(draft.revision.digest).toBe(digestCanonical(content));
    expect(draft.revision.createdByDisplayName).toBe("Agent 管理者");
    await expect(
      repository.listRevisions(manager.user.id, draft.definition.id),
    ).resolves.toMatchObject({ items: [{ createdByDisplayName: "Agent 管理者" }] });
    await expect(
      repository.readAdminRevision(manager.user.id, draft.definition.id, draft.revision.id),
    ).resolves.toMatchObject({ createdByDisplayName: "Agent 管理者" });
    await expect(
      repository.validateImport(manager.user.id, {
        id: draft.definition.id,
        content,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const published = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: draft.revision.id,
      idempotencyKey: "agent-publish-scope-1",
      expectedGeneration: 0,
    });
    expect(published.currentRevisionId).toBe(draft.revision.id);
    const exportResult = await repository.readRevisionForExport(
      manager.user.id,
      draft.definition.id,
      draft.revision.id,
    );
    if (!exportResult) throw new Error("已发布 Revision 未能导出");
    const exportedYaml = serializeAgentConfiguration({
      schemaVersion: 1,
      definition: {
        id: exportResult.definition.id,
      },
      revision: { content: exportResult.revision.content },
    });
    const importedConfiguration = parseAgentConfiguration(exportedYaml);
    await repository.validateImport(manager.user.id, {
      id: importedConfiguration.definition.id,
      definitionId: draft.definition.id,
      expectedGeneration: published.generation,
      content: importedConfiguration.revision.content,
    });
    const importedRevisionInput = {
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: "agent_scope_imported_revision",
      content: {
        ...importedConfiguration.revision.content,
        harnessPrompt: `\t${content.harnessPrompt}\n `,
      },
      idempotencyKey: "agent-import-scope-revision",
      expectedGeneration: published.generation,
      auditAction: "imported",
      importDefinition: {
        id: importedConfiguration.definition.id,
      },
    } as const;
    const importedRevision = await repository.createDraftRevision(importedRevisionInput);
    await expect(repository.createDraftRevision(importedRevisionInput)).resolves.toEqual(
      importedRevision,
    );
    expect(importedRevision.status).toBe("draft");
    expect(importedRevision.content).toEqual(content);
    expect(importedRevision.digest).toBe(draft.revision.digest);
    expect(
      await repository.readCurrentPublished(manager.tenant.id, draft.definition.id),
    ).toMatchObject({
      id: draft.revision.id,
      status: "published",
      content,
      digest: draft.revision.digest,
    });
    const importedExport = await repository.readRevisionForExport(
      manager.user.id,
      draft.definition.id,
      importedRevision.id,
    );
    if (!importedExport) throw new Error("导入的草稿 Revision 未能导出");
    expect(
      serializeAgentConfiguration({
        schemaVersion: 1,
        definition: {
          id: importedExport.definition.id,
        },
        revision: { content: importedExport.revision.content },
      }),
    ).toBe(exportedYaml);
    const transferAudits = await administrativePool.query<{ action: string }>(
      `SELECT action FROM "${schema}".agent_definition_audits WHERE definition_id=$1 AND action IN ('imported','exported') ORDER BY audit_id`,
      [draft.definition.id],
    );
    expect(transferAudits.rows.map(({ action }) => action)).toEqual([
      "exported",
      "imported",
      "exported",
    ]);
    expect(
      await repository.publish({
        actorUserId: manager.user.id,
        definitionId: draft.definition.id,
        revisionId: draft.revision.id,
        idempotencyKey: "agent-publish-scope-1",
        expectedGeneration: 0,
      }),
    ).toEqual(published);
    const secondRevision = await repository.createDraftRevision({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: "agent_scope_revision_2",
      content: { ...content, displayName: "测试助手第二版" },
      idempotencyKey: "agent-revision-create-2",
      expectedGeneration: 2,
    });
    const secondPublish = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: secondRevision.id,
      idempotencyKey: "agent-publish-scope-2",
      expectedGeneration: 3,
    });
    expect(secondPublish.currentRevisionId).toBe(secondRevision.id);
    expect((await repository.readRevisionById(manager.tenant.id, draft.revision.id))?.status).toBe(
      "published",
    );
    expect(
      (await repository.listAvailable(manager.tenant.id)).map((item) => item.definition.id),
    ).toContain("agent_scope_test");
    const visibleSelection = await repository.readVisibleCurrent(
      manager.tenant.id,
      "agent_scope_test",
    );
    expect(visibleSelection?.revision?.content.displayName).toBe("测试助手第二版");
    const republishedHistory = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: draft.revision.id,
      idempotencyKey: "agent-republish-history-v1",
      expectedGeneration: secondPublish.generation,
    });
    expect(republishedHistory).toMatchObject({
      currentRevisionId: draft.revision.id,
      generation: secondPublish.generation + 1,
    });
    await expect(
      administrativePool.query<{ reason: string }>(
        `SELECT reason FROM "${schema}".agent_definition_audits
         WHERE definition_id=$1 AND revision_id=$2 AND action='published'
         ORDER BY audit_id DESC LIMIT 1`,
        [draft.definition.id, draft.revision.id],
      ),
    ).resolves.toMatchObject({
      rows: [expect.objectContaining({ reason: "重新发布历史版本：第 1 版" })],
    });
    expect(await repository.readVisibleCurrent(other.tenant.id, "agent_scope_test")).toMatchObject({
      revision: { id: draft.revision.id },
    });
    expect(
      (await repository.listAvailable(other.tenant.id)).map((item) => item.definition.id),
    ).toContain("agent_scope_test");
    const publishedRevision = await withTenantTransaction(runtimePool, other.scope, (client) =>
      client.query("SELECT id FROM agent_revisions WHERE id=$1", [draft.revision.id]),
    );
    expect(publishedRevision.rowCount).toBe(1);
    await expect(
      adminControlPool.query("UPDATE agent_revisions SET content='{}'::jsonb WHERE id=$1", [
        draft.revision.id,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      adminControlPool.query("DELETE FROM agent_definitions WHERE id='agent_default'"),
    ).rejects.toMatchObject({ code: "42501" });
    const defaultAgent = await runtimePool.query(
      "SELECT id,current_revision_id FROM agent_definitions WHERE id='agent_default'",
    );
    expect(defaultAgent.rowCount).toBe(1);
    const thread = await withTenantTransaction(runtimePool, manager.scope, (client) =>
      client.query("SELECT agent_definition_id FROM threads WHERE tenant_id=$1 AND id=$2", [
        manager.tenant.id,
        manager.thread.id,
      ]),
    );
    expect(thread.rows[0]?.agent_definition_id).toBe("agent_default");
    await expect(
      repository.deactivate({
        actorUserId: manager.user.id,
        definitionId: published.id,
        idempotencyKey: "agent-disable-scope-1",
        expectedGeneration: 5,
      }),
    ).resolves.toMatchObject({ status: "disabled", generation: 6 });
    // 停用只允许已发布 Definition；已停用后再次停用必须以约束错误拒绝且不推进 generation。
    await expect(
      repository.deactivate({
        actorUserId: manager.user.id,
        definitionId: published.id,
        idempotencyKey: "agent-disable-again-scope-1",
        expectedGeneration: 6,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    expect(
      await repository.readVisibleCurrent(manager.tenant.id, "agent_scope_test"),
    ).toBeUndefined();
    await expect(
      repository.revoke({
        actorUserId: manager.user.id,
        definitionId: published.id,
        revisionId: draft.revision.id,
        reason: "测试撤销",
        idempotencyKey: "agent-revoke-old-revision",
        expectedGeneration: 6,
      }),
    ).resolves.toMatchObject({ status: "revoked", generation: 7 });
    expect(
      (await repository.listAvailable(manager.tenant.id)).map((item) => item.definition.id),
    ).not.toContain("agent_scope_test");
    await expect(
      repository.publish({
        actorUserId: manager.user.id,
        definitionId: draft.definition.id,
        revisionId: draft.revision.id,
        idempotencyKey: "agent-publish-stale-1",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "AGENT_REVOKED" });
    const target = { actorUserId: manager.user.id, definitionId: published.id };
    const recover = {
      ...target,
      revisionId: secondRevision.id,
      expectedGeneration: 7,
      idempotencyKey: "agent-recover-v2",
    };
    await expect(repository.restore(recover)).resolves.toMatchObject({
      status: "published",
      currentRevisionId: secondRevision.id,
      generation: 8,
    });
    expect(await repository.readCurrentPublished(manager.tenant.id, published.id)).toMatchObject({
      id: secondRevision.id,
    });
    expect(await repository.readCurrentPublished(other.tenant.id, published.id)).toMatchObject({
      id: secondRevision.id,
    });

    const rejectedKey = "agent-republish-revoked-noncurrent";
    const facts = () =>
      administrativePool.query(
        `SELECT d.current_revision_id,d.generation,d.status,
        (SELECT count(*)::int FROM "${schema}".agent_definition_audits a WHERE a.definition_id=d.id) AS audits,
        EXISTS(SELECT 1 FROM "${schema}".agent_definition_commands k WHERE k.idempotency_key=$2) AS command
       FROM "${schema}".agent_definitions d WHERE d.id=$1`,
        [published.id, rejectedKey],
      );
    const beforeRejected = (await facts()).rows;
    await expect(
      repository.publish({
        ...target,
        revisionId: draft.revision.id,
        expectedGeneration: 8,
        idempotencyKey: rejectedKey,
      }),
    ).rejects.toMatchObject({
      code: "CONSTRAINT_VIOLATION",
      message: expect.stringContaining("撤销"),
    });
    expect((await facts()).rows).toEqual(beforeRejected);
    expect(beforeRejected[0]).toMatchObject({
      current_revision_id: secondRevision.id,
      generation: "8",
      command: false,
    });

    const disable = await repository.deactivate({
      ...target,
      expectedGeneration: 8,
      idempotencyKey: "agent-disable-before-recover",
    });
    expect(disable.currentRevisionId).toBe(secondRevision.id);
    await expect(
      repository.publish({
        ...recover,
        expectedGeneration: 9,
        idempotencyKey: "agent-republish-disabled-current",
      }),
    ).resolves.toMatchObject({
      status: "published",
      currentRevisionId: secondRevision.id,
      generation: 10,
    });

    const next = await repository.createDraftRevision({
      ...target,
      revisionId: "agent_scope_revision_3",
      content,
      expectedGeneration: 10,
      idempotencyKey: "agent-revision-create-3",
    });
    await repository.publish({
      ...target,
      revisionId: next.id,
      expectedGeneration: 11,
      idempotencyKey: "agent-publish-scope-3",
    });
    const publishRace = {
      ...recover,
      expectedGeneration: 12,
      idempotencyKey: "agent-publish-race",
    };
    const revokeRace = {
      ...target,
      revisionId: secondRevision.id,
      reason: "并发撤销",
      expectedGeneration: 12,
      idempotencyKey: "agent-revoke-race",
    };
    const { concurrent } = await withTransaction(administrativePool, async (client) => {
      await client.query(`SELECT 1 FROM "${schema}".agent_definitions WHERE id=$1 FOR UPDATE`, [
        published.id,
      ]);
      const concurrent = Promise.allSettled([
        repository.publish(publishRace),
        repository.revoke(revokeRace),
      ]);
      await expect
        .poll(
          async () =>
            (
              await administrativePool.query(
                `SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock'
          AND query LIKE '%FROM agent_definitions WHERE id=$1 FOR UPDATE'`,
                [adminControlRole],
              )
            ).rowCount,
          { timeout: 3000 },
        )
        .toBe(2);
      return { concurrent };
    });
    const [publishResult, revokeResult] = await concurrent;
    const current = await repository.readCurrentPublished(manager.tenant.id, published.id);
    if (revokeResult.status === "fulfilled") {
      expect(publishResult).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });
      expect(current?.id).toBe(next.id);
      await expect(
        repository.publish({ ...publishRace, expectedGeneration: 13 }),
      ).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
        message: expect.stringContaining("撤销"),
      });
    } else {
      expect(revokeResult.reason).toMatchObject({ code: "CONFLICT" });
      expect(publishResult).toMatchObject({ status: "fulfilled", value: { generation: 13 } });
      expect(current?.id).toBe(secondRevision.id);
      await expect(
        repository.revoke({ ...revokeRace, expectedGeneration: 13 }),
      ).resolves.toMatchObject({ status: "revoked", generation: 14 });
      expect(
        await repository.readCurrentPublished(manager.tenant.id, published.id),
      ).toBeUndefined();
      await expect(repository.publish(publishRace)).resolves.toMatchObject({ generation: 13 });
      expect(
        await repository.readCurrentPublished(manager.tenant.id, published.id),
      ).toBeUndefined();
    }
    const revokeDraft = await repository.createDraft({
      actorUserId: manager.user.id,
      id: "agent_revoke_test",
      content,
      revisionId: "agent_revoke_revision_1",
      idempotencyKey: "agent-revoke-create",
      expectedGeneration: 0,
    });
    const revokePublished = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: revokeDraft.definition.id,
      revisionId: revokeDraft.revision.id,
      idempotencyKey: "agent-revoke-publish",
      expectedGeneration: 0,
    });
    await expect(
      repository.revoke({
        actorUserId: manager.user.id,
        definitionId: revokePublished.id,
        revisionId: revokeDraft.revision.id,
        reason: "紧急撤销测试",
        idempotencyKey: "agent-revoke-current",
        expectedGeneration: 1,
      }),
    ).resolves.toMatchObject({ status: "revoked", generation: 2 });
    expect(
      await repository.readCurrentPublished(manager.tenant.id, "agent_revoke_test"),
    ).toBeUndefined();
    const revisionless = await repository.createDraft({
      actorUserId: manager.user.id,
      id: "agent_visible_without_revision",
      content,
      revisionId: "agent_visible_without_revision_v1",
      idempotencyKey: "agent-revisionless-create",
      expectedGeneration: 0,
    });
    await repository.publish({
      actorUserId: manager.user.id,
      definitionId: revisionless.definition.id,
      revisionId: revisionless.revision.id,
      idempotencyKey: "agent-revisionless-publish",
      expectedGeneration: 0,
    });
    const clearedRevision = await withTenantTransaction(adminControlPool, manager.scope, (client) =>
      client.query("UPDATE agent_definitions SET current_revision_id=NULL WHERE id=$1", [
        revisionless.definition.id,
      ]),
    );
    expect(clearedRevision.rowCount).toBe(1);
    const visibleWithoutRevision = await repository.readVisibleCurrent(
      manager.tenant.id,
      revisionless.definition.id,
    );
    expect(visibleWithoutRevision?.definition.id).toBe(revisionless.definition.id);
    expect(visibleWithoutRevision?.revision).toBeUndefined();
  });

  it("RunAgentSnapshot 固定创建时的 Revision，发布、停用与重启恢复不改写，撤销阻断安全点和许可", async () => {
    const manager = await createFixture("run_agent_snapshot");
    const agentSkillId = "skill_agent_snapshot_review";
    const tenantSkillId = "skill_agent_snapshot_notes";
    await withTenantTransaction(migratorPool, manager.scope, async (client) => {
      await client.query(
        `INSERT INTO skills(id,canonical_key,publisher,display_name,recommended_version,status)
         VALUES ($1,'review','测试','审阅','2.0.0','active'),
                ($2,'notes','测试','笔记','1.0.0','active')`,
        [agentSkillId, tenantSkillId],
      );
      await client.query(
        `INSERT INTO skill_versions(skill_id,version,description,compatibility,package_digest,
             entrypoint_path,entrypoint_digest,package_blob_ref,security_status,status)
         VALUES ($1,'1.0.0','Agent 固定审阅','runtime >= 1',repeat('a',64),'SKILL.md',repeat('b',64),$3,'verified','available'),
                ($1,'2.0.0','Tenant 新版审阅','runtime >= 1',repeat('c',64),'SKILL.md',repeat('d',64),'test/tenant-review-package','verified','available'),
                ($2,'1.0.0','Tenant 笔记','runtime >= 1',repeat('e',64),'SKILL.md',repeat('f',64),'test/tenant-notes-package','verified','available')`,
        [
          agentSkillId,
          tenantSkillId,
          skillSnapshotBlobRef("a".repeat(64), 250, "application/json"),
        ],
      );
      await client.query(
        `INSERT INTO skill_version_files(skill_id,skill_version,normalized_path,media_type,size_bytes,content_digest,blob_ref)
         SELECT skill_id,version,entrypoint_path,'text/markdown',20,entrypoint_digest,
                CASE WHEN skill_id=$1 AND version='1.0.0' THEN $3 ELSE package_blob_ref || '/SKILL.md' END
           FROM skill_versions WHERE skill_id IN ($1,$2)`,
        [agentSkillId, tenantSkillId, skillSnapshotBlobRef("b".repeat(64), 20, "text/markdown")],
      );
    });
    await withTenantTransaction(runtimePool, manager.scope, (client) =>
      client.query(
        `INSERT INTO tenant_skill_installations(tenant_id,skill_id,skill_version,invocation_name,status)
         VALUES ($1,$2,'2.0.0','review','enabled'),($1,$3,'1.0.0','notes','enabled')`,
        [manager.tenant.id, agentSkillId, tenantSkillId],
      ),
    );
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [manager.user.id],
    );
    const repository = new PgAgentDefinitionRepository(adminControlPool);
    const defaults = await readDefaultAgentRevision();
    if (defaults === undefined) throw new Error("默认 Agent Revision 不可见");
    const draft = await repository.createDraft({
      actorUserId: manager.user.id,
      id: "agent_run_snapshot",
      content: {
        ...defaults.content,
        operatorInstructions: "固定指令一",
        harnessPrompt: "固定的 Harness 正文。",
        skillVersions: [{ skillId: agentSkillId, version: "1.0.0" }],
        includeTenantSkills: true,
      },
      revisionId: "agent_run_snapshot_v1",
      idempotencyKey: "run-agent-snapshot-draft",
      expectedGeneration: 0,
    });
    const revision = draft.revision;
    const firstPublish = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: revision.id,
      idempotencyKey: "run-agent-snapshot-publish",
      expectedGeneration: draft.definition.generation,
    });
    const thread = rehydrateThread(
      {
        ...manager.thread,
        id: "thread_run_agent_snapshot_bound",
        agentDefinitionId: draft.definition.id,
      },
      manager.tenant,
      manager.user,
      manager.membership,
    );
    expect(await repositories.threads.create(manager.scope, thread)).toMatchObject({
      outcome: "created",
    });
    const workspace = createWorkspace({
      id: workspaceId("workspace_run_agent_snapshot_bound"),
      thread,
      now: timestamp(4),
    });
    expect(await repositories.workspaces.create(manager.scope, workspace)).toEqual({
      outcome: "created",
    });
    const explicitThread = rehydrateThread(
      { ...thread, id: threadId("thread_old_explicit_skill") },
      manager.tenant,
      manager.user,
      manager.membership,
    );
    await repositories.threads.create(manager.scope, explicitThread);
    const explicitWorkspace = createWorkspace({
      id: workspaceId("workspace_old_explicit_skill"),
      thread: explicitThread,
      now: timestamp(4),
    });
    await repositories.workspaces.create(manager.scope, explicitWorkspace);
    const creation = new PgRunDispatchCreation(runtimePool);
    const enqueue = (
      id: string,
      skillInvocation?: { readonly invocationName: string; readonly args: string },
      targetThread = thread,
    ) =>
      creation.createQueuedRun({
        scope: manager.scope,
        thread: targetThread,
        run: createRun({ id: runId(id), thread: targetThread, now: timestamp(5) }),
        origin: "api",
        inputText: "执行",
        ...(skillInvocation === undefined ? {} : { skillInvocation }),
        idempotency: { key: id, requestHash: sha256Digest("0".repeat(64)) },
      });
    const rejectedRunId = "run_agent_snapshot_skill_rejected";
    await expect(
      enqueue(rejectedRunId, { invocationName: "not-installed", args: "" }),
    ).resolves.toEqual({ outcome: "skill_not_available" });
    const rejectedRun = await withTenantTransaction(runtimePool, manager.scope, (client) =>
      client.query(
        `SELECT 1 FROM runs WHERE id=$1
         UNION ALL SELECT 1 FROM run_agent_snapshots WHERE run_id=$1
         UNION ALL SELECT 1 FROM run_skill_snapshots WHERE run_id=$1`,
        [rejectedRunId],
      ),
    );
    expect(rejectedRun.rowCount).toBe(0);
    const skillInvocation = { invocationName: "review", args: "审阅本轮更改" };
    const first = await enqueue("run_agent_snapshot_v1", skillInvocation);
    if (first.outcome !== "created") throw new Error(`Run 创建失败：${first.outcome}`);
    const scope = {
      tenantId: manager.scope.tenantId,
      threadId: thread.id,
      workspaceId: workspace.id,
      runId: first.entity.id,
      rootRunId: first.entity.id,
    };
    const snap = await withTenantTransaction(runtimePool, manager.scope, (client) =>
      readRunAgentSnapshot(client, scope),
    );
    const readSkills = (id: string) =>
      withTenantTransaction(runtimePool, manager.scope, (client) =>
        readRunSkillSnapshotForExecution(client, scope.tenantId, id).then(
          (result) => result.skills,
        ),
      );
    const skills = await readSkills(scope.runId);
    expect(() => assertRunSkillSnapshot(skills)).not.toThrow();
    expect(skills).toMatchObject({
      items: [
        { invocationName: "notes", skillVersion: "1.0.0", source: "tenant" },
        {
          invocationName: "review",
          skillVersion: "1.0.0",
          source: "agent",
          description: "Agent 固定审阅",
        },
      ],
      explicitInvocation: skillInvocation,
    });
    const oldExplicit = await enqueue(
      "run_old_explicit_tenant_skill",
      { invocationName: "notes", args: "" },
      explicitThread,
    );
    if (oldExplicit.outcome !== "created") throw new Error("旧显式 Skill Run 未创建");
    const settings = new PgUserAppFeatureSettingsRepository(adminControlPool);
    const initial = await settings.read(manager.user.id);
    const setSkillCenter = (enabled: boolean, generation: number) =>
      settings.save(manager.user.id, {
        requestId: `snapshot_skill_center_${generation}`,
        expectedGeneration: generation,
        features: { ...initial.features, skillCenter: enabled },
        team: initial.team,
      });
    const skillCenter = new PgSkillCenterRepository(runtimePool);
    await expect(
      withTenantTransaction(
        runtimePool,
        manager.scope,
        async (client) => {
          expect(await readUserAppFeatures(client)).toMatchObject({ skillCenter: true });
          await setSkillCenter(false, initial.generation);
          await readSkillCenterGate(client, true);
        },
        { isolationLevel: "SERIALIZABLE" },
      ),
    ).rejects.toMatchObject({ code: "40001" });
    try {
      await expect(skillCenter.listInstallations({ context: manager.scope })).rejects.toMatchObject(
        {
          feature: "skillCenter",
        },
      );
      await expect(
        enqueue("run_disabled_tenant_skill", { invocationName: "notes", args: "" }),
      ).rejects.toMatchObject({ feature: "skillCenter" });
      const explicitWorker = new PgExecutionPersistence(runtimePool);
      const claim = await explicitWorker.claim({
        scope: {
          ...scope,
          threadId: explicitThread.id,
          workspaceId: explicitWorkspace.id,
          runId: oldExplicit.entity.id,
          rootRunId: oldExplicit.entity.id,
        },
        workerId: "disabled-explicit-skill-worker",
        leaseDurationMs: 30_000,
      });
      expect(claim).toMatchObject({
        outcome: "claimed",
        snapshot: {
          explicitSkillDisabled: true,
          skills: { items: skills.items.filter(({ source }) => source === "agent") },
        },
      });
      if (claim.outcome !== "claimed") throw new Error("旧显式 Skill Run 未领取");
      const finalization = {
        schemaVersion: 1,
        fence: claim.fence,
        idempotencyKey: "disabled-explicit-skill-finalization",
        expectedAttemptVersion: 0,
        nextAttemptStatus: "failed",
        nextStage: "finished",
        nextRunStatus: "failed",
        releaseFences: true,
        events: [],
        outbox: [],
      } as const;
      await expect(
        explicitWorker.mutate({
          ...finalization,
          commandDigest: runtimeMutationDigest(finalization),
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      const filesystem = new PgSkillFilesystemCatalog(runtimePool);
      await expect(filesystem.listAgentPackages(scope)).resolves.toEqual([["review", "1.0.0"]]);
      await expect(
        filesystem.listAgentPackages({ ...scope, threadId: "another-thread" }),
      ).resolves.toEqual([]);
      const visible = await readSkills(scope.runId);
      expect(visible).toMatchObject({
        items: skills.items.filter(({ source }) => source === "agent"),
        explicitInvocation: skillInvocation,
      });
      expect(() => assertRunSkillSnapshot(visible)).not.toThrow();
      await expect(enqueue("run_disabled_agent_skill", skillInvocation)).resolves.toMatchObject({
        outcome: "created",
      });
      expect(await readSkills("run_disabled_agent_skill")).toEqual(visible);
    } finally {
      await setSkillCenter(true, initial.generation + 1);
    }
    expect(await readSkills(scope.runId)).toEqual(skills);
    expect(snap).toEqual({
      definitionId: draft.definition.id,
      revisionId: revision.id,
      revisionDigest: revision.digest,
      content: revision.content,
    });
    expect(await enqueue(first.entity.id)).toMatchObject({ outcome: "replayed" });
    const stranger = await createFixture("run_agent_snapshot_other");
    await expect(
      withTenantTransaction(runtimePool, stranger.scope, (client) =>
        readRunAgentSnapshot(client, scope),
      ),
    ).resolves.toBeUndefined();
    await expect(
      withTenantTransaction(runtimePool, manager.scope, (client) =>
        client.query("UPDATE run_agent_snapshots SET content='{}'::jsonb WHERE run_id=$1", [
          scope.runId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withTenantTransaction(runtimePool, manager.scope, (client) =>
        client.query("DELETE FROM run_agent_snapshots WHERE run_id=$1", [scope.runId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      await withTenantTransaction(runtimePool, manager.scope, (client) =>
        client.query("SELECT 1 FROM run_skill_snapshots WHERE tenant_id=$1 AND run_id=$2", [
          scope.tenantId,
          scope.runId,
        ]),
      ),
    ).toMatchObject({ rowCount: 1 });

    const second = await repository.createDraftRevision({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: "agent_run_snapshot_v2",
      content: {
        ...revision.content,
        operatorInstructions: "固定指令二",
        includeTenantSkills: false,
      },
      idempotencyKey: "run-agent-snapshot-draft-v2",
      expectedGeneration: firstPublish.generation,
    });
    const secondPublish = await repository.publish({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: second.id,
      idempotencyKey: "run-agent-snapshot-publish-v2",
      expectedGeneration: firstPublish.generation + 1,
    });
    const secondRun = await enqueue("run_agent_snapshot_v2");
    expect(secondRun.outcome).toBe("created");
    expect(
      await withTenantTransaction(runtimePool, manager.scope, (client) =>
        readRunAgentSnapshot(client, { ...scope, runId: "run_agent_snapshot_v2" }),
      ),
    ).toMatchObject({ revisionId: second.id });
    const agentOnlySkills = await readSkills("run_agent_snapshot_v2");
    expect(agentOnlySkills.items).toEqual(skills.items.filter((item) => item.source === "agent"));
    await expect(
      enqueue("run_agent_snapshot_tenant_excluded", { invocationName: "notes", args: "" }),
    ).resolves.toEqual({ outcome: "skill_not_available" });
    await withTenantTransaction(runtimePool, manager.scope, (client) =>
      client.query("UPDATE tenant_skill_installations SET status='disabled' WHERE skill_id=$1", [
        tenantSkillId,
      ]),
    );
    const disabled = await repository.deactivate({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      idempotencyKey: "run-agent-snapshot-disable",
      expectedGeneration: secondPublish.generation,
    });
    await expect(enqueue("run_agent_snapshot_denied")).resolves.toEqual({
      outcome: "agent_revision_unavailable",
    });
    await expect(
      repositories.runs.get(manager.scope, runId("run_agent_snapshot_denied")),
    ).resolves.toBeUndefined();

    await expect(enqueue(first.entity.id)).resolves.toMatchObject({ outcome: "replayed" });

    const worker = new PgExecutionPersistence(runtimePool);
    await setSkillCenter(false, initial.generation + 2);
    const claim = await worker
      .claim({ scope, workerId: "snapshot-worker-first", leaseDurationMs: 30_000 })
      .finally(() => setSkillCenter(true, initial.generation + 3));
    if (claim.outcome !== "claimed") throw new Error(`领取失败：${claim.outcome}`);
    expect(claim.snapshot.agent).toEqual(snap);
    expect(claim.snapshot.skills?.items).toEqual(
      skills.items.filter(({ source }) => source === "agent"),
    );
    expect(claim.snapshot.skills?.explicitInvocation).toEqual(skillInvocation);
    const mutate = (
      claimFence: typeof claim.fence,
      input: Omit<
        RuntimeMutation,
        "schemaVersion" | "commandDigest" | "fence" | "events" | "outbox"
      >,
    ) => {
      const unsigned = {
        schemaVersion: 1 as const,
        fence: claimFence,
        events: [],
        outbox: [],
        ...input,
      };
      return worker.mutate({ ...unsigned, commandDigest: runtimeMutationDigest(unsigned) });
    };
    await expect(
      mutate(claim.fence, {
        idempotencyKey: "agent-snapshot-running",
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    await expect(
      mutate(claim.fence, {
        idempotencyKey: "agent-snapshot-waiting",
        expectedAttemptVersion: 1,
        nextAttemptStatus: "waiting",
        nextStage: "finished",
        nextRunStatus: "waiting",
        releaseFences: true,
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    const waiting = await repositories.runs.get(manager.scope, scope.runId);
    if (waiting === undefined) throw new Error("等待中的 Run 不可见");
    await expect(
      new PgRunExecutionSetup(runtimePool).setAnswer({
        scope,
        answer: "恢复执行",
        expectedRunVersion: Number(waiting.version),
      }),
    ).resolves.toBe("updated");
    const restarted = new PgExecutionPersistence(runtimePool);
    const resumed = await restarted.claim({
      scope,
      workerId: "snapshot-worker-restarted",
      leaseDurationMs: 30_000,
    });
    if (resumed.outcome !== "claimed") throw new Error(`恢复领取失败：${resumed.outcome}`);
    expect(resumed.snapshot.agent).toEqual(snap);
    expect(resumed.snapshot.skills).toEqual(skills);
    expect(resumed.snapshot.attempt.attemptId).not.toBe(claim.snapshot.attempt.attemptId);
    await expect(
      mutate(resumed.fence, {
        idempotencyKey: "agent-snapshot-resumed-running",
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        nextStage: "model_execution_started",
      }),
    ).resolves.toMatchObject({ outcome: "applied" });
    const permit = await restarted.issueExternalEffectPermit({
      fence: resumed.fence,
      expectedAttemptVersion: 1,
      effect: "model_start",
      call: {
        callId: "model-before-revocation",
        toolName: "pi_model",
        argsDigest: sha256Digest("0".repeat(64)),
      },
      permitDurationMs: 15_000,
    });
    if (permit.outcome !== "authorized") throw new Error(`签发许可失败：${permit.outcome}`);

    await repository.revoke({
      actorUserId: manager.user.id,
      definitionId: draft.definition.id,
      revisionId: revision.id,
      idempotencyKey: "run-agent-snapshot-revoke",
      reason: "撤销旧 Revision",
      expectedGeneration: disabled.generation,
    });
    const inspected = await restarted.inspectAndRenew({
      fence: resumed.fence,
      leaseDurationMs: 30_000,
    });
    if (inspected.outcome !== "active") throw new Error(`安全点失败：${inspected.outcome}`);
    expect(inspected.agentRevisionRevoked).toBe(true);
    await expect(
      restarted.consumeExternalEffectPermit({
        fence: inspected.fence,
        expectedAttemptVersion: 1,
        permit: permit.permit,
      }),
    ).resolves.toEqual({ outcome: "agent_revision_revoked" });
    await expect(
      restarted.issueExternalEffectPermit({
        fence: inspected.fence,
        expectedAttemptVersion: resumed.snapshot.attempt.version,
        effect: "model_start",
        call: {
          callId: "revoked-call",
          toolName: "pi_model",
          argsDigest: sha256Digest("0".repeat(64)),
        },
        permitDurationMs: 3_000,
      }),
    ).resolves.toEqual({ outcome: "agent_revision_revoked" });
  });

  it("Agent 自带 Skill 缺失、撤销或摘要不一致时拒绝创建 Run，不回退到 Tenant 版本", async () => {
    const owner = await createFixture("agent_skill_unavailable");
    const skillId = "skill_agent_unavailable";
    const defaults = await readDefaultAgentRevision();
    if (defaults === undefined) throw new Error("默认 Agent Revision 不可见");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [owner.user.id],
    );
    await withTenantTransaction(migratorPool, owner.scope, async (client) => {
      await client.query(
        `INSERT INTO skills(id,canonical_key,publisher,display_name,recommended_version,status)
         VALUES ($1,'agent-unavailable','测试','审阅','2.0.0','active')`,
        [skillId],
      );
      await client.query(
        `INSERT INTO skill_versions(skill_id,version,description,compatibility,package_digest,
             entrypoint_path,entrypoint_digest,package_blob_ref,security_status,status)
         VALUES ($1,'2.0.0','可用的 Tenant 版本','runtime >= 1',repeat('a',64),
                 'SKILL.md',repeat('b',64),'test/tenant-fallback-package','verified','available')`,
        [skillId],
      );
      await client.query(
        `INSERT INTO skill_versions(skill_id,version,description,compatibility,package_digest,
             entrypoint_path,entrypoint_digest,package_blob_ref,security_status,status)
         VALUES ($1,'1.0.0','Agent 固定版本','runtime >= 1',repeat('c',64),
                 'SKILL.md',repeat('d',64),'test/agent-skill-package','verified','available')`,
        [skillId],
      );
      await client.query(
        `INSERT INTO skill_version_files(skill_id,skill_version,normalized_path,media_type,size_bytes,content_digest,blob_ref)
         VALUES ($1,'2.0.0','SKILL.md','text/markdown',20,repeat('b',64),'test/tenant-fallback-entrypoint')`,
        [skillId],
      );
      await client.query(
        `INSERT INTO skill_version_files(skill_id,skill_version,normalized_path,media_type,size_bytes,content_digest,blob_ref)
         VALUES ($1,'1.0.0','SKILL.md','text/markdown',20,repeat('d',64),'test/agent-skill-entrypoint')`,
        [skillId],
      );
    });
    await withTenantTransaction(runtimePool, owner.scope, (client) =>
      client.query(
        `INSERT INTO tenant_skill_installations(tenant_id,skill_id,skill_version,invocation_name,status)
         VALUES ($1,$2,'2.0.0','agent-unavailable','enabled')`,
        [owner.tenant.id, skillId],
      ),
    );
    const agents = new PgAgentDefinitionRepository(adminControlPool);
    const skillContent = {
      ...defaults.content,
      skillVersions: [{ skillId, version: "1.0.0" }],
    };
    await expect(
      agents.validateImport(owner.user.id, {
        id: "agent_skill_missing_reference",
        content: { ...defaults.content, skillVersions: [{ skillId, version: "3.0.0" }] },
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await expect(
      agents.createDraft({
        actorUserId: owner.user.id,
        id: "agent_skill_missing_reference",
        content: { ...defaults.content, skillVersions: [{ skillId, version: "3.0.0" }] },
        revisionId: "agent_skill_missing_revision",
        idempotencyKey: "agent-skill-missing-reference",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await expect(
      agents.createDraft({
        actorUserId: owner.user.id,
        id: "agent_skill_duplicate_reference",
        content: {
          ...defaults.content,
          skillVersions: [...skillContent.skillVersions, ...skillContent.skillVersions],
        },
        revisionId: "agent_skill_duplicate_revision",
        idempotencyKey: "agent-skill-duplicate-reference",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await migratorPool.query("UPDATE skills SET status='revoked' WHERE id=$1", [skillId]);
    await expect(
      agents.createDraft({
        actorUserId: owner.user.id,
        id: "agent_skill_revoked_reference",
        content: skillContent,
        revisionId: "agent_skill_revoked_revision",
        idempotencyKey: "agent-skill-revoked-reference",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await migratorPool.query("UPDATE skills SET status='active' WHERE id=$1", [skillId]);
    await migratorPool.query(
      "UPDATE skill_versions SET status='revoked' WHERE skill_id=$1 AND version='1.0.0'",
      [skillId],
    );
    await expect(
      agents.createDraft({
        actorUserId: owner.user.id,
        id: "agent_skill_revoked_version",
        content: skillContent,
        revisionId: "agent_skill_revoked_version_revision",
        idempotencyKey: "agent-skill-revoked-version",
        expectedGeneration: 0,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await migratorPool.query(
      "UPDATE skill_versions SET status='available' WHERE skill_id=$1 AND version='1.0.0'",
      [skillId],
    );
    const draft = await agents.createDraft({
      actorUserId: owner.user.id,
      id: "agent_skill_unavailable",
      content: skillContent,
      revisionId: "agent_skill_unavailable_v1",
      idempotencyKey: "agent-skill-unavailable-draft",
      expectedGeneration: 0,
    });
    await migratorPool.query(
      "UPDATE skill_versions SET status='revoked' WHERE skill_id=$1 AND version='1.0.0'",
      [skillId],
    );
    await expect(
      agents.publish({
        actorUserId: owner.user.id,
        definitionId: draft.definition.id,
        revisionId: draft.revision.id,
        idempotencyKey: "agent-skill-unavailable-publish",
        expectedGeneration: draft.definition.generation,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    await migratorPool.query(
      "UPDATE skill_versions SET status='available' WHERE skill_id=$1 AND version='1.0.0'",
      [skillId],
    );
    await agents.publish({
      actorUserId: owner.user.id,
      definitionId: draft.definition.id,
      revisionId: draft.revision.id,
      idempotencyKey: "agent-skill-unavailable-publish",
      expectedGeneration: draft.definition.generation,
    });
    const thread = rehydrateThread(
      {
        ...owner.thread,
        id: "thread_agent_skill_unavailable_bound",
        agentDefinitionId: draft.definition.id,
      },
      owner.tenant,
      owner.user,
      owner.membership,
    );
    expect(await repositories.threads.create(owner.scope, thread)).toMatchObject({
      outcome: "created",
    });
    const creation = new PgRunDispatchCreation(runtimePool);
    const expectRejected = async (suffix: string) => {
      const id = runId(`run_agent_skill_unavailable_${suffix}`);
      await expect(
        creation.createQueuedRun({
          scope: owner.scope,
          thread,
          run: createRun({ id, thread, now: timestamp(5) }),
          inputText: "审阅",
          idempotency: { key: id, requestHash: sha256Digest("0".repeat(64)) },
        }),
      ).rejects.toMatchObject({ code: "AGENT_REVISION_UNAVAILABLE" });
      const rows = await withTenantTransaction(runtimePool, owner.scope, (client) =>
        client.query(
          `SELECT 1 FROM runs WHERE id=$1
           UNION ALL SELECT 1 FROM run_agent_snapshots WHERE run_id=$1
           UNION ALL SELECT 1 FROM run_skill_snapshots WHERE run_id=$1`,
          [id],
        ),
      );
      expect(rows.rowCount).toBe(0);
    };
    await expectRejected("missing");
    const app = createApiApp(
      {
        auth: { resolve: async () => owner.scope },
        repositories,
        createCapability: createApiCreateCapability({
          threadCreation: new PgThreadCreation(runtimePool),
          enqueueOutbox: creation,
          threadInputs: new PgThreadInputRouting(runtimePool),
        }),
        archiveThread: new PgArchiveThreadCommand(runtimePool),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtimePool),
        cursorCodec: createThreadCursorCodec({
          activeKid: "integration-key",
          keys: [{ kid: "integration-key", secret: Buffer.alloc(32, 11).toString("base64url") }],
          clock: { now: () => timestamp(20) },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: { probe: async () => undefined },
        clock: { now: () => timestamp(20) },
        ids: {
          thread: () => thread.id,
          workspace: () => owner.workspace.id,
          run: () => runId("run_agent_skill_unavailable_http"),
        },
      },
      { logger: false },
    );
    try {
      const response = await app.inject({
        method: "POST",
        url: `/v1/threads/${thread.id}/runs`,
        headers: { "idempotency-key": "agent-skill-unavailable-http" },
        payload: { input: "审阅" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toMatchObject({
        code: "AGENT_REVISION_UNAVAILABLE",
        retryable: false,
      });
    } finally {
      await app.close();
    }
    await migratorPool.query(
      "UPDATE skill_versions SET status='revoked',package_blob_ref=$2 WHERE skill_id=$1 AND version='1.0.0'",
      [skillId, skillSnapshotBlobRef("a".repeat(64), 250, "application/json")],
    );
    await expectRejected("revoked");
    await migratorPool.query(
      `UPDATE skill_versions SET status='available',entrypoint_digest=repeat('c',64)
        WHERE skill_id=$1 AND version='1.0.0'`,
      [skillId],
    );
    await expectRejected("corrupt");
    await migratorPool.query(
      `UPDATE skill_versions SET entrypoint_digest=repeat('b',64),package_blob_ref=$2
        WHERE skill_id=$1 AND version='1.0.0'`,
      [skillId, skillSnapshotBlobRef("d".repeat(64), 250, "application/json")],
    );
    await expectRejected("package_ref_mismatch");
  });

  it("RunAgentSnapshot 默认 Agent 保留 Prompt Golden 字节，损坏和缺失快照不回退", async () => {
    const f = await createFixture("agent_snapshot_golden");
    const scope = { tenantId: f.scope.tenantId, threadId: f.thread.id, runId: f.run.id };
    const snapshot = await withTenantTransaction(runtimePool, f.scope, (client) =>
      readRunAgentSnapshot(client, scope),
    );
    if (snapshot === undefined) throw new Error("默认 Agent 快照不可见");
    expect(snapshot.content).not.toHaveProperty("replyLanguage");
    expect(snapshot.content).not.toHaveProperty("harnessPrompt");
    const prompt = (operatorInstructions: string) =>
      buildRuntimeSystemPrompt({
        schemaVersion: 1,
        operatorInstructions,
        capabilities: [],
        availableSkills: [],
        untrusted: { tenant: [], skill: [], user: [] },
      });
    expect(prompt(snapshot.content.operatorInstructions)).toEqual(
      prompt(DEFAULT_AGENT_OPERATOR_INSTRUCTIONS),
    );
    const fixtures = await Promise.all(
      ["corrupt", "missing"].map(async (kind) => {
        const isolated = await createFixture(`agent_snapshot_${kind}`);
        const run = createRun({
          id: runId(`run_agent_snapshot_${kind}_queued`),
          thread: isolated.thread,
          now: timestamp(5),
        });
        expect(
          await new PgRunDispatchCreation(runtimePool).createQueuedRun({
            scope: isolated.scope,
            thread: isolated.thread,
            run,
            inputText: "执行",
            idempotency: { key: run.id, requestHash: sha256Digest("0".repeat(64)) },
          }),
        ).toMatchObject({ outcome: "created" });
        return { kind, run, isolated };
      }),
    );
    for (const { kind, run, isolated } of fixtures) {
      // 使用隔离 Schema 的管理连接模拟磁盘事实损坏；Runtime 本身不能改写此行。
      const table = `"${schema}".run_agent_snapshots`;
      await administrativePool.query(
        kind === "corrupt"
          ? `UPDATE ${table} SET revision_digest=repeat('0',64) WHERE run_id=$1`
          : `DELETE FROM ${table} WHERE run_id=$1`,
        [run.id],
      );
      await expect(
        new PgExecutionPersistence(runtimePool).claim({
          scope: {
            tenantId: isolated.tenant.id,
            threadId: isolated.thread.id,
            runId: run.id,
            rootRunId: run.id,
            workspaceId: isolated.workspace.id,
          },
          workerId: "snapshot-invalid-worker",
          leaseDurationMs: 30_000,
        }),
      ).resolves.toMatchObject({
        outcome: "claimed",
        snapshot: { agent: "AGENT_SNAPSHOT_INVALID" },
      });
    }
  });

  it("托管沙箱配置验证权限、发布门禁、版本并发及实例绑定隔离", async () => {
    const admin = await createFixture("sandbox_control_admin");
    const viewer = await createFixture("sandbox_control_viewer");
    const outsider = await createFixture("sandbox_control_outsider");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active'),($2,'viewer','active')",
      [admin.user.id, viewer.user.id],
    );
    const cipher = new ModelProviderCredentialCipher(
      "sandbox-test-placeholder-root-secret-at-least-32",
    );
    const control = new PgSandboxControlRepository(adminControlPool, cipher);
    const resolver = new PgSandboxConfigurationResolver(runtimePool, cipher);
    const configuration = {
      providerKey: "tencent-ags" as const,
      displayName: "测试沙箱",
      endpoint: "sandbox.example.test",
      policy: {
        templateId: "test-template",
        sessionTtlSeconds: 300,
        operationTimeoutMs: 30000,
        lifecycleTimeoutMs: 90000,
        pausedRetentionSeconds: 600,
        idleAction: "pause" as const,
      },
    };
    const save = {
      expectedGeneration: 0,
      configuration,
      apiKey: "sandbox-test-placeholder-api-key",
    };
    await expect(control.overview(outsider.user.id)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(control.saveProfile(viewer.user.id, save)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    expect(
      await resolver.bind({ tenantId: admin.tenant.id, registryId: "legacy-registry" }),
    ).toBeUndefined();
    const profile = await control.saveProfile(admin.user.id, save);
    expect(profile.probeStatus).toBe("untested");
    expect(JSON.stringify(await control.overview(viewer.user.id))).not.toContain(save.apiKey);
    await expect(control.saveProfile(admin.user.id, save)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const routing = {
      mode: "single" as const,
      targets: [
        { providerKey: configuration.providerKey, profileRevision: profile.revision, weight: 1 },
      ],
    };
    await expect(
      control.publishRouting(admin.user.id, { expectedGeneration: 1, configuration: routing }),
    ).rejects.toMatchObject({ code: "PROBE_FAILED" });
    const observed = await control.probeProfile(
      admin.user.id,
      configuration.providerKey,
      profile.revision,
      async (value, key) => {
        expect(value.endpoint).toBe(configuration.endpoint);
        expect(key).toBe(save.apiKey);
      },
    );
    expect(observed.healthy).toBe(true);
    await control.publishRouting(admin.user.id, { expectedGeneration: 2, configuration: routing });
    const bound = await resolver.bind({
      tenantId: admin.tenant.id,
      registryId: "managed-registry",
    });
    expect(bound?.profileRevision).toBe(profile.revision);
    expect(bound?.apiKey).toBe(save.apiKey);
    expect(
      await resolver.resolve({ tenantId: outsider.tenant.id, registryId: "managed-registry" }),
    ).toBeUndefined();
    const second = await control.saveProfile(admin.user.id, {
      expectedGeneration: 3,
      configuration: {
        ...configuration,
        endpoint: "other.example.test",
        policy: { ...configuration.policy, idleAction: "kill" },
      },
      reuseCredentialFromRevision: profile.revision,
    });
    await control.probeProfile(
      admin.user.id,
      configuration.providerKey,
      second.revision,
      async () => undefined,
    );
    await control.publishRouting(admin.user.id, {
      expectedGeneration: 5,
      configuration: {
        ...routing,
        targets: [
          { providerKey: configuration.providerKey, weight: 1, profileRevision: second.revision },
        ],
      },
    });
    expect(
      (await resolver.resolve({ tenantId: admin.tenant.id, registryId: "managed-registry" }))
        ?.configuration.endpoint,
    ).toBe(configuration.endpoint);
    expect(
      (await resolver.bind({ tenantId: admin.tenant.id, registryId: "managed-registry" }))
        ?.profileRevision,
    ).toBe(profile.revision);
    expect(
      (await resolver.bind({ tenantId: admin.tenant.id, registryId: "new-registry" }))
        ?.configuration.policy.idleAction,
    ).toBe("kill");
    const restarted = new PgSandboxConfigurationResolver(runtimePool, cipher);
    expect(
      (await restarted.resolve({ tenantId: admin.tenant.id, registryId: "managed-registry" }))
        ?.configuration.endpoint,
    ).toBe(configuration.endpoint);
    await expect(
      adminControlPool.query("UPDATE sandbox_provider_profiles SET configuration='{}'::jsonb"),
    ).rejects.toBeDefined();
    await expect(
      runtimePool.query("UPDATE sandbox_control_head SET generation=100"),
    ).rejects.toBeDefined();
    await bootstrapRuntimeAccess(migratorPool, migrationSecurity);
    expect((await control.overview(admin.user.id)).generation).toBe(6);
    expect(
      (await restarted.resolve({ tenantId: admin.tenant.id, registryId: "managed-registry" }))
        ?.configuration.endpoint,
    ).toBe(configuration.endpoint);
    const concurrent = await Promise.allSettled([
      control.saveProfile(admin.user.id, {
        expectedGeneration: 6,
        configuration: {
          ...configuration,
          providerKey: "cube",
          endpoint: "http://cube.example.test:8080",
          cubeProxy: { host: "proxy.example.test", port: 8443, scheme: "https" },
        },
      }),
      control.saveProfile(admin.user.id, {
        expectedGeneration: 6,
        configuration: {
          ...configuration,
          providerKey: "cube",
          endpoint: "http://cube.example.test:8080",
          cubeProxy: { host: "proxy.example.test", port: 8443, scheme: "https" },
        },
      }),
    ]);
    expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = concurrent.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason.code).toBe("CONFLICT");
    const cube = (await control.overview(admin.user.id)).profiles.find(
      (value) => value.configuration.providerKey === "cube",
    );
    if (!cube) throw new Error("缺少测试 Cube 配置");
    expect(cube.configuration.cubeProxy).toEqual({
      host: "proxy.example.test",
      port: 8443,
      scheme: "https",
    });
    await control.probeProfile(admin.user.id, "cube", cube.revision, async () => undefined);
    await control.publishRouting(admin.user.id, {
      expectedGeneration: 8,
      configuration: {
        mode: "single",
        targets: [{ providerKey: "cube", profileRevision: cube.revision, weight: 1 }],
      },
    });
    expect(
      (await resolver.bind({ tenantId: admin.tenant.id, registryId: "after-switch" }))
        ?.configuration.providerKey,
    ).toBe("cube");
    expect(
      (await restarted.resolve({ tenantId: admin.tenant.id, registryId: "managed-registry" }))
        ?.configuration.providerKey,
    ).toBe("tencent-ags");
    await control.publishRouting(admin.user.id, {
      expectedGeneration: 9,
      configuration: {
        mode: "weighted",
        targets: [
          { providerKey: "tencent-ags", profileRevision: second.revision, weight: 1 },
          { providerKey: "cube", profileRevision: cube.revision, weight: 3 },
        ],
      },
    });
    const allocations = await Promise.all(
      Array.from({ length: 80 }, (_, index) =>
        resolver.bind({ tenantId: admin.tenant.id, registryId: `weighted-${index}` }),
      ),
    );
    const counts: Record<string, number> = {};
    for (const item of allocations) {
      const providerKey = item?.configuration.providerKey ?? "missing";
      counts[providerKey] = (counts[providerKey] ?? 0) + 1;
    }
    expect(counts["tencent-ags"]).toBeGreaterThan(5);
    expect(counts.cube).toBeGreaterThan(counts["tencent-ags"] ?? 0);

    // 阿里云独立供应商：同地域可复用密文、换地域拒绝复用、跨供应商拒绝复用，旧绑定不受新路由影响。
    const aliyunConfig = {
      ...configuration,
      providerKey: "aliyun" as const,
      displayName: "阿里云北京",
      endpoint: "cn-beijing.sandbox.aliyuncs.com",
    };
    const aliyunRev1 = await control.saveProfile(admin.user.id, {
      expectedGeneration: 10,
      configuration: aliyunConfig,
      apiKey: "aliyun-beijing-placeholder-key",
    });
    await control.probeProfile(admin.user.id, "aliyun", aliyunRev1.revision, async (value, key) => {
      expect(value.endpoint).toBe("cn-beijing.sandbox.aliyuncs.com");
      expect(key).toBe("aliyun-beijing-placeholder-key");
    });
    await control.publishRouting(admin.user.id, {
      expectedGeneration: 12,
      configuration: {
        mode: "single",
        targets: [{ providerKey: "aliyun", profileRevision: aliyunRev1.revision, weight: 1 }],
      },
    });
    const boundAliyun = await resolver.bind({
      tenantId: admin.tenant.id,
      registryId: "aliyun-beijing-registry",
    });
    expect(boundAliyun?.configuration.providerKey).toBe("aliyun");
    expect(boundAliyun?.configuration.endpoint).toBe("cn-beijing.sandbox.aliyuncs.com");
    expect(boundAliyun?.apiKey).toBe("aliyun-beijing-placeholder-key");

    const aliyunRev2 = await control.saveProfile(admin.user.id, {
      expectedGeneration: 13,
      configuration: {
        ...aliyunConfig,
        policy: { ...aliyunConfig.policy, templateId: "test-template-v2" },
      },
      reuseCredentialFromRevision: aliyunRev1.revision,
    });
    expect(aliyunRev2.revision).toBe(2);
    await expect(
      control.saveProfile(admin.user.id, {
        expectedGeneration: 14,
        configuration: { ...aliyunConfig, endpoint: "cn-shanghai.sandbox.aliyuncs.com" },
        reuseCredentialFromRevision: aliyunRev2.revision,
      }),
    ).rejects.toThrow("更换地域或账号时，请重新填写 API Key");
    await expect(
      control.saveProfile(admin.user.id, {
        expectedGeneration: 14,
        configuration: aliyunConfig,
        reuseCredentialFromRevision: 99,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const aliyunRev3 = await control.saveProfile(admin.user.id, {
      expectedGeneration: 14,
      configuration: { ...aliyunConfig, endpoint: "cn-shanghai.sandbox.aliyuncs.com" },
      apiKey: "aliyun-shanghai-placeholder-key",
    });
    await control.probeProfile(admin.user.id, "aliyun", aliyunRev3.revision, async () => undefined);
    await control.publishRouting(admin.user.id, {
      expectedGeneration: 16,
      configuration: {
        mode: "single",
        targets: [{ providerKey: "aliyun", profileRevision: aliyunRev3.revision, weight: 1 }],
      },
    });
    expect(
      (
        await restarted.resolve({
          tenantId: admin.tenant.id,
          registryId: "aliyun-beijing-registry",
        })
      )?.configuration.endpoint,
    ).toBe("cn-beijing.sandbox.aliyuncs.com");
    expect(
      (await resolver.bind({ tenantId: admin.tenant.id, registryId: "aliyun-shanghai-registry" }))
        ?.configuration.endpoint,
    ).toBe("cn-shanghai.sandbox.aliyuncs.com");

    await migratorPool.query(`
      DELETE FROM sandbox_configuration_bindings;
      DELETE FROM sandbox_control_audits;
      DELETE FROM sandbox_profile_probes;
      UPDATE sandbox_control_head SET generation=0,routing_revision=NULL WHERE singleton=true;
      DELETE FROM sandbox_routing_targets;
      DELETE FROM sandbox_routing_revisions;
      DELETE FROM sandbox_provider_profiles;
    `);
    await migratorPool.query("DELETE FROM platform_control_operators WHERE user_id IN ($1,$2)", [
      admin.user.id,
      viewer.user.id,
    ]);
  }, 120000);

  it("0120 迁移在存在阿里云数据时拒绝回滚，且清理后可正常回退", async () => {
    const target = await createIsolatedMigrationTarget("aliyun_0120_down_guard");
    try {
      await migrateUp(target.pool, target.context);
      await asTenant(target.pool, "tenant_aliyun_mig", "usr_aliyun_mig", (client) =>
        client.query(
          `INSERT INTO app_users(id,created_at) VALUES('usr_aliyun_mig',clock_timestamp())`,
        ),
      );
      await target.pool.query(
        `INSERT INTO sandbox_provider_profiles(provider_key,revision,configuration,credential,created_by)
         VALUES('aliyun',1,$1::jsonb,NULL,'usr_aliyun_mig')`,
        [
          JSON.stringify({
            providerKey: "aliyun",
            displayName: "阿里云",
            endpoint: "cn-beijing.sandbox.aliyuncs.com",
            credentialConfigured: false,
            policy: {
              templateId: "template-mig",
              sessionTtlSeconds: 300,
              operationTimeoutMs: 30000,
              lifecycleTimeoutMs: 60000,
              pausedRetentionSeconds: 600,
              idleAction: "pause",
            },
          }),
        ],
      );
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          allowDestructive: true,
          environment: "test",
          targetVersion: 119,
        }),
      ).rejects.toBeDefined();
      const remaining = await target.pool.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM sandbox_provider_profiles WHERE provider_key='aliyun'",
      );
      expect(remaining.rows[0]?.count).toBe("1");
      await target.pool.query("DELETE FROM sandbox_provider_profiles WHERE provider_key='aliyun'");
      await migrateDown(target.pool, {
        ...target.context,
        allowDestructive: true,
        environment: "test",
        targetVersion: 119,
      });
    } finally {
      await target.close();
    }
  });

  it("后台聚合策略支持回滚重建和导入后的角色重绑定", async () => {
    const target = await createIsolatedMigrationTarget("admin_projection");
    const policies = () =>
      target.pool.query<{ tablename: string; policyname: string; roles: string[] }>(
        "SELECT tablename,policyname,roles::text[] AS roles FROM pg_policies WHERE schemaname=current_schema() AND policyname LIKE '%_admin_projection_read' ORDER BY tablename",
      );
    try {
      await migrateUp(target.pool, target.context);
      const created = (await policies()).rows;
      expect(created.map((policy) => policy.policyname)).toEqual([
        "cleanup_outbox_admin_projection_read",
        "execution_attempts_admin_projection_read",
        "memory_ingestion_outbox_admin_projection_read",
        "run_dispatch_outbox_admin_projection_read",
        "run_events_admin_projection_read",
        "run_execution_inputs_admin_projection_read",
        "run_skill_snapshots_admin_projection_read",
        "runs_admin_projection_read",
        "sandbox_registry_admin_projection_read",
        "scheduled_task_occurrences_admin_projection_read",
        "scheduled_tasks_admin_projection_read",
        "tenant_skill_installations_admin_projection_read",
        "thread_continuity_metric_observations_admin_projection_read",
        "threads_admin_projection_read",
        "user_accounts_admin_projection_read",
        "user_sessions_admin_projection_read",
      ]);
      for (const policy of created) {
        await target.pool.query(
          `ALTER POLICY "${policy.policyname}" ON "${policy.tablename}" TO "${migratorRole}"`,
        );
      }
      await bootstrapRuntimeAccess(target.pool, target.context);
      expect(
        (await policies()).rows.every(
          (policy) => policy.roles.length === 1 && policy.roles[0] === target.context.migratorRole,
        ),
      ).toBe(true);
      await migrateDown(target.pool, {
        ...target.context,
        allowDestructive: true,
        environment: "test",
        targetVersion: 0,
      });
      expect((await policies()).rows).toEqual([]);
      await migrateUp(target.pool, target.context);
      expect((await policies()).rows).toEqual(created);
    } finally {
      await target.close();
    }
  });

  it("后台聚合跨租户统计与用量，但不扩大控制角色或 Runtime 的底表权限", async () => {
    const first = await createFixture("stats_a");
    const repository = new PgAdminControlRepository(
      adminControlPool,
      new ModelProviderCredentialCipher("integration-statistics-key-at-least-32-bytes"),
    );
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [first.user.id],
    );
    const baseline = await repository.read(first.user.id);
    const second = await createFixture("stats_b");
    const publishedSkillId = "skill_stats_published";
    try {
      await withTenantTransaction(migratorPool, first.scope, async (client) => {
        await client.query(
          "INSERT INTO skills(id,canonical_key,publisher,display_name,recommended_version,status) VALUES ($1,$2,$3,$4,$5,$6)",
          [publishedSkillId, "stats-published", "统计测试", "已发布统计测试", "2.0.0", "active"],
        );
        await client.query(
          "INSERT INTO skill_versions(skill_id,version,description,compatibility,package_digest,entrypoint_path,entrypoint_digest,package_blob_ref,security_status,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10),($1,$11,$12,$4,$13,$6,$14,$15,$9,$10)",
          [
            publishedSkillId,
            "1.0.0",
            "旧版本",
            "runtime >= 1",
            "a".repeat(64),
            "SKILL.md",
            "b".repeat(64),
            "stats/old",
            "verified",
            "available",
            "2.0.0",
            "当前版本",
            "c".repeat(64),
            "d".repeat(64),
            "stats/current",
          ],
        );
      });
      for (const [index, fixture] of [first, second].entries()) {
        await administrativePool.query(
          `INSERT INTO "${schema}".user_accounts
          (user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
          VALUES ($1,$2,$3,$3,'统计测试','scrypt-v1',decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),clock_timestamp(),clock_timestamp())`,
          [fixture.user.id, fixture.tenant.id, `stats-${index}@example.invalid`],
        );
        await administrativePool.query(
          `INSERT INTO "${schema}".user_sessions
          (token_digest,user_id,personal_tenant_id,created_at,expires_at)
          VALUES ($1,$2,$3,clock_timestamp(),clock_timestamp()+interval '1 day')`,
          [String(index + 1).repeat(64), fixture.user.id, fixture.tenant.id],
        );
        await withTenantTransaction(runtimePool, fixture.scope, async (client) => {
          for (const [metric, value] of [
            ["model_input_tokens", 100],
            ["model_output_tokens", 20],
            ["model_cache_read_tokens", 50],
            ["model_cache_write_tokens", 25],
            ["model_generation_duration_ms", 1000],
          ] as const) {
            await client.query(
              `INSERT INTO thread_continuity_metric_observations
              (tenant_id,observation_id,thread_id,run_id,metric_name,value,unit)
              VALUES ($1,$2,$3,$4,$5,$6,$7)`,
              [
                fixture.tenant.id,
                `${metric}_stats`,
                fixture.thread.id,
                fixture.run.id,
                metric,
                value,
                metric.endsWith("duration_ms") ? "milliseconds" : "tokens",
              ],
            );
          }
          await client.query(
            `INSERT INTO thread_continuity_metric_observations
            (tenant_id,observation_id,thread_id,metric_name,value,unit,observed_at)
            VALUES ($1,'old_model_input',$2,'model_input_tokens',9999,'tokens',clock_timestamp()-interval '48 hours')`,
            [fixture.tenant.id, fixture.thread.id],
          );
        });
      }
      const statistics = await repository.read(first.user.id);
      expect(statistics.conversations.total).toBe(baseline.conversations.total + 1);
      expect(statistics.runs.total).toBe(baseline.runs.total + 1);
      expect(statistics.users.total).toBe(baseline.users.total + 2);
      expect(statistics.skills.published).toBe(baseline.skills.published + 1);
      expect(statistics.modelUsage24h).toMatchObject({
        // 总输入 = 未缓存 + 缓存读取 + 缓存写入；命中率分母同口径。
        inputTokens: 350,
        outputTokens: 40,
        cacheReadTokens: 100,
        cacheWriteTokens: 50,
        outputTokensPerSecond: 20,
        cacheHitRate: 2 / 7,
      });
      // 无计价快照的 Run 归入未知模型：按具体模型筛选时不混入。
      expect(await repository.readModelUsage(first.user.id, "model-without-usage")).toMatchObject({
        inputTokens: 0,
        cacheHitRate: null,
        modelId: "model-without-usage",
      });
      const directory = await repository.listUsers({
        actorUserId: first.user.id,
        query: "stats-",
        limit: 10,
      });
      expect(directory.items).toHaveLength(2);
      for (const user of directory.items)
        expect(user).toMatchObject({ conversationCount: 1, runCount: 1, activeSessions: 1 });
      for (const role of ["viewer", "operator"] as const) {
        await migratorPool.query("UPDATE platform_control_operators SET role=$2 WHERE user_id=$1", [
          first.user.id,
          role,
        ]);
        expect((await repository.read(first.user.id)).runs.total).toBe(statistics.runs.total);
        expect(
          (await repository.listUsers({ actorUserId: first.user.id, limit: 10 })).items,
        ).toHaveLength(0);
      }
      await migratorPool.query(
        "UPDATE platform_control_operators SET role='admin',status='disabled' WHERE user_id=$1",
        [first.user.id],
      );
      const disabled = await withTenantTransaction(adminControlPool, first.scope, (client) =>
        client.query("SELECT * FROM admin_runtime_statistics"),
      );
      expect(disabled.rows).toHaveLength(0);
      const unknown = await withTenantTransaction(adminControlPool, second.scope, (client) =>
        client.query("SELECT * FROM admin_runtime_statistics"),
      );
      expect(unknown.rows).toHaveLength(0);
      expect(
        (await adminControlPool.query("SELECT * FROM admin_runtime_statistics")).rows,
      ).toHaveLength(0);
      await migratorPool.query(
        "UPDATE platform_control_operators SET status='active' WHERE user_id=$1",
        [first.user.id],
      );
      const ownRuns = await withTenantTransaction(runtimePool, first.scope, (client) =>
        client.query("SELECT tenant_id FROM runs"),
      );
      expect(ownRuns.rows).toEqual([{ tenant_id: first.tenant.id }]);
      for (const table of [
        "threads",
        "runs",
        "run_dispatch_outbox",
        "sandbox_registry",
        "cleanup_outbox",
        "memory_ingestion_outbox",
        "scheduled_tasks",
        "scheduled_task_occurrences",
        "tenant_skill_installations",
        "thread_continuity_metric_observations",
        "user_accounts",
        "user_sessions",
      ]) {
        await expect(adminControlPool.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
          code: "42501",
        });
      }
      const role = await migratorPool.query(
        "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    } finally {
      await withTenantTransaction(migratorPool, first.scope, async (client) => {
        await client.query("DELETE FROM skill_versions WHERE skill_id=$1", [publishedSkillId]);
        await client.query("DELETE FROM skills WHERE id=$1", [publishedSkillId]);
      });
      await administrativePool.query(
        `DELETE FROM "${schema}".thread_continuity_metric_observations WHERE tenant_id=ANY($1::text[])`,
        [[first.tenant.id, second.tenant.id]],
      );
      await administrativePool.query(
        `DELETE FROM "${schema}".user_accounts WHERE user_id=ANY($1::text[])`,
        [[first.user.id, second.user.id]],
      );
      await migratorPool.query("DELETE FROM platform_control_operators WHERE user_id=$1", [
        first.user.id,
      ]);
    }
  });

  it("记忆密钥独立于模型托管、加密保存且只影响新 Run", async () => {
    // generation 是安装级单例，仅更换 Tenant 或 Run 无法隔离其他用例的配置变更。
    const target = await createIsolatedMigrationTarget("memory_config");
    const isolatedRuntimePool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
      maxConnections: 2,
    });
    const isolatedAdminControlUrl = new URL(target.connectionString);
    isolatedAdminControlUrl.username = target.context.adminControlRole;
    const isolatedAdminControlPool = createPostgresPool({
      connectionString: isolatedAdminControlUrl.toString(),
      schema: target.context.schema,
      maxConnections: 2,
    });
    try {
      await migrateUp(target.pool, target.context);
      const isolatedRepositories = new PgCoreRepositories(isolatedRuntimePool);
      const initial = await createFixture("memory_bootstrap", isolatedRepositories);
      const cipher = new ModelProviderCredentialCipher("integration-memory-root-at-least-32-bytes");
      const repository = new PgAdminControlRepository(isolatedAdminControlPool, cipher);
      const service = new AdminControlService(
        repository,
        repository,
        { probeModel: async () => undefined, probeMemory: async () => undefined },
        [],
      );
      const runtime = new PgRuntimeControlConfigurationRepository(isolatedRuntimePool, cipher);
      const scope = { tenantId: initial.scope.tenantId, runId: initial.run.id };
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
        [initial.user.id],
      );
      const context = (id: string) => ({
        actorUserId: initial.user.id,
        idempotencyKey: `memory-online-${id}`,
        requestDigest: "b".repeat(64),
      });
      const empty = await runtime.resolveForRun(scope);
      expect(empty).toEqual({ generation: 0 });
      const command = {
        providerKey: "mem0",
        displayName: "长期记忆",
        providerKind: "mem0",
        baseUrl: "https://memory.example.invalid/",
        apiSecretRef: "managed:memory-api",
        scopeSecretRef: "platform:memory-scope",
        requestTimeoutMs: 10000,
        enabled: true,
        apiKey: "integration-memory-key-a",
        expectedGeneration: 0,
      } as const;
      const first = await service.saveMemoryConfiguration(context("first"), command);
      await expect(service.saveMemoryConfiguration(context("first"), command)).resolves.toEqual(
        first,
      );
      expect(JSON.stringify(first)).not.toContain(command.apiKey);
      expect(JSON.stringify(await repository.listMemoryProviders(initial.user.id))).not.toContain(
        "ciphertext",
      );
      const raw = await target.pool.query(
        "SELECT configuration FROM admin_control_config_revisions WHERE object_kind='memory_provider'",
      );
      expect(JSON.stringify(raw.rows)).not.toContain(command.apiKey);
      expect(raw.rows[0].configuration.credential).toBeDefined();
      await expect(runtime.resolveForRun(scope)).resolves.toEqual(empty);
      const activeRun = await createFixture("memory_active", isolatedRepositories);
      const activeScope = { tenantId: activeRun.scope.tenantId, runId: activeRun.run.id };
      const active = await runtime.resolveForRun(activeScope);
      expect(active?.model).toBeUndefined();
      expect(active?.memoryApiKey).toBe(command.apiKey);
      const second = await service.saveMemoryConfiguration(context("second"), {
        ...command,
        apiKey: "integration-memory-key-b",
        expectedGeneration: await repository.generation(initial.user.id),
      });
      await expect(runtime.resolveForRun(activeScope)).resolves.toEqual(active);
      const newRun = await createFixture("memory_updated", isolatedRepositories);
      expect(
        (await runtime.resolveForRun({ tenantId: newRun.scope.tenantId, runId: newRun.run.id }))
          ?.memoryApiKey,
      ).toBe("integration-memory-key-b");
      const { apiKey: _apiKey, ...reuse } = command;
      const reused = await service.saveMemoryConfiguration(context("reuse"), {
        ...reuse,
        enabled: false,
        reuseCredentialFromRevision: second.revision,
        expectedGeneration: await repository.generation(initial.user.id),
      });
      expect(reused.configuration.enabled).toBe(false);
      expect(
        await repository.resolveMemoryCredential(initial.user.id, "mem0", reused.revision),
      ).toBe("integration-memory-key-b");
      await expect(
        isolatedAdminControlPool.query("SELECT * FROM run_runtime_config_snapshots"),
      ).rejects.toMatchObject({ code: "42501" });
      const foreign = await withTenantTransaction(isolatedRuntimePool, initial.scope, (client) =>
        client.query("SELECT run_id FROM run_runtime_config_snapshots WHERE run_id=$1", [
          activeRun.run.id,
        ]),
      );
      expect(foreign.rows).toHaveLength(0);
    } finally {
      await Promise.all([isolatedRuntimePool.end(), isolatedAdminControlPool.end()]);
      await target.close();
    }
  });

  it("模型保存可直接启用并由新 Run 固化，旧 Run 在切换后保持不变", async () => {
    const firstRun = await createFixture("control_first");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [firstRun.user.id],
    );
    try {
      const credentialCipher = new ModelProviderCredentialCipher(
        "integration-model-credential-root-at-least-32-bytes",
      );
      const repository = new PgAdminControlRepository(adminControlPool, credentialCipher);
      const service = new AdminControlService(
        repository,
        repository,
        { probeModel: async () => undefined, probeMemory: async () => undefined },
        [],
      );
      const context = (suffix: string) => ({
        actorUserId: firstRun.user.id,
        idempotencyKey: `control-${suffix}-0001`,
        requestDigest: "a".repeat(64),
      });
      const memoryDraft = await service.createMemoryDraft(context("create-memory"), {
        providerKey: "memory",
        displayName: "Mem0",
        providerKind: "mem0",
        baseUrl: "https://memory.example.invalid/v1",
        apiSecretRef: "deployment:memory-api",
        scopeSecretRef: "deployment:memory-scope",
        requestTimeoutMs: 10_000,
        enabled: true,
        reason: "创建记忆配置",
      });
      await expect(
        repository.publish({
          ...context("publish-memory-without-probe"),
          kind: "memory_provider",
          objectKey: "memory",
          revision: memoryDraft.revision,
          expectedVersionToken: memoryDraft.versionToken,
          reason: "无需探测即可保存",
        }),
      ).resolves.toMatchObject({ outcome: "applied", value: { status: "active" } });
      const createModel = async (modelId: string, suffix: string) => {
        const command = {
          expectedGeneration: await repository.generation(firstRun.user.id),
          providerKey: "main",
          displayName: "主模型",
          protocol: "openai-completions",
          baseUrl: "https://model.example.invalid/v1",
          apiKey: "integration-model-api-key",
          defaultModelId: modelId,
          models: [
            {
              id: modelId,
              name: modelId,
              enabled: true,
              reasoning: false,
              input: ["text"],
              contextWindow: 128_000,
              maxTokens: 8_192,
            },
            {
              id: `${modelId}-disabled`,
              name: `${modelId} Disabled`,
              enabled: false,
              reasoning: false,
              input: ["text"],
              contextWindow: 64_000,
              maxTokens: 4_096,
            },
          ],
        } as const;
        const saved = await service.saveModelConfiguration(context(`save-${suffix}`), command);
        expect(saved.status).toBe("active");
        expect(JSON.stringify(saved)).not.toContain("integration-model-api-key");
        await expect(
          service.saveModelConfiguration(context(`save-${suffix}`), command),
        ).resolves.toEqual(saved);
        return saved;
      };
      await createModel("model-a", "a");
      const runtimeConfigurations = new PgRuntimeControlConfigurationRepository(
        runtimePool,
        credentialCipher,
      );
      const firstSnapshot = await runtimeConfigurations.resolveForRun({
        tenantId: firstRun.scope.tenantId,
        runId: firstRun.run.id,
      });
      expect(firstSnapshot?.model?.configuration.defaultModelId).toBe("model-a");
      expect(firstSnapshot?.model?.configuration.models).toHaveLength(2);
      await expect(
        adminControlPool.query("SELECT tenant_id,run_id FROM run_runtime_config_snapshots"),
      ).rejects.toMatchObject({ code: "42501" });

      await createModel("model-b", "b");
      await expect(
        runtimeConfigurations.resolveForRun({
          tenantId: firstRun.scope.tenantId,
          runId: firstRun.run.id,
        }),
      ).resolves.toEqual(firstSnapshot);
      const secondRun = await createFixture("control_second");
      const secondSnapshot = await runtimeConfigurations.resolveForRun({
        tenantId: secondRun.scope.tenantId,
        runId: secondRun.run.id,
      });
      expect(secondSnapshot?.model?.configuration.defaultModelId).toBe("model-b");
      expect(secondSnapshot?.generation).toBeGreaterThan(firstSnapshot?.generation ?? 0);
      const memoryCommand = {
        ...memoryDraft.configuration,
        enabled: false,
        expectedGeneration: await repository.generation(firstRun.user.id),
      };
      const disabledMemory = await service.saveMemoryConfiguration(
        context("disable-memory"),
        memoryCommand,
      );
      expect(disabledMemory).toMatchObject({
        status: "active",
        probeStatus: "untested",
        configuration: { enabled: false },
      });
      await expect(
        service.saveMemoryConfiguration(context("disable-memory"), memoryCommand),
      ).resolves.toEqual(disabledMemory);
      const unchangedGeneration = await repository.generation(firstRun.user.id);
      await service.saveMemoryConfiguration(context("save-unchanged-memory"), {
        ...memoryCommand,
        expectedGeneration: unchangedGeneration,
      });
      expect(await repository.generation(firstRun.user.id)).toBe(unchangedGeneration);

      if (secondSnapshot?.model === undefined) throw new Error("第二个运行快照未保存");
      const { credentialConfigured: _credentialConfigured, ...configuration } =
        secondSnapshot.model.configuration;
      const concurrentCommand = {
        ...configuration,
        reuseCredentialFromRevision: secondSnapshot.model.revision,
        expectedGeneration: unchangedGeneration,
      };
      const before = await repository.listModelProviders(firstRun.user.id);
      const outcomes = await Promise.allSettled([
        service.saveModelConfiguration(context("concurrent-a"), {
          ...concurrentCommand,
          displayName: "并发修改甲",
        }),
        service.saveModelConfiguration(context("concurrent-b"), {
          ...concurrentCommand,
          displayName: "并发修改乙",
        }),
      ]);
      expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.find((result) => result.status === "rejected")).toMatchObject({
        reason: { code: "CONFLICT" },
      });
      expect(await repository.listModelProviders(firstRun.user.id)).toHaveLength(before.length + 1);
      await expect(
        runtimeConfigurations.resolveForRun({
          tenantId: firstRun.scope.tenantId,
          runId: firstRun.run.id,
        }),
      ).resolves.toEqual(firstSnapshot);
    } finally {
      await migratorPool.query(
        `DELETE FROM run_runtime_config_snapshots;
         DELETE FROM admin_control_audits;
         DELETE FROM admin_control_commands;
         DELETE FROM admin_control_activation_events;
         DELETE FROM admin_control_active_configs;
         DELETE FROM admin_control_provider_probes;
         DELETE FROM admin_control_config_revisions;
         DELETE FROM platform_control_operators;
         UPDATE admin_control_generation
            SET generation=0,updated_at=clock_timestamp() WHERE singleton='global'`,
      );
    }
  });

  it("真实 PostgreSQL 读取历史异常 Provider 标识时完成脱敏而不是返回失败", async () => {
    const fixture = await createFixture("control_historical_provider");
    const historicalProviderKey = `sk-${"a".repeat(32)}`;
    const configuration = {
      providerKey: historicalProviderKey,
      displayName: "历史测试模型",
      protocol: "openai-completions",
      baseUrl: "https://model.example.invalid/v1",
      secretRef: "deployment:model",
      defaultModelId: "model-history",
      models: [
        {
          id: "model-history",
          name: "Model History",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    };
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [fixture.user.id],
    );
    try {
      await migratorPool.query(
        `INSERT INTO admin_control_config_revisions(
           object_kind,object_key,revision,configuration,configuration_digest,created_by
         ) VALUES('model_provider',$1,1,$2::jsonb,$3,$4)`,
        [historicalProviderKey, JSON.stringify(configuration), "f".repeat(64), fixture.user.id],
      );
      await migratorPool.query(
        `INSERT INTO admin_control_active_configs(
           object_kind,object_key,revision,generation,activated_by,reason
         ) VALUES('model_provider',$1,1,1,$2,'历史测试配置')`,
        [historicalProviderKey, fixture.user.id],
      );
      await migratorPool.query(
        `UPDATE admin_control_generation
            SET generation=1,updated_at=clock_timestamp() WHERE singleton='global'`,
      );
      const credentialCipher = new ModelProviderCredentialCipher(
        "integration-model-credential-root-at-least-32-bytes",
      );
      const repository = new PgAdminControlRepository(adminControlPool, credentialCipher);
      const runtimeConfigurations = new PgRuntimeControlConfigurationRepository(
        runtimePool,
        credentialCipher,
        "integration-legacy-model-api-key",
      );
      const service = new AdminControlService(
        repository,
        repository,
        { probeModel: async () => undefined, probeMemory: async () => undefined },
        [],
      );

      const [models, overview] = await Promise.all([
        service.listModelProviders(fixture.user.id),
        service.overview(fixture.user.id),
      ]);
      expect(models[0]?.configuration.providerKey).toBe("sensitive-identifier-redacted");
      expect(overview.activeModel?.configuration.providerKey).toBe("sensitive-identifier-redacted");
      expect(JSON.stringify({ models, overview })).not.toContain(historicalProviderKey);
      const runtimeSnapshot = await runtimeConfigurations.resolveForRun({
        tenantId: fixture.scope.tenantId,
        runId: fixture.run.id,
      });
      expect(runtimeSnapshot?.model?.configuration.providerKey).toBe(historicalProviderKey);
      expect(runtimeSnapshot?.model?.configuration.defaultModelId).toBe("model-history");
    } finally {
      await migratorPool.query(
        `DELETE FROM run_runtime_config_snapshots;
         DELETE FROM admin_control_active_configs;
         DELETE FROM admin_control_config_revisions;
         DELETE FROM platform_control_operators;
         UPDATE admin_control_generation
            SET generation=0,updated_at=clock_timestamp() WHERE singleton='global'`,
      );
    }
  });

  it("HTTP API 经真实 PostgreSQL RLS 隔离 Thread/Run 并完成取消", async () => {
    const left = await createFixture("api_left");
    const right = await createFixture("api_right");
    const principals = new Map([
      ["Bearer pg-left", left.scope],
      ["Bearer pg-right", right.scope],
    ]);
    const app = createApiApp(
      {
        auth: {
          resolve: async ({ authorization }) =>
            authorization === undefined ? undefined : principals.get(authorization),
        },
        repositories,
        archiveThread: new PgArchiveThreadCommand(runtimePool),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtimePool),
        cursorCodec: createThreadCursorCodec({
          activeKid: "integration-key",
          keys: [
            {
              kid: "integration-key",
              secret: Buffer.alloc(32, 11).toString("base64url"),
            },
          ],
          clock: { now: () => timestamp(20) },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: { probe: () => runtimePool.query("SELECT 1").then(() => undefined) },
        clock: { now: () => timestamp(20) },
        ids: {
          thread: () => threadId("thread_api_unused"),
          run: () => runId("run_api_unused"),
          workspace: () => workspaceId("workspace_api_unused"),
        },
      },
      { logger: false },
    );
    try {
      const ready = await app.inject({ method: "GET", url: "/ready" });
      expect(ready.statusCode).toBe(200);
      const ownThread = await app.inject({
        method: "GET",
        url: `/v1/threads/${left.thread.id}`,
        headers: { authorization: "Bearer pg-left" },
      });
      expect(ownThread.statusCode).toBe(200);
      expect(ownThread.json().data.id).toBe(left.thread.id);
      const page = await app.inject({
        method: "GET",
        url: "/v1/threads?limit=10",
        headers: { authorization: "Bearer pg-left" },
      });
      expect(page.json().data.items.map((item: { id: string }) => item.id)).toEqual([
        left.thread.id,
      ]);
      const laterRun = createRun({
        id: runId("run_api_left_later"),
        thread: left.thread,
        now: timestamp(4),
      });
      expect(await repositories.runs.create(left.scope, laterRun)).toEqual({
        outcome: "created",
        version: 0n,
      });
      const latestRun = await app.inject({
        method: "GET",
        url: `/v1/threads/${left.thread.id}/runs?limit=1`,
        headers: { authorization: "Bearer pg-left" },
      });
      expect(latestRun.statusCode).toBe(200);
      expect(latestRun.json().data.items.map((item: { id: string }) => item.id)).toEqual([
        laterRun.id,
      ]);
      const crossTenant = await app.inject({
        method: "GET",
        url: `/v1/threads/${left.thread.id}/runs/${left.run.id}`,
        headers: {
          authorization: "Bearer pg-right",
          "x-tenant-id": left.scope.tenantId,
        },
      });
      expect(crossTenant.statusCode).toBe(404);
      expect(crossTenant.json().error.code).toBe("NOT_FOUND");
      const crossTenantLatest = await app.inject({
        method: "GET",
        url: `/v1/threads/${left.thread.id}/runs?limit=1`,
        headers: { authorization: "Bearer pg-right" },
      });
      expect(crossTenantLatest.statusCode).toBe(404);

      const cancelled = await app.inject({
        method: "DELETE",
        url: `/v1/threads/${left.thread.id}/runs/${left.run.id}`,
        headers: { authorization: "Bearer pg-left" },
      });
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json().data.status).toBe("cancelled");
      const archived = await app.inject({
        method: "DELETE",
        url: `/v1/threads/${left.thread.id}`,
        headers: { authorization: "Bearer pg-left" },
      });
      expect(archived.statusCode).toBe(200);
      expect(archived.json().data.status).toBe("archived");
    } finally {
      await app.close();
    }
  });

  it("归档命令等待 Membership 行锁，并在降权提交后拒绝归档", async () => {
    const fixture = await createFixture("archive_membership_race");
    const command = new PgArchiveThreadCommand(runtimePool);
    const blocker = await administrativePool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        `SELECT role FROM "${schema}".memberships
          WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`,
        [fixture.scope.tenantId, fixture.scope.userId],
      );
      const pending = command.archiveThread({
        scope: fixture.scope,
        threadId: fixture.thread.id,
      });
      // 先持有 Membership 锁，再提交降权，确保命令必须读取锁后的授权事实。
      await blocker.query(
        `UPDATE "${schema}".memberships SET role = 'member'
          WHERE tenant_id = $1 AND user_id = $2`,
        [fixture.scope.tenantId, fixture.scope.userId],
      );
      await blocker.query("COMMIT");
      expect(await pending).toEqual({ outcome: "not_authorized" });
      const stored = await withTenantTransaction(runtimePool, fixture.scope, (client) =>
        client.query<{ status: string }>(
          "SELECT status FROM threads WHERE tenant_id = $1 AND id = $2",
          [fixture.scope.tenantId, fixture.thread.id],
        ),
      );
      expect(stored.rows[0]?.status).toBe("active");
    } finally {
      try {
        await blocker.query("ROLLBACK");
      } finally {
        blocker.release();
      }
    }
  });

  it("Runtime 不能修改 Membership 的 status、role 或其他授权字段", async () => {
    const fixture = await createFixture("membership_acl");
    for (const statement of [
      "UPDATE memberships SET status = 'revoked' WHERE tenant_id = $1 AND user_id = $2",
      "UPDATE memberships SET role = 'member' WHERE tenant_id = $1 AND user_id = $2",
      "UPDATE memberships SET id = id || '_changed' WHERE tenant_id = $1 AND user_id = $2",
      "UPDATE memberships SET user_id = user_id || '_changed' WHERE tenant_id = $1 AND user_id = $2",
      "UPDATE memberships SET tenant_id = tenant_id || '_changed' WHERE tenant_id = $1 AND user_id = $2",
      "UPDATE memberships SET created_at = clock_timestamp() WHERE tenant_id = $1 AND user_id = $2",
    ]) {
      await expect(
        withTenantTransaction(runtimePool, fixture.scope, (client) =>
          client.query(statement, [fixture.scope.tenantId, fixture.scope.userId]),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("Team Coordinator 只在独立连接中更新 Membership 授权列", async () => {
    const fixture = await createFixture("team_coordinator_membership_acl");
    await expect(
      withTenantTransaction(teamCoordinatorPool, fixture.scope, (client) =>
        client.query(
          "UPDATE memberships SET role=role,status=status WHERE tenant_id=$1 AND user_id=$2",
          [fixture.scope.tenantId, fixture.scope.userId],
        ),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    await expect(
      withTenantTransaction(teamCoordinatorPool, fixture.scope, (client) =>
        client.query(
          "UPDATE memberships SET created_at=clock_timestamp() WHERE tenant_id=$1 AND user_id=$2",
          [fixture.scope.tenantId, fixture.scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("归档等待 Thread 锁后使用数据库时间，并保持 updated_at 单调", async () => {
    const fixture = await createFixture("archive_database_time");
    const command = new PgArchiveThreadCommand(runtimePool);
    const blocker = await administrativePool.connect();
    let pendingSettled = false;
    try {
      await blocker.query(
        `UPDATE "${schema}".threads
            SET updated_at = clock_timestamp() - interval '1 day'
          WHERE tenant_id = $1 AND id = $2`,
        [fixture.scope.tenantId, fixture.thread.id],
      );
      await blocker.query("BEGIN");
      await blocker.query(
        `SELECT status FROM "${schema}".threads
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [fixture.scope.tenantId, fixture.thread.id],
      );
      const pending = command
        .archiveThread({ scope: fixture.scope, threadId: fixture.thread.id })
        .finally(() => {
          pendingSettled = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(pendingSettled).toBe(false);
      const lowerBound = await blocker.query<{ current_time: Date }>(
        "SELECT clock_timestamp() AS current_time",
      );
      await blocker.query("COMMIT");
      const result = await pending;
      expect(result.outcome).toBe("archived");
      const stored = await withTenantTransaction(runtimePool, fixture.scope, (client) =>
        client.query<{ status: string; updated_at: Date }>(
          "SELECT status, updated_at FROM threads WHERE tenant_id = $1 AND id = $2",
          [fixture.scope.tenantId, fixture.thread.id],
        ),
      );
      const updatedAt = stored.rows[0]?.updated_at;
      const releasedAt = lowerBound.rows[0]?.current_time;
      if (updatedAt === undefined || releasedAt === undefined)
        throw new Error("测试数据库时间缺失");
      expect(stored.rows[0]?.status).toBe("archived");
      expect(updatedAt.valueOf()).toBeGreaterThanOrEqual(releasedAt.valueOf());
      if (result.outcome === "archived")
        expect(result.entity.updatedAt).toBe(updatedAt.toISOString());
    } finally {
      try {
        await blocker.query("ROLLBACK");
      } finally {
        blocker.release();
      }
    }
  });

  it("同一 Membership 的共享锁不阻塞另一 Thread 归档", async () => {
    const fixture = await createFixture("archive_share_lock");
    const secondThread = createThread({
      id: threadId("thread_archive_share_second"),
      tenant: fixture.tenant,
      user: fixture.user,
      membership: fixture.membership,
      title: "共享成员锁的第二个任务",
      now: timestamp(5),
    });
    expect(await repositories.threads.create(fixture.scope, secondThread)).toEqual({
      outcome: "created",
      version: 0n,
    });
    const command = new PgArchiveThreadCommand(runtimePool);
    const blocker = await administrativePool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        `SELECT status FROM "${schema}".threads
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [fixture.scope.tenantId, fixture.thread.id],
      );
      const first = command.archiveThread({
        scope: fixture.scope,
        threadId: fixture.thread.id,
      });
      let waitingOnThread = false;
      for (let attempt = 0; attempt < 50 && !waitingOnThread; attempt += 1) {
        const activity = await administrativePool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND query LIKE '%FROM threads%'
           ) AS waiting`,
        );
        waitingOnThread = activity.rows[0]?.waiting === true;
        if (!waitingOnThread) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waitingOnThread).toBe(true);

      const second = command.archiveThread({ scope: fixture.scope, threadId: secondThread.id });
      const raced = await Promise.race([
        second.then(() => "completed" as const),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 500)),
      ]);
      await blocker.query("COMMIT");
      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(raced).toBe("completed");
      expect(firstResult.outcome).toBe("archived");
      expect(secondResult.outcome).toBe("archived");
    } finally {
      try {
        await blocker.query("ROLLBACK");
      } finally {
        blocker.release();
      }
    }
  });

  it("并发迁移串行化且 D1 与 A1 均落入受限 Schema", async () => {
    expect(concurrentMigrationVersions).toEqual([
      ...migrationContract.versions,
      ...migrationContract.versions,
    ]);
    const applied = await migratorPool.query<{ version: number; name: string }>(
      "SELECT version,name FROM runtime_schema_migrations WHERE version IN (3,4) ORDER BY version",
    );
    expect(applied.rows).toEqual([
      { version: 3, name: "admin_run_explorer" },
      { version: 4, name: "agent_definitions" },
    ]);
    expect(await migrateUp(migratorPool, migrationSecurity)).toHaveLength(migrationContract.count);
  });

  it("外部工具原始名称迁移仅允许 MCP 版本绑定远程工具名", async () => {
    const result = await migratorPool.query<{ column_name: string; constraint_definition: string }>(
      `SELECT column_state.column_name, pg_get_constraintdef(constraint_row.oid) AS constraint_definition
         FROM information_schema.columns column_state
         JOIN pg_constraint constraint_row ON constraint_row.conrelid = format('%I.%I',$1::text,'external_tool_versions')::regclass
        WHERE column_state.table_schema=$1 AND column_state.table_name='external_tool_versions'
          AND column_state.column_name='remote_tool_name'
          AND constraint_row.conname='external_tool_versions_remote_name_source_check'`,
      [schema],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.constraint_definition).toContain("remote_tool_name IS NOT NULL");
    expect(result.rows[0]?.constraint_definition).toContain("remote_tool_name IS NULL");
  });

  it("外部工具快照视图仅向 Worker Coordinator 开放双栅栏读取，Runtime 只能读许可门", async () => {
    const privileges = await migratorPool.query<{
      readonly view_select: boolean;
      readonly version_select: boolean;
      readonly credential_select: boolean;
      readonly revocation_select: boolean;
      readonly worker_select: boolean;
      readonly permit_select: boolean;
    }>(
      `SELECT has_table_privilege($1,format('%I.%I',$2::text,'worker_run_external_tool_snapshots'),'SELECT') AS view_select,
              has_table_privilege($3,format('%I.%I',$2::text,'worker_run_external_tool_snapshots'),'SELECT') AS worker_select,
              has_table_privilege($1,format('%I.%I',$2::text,'runtime_external_tool_permit_gate'),'SELECT') AS permit_select,
              has_table_privilege($1,format('%I.%I',$2::text,'external_tool_versions'),'SELECT') AS version_select,
              has_table_privilege($1,format('%I.%I',$2::text,'external_tool_credentials'),'SELECT') AS credential_select,
              has_table_privilege($1,format('%I.%I',$2::text,'external_tool_revocations'),'SELECT') AS revocation_select`,
      [runtimeRole, schema, workerCoordinatorRole],
    );
    expect(privileges.rows).toEqual([
      {
        view_select: false,
        worker_select: true,
        permit_select: true,
        version_select: false,
        credential_select: false,
        revocation_select: false,
      },
    ]);
    const view = await migratorPool.query<{ readonly definition: string }>(
      `SELECT pg_get_viewdef(format('%I.%I',$1::text,'worker_run_external_tool_snapshots')::regclass,true) AS definition`,
      [schema],
    );
    expect(view.rows[0]?.definition).toContain("app.external_claim_token");
    expect(view.rows[0]?.definition).toContain("execution_workspace_fences");
    expect(view.rows[0]?.definition).toContain("workspace_write_leases");
    expect(view.rows[0]?.definition).toContain("external_tool_revocations");
    expect(view.rows[0]?.definition).toContain("externalTools");
    const method = await migratorPool.query<{ readonly data_type: string }>(
      `SELECT data_type FROM information_schema.columns WHERE table_schema=$1 AND table_name='external_tool_versions' AND column_name='http_method'`,
      [schema],
    );
    expect(method.rows).toEqual([{ data_type: "text" }]);
  });

  it("外部工具从旧库升级保留原策略，按列授权并保护新格式数据", async () => {
    const migration = (await loadMigrations()).find(
      (item) => item.name === "http_tool_registration",
    );
    if (!migration) throw new Error("缺少 HTTP 工具迁移");
    const previous = migration.version - 1;
    const target = await createIsolatedMigrationTarget("http_upgrade", {
      throughVersion: previous,
    });
    onTestFinished(() => target.close());
    await migrateUp(target.pool, target.context);
    const context = { ...target.context, directory: sourceMigrationDirectory };
    await asTenant(target.pool, "tenant_http_upgrade", "user_http_upgrade", (client) =>
      client.query(`INSERT INTO app_users(id,created_at) VALUES('user_http_upgrade',clock_timestamp());
      INSERT INTO external_tool_versions(tool_version_id,source,endpoint,model_tool_name,remote_tool_name,
        description,input_schema,input_schema_digest,timeout_ms,max_response_bytes,side_effect,idempotent,published_by)
        VALUES ('old_mcp','mcp','https://tools.example.invalid','mcp__one__read','read',
         '读取','{}',repeat('a',64),1000,512,'read_only',true,'user_http_upgrade')`),
    );
    // 0118 批次仅按草稿与序号唯一，同一修订可以发布多个 HTTP 批次。
    await target.pool.query(`INSERT INTO external_tool_registration_drafts(draft_id,source,display_name,server_name,endpoint,timeout_ms,max_response_bytes,side_effect,idempotent,created_by,updated_by)
      VALUES('old_draft','mcp','旧工具','items','https://tools.example.invalid/items',1000,512,'write',false,'user_http_upgrade','user_http_upgrade');
      INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by)
      SELECT 'old_batch_'||n,'old_draft',n,0,'旧工具','http','items','https://tools.example.invalid/items','user_http_upgrade' FROM generate_series(1,2) n;
      INSERT INTO external_tool_versions(tool_version_id,source,endpoint,model_tool_name,http_method,description,input_schema,input_schema_digest,timeout_ms,max_response_bytes,side_effect,idempotent,published_by)
      SELECT 'old_http_'||sequence,source,endpoint,'http__items','POST',display_name,'{}',repeat('b',64),1000,512,'write',false,created_by FROM external_tool_publish_batches;
      INSERT INTO external_tool_publish_batch_versions(batch_id,tool_version_id)
      SELECT batch_id,'old_http_'||sequence FROM external_tool_publish_batches`);
    await migrateUp(target.pool, context);
    expect(
      (
        await target.pool.query(
          "SELECT http_spec,result_policy FROM external_tool_versions WHERE tool_version_id='old_mcp'",
        )
      ).rows,
    ).toEqual([{ http_spec: null, result_policy: "legacy" }]);
    expect(
      (
        await target.pool.query(
          `SELECT batch_id,draft_generation::text,tool_version_id,http_spec,result_policy FROM external_tool_publish_batches
             JOIN external_tool_publish_batch_versions USING (batch_id) JOIN external_tool_versions USING (tool_version_id) ORDER BY sequence`,
        )
      ).rows,
    ).toEqual([
      {
        batch_id: "old_batch_1",
        draft_generation: "0",
        tool_version_id: "old_http_1",
        http_spec: null,
        result_policy: "legacy",
      },
      {
        batch_id: "old_batch_2",
        draft_generation: "0",
        tool_version_id: "old_http_2",
        http_spec: null,
        result_policy: "legacy",
      },
    ]);
    await expect(
      target.pool.query(`INSERT INTO external_tool_publish_batches(batch_id,draft_id,sequence,draft_generation,display_name,source,server_name,endpoint,created_by,legacy_batch)
      SELECT 'new_batch',draft_id,3,draft_generation,display_name,source,server_name,endpoint,created_by,true FROM external_tool_publish_batches WHERE batch_id='old_batch_1'`),
    ).rejects.toMatchObject({ code: "23514" });
    const down = {
      ...context,
      targetVersion: previous,
      allowDestructive: true as const,
      environment: "test" as const,
    };
    await migrateDown(target.pool, down);
    await migrateUp(target.pool, context);
    expect(
      (
        await target.pool.query(
          `SELECT
      has_column_privilege($1,'external_tool_registration_drafts','http_spec','UPDATE') AS draft,
      has_column_privilege($1,'external_tool_versions','result_policy','UPDATE') AS version,
      has_column_privilege($2,'external_tool_versions','http_spec','SELECT') AS worker,
      has_column_privilege($3,'external_tool_registration_drafts','http_spec','SELECT') AS runtime`,
          [context.adminControlRole, context.workerCoordinatorRole, context.runtimeRole],
        )
      ).rows,
    ).toEqual([{ draft: true, version: false, worker: false, runtime: false }]);
    await target.pool.query(
      "UPDATE external_tool_versions SET result_policy='content' WHERE tool_version_id='old_mcp'",
    );
    await expect(migrateDown(target.pool, down)).rejects.toMatchObject({
      cause: { code: "P0001" },
    });
    expect(
      (
        await target.pool.query(
          "SELECT result_policy FROM external_tool_versions WHERE tool_version_id='old_mcp'",
        )
      ).rows,
    ).toEqual([{ result_policy: "content" }]);
  }, 60000);

  it("旧 HTTP 批次在管理总览可见且可按批次撤销", async () => {
    const { manager, adminTools, versionId, outsideVersionId, reader, fence } =
      await createExternalToolFixture("legacy_overview");
    const batches = async () => (await adminTools.overview(manager.user.id)).batches;
    const batch = (await batches()).find((item) => item.batchId === `${versionId}-batch`);
    expect(batch).toMatchObject({
      source: "http",
      revoked: false,
      tools: [{ toolVersionId: versionId, revoked: false, credentialConfigured: true }],
    });
    if (!batch) throw new Error("未找到旧 HTTP 批次");
    await adminTools.revokeBatch({
      adminSession: true,
      actorUserId: manager.user.id,
      batchId: batch.batchId,
      idempotencyKey: "legacy-http-revoke",
      reason: "停用旧版",
    });
    const after = await batches();
    expect(after.find((item) => item.batchId === batch.batchId)).toMatchObject({
      revoked: true,
      tools: [{ toolVersionId: versionId, revoked: true }],
    });
    expect(after.find((item) => item.batchId === `${outsideVersionId}-batch`)).toMatchObject({
      revoked: false,
    });
    await expect(reader.read({ fence, toolVersionIds: [versionId] })).rejects.toMatchObject({
      code: "EXTERNAL_TOOL_REVOKED",
    });
  });

  it("用户停止后只允许原执行闭合真实未完成的工具", async () => {
    const { worker, fence, manager, attemptId, toolName, issue } =
      await createExternalToolFixture("cancel_tool");
    await issue();
    const current = await repositories.runs.get(manager.scope, fence.scope.runId);
    if (!current) throw new Error("Run 缺失");
    await repositories.runs.update(
      manager.scope,
      transitionRun(current.entity, "cancelled", isoTimestamp(new Date().toISOString())),
      current.version,
    );
    const finalize = (callId: string) => {
      const command = {
        schemaVersion: 1,
        idempotencyKey: `${attemptId}/final/cancelled`,
        fence,
        expectedAttemptVersion: 1,
        nextAttemptStatus: "cancelled",
        nextStage: "finished",
        nextRunStatus: "cancelled",
        releaseFences: true,
        events: [
          {
            schemaVersion: 1,
            kind: "agent_event",
            sequence: 1,
            payload: cancelledToolResult(callId, toolName),
          },
          {
            schemaVersion: 1,
            kind: "agent_event",
            sequence: 2,
            payload: {
              type: "runtime.notice",
              level: "error",
              code: "CANCELLED",
              message: "任务已取消",
              source: "terminal_fallback",
            },
          },
          {
            schemaVersion: 1,
            kind: "attempt_state_changed",
            sequence: 3,
            payload: { status: "cancelled", stage: "finished", code: "CANCELLED" },
          },
        ],
        outbox: [],
      } as const;
      return worker.mutate({ ...command, commandDigest: runtimeMutationDigest(command) });
    };
    expect(await finalize("never-started")).toMatchObject({ outcome: "conflict" });
    expect(await finalize("external-cancel_tool-call")).toMatchObject({ outcome: "applied" });
  });

  it("外部工具失败的结构轨迹保留分类和状态码，剥离诊断与正文", async () => {
    const { worker, fence, manager, toolName } = await createExternalToolFixture("failure_facts");
    const unsigned = {
      schemaVersion: 1 as const,
      idempotencyKey: "external-failure-event",
      fence,
      expectedAttemptVersion: 0,
      events: [422, 600].map((httpStatus, sequence) => ({
        schemaVersion: 1 as const,
        kind: "agent_event" as const,
        sequence,
        payload: {
          type: "tool.completed" as const,
          callId: `failure-${sequence}`,
          name: toolName,
          isError: true,
          failure: { code: "EXTERNAL_TOOL_REJECTED", httpStatus, message: "private-response" },
        },
      })),
      outbox: [],
    };
    expect(
      await worker.mutate({ ...unsigned, commandDigest: runtimeMutationDigest(unsigned) }),
    ).toMatchObject({ outcome: "applied" });
    const projection = await withTransaction(adminControlPool, async (client) => {
      await client.query("SELECT set_config('app.user_id',$1,true)", [manager.user.id]);
      return client.query(
        "SELECT payload->'failure' AS failure FROM admin_run_event_outline WHERE tenant_id=$1 AND run_id=$2 ORDER BY sequence",
        [fence.scope.tenantId, fence.scope.runId],
      );
    });
    expect(projection.rows).toEqual([
      { failure: { code: "EXTERNAL_TOOL_REJECTED", httpStatus: 422, message: "" } },
      { failure: { code: "EXTERNAL_TOOL_REJECTED", message: "" } },
    ]);
  });

  it("外部工具新版快照隐藏旧方法，只向持有效栅栏的新 Worker 提供绑定", async () => {
    const { reader, fence, versionId, revokeVersion, manager, adminTools } =
      await createExternalToolFixture("registered", true);
    expect(
      (await adminTools.overview(manager.user.id)).batches.some(
        (item) => item.batchId === `${versionId}-batch`,
      ),
    ).toBe(false);
    const [snapshot] = await reader.read({ fence, toolVersionIds: [versionId] });
    expect(snapshot?.tool).toMatchObject({
      httpMethod: "PATCH",
      resultPolicy: "content",
      httpSpec: { pathTemplate: "/lookup/{id}", resultPaths: ["data.status"] },
    });
    expect(snapshot?.credential === "b5-placeholder-credential").toBe(true);
    const projection = await withTenantTransaction(
      workerCoordinatorPool,
      fence.scope,
      async (client) => {
        await client.query(
          `SELECT set_config('app.external_claim_token',$1,true),
        set_config('app.external_claim_epoch',$2,true),set_config('app.external_lease_epoch',$3,true)`,
          [fence.runClaim.token, String(fence.runClaim.epoch), String(fence.workspaceLease.epoch)],
        );
        return client.query(
          "SELECT http_method,bound_http_method FROM worker_run_external_tool_snapshots WHERE tool_version_id=$1",
          [versionId],
        );
      },
    );
    expect(projection.rows).toEqual([{ http_method: null, bound_http_method: "PATCH" }]);
    await revokeVersion("撤销新版");
    await expect(reader.read({ fence, toolVersionIds: [versionId] })).rejects.toMatchObject({
      code: "EXTERNAL_TOOL_REVOKED",
    });
  });

  it("外部工具快照视图真实 Runtime 即使持有正确证明并切换 Tenant/Run 也不可读密文", async () => {
    const first = await createExternalToolFixture("runtime_first");
    const second = await createExternalToolFixture("runtime_second");
    for (const fence of [
      first.fence,
      { ...first.fence, scope: { ...first.fence.scope, runId: first.manager.run.id } },
      second.fence,
    ]) {
      await expect(
        withTenantTransaction(runtimePool, fence.scope, async (client) => {
          await client.query(
            `SELECT set_config('app.external_tool_run_id',$1,true),
                  set_config('app.external_claim_token',$2,true),
                  set_config('app.external_claim_epoch',$3,true),
                  set_config('app.external_lease_epoch',$4,true)`,
            [
              fence.scope.runId,
              fence.runClaim.token,
              String(fence.runClaim.epoch),
              String(fence.workspaceLease.epoch),
            ],
          );
          return client.query("SELECT ciphertext FROM worker_run_external_tool_snapshots");
        }),
      ).rejects.toMatchObject({ code: "42501" });
    }
    const snapshots = await first.reader.read({
      fence: first.fence,
      toolVersionIds: [first.versionId],
    });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.tool.httpMethod).toBe("POST");
    expect(snapshots[0]?.credential === "b5-placeholder-credential").toBe(true);
    await expect(
      first.reader.read({
        fence: first.fence,
        toolVersionIds: [first.outsideVersionId],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_SNAPSHOT_INVALID" });
    await expect(
      first.reader.read({
        fence: { ...first.fence, scope: second.fence.scope },
        toolVersionIds: [second.versionId],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_SNAPSHOT_INVALID" });
    await expect(
      first.reader.read({
        fence: { ...first.fence, scope: { ...first.fence.scope, runId: first.manager.run.id } },
        toolVersionIds: [first.versionId],
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_SNAPSHOT_INVALID" });
    const gate = await withTenantTransaction(runtimePool, first.fence.scope, (client) =>
      client.query("SELECT * FROM runtime_external_tool_permit_gate WHERE run_id=$1", [
        first.fence.scope.runId,
      ]),
    );
    expect(gate.rows).toEqual([
      {
        tenant_id: first.fence.scope.tenantId,
        run_id: first.fence.scope.runId,
        tool_version_id: first.versionId,
        model_tool_name: first.toolName,
        revoked: false,
      },
    ]);
  });

  it("外部工具快照视图拒绝 stale claim、workspace fence 与错配 scope", async () => {
    const fixture = await createExternalToolFixture("stale");
    const { fence, reader, versionId } = fixture;
    const staleFences: readonly ExecutionFence[] = [
      { ...fence, runClaim: { ...fence.runClaim, token: "stale-placeholder-token" } },
      { ...fence, runClaim: { ...fence.runClaim, epoch: fence.runClaim.epoch + 1 } },
      {
        ...fence,
        workspaceLease: { ...fence.workspaceLease, epoch: fence.workspaceLease.epoch + 1 },
      },
      { ...fence, scope: { ...fence.scope, workspaceId: fixture.manager.workspace.id } },
      { ...fence, scope: { ...fence.scope, threadId: fixture.manager.thread.id } },
      {
        ...fence,
        scope: { ...fence.scope, baseRevisionId: workspaceRevisionId("stale-revision") },
      },
    ];
    for (const staleFence of staleFences) {
      await expect(
        reader.read({ fence: staleFence, toolVersionIds: [versionId] }),
      ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_SNAPSHOT_INVALID" });
    }
    const released = await withTenantTransaction(migratorPool, fence.scope, (client) =>
      client.query(
        "UPDATE run_claims SET released_at=clock_timestamp() WHERE tenant_id=$1 AND claim_token=$2",
        [fence.scope.tenantId, fence.runClaim.token],
      ),
    );
    expect(released.rowCount).toBe(1);
    await expect(reader.read({ fence, toolVersionIds: [versionId] })).rejects.toMatchObject({
      code: "EXTERNAL_TOOL_SNAPSHOT_INVALID",
    });
  });

  it.each(["claim", "lease"])(
    "外部工具快照视图拒绝数据库已过期的 %s，调用者未来时间无效",
    async (expired) => {
      const { fence, reader, versionId } = await createExternalToolFixture(`expired_${expired}`);
      const target = expired === "claim" ? "run_claims" : "workspace_write_leases";
      const acquiredClock =
        expired === "claim" ? ",acquired_at=clock_timestamp()-interval '2 seconds'" : "";
      const updated = await withTenantTransaction(migratorPool, fence.scope, (client) =>
        client.query(
          `UPDATE ${target} SET expires_at=clock_timestamp()-interval '1 second'${acquiredClock} WHERE tenant_id=$1`,
          [fence.scope.tenantId],
        ),
      );
      expect(updated.rowCount).toBe(1);
      await expect(reader.read({ fence, toolVersionIds: [versionId] })).rejects.toMatchObject({
        code: "EXTERNAL_TOOL_SNAPSHOT_INVALID",
      });
    },
  );

  it.each(["unknown", "paired", "unused"])(
    "接手 Run 时仅保留已消费且未配对的外部工具许可（%s）",
    async (state) => {
      const { worker, fence, issue, toolName, versionId } = await createExternalToolFixture(
        `recover_${state}`,
      );
      const { scope } = fence;
      const permit = await issue();
      if (state !== "unused") {
        await expect(
          worker.consumeExternalEffectPermit({ fence, expectedAttemptVersion: 1, permit }),
        ).resolves.toMatchObject({ outcome: "consumed" });
      }
      const recordResult = async (
        owner: ExecutionFence,
        version: number,
        toolCallId: string,
        outcome: "failed" | "succeeded",
      ) => {
        const key = `${toolCallId}/result`;
        const command = {
          schemaVersion: 1 as const,
          idempotencyKey: key,
          fence: owner,
          expectedAttemptVersion: version,
          nextAttemptStatus: "running" as const,
          events: [],
          outbox: [],
          threadContextAppend: {
            schemaVersion: 1 as const,
            idempotencyKey: key,
            entries: (["tool_call", "tool_result"] as const).map((kind) => {
              const value =
                kind === "tool_call"
                  ? { name: toolName, arguments: {}, timestamp: 1 }
                  : {
                      name: toolName,
                      text: encodeControlledToolReceipt(toolName, outcome),
                      isError: outcome === "failed",
                      timestamp: 2,
                    };
              return {
                kind,
                toolName,
                toolCallId,
                entryId: `${toolCallId}/${kind}`,
                body: {
                  storage: "inline" as const,
                  value,
                  sha256: digestCanonical(value),
                  size: Buffer.byteLength(JSON.stringify(value)),
                },
              };
            }),
          },
        };
        expect(
          await worker.mutate({ ...command, commandDigest: runtimeMutationDigest(command) }),
        ).toMatchObject({ outcome: "applied" });
      };
      const takeOver = async () => {
        await withTenantTransaction(migratorPool, scope, (client) =>
          client.query(
            `UPDATE run_claims SET acquired_at=clock_timestamp()-interval '2 seconds',
              expires_at=clock_timestamp()-interval '1 second'
              WHERE tenant_id=$1 AND run_id=$2 AND released_at IS NULL`,
            [scope.tenantId, scope.runId],
          ),
        );
        expect(await worker.recoverExpiredAttempt({ scope, decision: "abandon" })).toBe(
          "recovered",
        );
        await withTenantTransaction(runtimePool, scope, (client) =>
          reconcileInterruptedRunHeads(client, scope.tenantId, 32),
        );
        const result = await worker.claim({ scope, workerId: "recovery", leaseDurationMs: 30_000 });
        if (result.outcome !== "claimed") throw new Error(`接手失败：${result.outcome}`);
        expect(result.snapshot.recovery?.externalCalls).toEqual(
          state === "unknown" ? [`${versionId}:${permit.argsDigest}`] : [],
        );
        return result.fence;
      };
      if (state === "paired") await recordResult(fence, 1, permit.callId, "succeeded");
      const resumed = await takeOver();
      if (state === "unknown") {
        await recordResult(resumed, 0, "blocked-call", "failed");
        const next = await takeOver();
        const pause = {
          schemaVersion: 1 as const,
          idempotencyKey: "recovery/pause",
          fence: next,
          expectedAttemptVersion: 0,
          pauseForFeaturePolicy: true as const,
          nextRunStatus: "queued" as const,
          nextAttemptStatus: "abandoned" as const,
          nextStage: "finished" as const,
          releaseFences: true,
          events: [],
          outbox: [],
        };
        expect(
          await worker.mutate({ ...pause, commandDigest: runtimeMutationDigest(pause) }),
        ).toMatchObject({ outcome: "applied" });
        const resumedAfterPause = await worker.claim({
          scope,
          workerId: "resume",
          leaseDurationMs: 30_000,
        });
        if (resumedAfterPause.outcome !== "claimed") throw new Error("暂停后未能重新领取");
        expect(resumedAfterPause.snapshot.recovery?.externalCalls).toEqual([
          `${versionId}:${permit.argsDigest}`,
        ]);
      }
    },
  );

  it("外部工具快照视图已撤销许可不可消费，读取错误保留明确撤销分类", async () => {
    const fixture = await createExternalToolFixture("revoked");
    const permit = await fixture.issue();
    await fixture.revokeVersion("测试撤销");
    await expect(
      fixture.reader.read({ fence: fixture.fence, toolVersionIds: [fixture.versionId] }),
    ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_REVOKED" });
    await expect(
      fixture.worker.consumeExternalEffectPermit({
        fence: fixture.fence,
        expectedAttemptVersion: 1,
        permit,
      }),
    ).resolves.toEqual({ outcome: "external_tool_revoked" });
    const stored = await withTenantTransaction(runtimePool, fixture.fence.scope, (client) =>
      client.query("SELECT consumed_at FROM external_effect_permits WHERE permit_id=$1", [
        permit.permitId,
      ]),
    );
    expect(stored.rows).toEqual([{ consumed_at: null }]);
    const ciphertext = await withTenantTransaction(
      workerCoordinatorPool,
      fixture.fence.scope,
      async (client) => {
        await client.query(
          `SELECT set_config('app.external_claim_token',$1,true),set_config('app.external_claim_epoch',$2,true),set_config('app.external_lease_epoch',$3,true)`,
          [
            fixture.fence.runClaim.token,
            String(fixture.fence.runClaim.epoch),
            String(fixture.fence.workspaceLease.epoch),
          ],
        );
        return client.query(
          "SELECT revoked,ciphertext FROM worker_run_external_tool_snapshots WHERE run_id=$1",
          [fixture.fence.scope.runId],
        );
      },
    );
    expect(ciphertext.rows).toEqual([{ revoked: true, ciphertext: null }]);
  });

  it("外部工具快照视图许可绑定精确版本并发消费恰好一次，不能换绑同名新版本", async () => {
    const fixture = await createExternalToolFixture("consume_once");
    const permit = await fixture.issue();
    await expect(
      fixture.worker.consumeExternalEffectPermit({
        fence: fixture.fence,
        expectedAttemptVersion: 1,
        permit: { ...permit, toolVersionId: fixture.outsideVersionId },
      }),
    ).resolves.toEqual({ outcome: "external_tool_snapshot_invalid" });
    const { toolVersionId, ...unbound } = permit;
    expect(toolVersionId).toBe(fixture.versionId);
    await expect(
      fixture.worker.consumeExternalEffectPermit({
        fence: fixture.fence,
        expectedAttemptVersion: 1,
        permit: unbound,
      }),
    ).resolves.toEqual({ outcome: "external_tool_snapshot_invalid" });
    const results = await Promise.all(
      [0, 1].map(() =>
        fixture.worker.consumeExternalEffectPermit({
          fence: fixture.fence,
          expectedAttemptVersion: 1,
          permit,
        }),
      ),
    );
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "already_consumed",
      "consumed",
    ]);
  });

  it("外部工具快照视图拒绝许可引用快照外的同名版本", async () => {
    const fixture = await createExternalToolFixture("outside_permit");
    const permit = await fixture.issue(fixture.outsideVersionId);
    await expect(
      fixture.worker.consumeExternalEffectPermit({
        fence: fixture.fence,
        expectedAttemptVersion: 1,
        permit,
      }),
    ).resolves.toEqual({ outcome: "external_tool_snapshot_invalid" });
  });

  it("外部工具快照视图撤销先持有 FK KEY SHARE 时消费等待，提交后重新读取并拒绝", async () => {
    const fixture = await createExternalToolFixture("revoke_race");
    const permit = await fixture.issue();
    const blocker = await adminControlPool.connect();
    let consumption: ReturnType<PgExecutionPersistence["consumeExternalEffectPermit"]> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT set_config('app.user_id',$1,true)", [fixture.manager.user.id]);
      await blocker.query(
        "INSERT INTO external_tool_revocations(tool_version_id,reason,actor_user_id) VALUES($1,'测试并发撤销',$2)",
        [fixture.versionId, fixture.manager.user.id],
      );
      const pid = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      consumption = fixture.worker.consumeExternalEffectPermit({
        fence: fixture.fence,
        expectedAttemptVersion: 1,
        permit,
      });
      await waitForDatabaseBlocker(pid.rows[0]!.pid);
      await blocker.query("COMMIT");
      await expect(consumption).resolves.toEqual({ outcome: "external_tool_revoked" });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await consumption;
    }
  });

  it("外部工具快照视图真实消费事务持锁至提交，阻塞后到撤销且不需要 Runtime 底表 UPDATE 权限", async () => {
    const fixture = await createExternalToolFixture("consume_race");
    const permit = await fixture.issue();
    const paused = Promise.withResolvers<number>();
    const resume = Promise.withResolvers<void>();
    const pausingPool = {
      async connect() {
        const client = await runtimePool.connect();
        return {
          async query(sql: string, values?: unknown[]) {
            const result = await client.query(sql, values);
            if (sql.includes("UPDATE external_effect_permits SET consumed_at")) {
              const pid = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
              paused.resolve(pid.rows[0]!.pid);
              await resume.promise;
            }
            return result;
          },
          release(error?: Error) {
            client.release(error);
          },
        } as unknown as PoolClient;
      },
    } as unknown as Pool;
    const consumption = new PgExecutionPersistence(pausingPool).consumeExternalEffectPermit({
      fence: fixture.fence,
      expectedAttemptVersion: 1,
      permit,
    });
    let revocation: Promise<void> | undefined;
    try {
      const blockerPid = await Promise.race([
        paused.promise,
        consumption.then((result) => {
          throw new Error(`消费未到达提交边界：${result.outcome}`);
        }),
      ]);
      revocation = fixture.revokeVersion("消费后撤销");
      await waitForDatabaseBlocker(blockerPid);
      resume.resolve();
      await expect(consumption).resolves.toMatchObject({ outcome: "consumed" });
      await revocation;
      await expect(
        fixture.reader.read({ fence: fixture.fence, toolVersionIds: [fixture.versionId] }),
      ).rejects.toMatchObject({ code: "EXTERNAL_TOOL_REVOKED" });
    } finally {
      resume.resolve();
      await consumption;
      await revocation;
    }
  });

  it("外部工具 Agent 选择投影不含 Schema 与凭据字段", async () => {
    const columns = await migratorPool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema=$1 AND table_name='external_tool_selectable_versions'
        ORDER BY ordinal_position`,
      [schema],
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "tool_version_id",
      "source",
      "model_tool_name",
      "description",
      "batch_name",
    ]);
    const privileges = await migratorPool.query<{
      runtime_select: boolean;
      control_select: boolean;
    }>(
      `SELECT has_table_privilege($1,format('%I.external_tool_selectable_versions',$3::text),'SELECT') AS runtime_select,
              has_table_privilege($2,format('%I.external_tool_selectable_versions',$3::text),'SELECT') AS control_select`,
      [runtimeRole, adminControlRole, schema],
    );
    expect(privileges.rows[0]).toEqual({ runtime_select: false, control_select: true });
  });

  it("外部工具密文仅允许 Admin Control 写入，Runtime 零权限", async () => {
    const rows = await migratorPool.query<{
      readonly table_name: string;
      readonly runtime_select: boolean;
      readonly runtime_insert: boolean;
      readonly control_select: boolean;
      readonly control_insert: boolean;
    }>(
      `SELECT table_name,
              has_table_privilege($1,format('%I.%I',$3::text,table_name),'SELECT') AS runtime_select,
              has_table_privilege($1,format('%I.%I',$3::text,table_name),'INSERT') AS runtime_insert,
              has_table_privilege($2,format('%I.%I',$3::text,table_name),'SELECT') AS control_select,
              has_table_privilege($2,format('%I.%I',$3::text,table_name),'INSERT') AS control_insert
         FROM unnest(ARRAY['external_tool_versions','external_tool_credentials','external_tool_revocations']::text[]) AS target(table_name)
        ORDER BY table_name`,
      [runtimeRole, adminControlRole, schema],
    );
    expect(rows.rows).toEqual([
      {
        table_name: "external_tool_credentials",
        runtime_select: false,
        runtime_insert: false,
        control_select: false,
        control_insert: true,
      },
      {
        table_name: "external_tool_revocations",
        runtime_select: false,
        runtime_insert: false,
        control_select: true,
        control_insert: true,
      },
      {
        table_name: "external_tool_versions",
        runtime_select: false,
        runtime_insert: false,
        control_select: true,
        control_insert: true,
      },
    ]);
  });

  it("规范摘要升级保留 Agent、工具和历史正文，清除旧回执并撤销旧许可", async () => {
    const target = await createIsolatedMigrationTarget("canonical_digest");
    const previous = await mkdtemp(join(tmpdir(), "hoox-canonical-old-"));
    const seed = createPostgresPool({
      connectionString: bootstrapDatabaseUrl,
      schema: target.context.schema,
      maxConnections: 1,
    });
    try {
      const migrations = await loadMigrations();
      const cutover = migrations.find((migration) => migration.name === "unify_canonical_json");
      const commandCutover = migrations.find(
        (migration) => migration.name === "canonical_remaining_receipts",
      );
      if (cutover === undefined || commandCutover === undefined)
        throw new Error("缺少规范摘要迁移");
      const expectedHead = migrations.map(({ version, name, checksum }) => ({
        version,
        name,
        checksum,
      }));
      for (const migration of migrations.filter(({ version }) => version < cutover.version)) {
        for (const direction of ["up", "down"]) {
          const filename = `${String(migration.version).padStart(4, "0")}_${migration.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, filename), join(previous, filename));
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: previous });
      await seed.query(`
        INSERT INTO app_users(id,created_at) VALUES ('canonical_user',now());
        INSERT INTO tenants(id,kind,owner_user_id,created_at) VALUES ('canonical_tenant','personal','canonical_user',now());
        INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
          VALUES ('canonical_tenant','canonical_member','canonical_user','owner','active',now());
        INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id)
          VALUES ('canonical_tenant','canonical_thread','canonical_user','示例对话','active',now(),now(),'agent_default');
        INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
          VALUES ('canonical_tenant','canonical_run','canonical_thread','running',now(),now());
        INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content)
          SELECT 'canonical_tenant','canonical_run','canonical_thread',definition_id,id,content_digest,content
          FROM agent_revisions WHERE id='agent_default_revision_1';
        INSERT INTO external_tool_versions(tool_version_id,source,endpoint,model_tool_name,description,input_schema,input_schema_digest,timeout_ms,max_response_bytes,side_effect,idempotent,published_by)
          VALUES ('canonical_tool','http','https://tools.example.invalid/','http__example__tool','示例工具',
            '{"type":"object","properties":{"10":{"type":"string"},"2":{"type":"string"}},"required":["10","2"],"additionalProperties":false}',repeat('b',64),1000,512,'read_only',true,'canonical_user');
        INSERT INTO agent_definition_commands(idempotency_key,request_digest,response)
          VALUES ('legacy-create',repeat('a',64),'{}');
        INSERT INTO external_tool_admin_commands(actor_user_id,idempotency_key,request_digest,response)
          VALUES ('canonical_user','legacy-tool',repeat('a',64),'{}');
        INSERT INTO workspaces(tenant_id,id,thread_id,lease_epoch,created_at,updated_at)
          VALUES ('canonical_tenant','canonical_workspace','canonical_thread',1,now(),now());
        INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
          VALUES ('canonical_tenant','canonical_run','canonical_thread','canonical_workspace','canonical_run','示例输入','{"items":[],"schemaVersion":2,"checkpointId":"initial"}',repeat('a',64));
        INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,version)
          VALUES ('canonical_tenant','canonical_attempt','canonical_run','canonical_thread','canonical_workspace','canonical_run','running','model_execution_started',1);
        INSERT INTO execution_workspace_fences(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,lease_epoch,initial_expires_at)
          VALUES ('canonical_tenant','canonical_attempt','canonical_run','canonical_thread','canonical_workspace','canonical_run',1,now()+interval '5 minutes');
        INSERT INTO run_claims(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,worker_id,claim_token,claim_epoch,workspace_lease_epoch,expires_at)
          VALUES ('canonical_tenant','canonical_attempt','canonical_run','canonical_thread','canonical_workspace','canonical_run','worker','canonical_claim',1,1,now()+interval '5 minutes');
        INSERT INTO runtime_agent_threads(tenant_id,thread_id,run_id,attempt_id,agent_thread_id,canonical_path,kind)
          VALUES ('canonical_tenant','canonical_thread','canonical_run','canonical_attempt','canonical_ptc_root','/root','root');
        INSERT INTO runtime_rollout_streams(tenant_id,thread_id,run_id,attempt_id,workspace_id,root_run_id,
          agent_thread_id,model_id,model_compatibility_hash,prompt_policy_hash,tool_schema_hash,skill_manifest_hash)
          VALUES ('canonical_tenant','canonical_thread','canonical_run','canonical_attempt','canonical_workspace',
            'canonical_run','canonical_ptc_root','canonical-model',repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',64));
        INSERT INTO external_effect_permits(tenant_id,permit_id,attempt_id,effect,call_id,tool_name,args_digest,attempt_version,run_claim_token,run_claim_epoch,workspace_root_run_id,workspace_lease_epoch,expires_at)
          VALUES ('canonical_tenant','canonical_permit','canonical_attempt','model_start','model','model',repeat('a',64),1,'canonical_claim',1,'canonical_run',1,now()+interval '5 minutes');
        INSERT INTO mutation_receipts(tenant_id,attempt_id,run_id,idempotency_key,command_digest,previous_attempt_version,attempt_version,receipt,result_snapshot,database_now)
          VALUES ('canonical_tenant','canonical_attempt','canonical_run','legacy-mutation',repeat('a',64),0,1,'{}','{}',now());
        INSERT INTO runtime_subagent_conversations(tenant_id,thread_id,agent_thread_id,canonical_path,task,current_task,enabled_tools,tool_manifest_digest,fork_turns,turn_ordinal,history,history_digest)
          VALUES ('canonical_tenant','canonical_thread','canonical_child','/root/child','示例任务','示例任务','[]',repeat('c',64),'none',1,
            jsonb_build_object('schemaVersion',1,'projectionSchemaVersion',1,'throughSequence',1,'messages','[{"sequence":1,"role":"user","text":"示例历史","timestamp":1}]'::jsonb,'digest',repeat('a',64)),repeat('a',64));
      `);
      const provider = {
        providerKey: "canonical-provider",
        displayName: "评审 Provider",
        // 该夹具在 0073 之前的旧 Schema 写入，需使用历史协议名；升级经 0084 后转为 openai-completions。
        protocol: "openai-compatible",
        baseUrl: "https://review.example.invalid/v1",
        defaultModelId: "canonical-model",
        credential: new ModelProviderCredentialCipher(
          "placeholder-test-key-at-least-32-characters",
        ).encrypt("canonical-provider", "placeholder-key"),
        models: [
          {
            id: "canonical-model",
            name: "模型",
            enabled: true,
            reasoning: false,
            input: ["text"],
            contextWindow: 8192,
            maxTokens: 256,
          },
        ],
      };
      await seed.query(
        `INSERT INTO admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
          VALUES('model_provider','canonical-provider',1,$1::jsonb,repeat('a',64),'canonical_user'),
                ('model_provider','canonical-provider',2,$1::jsonb,repeat('d',64),'canonical_user')`,
        [JSON.stringify(provider)],
      );
      await seed.query(`
        INSERT INTO agent_evaluation_suites(id,definition_id,name,created_by)
          VALUES ('canonical_review','agent_default','评审','canonical_user'),
                 ('canonical_stale','agent_default','旧钉选','canonical_user');
        INSERT INTO agent_evaluation_review_configs(suite_id,reviewer_model,reviewer_rubric)
          SELECT id,jsonb_build_object('providerKey','canonical-provider','providerRevision',1,
            'providerDigest',repeat(CASE WHEN id='canonical_review' THEN 'a' ELSE 'b' END,64),
            'modelId','canonical-model'),'保持原评审规则'
          FROM agent_evaluation_suites WHERE id IN ('canonical_review','canonical_stale');
        INSERT INTO admin_control_commands(actor_user_id,idempotency_key,request_digest,response)
          VALUES ('canonical_user','legacy-control',repeat('a',64),'{}');
        INSERT INTO identity_auth_commands(actor_user_id,idempotency_key,request_digest,response)
          VALUES ('canonical_user','legacy-identity',repeat('a',64),'{}');
        INSERT INTO api_idempotency_records(tenant_id,user_id,operation,idempotency_key,request_hash,run_id)
          VALUES ('canonical_tenant','canonical_user','run.create','legacy-client',repeat('a',64),'canonical_run');
        INSERT INTO platform_branding_audits(request_id,actor_user_id,input_digest,generation)
          VALUES ('legacy-brand','canonical_user',repeat('a',64),0);
        INSERT INTO thread_input_receipts(tenant_id,thread_id,receipt_id,client_request_id,request_digest,
          requested_mode,state,disposition,queued_run_id,queue_sequence,input_sequence,input_text,body_digest,body_size_bytes)
          VALUES ('canonical_tenant','canonical_thread','canonical_receipt','legacy-client',repeat('a',64),
            'follow_up','pending','queued','canonical_run',1,1,'demo text',repeat('b',64),9);
        INSERT INTO thread_input_receipts(tenant_id,thread_id,receipt_id,client_request_id,request_digest,
          requested_mode,state,disposition,target_run_id,target_turn_id,input_sequence,input_text,body_digest,body_size_bytes)
          VALUES ('canonical_tenant','canonical_thread','canonical_steer','legacy-steer',repeat('a',64),
            'steer','pending','pending_steer','canonical_run','turn-1',2,'demo steer',repeat('b',64),10);
      `);
      const {
        rows: [snapshot],
      } = await seed.query<{ content: unknown; revision_digest: string }>(
        "SELECT content,revision_digest FROM run_agent_snapshots",
      );
      expect(snapshot?.revision_digest).toBe(
        "2797a0554a1733f1c0f48634fd0908b5e2e13bc66e480e15c61b21732547f302",
      );
      expect(await migrateUp(target.pool, target.context)).toEqual(expectedHead);
      const {
        rows: [persisted],
      } = await seed.query(`
        SELECT s.content,s.revision_digest,r.content_digest,t.title,t.created_by_user_id,
          v.input_schema,v.input_schema_digest,x.initial_projection,x.initial_projection_digest,
          c.history,c.history_digest,p.args_digest,p.legacy_args_digest,
          (SELECT legacy_compatibility_digest FROM runtime_rollout_streams WHERE attempt_id='canonical_attempt') AS rollout_legacy,
          (SELECT tool_schema_hash FROM runtime_rollout_streams WHERE attempt_id='canonical_attempt') AS old_tool_schema_hash,
          (SELECT count(*)::int FROM mutation_receipts) AS mutation_receipts,
          (SELECT count(*)::int FROM agent_definition_commands) AS agent_definition_commands,
          (SELECT count(*)::int FROM external_tool_admin_commands) AS external_tool_admin_commands
        FROM run_agent_snapshots s
        JOIN agent_revisions r ON r.id=s.revision_id
        JOIN threads t ON t.tenant_id=s.tenant_id AND t.id=s.thread_id
        JOIN run_execution_inputs x ON x.tenant_id=s.tenant_id AND x.run_id=s.run_id
        JOIN runtime_subagent_conversations c ON c.tenant_id=t.tenant_id AND c.thread_id=t.id
        CROSS JOIN external_tool_versions v CROSS JOIN external_effect_permits p
      `);
      expect(persisted).toMatchObject({
        content: snapshot?.content,
        revision_digest: digestCanonical(snapshot?.content),
        content_digest: digestCanonical(snapshot?.content),
        title: "示例对话",
        created_by_user_id: "canonical_user",
        input_schema_digest: normalizeExternalToolSchema(persisted?.input_schema).digest,
        initial_projection_digest: digestCanonical(persisted?.initial_projection),
        history: {
          messages: [{ sequence: 1, role: "user", text: "示例历史", timestamp: 1 }],
          digest: persisted?.history_digest,
        },
        history_digest: digestCanonical({
          schemaVersion: 1,
          projectionSchemaVersion: 1,
          throughSequence: 1,
          messages: [{ sequence: 1, role: "user", text: "示例历史", timestamp: 1 }],
        }),
        args_digest: "a".repeat(64),
        legacy_args_digest: true,
        rollout_legacy: true,
        old_tool_schema_hash: "c".repeat(64),
        mutation_receipts: 0,
        agent_definition_commands: 0,
        external_tool_admin_commands: 0,
      });
      const commandState = await seed.query(`
        SELECT (SELECT count(*)::int FROM admin_control_commands) AS admin_commands,
          (SELECT count(*)::int FROM api_idempotency_records) AS api_receipts,
          (SELECT count(*)::int FROM identity_auth_commands) AS identity_commands,
          (SELECT legacy_request_digest FROM platform_branding_audits WHERE request_id='legacy-brand') AS branding_legacy,
          (SELECT legacy_request_digest FROM thread_input_receipts WHERE receipt_id='canonical_receipt') AS input_legacy,
          (SELECT input_text FROM thread_input_receipts WHERE receipt_id='canonical_receipt') AS input_text,
          (SELECT legacy_request_digest FROM thread_input_receipts WHERE receipt_id='canonical_steer') AS steer_legacy,
          (SELECT disposition FROM thread_input_receipts WHERE receipt_id='canonical_steer') AS steer_disposition,
          configuration,configuration_digest,
          (SELECT count(*)::int FROM admin_control_config_revisions WHERE object_key='canonical-provider'
           AND configuration_digest=provider.configuration_digest) AS matching_revisions,
          (SELECT reviewer_model->>'providerDigest' FROM agent_evaluation_review_configs WHERE suite_id='canonical_review') AS reviewer_digest,
          (SELECT reviewer_model->>'providerDigest' FROM agent_evaluation_review_configs WHERE suite_id='canonical_stale') AS stale_digest
        FROM admin_control_config_revisions provider WHERE object_key='canonical-provider' AND revision=1
      `);
      const migratedProvider = { ...provider, protocol: "openai-completions" };
      expect(commandState.rows).toEqual([
        {
          admin_commands: 0,
          api_receipts: 0,
          identity_commands: 0,
          branding_legacy: true,
          input_legacy: true,
          steer_legacy: true,
          steer_disposition: "pending_steer",
          input_text: "demo text",
          configuration: migratedProvider,
          matching_revisions: 2,
          configuration_digest: digestCanonical(migratedProvider),
          reviewer_digest: digestCanonical(migratedProvider),
          stale_digest: "b".repeat(64),
        },
      ]);
      const flags = await seed.query(`
        SELECT bool_and(relforcerowsecurity) AS forced FROM pg_class
        WHERE oid=ANY(ARRAY['agent_revisions'::regclass,'run_agent_snapshots'::regclass,
          'runtime_subagent_conversations'::regclass,'external_tool_versions'::regclass]);`);
      expect(flags.rows).toEqual([{ forced: true }]);
      await expect(migrateUpWithReport(target.pool, target.context)).resolves.toEqual({
        records: expectedHead,
        appliedCount: 0,
      });
    } finally {
      await seed.end();
      await rm(previous, { recursive: true, force: true });
      await target.close();
    }
  });

  it("checksum 同时绑定 down SQL，并拒绝孤立和重复版本", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "hoox-pg-migration-"));
    const orphan = await mkdtemp(join(tmpdir(), "hoox-pg-orphan-"));
    try {
      await Promise.all([
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.up.sql"),
          join(temporary, "0001_baseline.up.sql"),
        ),
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.down.sql"),
          join(temporary, "0001_baseline.down.sql"),
        ),
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.up.sql"),
          join(orphan, "0001_baseline.up.sql"),
        ),
      ]);
      await writeFile(
        join(temporary, "0001_baseline.down.sql"),
        "SELECT 'down 已被篡改';\n",
        "utf8",
      );
      await expect(
        migrateUp(migratorPool, { ...migrationSecurity, directory: temporary }),
      ).rejects.toMatchObject({
        code: "MIGRATION_MISMATCH",
      });
      await expect(loadMigrations({ directory: orphan })).rejects.toThrow("未成对");
      await Promise.all([
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.up.sql"),
          join(orphan, "0001_other.up.sql"),
        ),
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.down.sql"),
          join(orphan, "0001_other.down.sql"),
        ),
      ]);
      await expect(loadMigrations({ directory: orphan })).rejects.toThrow("版本 1 重复");
    } finally {
      await rm(temporary, { recursive: true, force: true });
      await rm(orphan, { recursive: true, force: true });
    }
  });

  it("down 的 DDL 与 ACL 收敛失败时整体回滚", async () => {
    const target = await createIsolatedMigrationTarget("down_acl_failure");
    try {
      await migrateUp(target.pool, target.context);
      await administrativePool.query(
        `REVOKE CONNECT ON DATABASE "${databaseName}" FROM "${target.context.runtimeRole}"`,
      );
      await expect(
        migrateDown(target.pool, {
          allowDestructive: true,
          environment: "test",
          ...target.context,
        }),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      const state = await target.pool.query<{ threads: string | null; migration_count: string }>(
        `SELECT to_regclass('threads')::text AS threads,
                (SELECT count(*)::text FROM runtime_schema_migrations) AS migration_count`,
      );
      expect(state.rows[0]).toMatchObject({
        threads: "threads",
        migration_count: String(migrationContract.count),
      });
    } finally {
      await administrativePool.query(
        `GRANT CONNECT ON DATABASE "${databaseName}" TO "${target.context.runtimeRole}"`,
      );
      await target.close();
    }
  });

  it("Playground 来源数据在 FORCE RLS 隐藏时仍阻止回退并保留隔离事实", async () => {
    const target = await createIsolatedMigrationTarget("playground_down_guard");
    try {
      await migrateUp(target.pool, target.context);
      await administrativePool.query(
        `BEGIN;
         SET LOCAL search_path TO "${target.context.schema}";
         SET LOCAL session_replication_role = replica;
         INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,is_playground)
           VALUES('tenant_hidden','thread_hidden','user_hidden','Playground','active',now(),now(),true);
         INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
           VALUES('tenant_hidden','run_hidden','thread_hidden','queued',now(),now(),'playground');
         COMMIT;`,
      );
      const hidden = await target.pool.query<{ readonly count: string }>(
        "SELECT count(*)::text AS count FROM runs WHERE origin='playground'",
      );
      expect(hidden.rows[0]?.count).toBe("0");

      let rollbackError: unknown;
      try {
        await migrateDown(target.pool, {
          ...target.context,
          runtimeRole: target.context.runtimeRole,
          targetVersion: 14,
          allowDestructive: true,
          environment: "test",
        });
      } catch (error) {
        rollbackError = error;
      }
      expect(sqlStateFromCause(rollbackError)).toBe("55000");
      const preserved = await administrativePool.query<{
        readonly origin: string;
        readonly marked: boolean;
      }>(
        `SELECT run.origin,thread.is_playground AS marked
           FROM "${target.context.schema}".runs run
           JOIN "${target.context.schema}".threads thread
             ON thread.tenant_id=run.tenant_id AND thread.id=run.thread_id
          WHERE run.id='run_hidden'`,
      );
      expect(preserved.rows).toEqual([{ origin: "playground", marked: true }]);
      const migrationVersion = await administrativePool.query<{ readonly version: number }>(
        `SELECT max(version)::int AS version FROM "${target.context.schema}".runtime_schema_migrations`,
      );
      expect(migrationVersion.rows[0]?.version).toBe(migrationContract.latestVersion);
    } finally {
      await target.close();
    }
  });

  it("down 只有显式 test 授权可执行并能再次向前", async () => {
    const target = await createIsolatedMigrationTarget("authorized_down");
    try {
      await migrateUp(target.pool, target.context);
      await expect(
        migrateDown(target.pool, {
          allowDestructive: false as true,
          environment: "test",
          ...target.context,
        }),
      ).rejects.toThrow("禁止破坏性");
      expect(
        await migrateDown(target.pool, {
          allowDestructive: true,
          environment: "test",
          ...target.context,
        }),
      ).toEqual([]);
      const usageAfterDown = await target.pool.query<{ allowed: boolean }>(
        "SELECT has_schema_privilege($1, current_schema(), 'USAGE') AS allowed",
        [runtimeRole],
      );
      expect(usageAfterDown.rows[0]?.allowed).toBe(false);
      const downPrivileges = await target.pool.query<{ privilege: string; allowed: boolean }>(
        `SELECT requested.privilege,
                has_table_privilege($1, 'runtime_schema_migrations', requested.privilege) AS allowed
           FROM unnest($2::text[]) AS requested(privilege)`,
        [
          runtimeRole,
          ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"],
        ],
      );
      expect(downPrivileges.rows.every((entry) => !entry.allowed)).toBe(true);
      const routineState = await target.pool.query<{
        routine_count: string;
        default_acl_count: string;
      }>(
        `SELECT (SELECT count(*)::text FROM pg_proc
                  WHERE pronamespace = current_schema()::regnamespace) AS routine_count,
                (SELECT count(*)::text
                   FROM pg_default_acl defaults
                  WHERE defaults.defaclrole = $1::regrole
                    AND defaults.defaclobjtype = 'f') AS default_acl_count`,
        [target.context.migratorRole],
      );
      expect(routineState.rows[0]).toEqual({ routine_count: "0", default_acl_count: "0" });
      expect(await migrateUp(target.pool, target.context)).toHaveLength(migrationContract.count);
    } finally {
      await target.close();
    }
  });

  it("导入导出审计在迁移角色受 RLS 限制时仍以 P0001 阻止回退", async () => {
    const target = await createIsolatedMigrationTarget("transfer_down_guard");
    try {
      await migrateUp(target.pool, target.context);
      await administrativePool.query(
        `BEGIN;
         SET LOCAL search_path TO "${target.context.schema}";
         SET LOCAL session_replication_role = replica;
         INSERT INTO agent_definition_audits(definition_id,action,generation,actor_user_id,reason)
           VALUES('definition_hidden','imported',0,'actor_hidden','test rollback guard');
         COMMIT;`,
      );
      // 按名称定位导入导出迁移；其后追加的迁移不应改变回退保护的验证对象。
      const transfer = await target.pool.query<{ readonly version: number }>(
        "SELECT version::int AS version FROM runtime_schema_migrations WHERE name='agent_configuration_transfer'",
      );
      const transferVersion = transfer.rows[0]?.version;
      if (transferVersion === undefined) throw new Error("缺少 Agent 配置导入导出迁移");
      await expect(
        migrateDown(target.pool, {
          targetVersion: transferVersion - 1,
          allowDestructive: true,
          environment: "test",
          ...target.context,
        }),
      ).rejects.toMatchObject({ code: "UNEXPECTED", cause: { code: "P0001" } });
      const state = await target.pool.query<{
        readonly version: number;
        readonly row_security: boolean;
        readonly force_row_security: boolean;
      }>(
        `SELECT (SELECT max(version)::int FROM runtime_schema_migrations) AS version,
                relation.relrowsecurity AS row_security,
                relation.relforcerowsecurity AS force_row_security
           FROM pg_class relation
          WHERE relation.oid='agent_definition_audits'::regclass`,
      );
      expect(state.rows[0]).toEqual({
        version: migrationContract.latestVersion,
        row_security: true,
        force_row_security: true,
      });
    } finally {
      await target.close();
    }
  });

  it("Runtime 角色不安全时在任何迁移 DDL 之前失败", async () => {
    const unsafeParentRole = `it_unsafe_parent_${process.pid}`;
    const unsafeChildRole = `it_unsafe_child_${process.pid}`;
    const unsafeTableOwnerRole = `it_unsafe_table_${process.pid}`;
    const unsafeSchemaOwnerRole = `it_unsafe_schema_${process.pid}`;
    await administrativePool.query(
      `CREATE ROLE "${unsafeParentRole}" NOLOGIN CREATEDB;
       CREATE ROLE "${unsafeChildRole}" NOLOGIN NOINHERIT;
       CREATE ROLE "${unsafeTableOwnerRole}" NOLOGIN;
       CREATE ROLE "${unsafeSchemaOwnerRole}" NOLOGIN;
       GRANT "${unsafeParentRole}" TO "${unsafeChildRole}"`,
    );
    try {
      const cases = [
        { suffix: "inherited", role: unsafeChildRole },
        { suffix: "database_owner", role: databaseOwnerRole },
        { suffix: "table_owner", role: unsafeTableOwnerRole },
      ] as const;
      for (const unsafe of cases) {
        const target = await createIsolatedMigrationTarget(unsafe.suffix);
        if (unsafe.suffix === "table_owner") {
          await administrativePool.query(
            `CREATE TABLE "${target.context.schema}".owned_seed(id integer);
             ALTER TABLE "${target.context.schema}".owned_seed OWNER TO "${unsafeTableOwnerRole}"`,
          );
        }
        try {
          await expect(
            migrateUp(target.pool, { ...target.context, runtimeRole: unsafe.role }),
          ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
          const migrationTable = await target.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          );
          expect(migrationTable.rows[0]?.name).toBeNull();
          if (unsafe.suffix === "inherited") {
            await expect(
              migrateDown(target.pool, {
                allowDestructive: true,
                environment: "test",
                ...target.context,
                runtimeRole: unsafe.role,
              }),
            ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
            expect(
              (
                await target.pool.query<{ name: string | null }>(
                  "SELECT to_regclass('runtime_schema_migrations')::text AS name",
                )
              ).rows[0]?.name,
            ).toBeNull();
          }
        } finally {
          await target.close();
        }
      }

      const ownerTarget = await createIsolatedMigrationTarget("schema_owner");
      const ownedSchema = `${ownerTarget.context.schema}_owned`;
      try {
        await administrativePool.query(
          `CREATE SCHEMA "${ownedSchema}" AUTHORIZATION "${unsafeSchemaOwnerRole}"`,
        );
        await expect(
          migrateUp(ownerTarget.pool, {
            ...ownerTarget.context,
            runtimeRole: unsafeSchemaOwnerRole,
          }),
        ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
        expect(
          (
            await ownerTarget.pool.query<{ name: string | null }>(
              "SELECT to_regclass('runtime_schema_migrations')::text AS name",
            )
          ).rows[0]?.name,
        ).toBeNull();
      } finally {
        try {
          await administrativePool.query(`DROP SCHEMA IF EXISTS "${ownedSchema}"`);
        } finally {
          await ownerTarget.close();
        }
      }
    } finally {
      await administrativePool.query(
        `REVOKE "${unsafeParentRole}" FROM "${unsafeChildRole}";
         DROP ROLE "${unsafeChildRole}";
         DROP ROLE "${unsafeParentRole}";
         DROP ROLE "${unsafeTableOwnerRole}";
         DROP ROLE "${unsafeSchemaOwnerRole}"`,
      );
    }
  });

  it("up/down 在 Runtime 有 Schema CREATE 或数据库 TEMP 时不产生任何 DDL", async () => {
    const upTarget = await createIsolatedMigrationTarget("runtime_schema_create");
    try {
      await administrativePool.query(
        `GRANT CREATE ON SCHEMA "${upTarget.context.schema}" TO PUBLIC`,
      );
      await expect(migrateUp(upTarget.pool, upTarget.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      const upObjects = await upTarget.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pg_class
          WHERE relnamespace = current_schema()::regnamespace
            AND relname IN ('runtime_schema_migrations', 'threads', 'runs', 'workspaces')`,
      );
      expect(upObjects.rows[0]?.count).toBe("0");
    } finally {
      await administrativePool.query(
        `REVOKE CREATE ON SCHEMA "${upTarget.context.schema}" FROM PUBLIC`,
      );
      await upTarget.close();
    }

    const downTarget = await createIsolatedMigrationTarget("runtime_database_temp");
    await administrativePool.query(
      `GRANT TEMPORARY ON DATABASE "${databaseName}" TO "${downTarget.context.runtimeRole}"`,
    );
    try {
      await expect(
        migrateDown(downTarget.pool, {
          ...downTarget.context,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      const downObjects = await downTarget.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pg_class
          WHERE relnamespace = current_schema()::regnamespace
            AND relname IN ('runtime_schema_migrations', 'threads', 'runs', 'workspaces')`,
      );
      expect(downObjects.rows[0]?.count).toBe("0");
    } finally {
      await administrativePool.query(
        `REVOKE TEMPORARY ON DATABASE "${databaseName}" FROM "${downTarget.context.runtimeRole}"`,
      );
      await downTarget.close();
    }
  });

  it("首次 up 的 ACL 白名单失败时回滚全部业务 DDL", async () => {
    const target = await createIsolatedMigrationTarget("atomic_up");
    try {
      await target.pool.query("CREATE TABLE unexpected_seed(id integer)");
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      const objects = await target.pool.query<{
        migration_table: string | null;
        business_table: string | null;
        seed_table: string | null;
      }>(
        `SELECT to_regclass('runtime_schema_migrations')::text AS migration_table,
                to_regclass('threads')::text AS business_table,
                to_regclass('unexpected_seed')::text AS seed_table`,
      );
      expect(objects.rows[0]).toEqual({
        migration_table: null,
        business_table: null,
        seed_table: "unexpected_seed",
      });
    } finally {
      await target.close();
    }
  });

  it("migration SQL 创建 routine 时整次 up 回滚", async () => {
    const target = await createIsolatedMigrationTarget("migration_routine");
    const temporary = await mkdtemp(join(tmpdir(), "hoox-pg-routine-migration-"));
    try {
      const originalUp = await readFile(
        join(sourceMigrationDirectory, "0001_baseline.up.sql"),
        "utf8",
      );
      await Promise.all([
        writeFile(
          join(temporary, "0001_baseline.up.sql"),
          `${originalUp}\nCREATE FUNCTION forbidden_migration() RETURNS integer LANGUAGE sql AS 'SELECT 1';\n`,
          "utf8",
        ),
        copyFile(
          join(sourceMigrationDirectory, "0001_baseline.down.sql"),
          join(temporary, "0001_baseline.down.sql"),
        ),
      ]);
      await expect(
        migrateUp(target.pool, { ...target.context, directory: temporary }),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      const objects = await target.pool.query<{
        migration_table: string | null;
        business_table: string | null;
        routine: string | null;
      }>(
        `SELECT to_regclass('runtime_schema_migrations')::text AS migration_table,
                to_regclass('threads')::text AS business_table,
                to_regprocedure('forbidden_migration()')::text AS routine`,
      );
      expect(objects.rows[0]).toEqual({
        migration_table: null,
        business_table: null,
        routine: null,
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
      await target.close();
    }
  });

  it("Migrator 不得拥有目标以外 Schema 或跨 Schema 对象", async () => {
    const target = await createIsolatedMigrationTarget("migrator_ownership");
    const extraSchema = `${target.context.schema}_extra`;
    await administrativePool.query(
      `CREATE SCHEMA "${extraSchema}" AUTHORIZATION "${target.context.migratorRole}"`,
    );
    try {
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      await administrativePool.query(
        `ALTER SCHEMA "${extraSchema}" OWNER TO "${databaseOwnerRole}";
         CREATE TABLE "${extraSchema}".foreign_owned(id integer);
         ALTER TABLE "${extraSchema}".foreign_owned OWNER TO "${target.context.migratorRole}"`,
      );
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      const migrationTable = await target.pool.query<{ name: string | null }>(
        "SELECT to_regclass('runtime_schema_migrations')::text AS name",
      );
      expect(migrationTable.rows[0]?.name).toBeNull();
    } finally {
      await administrativePool.query(`DROP SCHEMA "${extraSchema}" CASCADE`);
      await target.close();
    }
  });

  it("目标 SECURITY DEFINER 与跨 Schema routine 均在首个 DDL 前拒绝", async () => {
    const targetRoutine = await createIsolatedMigrationTarget("target_routine");
    try {
      await targetRoutine.pool.query(
        `CREATE FUNCTION forbidden_target() RETURNS integer
           LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`,
      );
      await expect(migrateUp(targetRoutine.pool, targetRoutine.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      const targetObjects = await targetRoutine.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pg_class
          WHERE relnamespace = current_schema()::regnamespace
            AND relname IN ('runtime_schema_migrations', 'threads', 'runs')`,
      );
      expect(targetObjects.rows[0]?.count).toBe("0");
    } finally {
      await targetRoutine.close();
    }

    const crossRoutine = await createIsolatedMigrationTarget("cross_routine");
    const extraSchema = `${crossRoutine.context.schema}_extra`;
    await administrativePool.query(
      `CREATE SCHEMA "${extraSchema}" AUTHORIZATION "${databaseOwnerRole}";
       CREATE FUNCTION "${extraSchema}".forbidden_cross() RETURNS integer
         LANGUAGE sql AS 'SELECT 1';
       ALTER FUNCTION "${extraSchema}".forbidden_cross()
         OWNER TO "${crossRoutine.context.migratorRole}"`,
    );
    try {
      await expect(migrateUp(crossRoutine.pool, crossRoutine.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(
        (
          await crossRoutine.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          )
        ).rows[0]?.name,
      ).toBeNull();
    } finally {
      await administrativePool.query(`DROP SCHEMA "${extraSchema}" CASCADE`);
      await crossRoutine.close();
    }
  });

  it("目标与跨 Schema 的 Migrator-owned 独立 type 均在首个 DDL 前拒绝", async () => {
    const targetType = await createIsolatedMigrationTarget("target_type");
    try {
      await targetType.pool.query("CREATE TYPE forbidden_target_type AS ENUM ('blocked')");
      await expect(migrateUp(targetType.pool, targetType.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(
        (
          await targetType.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          )
        ).rows[0]?.name,
      ).toBeNull();
    } finally {
      await targetType.close();
    }

    const crossType = await createIsolatedMigrationTarget("cross_type");
    const extraSchema = `${crossType.context.schema}_extra`;
    await administrativePool.query(
      `CREATE SCHEMA "${extraSchema}" AUTHORIZATION "${databaseOwnerRole}";
       CREATE TYPE "${extraSchema}".forbidden_cross_type AS ENUM ('blocked');
       ALTER TYPE "${extraSchema}".forbidden_cross_type
         OWNER TO "${crossType.context.migratorRole}"`,
    );
    try {
      await expect(migrateUp(crossType.pool, crossType.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(
        (
          await crossType.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          )
        ).rows[0]?.name,
      ).toBeNull();
    } finally {
      await administrativePool.query(`DROP SCHEMA "${extraSchema}" CASCADE`);
      await crossType.close();
    }
  });

  it("任意 routine 默认 ACL 记录都在首个 DDL 前拒绝", async () => {
    const localTarget = await createIsolatedMigrationTarget("local_default_acl");
    try {
      await localTarget.pool.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA "${localTarget.context.schema}"
           GRANT EXECUTE ON ROUTINES TO PUBLIC, "${runtimeRole}"`,
      );
      await expect(migrateUp(localTarget.pool, localTarget.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(
        (
          await localTarget.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          )
        ).rows[0]?.name,
      ).toBeNull();
    } finally {
      await localTarget.close();
    }

    const thirdPartyRole = `it_acl_grantee_${process.pid}`;
    const thirdPartyTarget = await createIsolatedMigrationTarget("third_default_acl");
    await administrativePool.query(`CREATE ROLE "${thirdPartyRole}" NOLOGIN`);
    try {
      await thirdPartyTarget.pool.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA "${thirdPartyTarget.context.schema}"
           GRANT EXECUTE ON ROUTINES TO "${thirdPartyRole}"`,
      );
      await expect(
        migrateUp(thirdPartyTarget.pool, thirdPartyTarget.context),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    } finally {
      await thirdPartyTarget.close();
      await administrativePool.query(`DROP ROLE "${thirdPartyRole}"`);
    }

    const globalTarget = await createIsolatedMigrationTarget("global_default_acl");
    try {
      await globalTarget.pool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${globalTarget.context.migratorRole}"
           REVOKE EXECUTE ON ROUTINES FROM PUBLIC`,
      );
      await expect(migrateUp(globalTarget.pool, globalTarget.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
    } finally {
      await globalTarget.pool.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE "${globalTarget.context.migratorRole}"
           GRANT EXECUTE ON ROUTINES TO PUBLIC`,
      );
      await globalTarget.close();
    }
  });

  it("Migrator 对无关 Schema 的有效 CREATE 在首个 DDL 前拒绝", async () => {
    const target = await createIsolatedMigrationTarget("foreign_schema_create");
    const extraSchema = `${target.context.schema}_extra`;
    await administrativePool.query(
      `CREATE SCHEMA "${extraSchema}" AUTHORIZATION "${databaseOwnerRole}";
       GRANT CREATE ON SCHEMA "${extraSchema}" TO "${target.context.migratorRole}"`,
    );
    try {
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(
        (
          await target.pool.query<{ name: string | null }>(
            "SELECT to_regclass('runtime_schema_migrations')::text AS name",
          )
        ).rows[0]?.name,
      ).toBeNull();
    } finally {
      await administrativePool.query(
        `REVOKE CREATE ON SCHEMA "${extraSchema}" FROM "${target.context.migratorRole}";
         DROP SCHEMA "${extraSchema}" CASCADE`,
      );
      await target.close();
    }
  });

  it("Migrator 或 search_path 不安全时在任何迁移 DDL 之前失败", async () => {
    const parentRole = `it_migrator_parent_${process.pid}`;
    const target = await createIsolatedMigrationTarget("migrator_guard");
    await administrativePool.query(
      `CREATE ROLE "${parentRole}" NOLOGIN;
       GRANT "${parentRole}" TO "${target.context.migratorRole}"`,
    );
    const wrongSearchPathPool = createPostgresPool({
      connectionString: target.connectionString,
      maxConnections: 2,
    });
    const databaseOwnerPool = createPostgresPool({
      connectionString: bootstrapDatabaseUrl,
      schema: target.context.schema,
      maxConnections: 2,
    });
    try {
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      await administrativePool.query(
        `REVOKE "${parentRole}" FROM "${target.context.migratorRole}"`,
      );
      await expect(migrateUp(wrongSearchPathPool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      await administrativePool.query(
        `ALTER SCHEMA "${target.context.schema}" OWNER TO "${databaseOwnerRole}"`,
      );
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      await expect(
        migrateUp(databaseOwnerPool, {
          runtimeRole,
          migratorRole: databaseOwnerRole,
          skillPublisherRole: target.context.skillPublisherRole,
          workerCoordinatorRole: target.context.workerCoordinatorRole,
          teamCoordinatorRole: target.context.teamCoordinatorRole,
          adminControlRole: target.context.adminControlRole,
          schema: target.context.schema,
        }),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
      const migrationTable = await administrativePool.query<{ name: string | null }>(
        "SELECT to_regclass(format('%I.runtime_schema_migrations', $1::text))::text AS name",
        [target.context.schema],
      );
      expect(migrationTable.rows[0]?.name).toBeNull();
    } finally {
      await wrongSearchPathPool.end();
      await databaseOwnerPool.end();
      await administrativePool.query(
        `REVOKE "${parentRole}" FROM "${target.context.migratorRole}";
         DROP ROLE "${parentRole}"`,
      );
      await target.close();
    }
  });

  it("bootstrap 先拒绝上游角色，再清除 PUBLIC 残留授权", async () => {
    const parentRole = `it_runtime_parent_${process.pid}`;
    await administrativePool.query(`CREATE ROLE "${parentRole}" NOLOGIN`);
    await migratorPool.query(
      `GRANT ALL PRIVILEGES ON SCHEMA "${schema}" TO PUBLIC;
       GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${schema}" TO PUBLIC;
       GRANT ALL PRIVILEGES ON TABLE "${schema}".threads TO "${parentRole}"`,
    );
    await administrativePool.query(`GRANT "${parentRole}" TO "${runtimeRole}"`);
    try {
      await expect(bootstrapRuntimeAccess(migratorPool, migrationSecurity)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      const publicBefore = await migratorPool.query<{ count: string }>(
        `SELECT count(*)::text AS count
           FROM pg_class relation
           CROSS JOIN LATERAL aclexplode(relation.relacl) acl
          WHERE relation.relnamespace = current_schema()::regnamespace
            AND relation.relkind IN ('r', 'p') AND acl.grantee = 0`,
      );
      // 若 preflight 之后才检查成员关系，这里的 PUBLIC 攻击性授权会已被错误修改。
      expect(Number(publicBefore.rows[0]?.count)).toBeGreaterThan(0);
    } finally {
      await administrativePool.query(`REVOKE "${parentRole}" FROM "${runtimeRole}"`);
      await migratorPool.query(
        `REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${schema}" FROM "${parentRole}"`,
      );
      await administrativePool.query(`DROP ROLE "${parentRole}"`);
    }
    await bootstrapRuntimeAccess(migratorPool, migrationSecurity);
    const publicAfter = await migratorPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM pg_class relation
         CROSS JOIN LATERAL aclexplode(
           COALESCE(relation.relacl, acldefault('r'::"char", relation.relowner))
         ) acl
        WHERE relation.relnamespace = current_schema()::regnamespace
          AND relation.relkind IN ('r', 'p') AND acl.grantee = 0`,
    );
    expect(publicAfter.rows[0]?.count).toBe("0");
  });

  it("Runtime 的业务 Schema 不包含可执行 Routine", async () => {
    const privileges = await migratorPool.query<{
      routine_count: string;
      runtime_execute_count: string;
      public_execute_count: string;
    }>(
      `SELECT count(*)::text AS routine_count,
              count(*) FILTER (
                WHERE has_function_privilege($1, routine.oid, 'EXECUTE')
              )::text AS runtime_execute_count,
              count(*) FILTER (
                WHERE EXISTS (
                  SELECT 1 FROM aclexplode(
                    COALESCE(routine.proacl, acldefault('f'::"char", routine.proowner))
                  ) acl
                   WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
                )
              )::text AS public_execute_count
         FROM pg_proc routine
        WHERE routine.pronamespace = current_schema()::regnamespace`,
      [runtimeRole],
    );
    expect(privileges.rows[0]).toEqual({
      routine_count: "0",
      runtime_execute_count: "0",
      public_execute_count: "0",
    });
  });

  it("Runtime 角色不能 DDL、创建 Schema 或绕过 RLS 跨租户写", async () => {
    const roles = await administrativePool.query<{
      migrator_schema_owner: string;
      database_owner: string;
      runtime_super: boolean;
      runtime_bypass_rls: boolean;
      runtime_can_create_database: boolean;
    }>(
      `SELECT pg_get_userbyid(n.nspowner) AS migrator_schema_owner,
              pg_get_userbyid(d.datdba) AS database_owner,
              r.rolsuper AS runtime_super,
              r.rolbypassrls AS runtime_bypass_rls,
              has_database_privilege($1, current_database(), 'CREATE') AS runtime_can_create_database
         FROM pg_database d CROSS JOIN pg_roles r CROSS JOIN pg_namespace n
        WHERE d.datname = current_database() AND r.rolname = $1 AND n.nspname = $2`,
      [runtimeRole, schema],
    );
    expect(roles.rows[0]).toMatchObject({
      migrator_schema_owner: migratorRole,
      database_owner: databaseOwnerRole,
      runtime_super: false,
      runtime_bypass_rls: false,
      runtime_can_create_database: false,
    });
    expect(roles.rows[0]?.database_owner).not.toBe(migratorRole);
    expect(roles.rows[0]?.migrator_schema_owner).not.toBe(runtimeRole);
    const expectedPolicy = new Map<string, ReadonlySet<string>>([
      ["app_users", new Set(["SELECT", "INSERT"])],
      ["tenants", new Set(["SELECT", "INSERT"])],
      ["memberships", new Set(["SELECT", "INSERT"])],
      ["threads", new Set(["SELECT", "INSERT"])],
      ["agent_definitions", new Set(["SELECT"])],
      ["user_app_settings", new Set()],
      ["user_app_settings_audits", new Set()],
      ["user_app_feature_settings", new Set()],
      ["user_app_feature_settings_audits", new Set()],
      ["team_creator_allowlist", new Set()],
      ["agent_revisions", new Set(["SELECT"])],
      ["agent_revision_revocations", new Set(["SELECT"])],
      ["agent_definition_commands", new Set()],
      ["agent_definition_audits", new Set()],
      ["runs", new Set(["SELECT", "INSERT"])],
      ["workspaces", new Set(["SELECT", "INSERT", "UPDATE"])],
      ["workspace_revisions", new Set(["SELECT", "INSERT"])],
      ["workspace_write_leases", new Set(["SELECT", "INSERT", "UPDATE", "DELETE"])],
      ["blob_lifecycles", new Set(["SELECT", "INSERT"])],
      ["blob_incarnations", new Set(["SELECT", "INSERT"])],
      ["blob_allocations", new Set(["SELECT", "INSERT"])],
      ["blob_commits", new Set(["SELECT", "INSERT"])],
      ["promotion_authorizations", new Set(["SELECT", "INSERT"])],
      ["promotion_executions", new Set(["SELECT", "INSERT"])],
      ["blob_gc_claims", new Set(["SELECT", "INSERT"])],
      ["retired_blob_tombstones", new Set(["SELECT", "INSERT"])],
      ["blob_references", new Set(["SELECT", "INSERT", "DELETE"])],
      ["model_wire_trace_cleanup_commands", new Set(["SELECT", "INSERT"])],
      ["model_wire_trace_cleanup_items", new Set(["SELECT", "INSERT"])],
      ["model_wire_trace_expiry_tombstones", new Set(["SELECT", "INSERT"])],
      ["model_wire_trace_records", new Set(["SELECT", "INSERT", "DELETE"])],
      ["run_execution_inputs", new Set(["SELECT", "INSERT"])],
      ["execution_attempts", new Set(["SELECT", "INSERT"])],
      ["execution_workspace_fences", new Set(["SELECT", "INSERT"])],
      ["run_claims", new Set(["SELECT", "INSERT"])],
      ["rollout_projections", new Set(["SELECT", "INSERT"])],
      ["run_events", new Set(["SELECT", "INSERT"])],
      ["sandbox_registry", new Set(["SELECT", "INSERT"])],
      ["cleanup_outbox", new Set(["SELECT", "INSERT"])],
      ["sandbox_lifecycle_unknown", new Set(["SELECT", "INSERT"])],
      ["runtime_alert_outbox", new Set(["SELECT", "INSERT"])],
      ["effect_invocations", new Set(["SELECT", "INSERT"])],
      ["external_effect_permits", new Set(["SELECT", "INSERT"])],
      ["mutation_receipts", new Set(["SELECT", "INSERT"])],
      ["api_idempotency_records", new Set(["SELECT", "INSERT"])],
      ["api_thread_idempotency_records", new Set(["SELECT", "INSERT"])],
      ["run_dispatch_outbox", new Set(["SELECT", "INSERT"])],
      ["runtime_schema_migrations", new Set()],
    ]);
    const allPrivileges = [
      "SELECT",
      "INSERT",
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
    ];
    const privilegeMatrix = await migratorPool.query<{
      table_name: string;
      privilege: string;
      allowed: boolean;
    }>(
      `SELECT target.table_name, requested.privilege,
              has_table_privilege(
                $1, format('%I.%I', current_schema()::text, target.table_name), requested.privilege
              ) AS allowed
         FROM unnest($2::text[]) AS target(table_name)
         CROSS JOIN unnest($3::text[]) AS requested(privilege)`,
      [runtimeRole, [...expectedPolicy.keys()], allPrivileges],
    );
    expect(privilegeMatrix.rows).toHaveLength(expectedPolicy.size * allPrivileges.length);
    for (const entry of privilegeMatrix.rows) {
      expect(entry.allowed, `${entry.table_name}:${entry.privilege}`).toBe(
        expectedPolicy.get(entry.table_name)?.has(entry.privilege),
      );
    }
    const expectedColumnUpdates = new Map<string, ReadonlySet<string>>([
      ["runs", new Set(["status", "version", "updated_at"])],
      [
        "threads",
        new Set([
          "title",
          "status",
          "updated_at",
          "version",
          "title_source",
          "title_generated_at",
          "title_generation_version",
          "has_client_tool_history",
        ]),
      ],
      ["memberships", new Set(["lock_marker", "status"])],
      [
        "blob_lifecycles",
        new Set([
          "state",
          "current_incarnation_id",
          "generation",
          "current_claim_id",
          "lease_expires_at",
          "updated_at",
        ]),
      ],
      ["blob_incarnations", new Set(["state", "retired_at"])],
      ["blob_commits", new Set(["status", "version", "snapshot", "updated_at"])],
      [
        "promotion_authorizations",
        new Set(["state", "current_execution_id", "execution_generation", "updated_at"]),
      ],
      ["promotion_executions", new Set(["phase", "proof_status", "updated_at"])],
      ["blob_gc_claims", new Set(["phase", "updated_at"])],
      [
        "retired_blob_tombstones",
        new Set(["generation", "scrub_lease_expires_at", "next_scrub_at", "last_scrubbed_at"]),
      ],
      [
        "blob_references",
        new Set(["state", "lifecycle_id", "incarnation_id", "physical_object_key", "updated_at"]),
      ],
      ["run_execution_inputs", new Set(["answer_text", "updated_at"])],
      [
        "execution_attempts",
        new Set([
          "current_revision_id",
          "status",
          "stage",
          "version",
          "next_event_sequence",
          "projection_version",
          "model_execution_started",
          "feature_pause_reason",
          "updated_at",
          "finished_at",
        ]),
      ],
      ["run_claims", new Set(["expires_at", "updated_at", "released_at"])],
      [
        "rollout_projections",
        new Set(["attempt_id", "version", "projection", "digest", "updated_at"]),
      ],
      ["sandbox_registry", new Set(["state", "actual_ttl_seconds", "updated_at"])],
      [
        "cleanup_outbox",
        new Set([
          "state",
          "disposition",
          "payload",
          "payload_digest",
          "updated_at",
          "claim_token",
          "claim_generation",
          "claimed_by",
          "claim_lease_expires_at",
          "retry_at",
          "attempt_count",
          "remote_call_started_at",
        ]),
      ],
      ["external_effect_permits", new Set(["consumed_at"])],
      ["model_wire_trace_cleanup_commands", new Set(["status", "deleted_count", "completed_at"])],
      [
        "model_wire_trace_cleanup_items",
        new Set(["state", "outcome", "attempt_count", "updated_at"]),
      ],
      ["model_wire_trace_expiry_tombstones", new Set(["staging_swept_at"])],
      [
        "model_wire_trace_records",
        new Set([
          "persistence_status",
          "blob_reference_id",
          "blob_state",
          "blob_purpose",
          "blob_lifecycle_id",
          "blob_incarnation_id",
          "physical_object_key",
          "processing_token",
          "processing_lease_expires_at",
          "retention_recovery_at",
          "cleanup_command_id",
          "updated_at",
        ]),
      ],
    ]);
    const columnMatrix = await migratorPool.query<{
      table_name: string;
      column_name: string;
      allowed: boolean;
    }>(
      `SELECT column_state.table_name, column_state.column_name,
              has_column_privilege(
                $1,
                format('%I.%I', current_schema()::text, column_state.table_name),
                column_state.column_name,
                'UPDATE'
              ) AS allowed
         FROM information_schema.columns column_state
        WHERE column_state.table_schema = current_schema()
          AND column_state.table_name = ANY($2::text[])`,
      [runtimeRole, [...expectedColumnUpdates.keys()]],
    );
    for (const entry of columnMatrix.rows) {
      expect(entry.allowed, `${entry.table_name}.${entry.column_name}:UPDATE`).toBe(
        expectedColumnUpdates.get(entry.table_name)?.has(entry.column_name),
      );
    }
    const effectiveBoundary = await migratorPool.query<{
      schema_usage: boolean;
      schema_create: boolean;
      database_connect: boolean;
      database_create: boolean;
      database_temporary: boolean;
    }>(
      `SELECT has_schema_privilege($1, current_schema(), 'USAGE') AS schema_usage,
              has_schema_privilege($1, current_schema(), 'CREATE') AS schema_create,
              has_database_privilege($1, current_database(), 'CONNECT') AS database_connect,
              has_database_privilege($1, current_database(), 'CREATE') AS database_create,
              has_database_privilege($1, current_database(), 'TEMP') AS database_temporary`,
      [runtimeRole],
    );
    expect(effectiveBoundary.rows[0]).toEqual({
      schema_usage: true,
      schema_create: false,
      database_connect: true,
      database_create: false,
      database_temporary: false,
    });
    const sequencePrivileges = await migratorPool.query<{
      sequence_name: string;
      can_select: boolean;
      can_update: boolean;
      can_use: boolean;
    }>(
      `SELECT relname AS sequence_name,
              has_sequence_privilege($1, oid, 'SELECT') AS can_select,
              has_sequence_privilege($1, oid, 'UPDATE') AS can_update,
              has_sequence_privilege($1, oid, 'USAGE') AS can_use
         FROM pg_class
        WHERE relnamespace = current_schema()::regnamespace AND relkind = 'S'
        ORDER BY relname`,
      [runtimeRole],
    );
    expect(sequencePrivileges.rows).toEqual([
      {
        sequence_name: "agent_definition_audits_audit_id_seq",
        can_select: false,
        can_update: false,
        can_use: false,
      },
      {
        sequence_name: "agent_evaluation_script_verdicts_id_seq",
        can_select: false,
        can_update: false,
        can_use: false,
      },
      {
        sequence_name: "external_tool_admin_audits_audit_id_seq",
        can_select: false,
        can_update: false,
        can_use: false,
      },
    ]);
    await expect(
      runtimePool.query("CREATE TABLE forbidden_runtime_ddl(id integer)"),
    ).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtimePool.query(`CREATE SCHEMA "${schema}_forbidden"`)).rejects.toMatchObject({
      code: "42501",
    });
    const left = await createFixture("rls_left");
    const right = await createFixture("rls_right");
    const ownLockMarker = await withTenantTransaction(runtimePool, left.scope, (client) =>
      client.query(
        `UPDATE memberships SET lock_marker = false
          WHERE tenant_id = $1 AND user_id = $2`,
        [left.scope.tenantId, left.scope.userId],
      ),
    );
    expect(ownLockMarker.rowCount).toBe(1);
    await expect(
      withTenantTransaction(runtimePool, left.scope, (client) =>
        client.query(
          `UPDATE memberships SET lock_marker = true
            WHERE tenant_id = $1 AND user_id = $2`,
          [left.scope.tenantId, left.scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    const crossTenantLockMarker = await withTenantTransaction(runtimePool, left.scope, (client) =>
      client.query(
        `UPDATE memberships SET lock_marker = false
          WHERE tenant_id = $1 AND user_id = $2`,
        [right.scope.tenantId, right.scope.userId],
      ),
    );
    expect(crossTenantLockMarker.rowCount).toBe(0);
    await expect(
      withTenantTransaction(runtimePool, left.scope, (client) =>
        client.query(
          "UPDATE threads SET agent_definition_id='agent_default' WHERE tenant_id=$1 AND id=$2",
          [left.scope.tenantId, left.thread.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withTenantTransaction(runtimePool, left.scope, (client) =>
        client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
           VALUES ($1,'cross_tenant_write',$2,'越权','active',clock_timestamp(),clock_timestamp())`,
          [right.scope.tenantId, right.scope.userId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

function postgresSqlState(error: unknown): string | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    const candidate = current as { readonly code?: unknown; readonly cause?: unknown };
    if (
      typeof candidate.code === "string" &&
      /^[0-9A-Z]{5}$/.test(candidate.code) &&
      ![
        "ECONNREFUSED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ETIMEDOUT",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "ECONNRESET",
        "ECONNABORTED",
        "EPIPE",
      ].includes(candidate.code)
    ) {
      return candidate.code;
    }
    current = candidate.cause;
  }
  return undefined;
}

function itWithSqlStateDiagnostic(title: string, test: () => Promise<void>): void {
  it(title, async () => {
    try {
      await test();
    } catch (error) {
      const code = postgresSqlState(error);
      if (code !== undefined) {
        throw new Error(`PostgreSQL API Key 用例失败（SQLSTATE ${code}）`, { cause: error });
      }
      throw error;
    }
  });
}

describe("PostgreSQL API Key 隔离与集成身份", () => {
  itWithSqlStateDiagnostic("后台接入只允许平台管理员，跨 Tenant 管理与审计原子提交", async () => {
    const manager = await createFixture("integration_manager");
    const target = await createFixture("integration_target");
    const other = await createFixture("integration_other");
    const viewer = await createFixture("integration_viewer");
    const operator = await createFixture("integration_operator");
    const disabled = await createFixture("integration_disabled");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active'),($2,'viewer','active'),($3,'operator','active'),($4,'admin','disabled')",
      [manager.user.id, viewer.user.id, operator.user.id, disabled.user.id],
    );
    const actors = new Map(
      [manager, target, viewer, operator, disabled].map((item) => [
        `Bearer ${item.user.id}`,
        item.user.id,
      ]),
    );
    const cipher = new WebhookSecretCipher(
      "integration-test-webhook-root-placeholder-at-least-32-bytes",
    );
    const integrations = new PgIntegrationAdminRepository(adminControlPool, cipher);
    const { createAdminControlApiApp } = await import(
      "../../runtime-ts/apps/admin-control-api/src/app.js"
    );
    const app = createAdminControlApiApp({
      integrations,
      auth: {
        async resolve(input) {
          const id = actors.get(input.authorization ?? "");
          return id === undefined ? undefined : { userId: id };
        },
      },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    const base = `/v1/admin/control/integrations/${target.tenant.id}`;
    const alternate = `/v1/admin/control/integrations/${other.tenant.id}`;
    const headers = { authorization: `Bearer ${manager.user.id}` };
    try {
      for (const member of [target, viewer, operator, disabled]) {
        for (const [method, path, payload] of [
          ["GET", "/api-keys", undefined],
          ["POST", "/api-keys", { name: "拒绝", scopes: ["threads:read"] }],
          ["POST", "/api-keys/key_unknown/rotate", undefined],
          ["DELETE", "/api-keys/key_unknown", undefined],
          ["GET", "/webhooks", undefined],
          [
            "POST",
            "/webhooks",
            { name: "拒绝", endpointUrl: "https://1.1.1.1/events", eventTypes: ["run.succeeded"] },
          ],
          ["POST", "/webhooks/wh_unknown/rotate-secret", undefined],
          ["POST", "/webhooks/wh_unknown/disable", undefined],
          ["DELETE", "/webhooks/wh_unknown", undefined],
        ] as const) {
          const response = await app.inject({
            method,
            url: base + path,
            headers: { authorization: `Bearer ${member.user.id}` },
            ...(payload === undefined ? {} : { payload }),
          });
          expect(response.statusCode).toBe(401);
        }
      }
      expect((await app.inject({ method: "GET", url: `${base}/api-keys` })).statusCode).toBe(401);
      const created = await app.inject({
        method: "POST",
        url: `${base}/api-keys`,
        headers,
        payload: {
          name: "后台集成",
          scopes: ["threads:read", "runs:create"],
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      });
      expect(created.statusCode).toBe(200);
      const { key, token } = created.json().data;
      expect(typeof token === "string" && token.startsWith("hoox_sk_")).toBe(true);
      expect(created.headers["cache-control"]).toContain("no-store");
      expect(key.integrationUserId).toBeUndefined();
      const authentication = new PgApiKeyRepository(runtimePool);
      const principal = await authentication.authenticateKey({
        token,
        now: new Date().toISOString(),
      });
      expect(principal?.tenantId).toBe(target.tenant.id);
      const listed = await app.inject({ method: "GET", url: `${base}/api-keys`, headers });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data.items.map((item: { id: string }) => item.id)).toContain(key.id);
      expect(listed.body.includes(token)).toBe(false);
      const foreign = await app.inject({ method: "GET", url: `${alternate}/api-keys`, headers });
      expect(foreign.json().data.items).toEqual([]);
      for (const [method, path] of [
        ["POST", `/api-keys/${key.id}/rotate`],
        ["DELETE", `/api-keys/${key.id}`],
      ] as const) {
        expect((await app.inject({ method, url: alternate + path, headers })).statusCode).toBe(404);
      }
      const rotated = await app.inject({
        method: "POST",
        url: `${base}/api-keys/${key.id}/rotate`,
        headers,
      });
      expect(rotated.statusCode).toBe(200);
      const newToken = rotated.json().data.token;
      expect(newToken !== token).toBe(true);
      expect(
        await authentication.authenticateKey({ token, now: new Date().toISOString() }),
      ).toBeUndefined();
      expect(
        (await authentication.authenticateKey({ token: newToken, now: new Date().toISOString() }))
          ?.userId,
      ).toBe(principal?.userId);
      expect(rotated.json().data.key.expiresAt).toBe(key.expiresAt);
      const revoked = await app.inject({
        method: "DELETE",
        url: `${base}/api-keys/${key.id}`,
        headers,
      });
      expect(revoked.statusCode).toBe(200);
      expect(
        await authentication.authenticateKey({ token: newToken, now: new Date().toISOString() }),
      ).toBeUndefined();
      expect(
        (await app.inject({ method: "POST", url: `${base}/api-keys/${key.id}/rotate`, headers }))
          .statusCode,
      ).toBe(404);
      const membership = await withTenantTransaction(migratorPool, target.scope, (client) =>
        client.query("SELECT status FROM memberships WHERE tenant_id=$1 AND user_id=$2", [
          target.tenant.id,
          principal?.userId,
        ]),
      );
      expect(membership.rows[0]?.status).toBe("revoked");

      const registered = await app.inject({
        method: "POST",
        url: `${base}/webhooks`,
        headers,
        payload: {
          name: "业务回调",
          endpointUrl: "https://1.1.1.1/events",
          eventTypes: ["run.succeeded", "artifact.published"],
        },
      });
      expect(registered.statusCode).toBe(200);
      const { webhook, secret } = registered.json().data;
      const subscriptions = await app.inject({ method: "GET", url: `${base}/webhooks`, headers });
      expect(subscriptions.statusCode).toBe(200);
      expect(subscriptions.body.includes(secret)).toBe(false);
      expect(
        (await app.inject({ method: "GET", url: `${alternate}/webhooks`, headers })).json().data
          .items,
      ).toEqual([]);
      for (const [method, path] of [
        ["POST", `/webhooks/${webhook.id}/rotate-secret`],
        ["POST", `/webhooks/${webhook.id}/disable`],
        ["DELETE", `/webhooks/${webhook.id}`],
      ] as const) {
        expect((await app.inject({ method, url: alternate + path, headers })).statusCode).toBe(404);
      }
      const changed = await app.inject({
        method: "POST",
        url: `${base}/webhooks/${webhook.id}/rotate-secret`,
        headers,
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().data.secret !== secret).toBe(true);
      const stored = await administrativePool.query(
        `SELECT secret_ciphertext FROM "${schema}".tenant_webhooks WHERE tenant_id=$1 AND id=$2`,
        [target.tenant.id, webhook.id],
      );
      expect(
        cipher.decrypt(target.tenant.id, webhook.id, stored.rows[0]?.secret_ciphertext) ===
          changed.json().data.secret,
      ).toBe(true);
      const stopped = await app.inject({
        method: "POST",
        url: `${base}/webhooks/${webhook.id}/disable`,
        headers,
      });
      expect(stopped.statusCode).toBe(200);
      expect(stopped.json().data.webhook.disabledReason).toBe("disabled_by_owner");
      expect(
        (await app.inject({ method: "DELETE", url: `${base}/webhooks/${webhook.id}`, headers }))
          .statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "GET", url: `${base}/webhooks`, headers })).json().data.items,
      ).toEqual([]);
      expect(
        (
          await app.inject({
            method: "POST",
            url: `${base}/webhooks/${webhook.id}/rotate-secret`,
            headers,
          })
        ).statusCode,
      ).toBe(404);

      const audits = await migratorPool.query(
        "SELECT actor_user_id,tenant_id,action,object_id FROM integration_admin_audits WHERE tenant_id=$1 ORDER BY occurred_at,id",
        [target.tenant.id],
      );
      const writes = audits.rows.filter((row) => !row.action.endsWith(".list"));
      expect(writes.map((row) => row.action)).toEqual([
        "api_key.create",
        "api_key.rotate",
        "api_key.revoke",
        "webhook.create",
        "webhook.rotate",
        "webhook.disable",
        "webhook.delete",
      ]);
      expect(writes.every((row) => row.actor_user_id === manager.user.id)).toBe(true);
      expect(
        JSON.stringify(audits.rows).includes(token) || JSON.stringify(audits.rows).includes(secret),
      ).toBe(false);
      expect(
        (
          await migratorPool.query(
            "SELECT count(*)::int AS count FROM integration_admin_audits WHERE actor_user_id=ANY($1::text[])",
            [[target.user.id, viewer.user.id, operator.user.id, disabled.user.id]],
          )
        ).rows[0]?.count,
      ).toBe(0);
    } finally {
      await app.close();
    }
  });

  itWithSqlStateDiagnostic(
    "Admin Control 的集成授权限制列与 Tenant，审计失败回滚创建",
    async () => {
      const manager = await createFixture("integration_acl_manager");
      const target = await createFixture("integration_acl_target");
      const other = await createFixture("integration_acl_other");
      await migratorPool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
        [manager.user.id],
      );
      const integrations = new PgIntegrationAdminRepository(adminControlPool);
      const created = await integrations.createKey(manager.user.id, target.tenant.id, {
        name: "列级权限",
        scopes: ["threads:read"],
      });
      await withTransaction(adminControlPool, async (client) => {
        await client.query(
          "SELECT set_config('app.user_id',$1,true),set_config('app.integration_admin_user_id',$1,true),set_config('app.tenant_id',$2,true)",
          [manager.user.id, target.tenant.id],
        );
        expect((await client.query("SELECT id FROM tenants")).rows).toEqual([
          { id: target.tenant.id },
        ]);
        expect(
          (await client.query("SELECT id FROM api_keys WHERE tenant_id=$1", [other.tenant.id]))
            .rows,
        ).toHaveLength(0);
        expect(
          (
            await client.query(
              "UPDATE memberships SET status='revoked' WHERE tenant_id=$1 AND user_id=$2",
              [target.tenant.id, target.user.id],
            )
          ).rowCount,
        ).toBe(0);
      });
      for (const sql of [
        "SELECT * FROM tenants",
        "SELECT * FROM app_users",
        "SELECT * FROM memberships",
        "SELECT id FROM threads",
        "SELECT id FROM runs",
        "SELECT id FROM webhook_outbox",
        "SELECT secret_ciphertext FROM tenant_webhooks",
        "UPDATE api_keys SET scopes=ARRAY['runs:create']",
        "UPDATE tenant_webhooks SET endpoint_url='https://1.1.1.1/'",
      ]) {
        await expect(adminControlPool.query(sql)).rejects.toMatchObject({ code: "42501" });
      }
      await migratorPool.query(
        `REVOKE INSERT ON integration_admin_audits FROM "${adminControlRole}"`,
      );
      try {
        await expect(
          integrations.createKey(manager.user.id, target.tenant.id, {
            name: "必须回滚",
            scopes: ["threads:read"],
          }),
        ).rejects.toBeDefined();
      } finally {
        await migratorPool.query(
          `GRANT INSERT ON integration_admin_audits TO "${adminControlRole}"`,
        );
      }
      expect(
        (await integrations.listKeys(manager.user.id, target.tenant.id)).map((key) => key.id),
      ).toEqual([created.key.id]);
      const orphan = await withTenantTransaction(migratorPool, target.scope, (client) =>
        client.query(
          "SELECT count(*)::int AS count FROM memberships m JOIN app_users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND u.kind='integration'",
          [target.tenant.id],
        ),
      );
      expect(orphan.rows[0]?.count).toBe(1);
    },
  );
  itWithSqlStateDiagnostic(
    "仅持久化哈希，按 Tenant 隔离并在吊销后同步禁用集成 Membership",
    async () => {
      const owner = await createFixture("api_key_owner");
      const other = await createFixture("api_key_other");
      const repository = new PgApiKeyRepository(runtimePool);
      const token = createApiKeyToken();
      const key = await repository.create({
        scope: owner.scope,
        createdBy: owner.user.id,
        keyHash: hashApiKey(token),
        prefix: token.slice(0, 12),
        name: "集成测试",
        scopes: ["threads:read", "runs:read"],
        now: timestamp(10),
      });

      expect((await repository.list(other.scope)).map((item) => item.id)).toEqual([]);
      const principal = await repository.authenticateKey({ token, now: timestamp(11) });
      expect(principal).toMatchObject({
        tenantId: owner.scope.tenantId,
        userId: key.integrationUserId,
      });
      const integration = await repositories.tenants.get({
        tenantId: owner.scope.tenantId,
        userId: userId(key.integrationUserId),
      });
      expect(integration?.membership.role).toBe("member");

      const raw = await withTenantTransaction(migratorPool, owner.scope, (client) =>
        client.query<{
          key_hash: Buffer;
          kind: string;
          last_used_at: Date | null;
        }>(
          "SELECT k.key_hash, k.last_used_at, u.kind FROM api_keys k JOIN app_users u ON u.id = k.integration_user_id WHERE k.tenant_id = $1 AND k.id = $2",
          [owner.scope.tenantId, key.id],
        ),
      );
      expect(raw.rows[0]?.key_hash.equals(hashApiKey(token))).toBe(true);
      expect(raw.rows[0]?.key_hash.equals(Buffer.from(token))).toBe(false);
      expect(raw.rows[0]?.last_used_at).not.toBeNull();
      expect(raw.rows[0]?.kind).toBe("integration");

      await repository.revoke(owner.scope, key.id, timestamp(12));
      const clearRevocation = await withTenantTransaction(runtimePool, owner.scope, (client) =>
        client.query("UPDATE api_keys SET revoked_at = NULL WHERE tenant_id = $1 AND id = $2", [
          owner.scope.tenantId,
          key.id,
        ]),
      );
      expect(clearRevocation.rowCount).toBe(0);
      const restoreMembership = await withTenantTransaction(
        runtimePool,
        { ...owner.scope, userId: key.integrationUserId },
        (client) =>
          client.query(
            "UPDATE memberships SET status = 'active' WHERE tenant_id = $1 AND user_id = $2",
            [owner.scope.tenantId, key.integrationUserId],
          ),
      );
      expect(restoreMembership.rowCount).toBe(0);
      expect(
        (await repository.list(owner.scope)).find((item) => item.id === key.id)?.revokedAt,
      ).toBe(timestamp(12));
      expect(await repository.authenticateKey({ token, now: timestamp(13) })).toBeUndefined();
      expect(
        await repositories.tenants.get({
          tenantId: owner.scope.tenantId,
          userId: userId(key.integrationUserId),
        }),
      ).toBeUndefined();
    },
  );

  itWithSqlStateDiagnostic("Runtime 不能直接撤销人类成员 Membership", async () => {
    const owner = await createFixture("api_key_human_guard");
    const humanId = userId("user_api_key_human_guard_member");
    await withTenantTransaction(
      migratorPool,
      { tenantId: owner.scope.tenantId, userId: humanId },
      async (client) => {
        await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, $2)", [
          humanId,
          timestamp(10),
        ]);
        await client.query(
          "INSERT INTO memberships(tenant_id, id, user_id, role, status, created_at) VALUES ($1, $2, $3, 'member', 'active', $4)",
          [owner.scope.tenantId, "mem_api_key_human_guard", humanId, timestamp(10)],
        );
      },
    );

    // FOR SHARE/UPDATE 会施加 UPDATE 策略的 USING；人类成员的授权加锁与 lock_marker
    // 自更新必须仍然命中，否则 Thread 创建、归档等主路径会退化为 not_authorized。
    const humanScope = { tenantId: owner.scope.tenantId, userId: humanId };
    const locked = await withTenantTransaction(runtimePool, humanScope, (client) =>
      client.query<{ status: string }>(
        "SELECT status FROM memberships WHERE tenant_id = $1 AND user_id = $2 FOR SHARE",
        [owner.scope.tenantId, humanId],
      ),
    );
    expect(locked.rows.map((row) => row.status)).toEqual(["active"]);
    const markerTouch = await withTenantTransaction(runtimePool, humanScope, (client) =>
      client.query(
        "UPDATE memberships SET lock_marker = lock_marker WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'",
        [owner.scope.tenantId, humanId],
      ),
    );
    expect(markerTouch.rowCount).toBe(1);

    await expect(
      withTenantTransaction(runtimePool, owner.scope, (client) =>
        client.query(
          "UPDATE memberships SET status = 'revoked' WHERE tenant_id = $1 AND user_id = $2",
          [owner.scope.tenantId, humanId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    const unchanged = await withTenantTransaction(migratorPool, owner.scope, (client) =>
      client.query<{ status: string }>(
        "SELECT status FROM memberships WHERE tenant_id = $1 AND user_id = $2",
        [owner.scope.tenantId, humanId],
      ),
    );
    expect(unchanged.rows[0]?.status).toBe("active");
  });

  it("到期的 Key 无法认证", async () => {
    const owner = await createFixture("api_key_expired");
    const repository = new PgApiKeyRepository(runtimePool);
    const token = createApiKeyToken();
    await repository.create({
      scope: owner.scope,
      createdBy: owner.user.id,
      keyHash: hashApiKey(token),
      prefix: token.slice(0, 12),
      name: "过期测试",
      scopes: ["threads:read"],
      now: "2000-01-01T00:00:00.000Z",
      expiresAt: "2001-01-01T00:00:00.000Z",
    });
    expect(await repository.authenticateKey({ token, now: timestamp(14) })).toBeUndefined();
  });

  it("团队名称数据库约束按去首尾空白后的 1 到 200 个字符执行", async () => {
    const creatorId = userId("user_team_name_guard");
    const accepted = tenantId("tenant_team_name_boundary");
    const rejected = tenantId("tenant_team_name_overflow");
    await withTenantTransaction(
      runtimePool,
      { tenantId: accepted, userId: creatorId },
      async (client) => {
        await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, $2)", [
          creatorId,
          timestamp(0),
        ]);
        await client.query(
          "INSERT INTO tenants(id,kind,display_name,created_by_user_id,created_at) VALUES ($1,'team',$2,$3,$4)",
          [accepted, "团".repeat(200), creatorId, timestamp(0)],
        );
      },
    );
    await expect(
      withTenantTransaction(runtimePool, { tenantId: rejected, userId: creatorId }, (client) =>
        client.query(
          "INSERT INTO tenants(id,kind,display_name,created_by_user_id,created_at) VALUES ($1,'team',$2,$3,$4)",
          [rejected, "团".repeat(201), creatorId, timestamp(0)],
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("PostgreSQL Repository 与并发条件", () => {
  it("双方 Membership 活动时可恢复不同 Tenant/Thread 创建者", async () => {
    const teamTenantId = tenantId("tenant_team_mapping");
    const tenantCreatorId = userId("user_team_creator");
    const threadCreatorId = userId("user_thread_creator");
    await withTenantTransaction(
      runtimePool,
      { tenantId: teamTenantId, userId: tenantCreatorId },
      async (client) => {
        await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, $2)", [
          tenantCreatorId,
          timestamp(0),
        ]);
        await client.query(
          `INSERT INTO tenants(id,kind,display_name,created_by_user_id,created_at)
           VALUES ($1,'team','映射测试团队',$2,$3)`,
          [teamTenantId, tenantCreatorId, timestamp(0)],
        );
        await client.query(
          `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
           VALUES ($1,'membership_team_creator',$2,'owner','active',$3)`,
          [teamTenantId, tenantCreatorId, timestamp(0)],
        );
      },
    );
    await withTenantTransaction(
      runtimePool,
      { tenantId: teamTenantId, userId: threadCreatorId },
      async (client) => {
        await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, $2)", [
          threadCreatorId,
          timestamp(1),
        ]);
        await client.query(
          `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
           VALUES ($1,'membership_thread_creator',$2,'member','active',$3)`,
          [teamTenantId, threadCreatorId, timestamp(1)],
        );
        await client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
           VALUES ($1,'thread_team_mapping',$2,'团队任务','active',$3,$3)`,
          [teamTenantId, threadCreatorId, timestamp(2)],
        );
      },
    );
    const restored = await repositories.threads.get(
      { tenantId: teamTenantId, userId: threadCreatorId },
      threadId("thread_team_mapping"),
    );
    expect(restored?.entity).toMatchObject({
      tenantId: teamTenantId,
      createdByUserId: threadCreatorId,
      title: "团队任务",
    });
  });

  it("TenantScope 让跨租户实体不可见", async () => {
    const left = await createFixture("scope_left");
    const right = await createFixture("scope_right");
    expect(await repositories.threads.get(left.scope, right.thread.id)).toBeUndefined();
    expect(await repositories.runs.get(left.scope, right.run.id)).toBeUndefined();
    expect(await repositories.workspaces.getById(left.scope, right.workspace.id)).toBeUndefined();
    expect((await repositories.workspaces.getById(right.scope, right.workspace.id))?.id).toBe(
      right.workspace.id,
    );
  });

  it("相同时间戳和 version 的 Thread/Run CAS 都只有一个更新成功", async () => {
    const threadFixture = await createFixture("thread_version");
    const archived = archiveThread(threadFixture.thread, timestamp(10));
    const threadResults = await Promise.all([
      repositories.threads.update(threadFixture.scope, archived, 0n),
      repositories.threads.update(threadFixture.scope, archived, 0n),
    ]);
    expect(threadResults.map((result) => result.outcome).sort()).toEqual(["conflict", "updated"]);
    expect(
      (await repositories.threads.get(threadFixture.scope, threadFixture.thread.id))?.version,
    ).toBe(1n);

    const runFixture = await createFixture("run_version");
    const waiting = transitionRun(runFixture.run, "waiting", timestamp(10));
    const runResults = await Promise.all([
      repositories.runs.update(runFixture.scope, waiting, 0n),
      repositories.runs.update(runFixture.scope, waiting, 0n),
    ]);
    expect(runResults.map((result) => result.outcome).sort()).toEqual(["conflict", "updated"]);
    expect((await repositories.runs.get(runFixture.scope, runFixture.run.id))?.version).toBe(1n);
  });

  it("Run 更新拒绝合法 wrong-parent 碰撞 id，并保持数据库真实父级", async () => {
    const fixture = await createFixture("run_wrong_parent");
    const otherThread = createThread({
      id: threadId("thread_run_wrong_parent_other"),
      tenant: fixture.tenant,
      user: fixture.user,
      membership: fixture.membership,
      title: "另一个合法任务",
      now: timestamp(8),
    });
    expect(await repositories.threads.create(fixture.scope, otherThread)).toMatchObject({
      outcome: "created",
    });
    const collidingQueued = createRun({
      id: fixture.run.id,
      thread: otherThread,
      now: timestamp(9),
    });
    const collidingRunning = transitionRun(collidingQueued, "running", timestamp(10));
    const collidingWaiting = transitionRun(collidingRunning, "waiting", timestamp(11));
    expect(await repositories.runs.update(fixture.scope, collidingWaiting, 0n)).toEqual({
      outcome: "conflict",
    });
    const stored = await repositories.runs.get(fixture.scope, fixture.run.id);
    expect(stored).toMatchObject({
      version: 0n,
      entity: { threadId: fixture.thread.id, status: "running" },
    });
  });

  it("真实父 Thread 归档与 Run 更新按 Thread→Run 固定锁序完成", async () => {
    const fixture = await createFixture("run_archive_race");
    const archived = archiveThread(fixture.thread, timestamp(12));
    const waiting = transitionRun(fixture.run, "waiting", timestamp(12));
    const [archiveResult, runResult] = await Promise.all([
      repositories.threads.update(fixture.scope, archived, 0n),
      repositories.runs.update(fixture.scope, waiting, 0n),
    ]);
    expect(archiveResult.outcome).toBe("updated");
    expect(runResult.outcome).toBe("updated");
    expect((await repositories.runs.get(fixture.scope, fixture.run.id))?.entity).toMatchObject({
      threadId: fixture.thread.id,
      status: "waiting",
    });
  });

  it("Thread 归档后拒绝创建 Run 和 Workspace", async () => {
    const fixture = await createFixture("archived_parent");
    const archived = archiveThread(fixture.thread, timestamp(12));
    expect(await repositories.threads.update(fixture.scope, archived, 0n)).toMatchObject({
      outcome: "updated",
    });
    const queued = createRun({
      id: runId("run_after_archive"),
      thread: fixture.thread,
      now: timestamp(13),
    });
    expect(await repositories.runs.create(fixture.scope, queued)).toEqual({ outcome: "conflict" });
    const workspace = createWorkspace({
      id: workspaceId("workspace_after_archive"),
      thread: fixture.thread,
      now: timestamp(13),
    });
    expect(await repositories.workspaces.create(fixture.scope, workspace)).toEqual({
      outcome: "conflict",
    });
  });

  it("Thread 归档与 Run 创建竞态按父行锁串行化", async () => {
    const fixture = await createFixture("archive_race");
    const archived = archiveThread(fixture.thread, timestamp(19));
    const candidate = createRun({
      id: runId("run_archive_race_candidate"),
      thread: fixture.thread,
      now: timestamp(19),
    });
    const [archiveResult, createResult] = await Promise.all([
      repositories.threads.update(fixture.scope, archived, 0n),
      repositories.runs.create(fixture.scope, candidate),
    ]);
    expect(archiveResult.outcome).toBe("updated");
    expect(["created", "conflict"]).toContain(createResult.outcome);
    expect((await repositories.threads.get(fixture.scope, fixture.thread.id))?.entity.status).toBe(
      "archived",
    );
  });

  it("Run 终态后拒绝 Lease、Revision 与 Release", async () => {
    const beforeLease = await createFixture("terminal_before_lease");
    const failed = transitionRun(beforeLease.run, "failed", timestamp(14));
    expect(await repositories.runs.update(beforeLease.scope, failed, 0n)).toMatchObject({
      outcome: "updated",
    });
    const staleLease = leasedWorkspace(beforeLease, beforeLease.workspace, {
      epoch: 1,
      expiresAt: timestamp(50),
      now: timestamp(15),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(
        beforeLease.writeScope,
        beforeLease.workspace,
        staleLease,
      ),
    ).toEqual({ outcome: "lease_lost" });

    const afterLease = await createFixture("terminal_after_lease");
    const leased = await acquireLease(afterLease);
    const failedAfterLease = transitionRun(afterLease.run, "failed", timestamp(16));
    expect(await repositories.runs.update(afterLease.scope, failedAfterLease, 0n)).toMatchObject({
      outcome: "updated",
    });
    const revision = revisionCommit(afterLease, leased, {
      revisionId: "revision_terminal",
      objectKey: "terminal/revision.tar.zst",
      digest: sha256Digest("c".repeat(64)),
      now: timestamp(17),
    });
    expect(await repositories.workspaces.commitRevision(afterLease.writeScope, revision)).toEqual({
      outcome: "lease_lost",
    });
    const released = releasedWorkspace(afterLease, leased, timestamp(18));
    expect(
      await repositories.workspaces.compareAndSetLease(afterLease.writeScope, leased, released),
    ).toEqual({ outcome: "lease_lost" });
  });

  it("Run 终态与 Revision 提交竞态按 Run 行锁串行化", async () => {
    const fixture = await createFixture("run_revision_race");
    const leased = await acquireLease(fixture);
    const revision = revisionCommit(fixture, leased, {
      revisionId: "revision_run_race",
      objectKey: "race/revision.tar.zst",
      digest: sha256Digest("d".repeat(64)),
      now: timestamp(20),
    });
    const failed = transitionRun(fixture.run, "failed", timestamp(20));
    const [runResult, revisionResult] = await Promise.all([
      repositories.runs.update(fixture.scope, failed, 0n),
      repositories.workspaces.commitRevision(fixture.writeScope, revision),
    ]);
    expect(runResult.outcome).toBe("updated");
    expect(["committed", "lease_lost"]).toContain(revisionResult.outcome);
  });

  it("相同 parent/revision/epoch 并发提交恰好一个成功", async () => {
    const fixture = await createFixture("revision_cas");
    const leased = await acquireLease(fixture);
    const commands = ["left", "right"].map((side) =>
      revisionCommit(fixture, leased, {
        revisionId: `revision_${side}`,
        objectKey: `revision/${side}.tar.zst`,
        digest: sha256Digest(side === "left" ? "a".repeat(64) : "b".repeat(64)),
        now: timestamp(18),
      }),
    );
    const [left, right] = commands;
    if (left === undefined || right === undefined) throw new Error("测试命令构造失败");
    const outcomes = await Promise.all([
      repositories.workspaces.commitRevision(fixture.writeScope, left),
      repositories.workspaces.commitRevision(fixture.writeScope, right),
    ]);
    expect(outcomes.map((result) => result.outcome).sort()).toEqual([
      "committed",
      "revision_conflict",
    ]);
    const rows = await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM workspace_revisions WHERE workspace_id = $1",
        [fixture.workspace.id],
      ),
    );
    expect(rows.rows[0]?.count).toBe("1");
    await expect(
      withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
        client.query(
          "UPDATE workspace_revisions SET object_key = 'forbidden' WHERE workspace_id = $1",
          [fixture.workspace.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
        client.query("DELETE FROM workspace_revisions WHERE workspace_id = $1", [
          fixture.workspace.id,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("数据库时钟拒绝过期、错误 root Run 和错误 epoch", async () => {
    const fixture = await createFixture("lease_checks");
    const leased = await acquireLease(fixture);
    const renewal = leasedWorkspace(fixture, leased, {
      epoch: 1,
      expiresAt: timestamp(55),
      now: timestamp(6),
    });
    await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query(
        "UPDATE workspace_write_leases SET expires_at = clock_timestamp() - interval '1 second' WHERE workspace_id = $1",
        [fixture.workspace.id],
      ),
    );
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, leased, renewal),
    ).toEqual({ outcome: "lease_lost" });
    expect(
      await repositories.workspaces.compareAndSetLease(
        { tenantId: fixture.scope.tenantId, rootRunId: runId("wrong_root") },
        leased,
        renewal,
      ),
    ).toEqual({ outcome: "lease_lost" });
    await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query("UPDATE workspace_write_leases SET epoch = 2 WHERE workspace_id = $1", [
        fixture.workspace.id,
      ]),
    );
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, leased, renewal),
    ).toEqual({ outcome: "lease_lost" });
  });

  it("工作区写租约取得时拒绝已经过期的到期时间", async () => {
    const fixture = await createFixture("lease_past_expiry");
    const expired = leasedWorkspace(fixture, fixture.workspace, {
      epoch: 1,
      expiresAt: isoTimestamp("2020-01-01T00:00:00.000Z"),
      now: timestamp(5),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(
        fixture.writeScope,
        fixture.workspace,
        expired,
      ),
    ).toEqual({ outcome: "lease_lost" });
    const rows = await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM workspace_write_leases WHERE workspace_id = $1",
        [fixture.workspace.id],
      ),
    );
    expect(rows.rows[0]?.count).toBe("0");
  });

  it("工作区写租约：有效租约拒绝并发取得，续期与释放按 epoch 生效，过期后由新 epoch 接管", async () => {
    const fixture = await createFixture("lease_lifecycle");
    const leased = await acquireLease(fixture);
    const contender = leasedWorkspace(fixture, leased, {
      epoch: 2,
      expiresAt: timestamp(59),
      now: timestamp(7),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, leased, contender),
    ).toEqual({ outcome: "lease_lost" });

    const renewed = leasedWorkspace(fixture, leased, {
      epoch: 1,
      expiresAt: timestamp(55),
      now: timestamp(8),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, leased, renewed),
    ).toEqual({ outcome: "committed" });

    const released = releasedWorkspace(fixture, renewed, timestamp(9));
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, renewed, released),
    ).toEqual({ outcome: "committed" });
    const afterRelease = await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query<{ leases: string; epoch: string }>(
        `SELECT (SELECT count(*) FROM workspace_write_leases WHERE workspace_id = $1)::text AS leases,
                lease_epoch::text AS epoch
           FROM workspaces WHERE id = $1`,
        [fixture.workspace.id],
      ),
    );
    expect(afterRelease.rows[0]).toEqual({ leases: "0", epoch: "1" });

    const reacquired = leasedWorkspace(fixture, released, {
      epoch: 2,
      expiresAt: timestamp(58),
      now: timestamp(10),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, released, reacquired),
    ).toEqual({ outcome: "committed" });

    await withTenantTransaction(runtimePool, fixture.writeScope, (client) =>
      client.query(
        "UPDATE workspace_write_leases SET expires_at = clock_timestamp() - interval '1 second' WHERE workspace_id = $1",
        [fixture.workspace.id],
      ),
    );
    const takeover = leasedWorkspace(fixture, reacquired, {
      epoch: 3,
      expiresAt: timestamp(57),
      now: timestamp(11),
    });
    expect(
      await repositories.workspaces.compareAndSetLease(fixture.writeScope, reacquired, takeover),
    ).toEqual({ outcome: "committed" });
  });

  it("工作区版本提交要求持有未过期且 epoch 匹配的写租约", async () => {
    const epochFixture = await createFixture("revision_epoch_mismatch");
    const epochLeased = await acquireLease(epochFixture);
    const staleEpoch = revisionCommit(epochFixture, epochLeased, {
      revisionId: "revision_stale_epoch",
      objectKey: "revision/stale-epoch.tar.zst",
      digest: sha256Digest("e".repeat(64)),
      now: timestamp(19),
    });
    await withTenantTransaction(runtimePool, epochFixture.writeScope, (client) =>
      client.query("UPDATE workspace_write_leases SET epoch = 2 WHERE workspace_id = $1", [
        epochFixture.workspace.id,
      ]),
    );
    expect(
      await repositories.workspaces.commitRevision(epochFixture.writeScope, staleEpoch),
    ).toEqual({ outcome: "lease_lost" });

    const expiredFixture = await createFixture("revision_expired_lease");
    const expiredLeased = await acquireLease(expiredFixture);
    const expired = revisionCommit(expiredFixture, expiredLeased, {
      revisionId: "revision_expired_lease",
      objectKey: "revision/expired-lease.tar.zst",
      digest: sha256Digest("f".repeat(64)),
      now: timestamp(19),
    });
    await withTenantTransaction(runtimePool, expiredFixture.writeScope, (client) =>
      client.query(
        "UPDATE workspace_write_leases SET expires_at = clock_timestamp() - interval '1 second' WHERE workspace_id = $1",
        [expiredFixture.workspace.id],
      ),
    );
    expect(
      await repositories.workspaces.commitRevision(expiredFixture.writeScope, expired),
    ).toEqual({ outcome: "lease_lost" });
    const committedRows = await withTenantTransaction(
      runtimePool,
      expiredFixture.writeScope,
      (client) =>
        client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM workspace_revisions WHERE workspace_id = $1",
          [expiredFixture.workspace.id],
        ),
    );
    expect(committedRows.rows[0]?.count).toBe("0");
  });

  it("事务中途失败完整回滚", async () => {
    const fixture = await createFixture("rollback");
    await expect(
      withTenantTransaction(runtimePool, fixture.scope, async (client) => {
        await client.query("UPDATE threads SET title = '不应提交' WHERE id = $1", [
          fixture.thread.id,
        ]);
        throw new Error("注入事务失败");
      }),
    ).rejects.toThrow("注入事务失败");
    expect((await repositories.threads.get(fixture.scope, fixture.thread.id))?.entity.title).toBe(
      fixture.thread.title,
    );
  });
});

describe("PostgreSQL Run 压缩参数快照", () => {
  const deploymentSettings = {
    softLimitPercent: 80,
    targetPercent: 55,
    recentUserTokens: 4096,
    maxOutputTokens: 4096,
    timeoutMs: 60_000,
  };

  it("无后台模型时并发首次解析只固化一个部署版本，跨租户不可见且 Runtime 不可改删", async () => {
    const { PgRunCompactionSettingsRepository } = await import(
      "../../runtime-ts/packages/persistence/src/pg-run-compaction-settings.js"
    );
    const first = await createFixture("compaction_snapshot_a");
    const second = await createFixture("compaction_snapshot_b");
    const input = { tenantId: first.scope.tenantId, runId: first.run.id, deploymentSettings };
    const otherDeployment = { ...deploymentSettings, targetPercent: 60, maxOutputTokens: 2048 };
    const results = await Promise.all([
      new PgRunCompactionSettingsRepository(runtimePool).resolveForRun(input),
      new PgRunCompactionSettingsRepository(runtimePool).resolveForRun({
        ...input,
        deploymentSettings: otherDeployment,
      }),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect([deploymentSettings, otherDeployment]).toContainEqual(results[0]);
    await expect(
      new PgRunCompactionSettingsRepository(runtimePool).resolveForRun({
        ...input,
        deploymentSettings: { ...deploymentSettings, maxOutputTokens: 512 },
      }),
    ).resolves.toEqual(results[0]);
    const invisible = await withTenantTransaction(runtimePool, second.scope, (client) =>
      client.query("SELECT run_id FROM run_compaction_settings_snapshots WHERE run_id=$1", [
        first.run.id,
      ]),
    );
    expect(invisible.rows).toEqual([]);
    await expect(
      withTenantTransaction(runtimePool, second.scope, (client) =>
        client.query(
          `INSERT INTO run_compaction_settings_snapshots(
             tenant_id,run_id,soft_limit_percent,target_percent,recent_user_tokens,max_output_tokens,timeout_ms
           ) VALUES($1,$2,80,55,4096,4096,60000)`,
          [first.scope.tenantId, first.run.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    for (const sql of [
      "UPDATE run_compaction_settings_snapshots SET target_percent=50 WHERE run_id=$1",
      "DELETE FROM run_compaction_settings_snapshots WHERE run_id=$1",
    ]) {
      await expect(
        withTenantTransaction(runtimePool, first.scope, (client) =>
          client.query(sql, [first.run.id]),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    }
    await expect(
      adminControlPool.query("SELECT run_id FROM run_compaction_settings_snapshots"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("升级恢复旧 Run 继承已固定的运行参数引用，新 Run 仍只使用部署值", async () => {
    const { PgRunCompactionSettingsRepository } = await import(
      "../../runtime-ts/packages/persistence/src/pg-run-compaction-settings.js"
    );
    const legacy = await createFixture("compaction_snapshot_legacy");
    const fresh = await createFixture("compaction_snapshot_fresh");
    const legacySettings = {
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 85,
      compactionTargetPercent: 60,
      compactionRecentUserTokens: 16_000,
      compactionMaxOutputTokens: 2048,
      compactionTimeoutMs: 30_000,
    };
    const legacyModel = {
      providerKey: "compaction-legacy",
      displayName: "历史压缩模型",
      protocol: "openai-completions",
      baseUrl: "https://model.example.invalid/v1",
      secretRef: "deployment:model",
      defaultModelId: "legacy-model",
      models: [
        {
          id: "legacy-model",
          name: "历史模型",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 8192,
        },
      ],
    };
    await migratorPool.query(
      `INSERT INTO admin_control_config_revisions(object_kind,object_key,revision,configuration,configuration_digest,created_by)
       VALUES('model_provider','compaction-legacy',100059,$1,$4,$3),
             ('runtime_settings','global',100059,$2,$5,$3)`,
      [
        JSON.stringify(legacyModel),
        JSON.stringify(legacySettings),
        legacy.user.id,
        "a".repeat(64),
        "b".repeat(64),
      ],
    );
    await migratorPool.query(
      `INSERT INTO run_runtime_config_snapshots(
         tenant_id,run_id,generation,model_object_key,model_revision,
         runtime_settings_object_kind,runtime_settings_object_key,runtime_settings_revision
       ) VALUES($1,$2,1,'compaction-legacy',100059,'runtime_settings','global',100059)`,
      [legacy.scope.tenantId, legacy.run.id],
    );
    const repository = new PgRunCompactionSettingsRepository(runtimePool);
    await expect(
      repository.resolveForRun({
        tenantId: legacy.scope.tenantId,
        runId: legacy.run.id,
        deploymentSettings,
      }),
    ).resolves.toEqual({
      softLimitPercent: 85,
      targetPercent: 60,
      recentUserTokens: 16_000,
      maxOutputTokens: 2048,
      timeoutMs: 30_000,
    });
    await expect(
      repository.resolveForRun({
        tenantId: fresh.scope.tenantId,
        runId: fresh.run.id,
        deploymentSettings,
      }),
    ).resolves.toEqual(deploymentSettings);
  });

  it("后台运行设置独立保存并热读取，新 Run 生效且旧 Run 保持快照", async () => {
    const { PgRunCompactionSettingsRepository } = await import(
      "../../runtime-ts/packages/persistence/src/pg-run-compaction-settings.js"
    );
    const first = await createFixture("runtime_live_first");
    const second = await createFixture("runtime_live_second");
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [first.user.id],
    );
    const cipher = new ModelProviderCredentialCipher(
      "integration-live-settings-root-at-least-32-bytes",
    );
    const repository = new PgAdminControlRepository(adminControlPool, cipher);
    const service = new AdminControlService(
      repository,
      repository,
      { probeModel: async () => undefined, probeMemory: async () => undefined },
      [],
    );
    const runtime = new PgRuntimeControlConfigurationRepository(runtimePool, cipher);
    const compaction = new PgRunCompactionSettingsRepository(runtimePool);
    const command = {
      workerMaxConcurrentRuns: 7,
      userMaxConcurrentRunsPerTenant: 3,
      compactionSoftLimitPercent: 90,
      compactionTargetPercent: 65,
      compactionRecentUserTokens: 2048,
      compactionMaxOutputTokens: 1024,
      compactionTimeoutMs: 45000,
      expectedGeneration: await repository.generation(first.user.id),
    };
    const context = {
      actorUserId: first.user.id,
      idempotencyKey: "runtime-live-first-0001",
      requestDigest: "c".repeat(64),
    };
    const firstInput = { tenantId: first.scope.tenantId, runId: first.run.id, deploymentSettings };
    try {
      expect(
        (await repository.listModelProviders(first.user.id)).some(
          (revision) => revision.status === "active",
        ),
      ).toBe(false);
      const saved = await service.saveRuntimeSettingsConfiguration(context, command);
      expect(saved.status).toBe("active");
      await expect(service.saveRuntimeSettingsConfiguration(context, command)).resolves.toEqual(
        saved,
      );
      await expect(runtime.resolveActiveRuntimeSettings()).resolves.toMatchObject({
        workerMaxConcurrentRuns: 7,
        userMaxConcurrentRunsPerTenant: 3,
      });
      const fixed = await compaction.resolveForRun(firstInput);
      expect(fixed).toEqual({
        softLimitPercent: 90,
        targetPercent: 65,
        recentUserTokens: 2048,
        maxOutputTokens: 1024,
        timeoutMs: 45000,
      });
      await service.saveRuntimeSettingsConfiguration(
        { ...context, idempotencyKey: "runtime-live-second-0001", requestDigest: "d".repeat(64) },
        {
          ...command,
          expectedGeneration: await repository.generation(first.user.id),
          workerMaxConcurrentRuns: 2,
          userMaxConcurrentRunsPerTenant: 1,
          compactionTargetPercent: 70,
        },
      );
      await expect(runtime.resolveActiveRuntimeSettings()).resolves.toMatchObject({
        workerMaxConcurrentRuns: 2,
        userMaxConcurrentRunsPerTenant: 1,
      });
      await expect(compaction.resolveForRun(firstInput)).resolves.toEqual(fixed);
      await expect(
        compaction.resolveForRun({
          tenantId: second.scope.tenantId,
          runId: second.run.id,
          deploymentSettings,
        }),
      ).resolves.toEqual({ ...fixed, targetPercent: 70 });
      await expect(
        service.saveRuntimeSettingsConfiguration(
          { ...context, idempotencyKey: "runtime-live-stale-0001" },
          command,
        ),
      ).rejects.toThrow();
    } finally {
      await migratorPool.query("DELETE FROM admin_control_audits WHERE actor_user_id=$1", [
        first.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_commands WHERE actor_user_id=$1", [
        first.user.id,
      ]);
      await migratorPool.query(
        "DELETE FROM admin_control_activation_events WHERE actor_user_id=$1",
        [first.user.id],
      );
      await migratorPool.query("DELETE FROM admin_control_active_configs WHERE activated_by=$1", [
        first.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_config_revisions WHERE created_by=$1", [
        first.user.id,
      ]);
      await migratorPool.query("DELETE FROM platform_control_operators WHERE user_id=$1", [
        first.user.id,
      ]);
    }
  });
});

describe("PostgreSQL Runtime 模型与模式快照", () => {
  it("邮箱邀请证明不由旧 email_verified 回填，只能读取本人且换邮箱即失效", async () => {
    const target = await createIsolatedMigrationTarget("team_mailbox", { throughVersion: 78 });
    const { schema } = target.context;
    const appPool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema,
    });
    const teamUrl = new URL(target.connectionString);
    teamUrl.username = target.context.teamCoordinatorRole;
    const teamPool = createPostgresPool({ connectionString: teamUrl.toString(), schema });
    try {
      await migrateUp(target.pool, target.context);
      await migrateDown(target.pool, {
        ...target.context,
        allowDestructive: true,
        environment: "test",
        targetVersion: 63,
      });
      const core = new PgCoreRepositories(appPool);
      const [buyer, outsider] = await Promise.all([
        createTenantFixture("mailbox_buyer", core),
        createTenantFixture("mailbox_outsider", core),
      ]);
      await administrativePool.query(`
        INSERT INTO "${schema}".better_auth_users(id,name,email,email_verified)
          VALUES ('auth_buyer','采购员','buyer@example.invalid',true);
        INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,
          display_name,password_algorithm,password_salt,password_hash,better_auth_user_id,created_at,updated_at,status)
          VALUES ('user_mailbox_buyer','tenant_mailbox_buyer','buyer@example.invalid','buyer@example.invalid',
          '采购员','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),
          'auth_buyer',now(),now(),'active');
      `);
      await migrateUp(target.pool, target.context);
      const proof = (scope: typeof buyer.scope) =>
        withTenantTransaction(teamPool, scope, (client) =>
          client.query("SELECT normalized_email FROM team_invitation_verified_mailbox"),
        );
      await expect(proof(buyer.scope)).resolves.toMatchObject({ rows: [] });
      await expect(
        appPool.query("SELECT * FROM team_invitation_verified_mailbox"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        teamPool.query("SELECT email_verified FROM better_auth_users"),
      ).resolves.toMatchObject({ rows: [] });
      await expect(
        teamPool.query("SELECT verified_email FROM better_auth_mailbox_proofs"),
      ).rejects.toMatchObject({ code: "42501" });
      const auth = createEmbeddedBetterAuth({
        database: appPool,
        baseURL: "https://workspace.example.invalid",
        secret: "synthetic-better-auth-secret-for-mailbox-test",
        configuration: {
          ...emptyIdentityConfiguration(true),
          emailVerificationEnabled: true,
          emailFromAddress: "no-reply@example.invalid",
          smtpHost: "smtp.example.invalid",
          smtpUsername: "mailer@example.invalid",
        },
        secrets: { providerSecrets: {}, smtpPassword: "synthetic-smtp-password" },
      });
      // 使用 Better Auth 的仅服务端测试入口，实际通过校验端点消费一次性验证码。
      const otp = await (
        auth.api as unknown as {
          createVerificationOTP(input: {
            body: { email: string; type: "email-verification" };
          }): Promise<string>;
        }
      ).createVerificationOTP({
        body: { email: "buyer@example.invalid", type: "email-verification" },
      });
      const response = await auth.handler(
        new Request("https://workspace.example.invalid/api/auth/email-otp/verify-email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://workspace.example.invalid",
          },
          body: JSON.stringify({ email: "buyer@example.invalid", otp }),
        }),
      );
      expect(response.status).toBe(200);
      await expect(proof(buyer.scope)).resolves.toMatchObject({
        rows: [{ normalized_email: "buyer@example.invalid" }],
      });
      await expect(proof(outsider.scope)).resolves.toMatchObject({ rows: [] });
      await expect(
        teamPool.query("SELECT * FROM team_invitation_verified_mailbox"),
      ).resolves.toMatchObject({ rows: [] });
      await appPool.query(`UPDATE better_auth_users SET email='other@example.invalid' WHERE id='auth_buyer';
                           UPDATE better_auth_users SET email='buyer@example.invalid' WHERE id='auth_buyer'`);
      await expect(proof(buyer.scope)).resolves.toMatchObject({ rows: [] });
      await migrateDown(target.pool, {
        ...target.context,
        allowDestructive: true,
        environment: "test",
        targetVersion: 63,
      });
      await expect(
        teamPool.query("SELECT * FROM team_invitation_verified_mailbox"),
      ).rejects.toMatchObject({ code: "42P01" });
    } finally {
      await Promise.all([appPool.end(), teamPool.end()]);
      await target.close();
    }
  });

  it("实际 OIDC 登录后仅受信邮箱能看到对应邀请待办，OTP 可关闭", async () => {
    const target = await createIsolatedMigrationTarget("verified_oidc_mailbox");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const issuer = "https://idp.example.invalid";
    const origin = "https://workspace.example.invalid";
    const kid = "test-mailbox-oidc";
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const callbacks = new Map<string, { nonce: string; emailVerified: boolean }>();
    const now = () => Math.floor(Date.now() / 1000);
    const idToken = (code: string) => {
      const info = callbacks.get(code);
      if (!info) throw new Error("未知 OIDC 测试授权码");
      const input = `${encode({ alg: "RS256", kid })}.${encode({
        iss: issuer,
        aud: "mailbox-fixture",
        sub: code,
        nonce: info.nonce,
        email: `${code}@example.invalid`,
        email_verified: info.emailVerified,
        name: "团队邀请收件人",
        iat: now(),
        exp: now() + 300,
      })}`;
      return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
    };
    const fetch = vi.fn(async (request: string | URL | Request, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : request);
      if (url.origin !== issuer) throw new Error("拒绝 OIDC 夹具之外的请求");
      if (url.pathname === "/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
        });
      if (url.pathname === "/jwks")
        return Response.json({
          keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" }],
        });
      if (url.pathname === "/token") {
        const body = request instanceof Request ? await request.text() : String(init?.body);
        const code = new URLSearchParams(body).get("code") ?? "";
        return Response.json({
          access_token: "test-oidc-access-placeholder",
          token_type: "Bearer",
          id_token: idToken(code),
        });
      }
      throw new Error("未知 OIDC 测试端点");
    });
    vi.stubGlobal("fetch", fetch);
    try {
      await migrateUp(target.pool, target.context);
      const auth = createEmbeddedBetterAuth({
        database: appPool,
        baseURL: origin,
        secret: "synthetic-better-auth-oidc-mailbox-secret",
        configuration: {
          ...emptyIdentityConfiguration(true),
          registrationEnabled: true,
          emailVerificationEnabled: false,
          customOidc: {
            enabled: true,
            displayName: "组织登录",
            protocol: "oidc",
            issuerUrl: issuer,
            clientId: "mailbox-fixture",
            scopes: ["openid", "email"],
            tokenEndpointAuth: "client_secret_post",
            secretConfigured: true,
            disableBuiltinLogin: false,
          },
        },
        secrets: { providerSecrets: {}, customOidcSecret: "synthetic-oidc-client-secret" },
      });
      const core = new PgCoreRepositories(appPool);
      const owner = await createTenantFixture("oidc_inviter", core);
      const teamId = tenantId("team_oidc_mailbox_test");
      const teams = new PgTeamCollaborationRepository(teamPool);
      await expect(
        teams.create({
          scope: owner.scope,
          teamId,
          displayName: "组织邀请测试团队",
          membershipId: membershipId("team_oidc_owner"),
          createdAt: timestamp(0),
        }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      const invitations = new PgTeamLinkInvitationRepository(teamPool);

      const cookies = (response: Response) =>
        response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";", 1)[0])
          .join("; ");
      for (const [subject, emailVerified] of [
        ["verified", true],
        ["unverified", false],
      ] as const) {
        const invitation = await invitations.createEmail({
          scope: { tenantId: teamId, userId: owner.user.id },
          role: "member",
          email: `${subject}@example.invalid`,
          commandId: `oidc_${subject}_invited`,
        });
        if (invitation.outcome !== "succeeded") throw new Error("OIDC 测试邀请创建失败");
        const start = await auth.handler(
          new Request(`${origin}/api/auth/sign-in/social`, {
            method: "POST",
            headers: { "content-type": "application/json", origin },
            body: JSON.stringify({
              provider: "custom",
              callbackURL: `${origin}/done`,
              disableRedirect: true,
            }),
          }),
        );
        expect(start.status).toBe(200);
        const redirect = new URL(((await start.json()) as { url: string }).url);
        const nonce = redirect.searchParams.get("nonce");
        const state = redirect.searchParams.get("state");
        if (!nonce || !state) throw new Error("缺少实际 OIDC nonce 或 state");
        callbacks.set(subject, { nonce, emailVerified });
        const callback = new URL(`${origin}/api/auth/callback/custom`);
        callback.search = new URLSearchParams({ code: subject, state }).toString();
        const login = await auth.handler(
          new Request(callback, { headers: { cookie: cookies(start) } }),
        );
        expect(login.headers.get("location")).toBe(`${origin}/done`);
        const session = await auth.api.getSession({
          headers: new Headers({ cookie: cookies(login) }),
        });
        if (!session) throw new Error("未生成真实 OIDC 登录会话");
        const fixture = await createTenantFixture(`oidc_${subject}`, core);
        const { id, email } = session.user;
        await administrativePool.query(
          `INSERT INTO "${target.context.schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,
            display_name,password_algorithm,password_salt,password_hash,better_auth_user_id,created_at,updated_at,status)
           VALUES ($1,$2,$3,lower($3),'收件人','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),$4,now(),now(),'active')`,
          [fixture.user.id, fixture.tenant.id, email, id],
        );
        await expect(
          withTenantTransaction(teamPool, fixture.scope, (client) =>
            client.query("SELECT normalized_email FROM team_invitation_verified_mailbox"),
          ),
        ).resolves.toMatchObject({
          rows: emailVerified ? [{ normalized_email: "verified@example.invalid" }] : [],
        });
        await expect(
          invitations.listPendingEmail({ actorUserId: fixture.user.id, query: {} }),
        ).resolves.toMatchObject({
          outcome: "succeeded",
          value: {
            items: emailVerified
              ? [{ id: invitation.value.id, teamDisplayName: "组织邀请测试团队" }]
              : [],
          },
        });
      }
    } finally {
      vi.unstubAllGlobals();
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
    }
  });

  it("邮箱邀请只向已证实收件人展示待办，由一次性邮件令牌或本人待办结算", async () => {
    const target = await createIsolatedMigrationTarget("team_email");
    const schema = target.context.schema;
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({ connectionString: operatorUrl.toString(), schema });
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const [owner, recipient, outsider] = await Promise.all([
        createFixture("email_owner", core),
        createFixture("email_recipient", core),
        createFixture("email_outsider", core),
      ]);
      await administrativePool.query(`
        INSERT INTO "${schema}".better_auth_users(id,name,email,email_verified) VALUES
          ('mail-recipient','收件人','recipient@example.invalid',true),
          ('mail-outsider','另一个账号','outsider@example.invalid',true);
        INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,
          display_name,better_auth_user_id,created_at,updated_at,status) VALUES
          ('user_email_recipient','tenant_email_recipient','recipient@example.invalid','recipient@example.invalid',
          '收件人','mail-recipient',now(),now(),'active'),
          ('user_email_outsider','tenant_email_outsider','outsider@example.invalid','outsider@example.invalid',
          '另一个账号','mail-outsider',now(),now(),'active');
      `);
      const teams = new PgTeamCollaborationRepository(teamPool);
      const invitations = new PgTeamLinkInvitationRepository(teamPool);
      const teamId = tenantId("team_email_integration");
      const ownerScope = { tenantId: teamId, userId: owner.user.id };
      await expect(
        teams.create({
          scope: owner.scope,
          teamId,
          membershipId: membershipId("member_email_owner"),
          displayName: "邮箱邀请测试团队",
          createdAt: timestamp(0),
        }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      const command = {
        scope: ownerScope,
        role: "member",
        email: " Recipient@Example.invalid ",
        commandId: "mail_create_one",
      } as const;
      const created = await invitations.createEmail(command);
      if (created.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${created.outcome}`);
      expect(created.value).toMatchObject({
        kind: "email",
        status: "active",
        maskedEmail: "r***@example.invalid",
        deliveryStatus: "queued",
      });
      const id = created.value.id;
      const stored = await administrativePool.query(
        `SELECT invite.recipient_email,invite.token_digest,to_jsonb(outbox) AS outbox
          FROM "${schema}".team_link_invitations invite JOIN "${schema}".team_invitation_mail_outbox outbox
            ON outbox.tenant_id=invite.tenant_id AND outbox.invitation_id=invite.id WHERE invite.id=$1`,
        [id],
      );
      expect(stored.rows[0]).toMatchObject({
        recipient_email: "recipient@example.invalid",
        token_digest: null,
        outbox: { status: "queued", invitation_id: id },
      });
      expect(Object.keys(stored.rows[0]?.outbox ?? {}).sort()).toEqual([
        "created_at",
        "invitation_id",
        "lease_id",
        "lease_until",
        "status",
        "tenant_id",
      ]);
      await expect(invitations.createEmail(command)).resolves.toEqual(created);
      await expect(
        invitations.createEmail({ ...command, email: "outsider@example.invalid" }),
      ).resolves.toEqual({ outcome: "conflict" });
      await expect(invitations.list({ scope: ownerScope, query: {} })).resolves.toMatchObject({
        value: { items: [created.value] },
      });
      await expect(
        appPool.query("SELECT * FROM team_invitation_mail_outbox"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        teamPool.query("SELECT * FROM team_invitation_mail_outbox"),
      ).resolves.toMatchObject({ rows: [] });
      const pending = (actorUserId: typeof recipient.user.id) =>
        invitations.listPendingEmail({ actorUserId, query: {} });
      const own = { actorUserId: recipient.user.id, proof: { inviteId: id } };
      await expect(pending(recipient.user.id)).resolves.toMatchObject({ value: { items: [] } });
      await expect(invitations.preview(own)).resolves.toEqual({ outcome: "not_found" });
      await expect(
        invitations.ignoreEmail({ actorUserId: recipient.user.id, invitationId: id }),
      ).resolves.toEqual({ outcome: "not_found" });
      await expect(
        withTenantTransaction(
          teamPool,
          { tenantId: teamId, userId: outsider.user.id },
          async (client) => {
            await client.query(
              "SELECT set_config('app.team_link_mode','accept',true),set_config('app.team_email_invitation_id',$1,true)",
              [id],
            );
            return client.query("SELECT id FROM tenants");
          },
        ),
      ).resolves.toMatchObject({ rows: [] });
      const worker = new PgTeamInvitationMailOutbox(teamPool);
      await expect(worker.deliverOne(async () => undefined)).resolves.toBe(false);
      const sent: string[] = [];
      const loadSender = async () => ({
        send: async (message: { token: string; recipient: string }) => {
          expect(message.recipient).toBe("recipient@example.invalid");
          const delivery = await administrativePool.query(
            `SELECT invite.token_digest,job.status FROM "${schema}".team_link_invitations invite
            JOIN "${schema}".team_invitation_mail_outbox job ON job.tenant_id=invite.tenant_id AND job.invitation_id=invite.id WHERE invite.id=$1`,
            [id],
          );
          expect(delivery.rows[0]).toMatchObject({
            status: "sending",
            token_digest: createHash("sha256")
              .update(Buffer.from(message.token, "base64url"))
              .digest(),
          });
          sent.push(message.token);
          return "sent" as const;
        },
      });
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'operator','active')",
        [owner.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const initial = await settings.read(owner.user.id);
      const save = (generation: number, enabled: boolean) =>
        settings.save(owner.user.id, {
          requestId: `mail_settings_${generation}`,
          expectedGeneration: generation,
          team: { ...initial.team, maxMembersPerTeam: 2 },
          features: { ...initial.features, teams: enabled },
        });
      const expectUnpublished = async () => {
        const state = await administrativePool.query(
          `SELECT invite.token_digest,job.status,job.lease_id FROM "${schema}".team_link_invitations invite
            JOIN "${schema}".team_invitation_mail_outbox job ON job.tenant_id=invite.tenant_id
             AND job.invitation_id=invite.id WHERE invite.tenant_id=$1 AND invite.id=$2`,
          [teamId, id],
        );
        expect(state.rows).toEqual([{ token_digest: null, status: "queued", lease_id: null }]);
        expect(sent).toEqual([]);
      };
      let loads = 0;
      await expect(
        worker.deliverOne(async () => (++loads === 1 ? loadSender() : undefined)),
      ).resolves.toBe(false);
      await expectUnpublished();
      loads = 0;
      await expect(
        worker.deliverOne(async () => {
          if (++loads === 2) await save(0, false);
          return loadSender();
        }),
      ).resolves.toBe(false);
      await expectUnpublished();
      await expect(worker.deliverOne(loadSender)).resolves.toBe(false);
      await save(1, true);
      for (const change of [
        `UPDATE "${schema}".team_invitation_mail_outbox
           SET lease_until=statement_timestamp()-interval '1 minute' WHERE tenant_id=$1 AND invitation_id=$2`,
        `UPDATE "${schema}".team_link_invitations SET token_digest=NULL WHERE tenant_id=$1 AND id=$2`,
      ]) {
        loads = 0;
        await expect(
          worker.deliverOne(async () => {
            if (++loads === 2) {
              expect((await administrativePool.query(change, [teamId, id])).rowCount).toBe(1);
            }
            return loadSender();
          }),
        ).resolves.toBe(false);
        await expectUnpublished();
      }
      const deliveries = await Promise.all([
        worker.deliverOne(loadSender),
        worker.deliverOne(loadSender),
      ]);
      expect(deliveries.sort()).toEqual([false, true]);
      const [token] = sent;
      if (!token) throw new Error("SMTP 未获得已提交的邀请");
      expect(sent).toHaveLength(1);
      await expect(invitations.list({ scope: ownerScope, query: {} })).resolves.toMatchObject({
        value: { items: [{ deliveryStatus: "sent" }] },
      });
      await expect(
        invitations.accept({ actorUserId: outsider.user.id, proof: { token } }),
      ).resolves.toEqual({ outcome: "not_found" });
      const accepted = await invitations.accept({
        actorUserId: recipient.user.id,
        proof: { token },
      });
      expect(accepted).toMatchObject({
        outcome: "succeeded",
        value: { team: { id: teamId, role: "member" } },
      });
      await expect(
        invitations.accept({ actorUserId: recipient.user.id, proof: { token } }),
      ).resolves.toEqual(accepted);
      await expect(
        teams.leave({ scope: { tenantId: teamId, userId: recipient.user.id } }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(
        invitations.accept({ actorUserId: recipient.user.id, proof: { token } }),
      ).resolves.toEqual({ outcome: "team_invitation_revoked" });
      await administrativePool.query(`INSERT INTO "${schema}".better_auth_mailbox_proofs(better_auth_user_id,verified_email)
         VALUES ('mail-recipient','recipient@example.invalid')`);
      const next = await invitations.createEmail({ ...command, commandId: "mail_create_two" });
      if (next.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${next.outcome}`);
      const nextId = next.value.id;
      await expect(pending(outsider.user.id)).resolves.toMatchObject({ value: { items: [] } });
      await expect(pending(recipient.user.id)).resolves.toMatchObject({
        value: { items: [{ id: nextId, status: "can_accept" }] },
      });
      const resend = { scope: ownerScope, invitationId: nextId, commandId: "mail_resend_two" };
      const replacement = await invitations.resendEmail(resend);
      if (replacement.outcome !== "succeeded")
        throw new Error(`邮箱邀请未重发: ${replacement.outcome}`);
      await expect(invitations.resendEmail(resend)).resolves.toEqual(replacement);
      await expect(
        invitations.accept({ actorUserId: recipient.user.id, proof: { inviteId: nextId } }),
      ).resolves.toEqual({ outcome: "team_invitation_revoked" });
      await expect(
        invitations.ignoreEmail({
          actorUserId: recipient.user.id,
          invitationId: replacement.value.id,
        }),
      ).resolves.toEqual({ outcome: "succeeded", value: { ignored: true } });
      await expect(pending(recipient.user.id)).resolves.toMatchObject({ value: { items: [] } });
      const last = await invitations.createEmail({ ...command, commandId: "mail_create_three" });
      if (last.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${last.outcome}`);
      const shared = await invitations.createLink({ ...command, commandId: "mail_create_link" });
      if (shared.outcome !== "succeeded" || !shared.value.token) throw new Error("共享链接未创建");
      const joins = await Promise.all([
        invitations.accept({ actorUserId: recipient.user.id, proof: { inviteId: last.value.id } }),
        invitations.accept({ actorUserId: outsider.user.id, proof: { token: shared.value.token } }),
      ]);
      expect(joins.map((entry) => entry.outcome).sort()).toEqual([
        "succeeded",
        "team_member_limit_reached",
      ]);
      const mail = await invitations.createEmail({
        ...command,
        email: "unregistered@example.invalid",
        commandId: "mail_unregistered",
      });
      if (mail.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${mail.outcome}`);
      const unknown = await invitations.createEmail({
        ...command,
        email: "timeout@example.invalid",
        commandId: "mail_expired_lease",
      });
      if (unknown.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${unknown.outcome}`);
      await administrativePool.query(
        `UPDATE "${schema}".team_invitation_mail_outbox SET status='sending',
        lease_id=gen_random_uuid(),lease_until=statement_timestamp()-interval '1 minute' WHERE invitation_id=$1`,
        [unknown.value.id],
      );
      await save(2, false);
      await expect(
        invitations.createEmail({ ...command, commandId: "mail_create_disabled" }),
      ).rejects.toMatchObject({ feature: "teams" });
      await expect(pending(recipient.user.id)).rejects.toMatchObject({ feature: "teams" });
      await expect(
        invitations.accept({ actorUserId: recipient.user.id, proof: { inviteId: last.value.id } }),
      ).rejects.toMatchObject({ feature: "teams" });
      const destinations: string[] = [];
      const deliver = () =>
        worker.deliverOne(async () => ({
          send: async (message) => {
            destinations.push(message.recipient);
            return message.recipient === "unregistered@example.invalid" ? "unknown" : "sent";
          },
        }));
      await expect(deliver()).resolves.toBe(false);
      expect(destinations).toEqual([]);
      await save(3, true);
      for (let i = 0; i < 10 && (await deliver()); i++) {
        /* 领取批次有界。 */
      }
      expect(destinations).toContain("unregistered@example.invalid");
      expect(destinations).not.toContain("timeout@example.invalid");
      const statuses = await administrativePool.query(
        `SELECT invitation_id,status FROM "${schema}".team_invitation_mail_outbox WHERE invitation_id IN ($1,$2) ORDER BY invitation_id`,
        [mail.value.id, unknown.value.id],
      );
      expect(statuses.rows.map(({ status }) => status)).toEqual(["unknown", "unknown"]);
      const mismatch = await invitations.createEmail({
        ...command,
        email: "mismatch@example.invalid",
        commandId: "mail_digest_changed",
      });
      if (mismatch.outcome !== "succeeded") throw new Error(`邮箱邀请未创建: ${mismatch.outcome}`);
      const otherDigest = createHash("sha256").update("different-test-token").digest();
      loads = 0;
      await expect(
        worker.deliverOne(async () => {
          if (++loads === 2) {
            await administrativePool.query(
              `UPDATE "${schema}".team_link_invitations SET token_digest=$3 WHERE tenant_id=$1 AND id=$2`,
              [teamId, mismatch.value.id, otherDigest],
            );
          }
          return {
            send: async () => {
              throw new Error("摘要不匹配时不能发信");
            },
          };
        }),
      ).resolves.toBe(false);
      const mismatchedState = await administrativePool.query(
        `SELECT invite.token_digest,job.status,job.lease_id FROM "${schema}".team_link_invitations invite
          JOIN "${schema}".team_invitation_mail_outbox job ON job.tenant_id=invite.tenant_id
            AND job.invitation_id=invite.id WHERE invite.tenant_id=$1 AND invite.id=$2`,
        [teamId, mismatch.value.id],
      );
      expect(mismatchedState.rows).toEqual([
        { token_digest: otherDigest, status: "queued", lease_id: null },
      ]);
      await expect(deliver()).resolves.toBe(true);
      expect(destinations).not.toContain("mismatch@example.invalid");
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          allowDestructive: true,
          environment: "test",
          targetVersion: 64,
        }),
      ).rejects.toMatchObject({ cause: { code: "P0001" } });
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end(), operatorPool.end()]);
      await target.close();
    }
  });

  it("共享邀请只存摘要并在真实 PostgreSQL 上隔离权限、守住并发成员上限和回退边界", async () => {
    const target = await createIsolatedMigrationTarget("team_links");
    const schema = target.context.schema;
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({ connectionString: operatorUrl.toString(), schema });
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const [owner, manager, first, second, third] = await Promise.all([
        createFixture("invite_owner", core),
        createFixture("invite_manager", core),
        createFixture("invite_first", core),
        createFixture("invite_second", core),
        createFixture("invite_third", core),
      ]);
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active')",
        [owner.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const initial = await settings.read(owner.user.id);
      const save = (generation: number, maxMembersPerTeam: number, teams = true) =>
        settings.save(owner.user.id, {
          requestId: `invite_settings_${generation}`,
          expectedGeneration: generation,
          team: { ...initial.team, maxMembersPerTeam },
          features: { ...initial.features, teams },
        });
      await save(0, 3);
      const teams = new PgTeamCollaborationRepository(teamPool);
      const invitations = new PgTeamLinkInvitationRepository(teamPool);
      const teamId = tenantId("team_link_integration");
      const ownerScope = { tenantId: teamId, userId: owner.user.id };
      const managerScope = { tenantId: teamId, userId: manager.user.id };
      await expect(
        teams.create({
          scope: owner.scope,
          teamId,
          membershipId: membershipId("member_invite_owner"),
          displayName: "设计团队",
          createdAt: timestamp(0),
        }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      const adminLink = await invitations.createLink({
        scope: ownerScope,
        role: "admin",
        commandId: "invite_link_manager",
      });
      if (adminLink.outcome !== "succeeded" || adminLink.value.token === null)
        throw new Error("未生成管理员邀请");
      await expect(
        invitations.accept({
          actorUserId: manager.user.id,
          proof: { token: adminLink.value.token },
        }),
      ).resolves.toMatchObject({ outcome: "succeeded", value: { membership: { role: "admin" } } });
      const create = { scope: ownerScope, role: "member", commandId: "invite_link_first" } as const;
      const created = await invitations.createLink(create);
      if (created.outcome !== "succeeded" || created.value.token === null)
        throw new Error("未生成链接");
      const { token, invitation } = created.value;
      expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBe(
        168 * 60 * 60 * 1000,
      );
      const stored = await administrativePool.query<{ token_digest: Buffer }>(
        `SELECT token_digest FROM "${schema}".team_link_invitations WHERE id=$1`,
        [invitation.id],
      );
      expect(stored.rows[0]?.token_digest).toEqual(
        createHash("sha256").update(Buffer.from(token, "base64url")).digest(),
      );
      await expect(invitations.createLink(create)).resolves.toMatchObject({
        outcome: "replayed",
        value: { token: null, invitation: { id: invitation.id } },
      });
      await expect(invitations.createLink({ ...create, role: "admin" })).resolves.toEqual({
        outcome: "conflict",
      });
      await expect(
        invitations.createLink({ ...create, scope: managerScope, role: "admin" }),
      ).resolves.toEqual({ outcome: "not_found" });
      await expect(
        invitations.revoke({ scope: managerScope, invitationId: invitation.id }),
      ).resolves.toEqual({ outcome: "not_found" });
      await expect(invitations.list({ scope: managerScope, query: {} })).resolves.toEqual({
        outcome: "succeeded",
        value: { items: [], nextCursor: null },
      });
      await expect(
        invitations.preview({ actorUserId: first.user.id, proof: { inviteId: invitation.id } }),
      ).resolves.toEqual({ outcome: "not_found" });
      await expect(appPool.query("SELECT * FROM team_link_invitations")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(teamPool.query("SELECT * FROM team_link_invitations")).resolves.toMatchObject({
        rows: [],
      });
      await administrativePool.query(
        `INSERT INTO "${schema}".threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
           VALUES ($1,'thread_invite_private',$2,'团队私有对话','active',now(),now())`,
        [teamId, owner.user.id],
      );
      await administrativePool.query(
        `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at)
           VALUES ($1,'run_invite_private','thread_invite_private','queued',now(),now())`,
        [teamId],
      );
      await administrativePool.query(
        `INSERT INTO "${schema}".resources(tenant_id,id,name,normalized_name,origin,visibility)
           VALUES ($1,'resource_invite_private','private','private','upload','pending_explicit_commit')`,
        [teamId],
      );
      const readBusiness = async (client: PoolClient) => ({
        threads: (await client.query("SELECT id FROM threads")).rows,
        runs: (await client.query("SELECT id FROM runs")).rows,
        resources: (await client.query("SELECT id FROM resources")).rows,
      });
      await expect(withTenantTransaction(teamPool, ownerScope, readBusiness)).resolves.toEqual({
        threads: [{ id: "thread_invite_private" }],
        runs: [{ id: "run_invite_private" }],
        resources: [{ id: "resource_invite_private" }],
      });
      // 有效摘要仍只授权邀请，不授权受邀团队的业务数据或其他成员资料。
      const proofScope = (otherTenant: typeof teamId, mode: "preview" | "accept") =>
        withTenantTransaction(
          teamPool,
          { tenantId: otherTenant, userId: first.user.id },
          async (client) => {
            await client.query(
              "SELECT set_config('app.team_link_mode',$1,true),set_config('app.team_link_digest',$2,true)",
              [mode, stored.rows[0]?.token_digest.toString("hex")],
            );
            return {
              teams: (await client.query("SELECT id FROM tenants")).rows,
              members: (await client.query("SELECT user_id FROM memberships ORDER BY user_id"))
                .rows,
              ...(await readBusiness(client)),
            };
          },
        );
      const noBusiness = { threads: [], runs: [], resources: [] };
      await expect(proofScope(manager.scope.tenantId, "preview")).resolves.toEqual({
        teams: [],
        members: [],
        ...noBusiness,
      });
      for (const mode of ["preview", "accept"] as const) {
        await expect(proofScope(teamId, mode)).resolves.toEqual({
          teams: [{ id: teamId }],
          members: [{ user_id: owner.user.id }],
          ...noBusiness,
        });
      }
      await expect(
        invitations.preview({ actorUserId: first.user.id, proof: { token } }),
      ).resolves.toMatchObject({
        outcome: "succeeded",
        value: { teamDisplayName: "设计团队", status: "can_accept" },
      });
      await expect(teams.listForUser({ scope: first.scope })).resolves.toEqual([]);
      const attempts = [first, second].map(({ user }) => ({
        actorUserId: user.id,
        proof: { token },
      })) as [
        { actorUserId: User["id"]; proof: { token: string } },
        { actorUserId: User["id"]; proof: { token: string } },
      ];
      const outcomes = await Promise.all(attempts.map((args) => invitations.accept(args)));
      expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual([
        "succeeded",
        "team_member_limit_reached",
      ]);
      const [winner, waiting] =
        outcomes[0]?.outcome === "succeeded" ? attempts : [attempts[1], attempts[0]];
      await expect(invitations.accept(winner)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { membership: { role: "member" } },
      });
      await expect(invitations.preview(waiting)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { status: "team_full" },
      });
      await expect(
        teams.leave({ scope: { tenantId: teamId, userId: winner.actorUserId } }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(invitations.accept(winner)).resolves.toEqual({
        outcome: "team_invitation_revoked",
      });
      await expect(invitations.accept(waiting)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { membership: { role: "member" } },
      });
      await expect(teams.listMembers({ scope: ownerScope })).resolves.toHaveLength(3);
      const managerLink = await invitations.createLink({
        ...create,
        scope: managerScope,
        commandId: "invite_link_manager",
      });
      if (managerLink.outcome !== "succeeded" || managerLink.value.token === null)
        throw new Error("未生成管理员链接");
      const managerProof = {
        actorUserId: winner.actorUserId,
        proof: { token: managerLink.value.token },
      };
      await expect(
        teams.changeRole({ scope: ownerScope, targetUserId: manager.user.id, role: "member" }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(
        teams.changeRole({ scope: ownerScope, targetUserId: manager.user.id, role: "admin" }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(invitations.preview(managerProof)).resolves.toEqual({
        outcome: "team_invitation_revoked",
      });
      await administrativePool.query(
        `UPDATE "${schema}".team_link_invitations
        SET created_at=statement_timestamp()-interval '168 hours',expires_at=statement_timestamp() WHERE id=$1`,
        [invitation.id],
      );
      await expect(invitations.preview(waiting)).resolves.toEqual({
        outcome: "team_invitation_expired",
      });
      const otherLink = await invitations.createLink({
        ...create,
        commandId: "invite_another_link",
      });
      if (otherLink.outcome !== "succeeded" || otherLink.value.token === null)
        throw new Error("未生成另一链接");
      const otherProof = {
        actorUserId: winner.actorUserId,
        proof: { token: otherLink.value.token },
      };
      await save(1, 4, false);
      await expect(invitations.accept(otherProof)).rejects.toMatchObject({ feature: "teams" });
      await save(2, 4);
      const integrations = new PgIntegrationAdminRepository(operatorPool);
      const [invited, key] = await Promise.all([
        invitations.accept({ actorUserId: third.user.id, proof: otherProof.proof }),
        integrations
          .createKey(owner.user.id, teamId, { name: "争夺团队最后席位", scopes: ["threads:read"] })
          .then(() => ({ outcome: "succeeded" as const }))
          .catch((error: unknown) => error),
      ]);
      expect(invited.outcome).toBe(
        key instanceof Error ? "succeeded" : "team_member_limit_reached",
      );
      if (key instanceof Error) expect(key).toMatchObject({ code: "TEAM_MEMBER_LIMIT_REACHED" });
      else expect(key).toEqual({ outcome: "succeeded" });
      await expect(teams.listMembers({ scope: ownerScope })).resolves.toHaveLength(4);
      const revoked = await invitations.revoke({
        scope: ownerScope,
        invitationId: otherLink.value.invitation.id,
      });
      expect(revoked).toEqual({ outcome: "succeeded", value: { revoked: true } });
      await expect(invitations.accept(otherProof)).resolves.toEqual({
        outcome: "team_invitation_revoked",
      });
      await expect(
        migrateDown(target.pool, {
          ...target.context,
          targetVersion: 58,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({ cause: { code: "P0001" } });
    } finally {
      await Promise.all([operatorPool.end(), teamPool.end(), dispatcher.end(), appPool.end()]);
      await target.close();
    }
  });

  it("历史对话搜索按当前 Membership 隔离标题和本人正文，并返回可定位的字面命中", async () => {
    const [owner, other] = await Promise.all([
      createFixture("thread_search_owner"),
      createFixture("thread_search_other"),
    ]);
    const shared = tenantId("team_search_shared");
    const privateTeam = tenantId("team_search_private");
    const ownerInTeam = { tenantId: shared, userId: owner.user.id };
    const otherInTeam = { tenantId: shared, userId: other.user.id };
    const literal = "100%_\\《办法》〔2025〕";
    const input = `🙂${"前".repeat(58)} WinDow ${literal} <plain> 标题优先 ${"后".repeat(80)}${FILE_REFERENCES_MARKER}[{"quote":"selection-needle"}]${FILE_REFERENCES_END_MARKER}${ATTACHMENT_FACT_MARKER}- {"文件名":"attachment-needle","文件地址":"/resources/res/version/file"}`;
    // 以合成数据建立读取场景；搜索、改名和离队均通过各自的受限角色执行。
    await withTransaction(administrativePool, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `INSERT INTO tenants(id,kind,created_by_user_id,display_name,created_at) VALUES
           ($1,'team',$3,'公文协作',now()),($2,'team',$3,'内部协作',now());`,
        [shared, privateTeam, other.user.id],
      );
      await client.query(
        `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at) VALUES
           ($1,'member_search_owner',$3,'member','active',now()),
           ($1,'member_search_other',$4,'owner','active',now()),
           ($2,'member_search_private',$4,'owner','active',now());`,
        [shared, privateTeam, owner.user.id, other.user.id],
      );
      await client.query(
        `INSERT INTO team_member_directory(team_id,user_id,display_name,role,status,joined_at)
         SELECT m.tenant_id,m.user_id,t.display_name,m.role,m.status,m.created_at
           FROM memberships m JOIN tenants t ON t.id=m.tenant_id WHERE t.id IN ($1,$2)`,
        [shared, privateTeam],
      );
      await client.query(`UPDATE threads SET title='检索同名通知' WHERE tenant_id=$1 AND id=$2`, [
        owner.scope.tenantId,
        owner.thread.id,
      ]);
      await client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,agent_definition_id,is_playground,is_evaluation)
         SELECT tenant,id,$3,title,status,$4::timestamptz,$4,'agent_default',playground,evaluation FROM (VALUES
          ($1::text,'thread_search_shared','检索同名通知','active',false,false),
          ($1,'thread_search_title','标题优先','active',false,false),
          ($2,'thread_search_private','检索私密团队','active',false,false),
          ($1,'thread_search_archived','检索归档','archived',false,false),
          ($1,'thread_search_playground','检索试跑','active',true,false),
          ($1,'thread_search_evaluation','检索评测','active',false,true)
         ) AS seed(tenant,id,title,status,playground,evaluation)`,
        [shared, privateTeam, other.user.id, timestamp(0)],
      );
      await client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
         VALUES ($1,'run_search_target','thread_search_shared','running',now(),now())`,
        [shared],
      );
      await client.query(
        `INSERT INTO run_skill_snapshots(tenant_id,run_id,user_id,schema_version,snapshot_digest)
         VALUES ($1,'run_search_target',$2,1,repeat('0',64))`,
        [shared, other.user.id],
      );
      await client.query(
        `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
         VALUES ($1,'run_search_target','thread_search_shared','workspace_seed','run_search_target','colleague-needle','{}',repeat('0',64)),
                ($2,$3,$4,$5,$3,$6,'{}',repeat('0',64)),
                ($7,$8,$9,$10,$8,'other-personal-needle','{}',repeat('0',64))`,
        [
          shared,
          owner.scope.tenantId,
          owner.run.id,
          owner.thread.id,
          owner.workspace.id,
          input,
          other.scope.tenantId,
          other.run.id,
          other.thread.id,
          other.workspace.id,
        ],
      );
      await client.query(
        `INSERT INTO thread_context_entries(tenant_id,thread_id,sequence,entry_id,run_id,attempt_id,kind,body_inline,body_sha256,body_size)
         VALUES ($1,$2,2,'attempt_search/user-message',$3,'attempt_search','user_message',jsonb_build_object('text',$4::text),repeat('0',64),0),
                ($1,$2,4,'attempt_search/assistant',$3,'attempt_search','assistant_message','{"text":"assistant-needle"}',repeat('0',64),0),
                ($1,$2,6,'attempt_tool/user-message',$3,'attempt_tool','user_message','{"text":"client-tool-needle"}',repeat('0',64),0)`,
        [owner.scope.tenantId, owner.thread.id, owner.run.id, input],
      );
      await client.query(
        `INSERT INTO thread_input_receipts(tenant_id,thread_id,receipt_id,client_request_id,request_digest,requested_mode,
                                         state,disposition,input_sequence,input_text,body_digest,body_size_bytes,
                                         target_run_id,target_turn_id,steer_author_user_id)
         VALUES ($1,'thread_search_shared','input_search','search-fixture-key',repeat('0',64),'steer','pending','pending_steer',1,
                  'author-steer-needle',repeat('0',64),octet_length('author-steer-needle'),'run_search_target','turn-1',$2)`,
        [shared, owner.user.id],
      );
    });

    const teams = new PgTeamCollaborationRepository(teamCoordinatorPool);
    const app = createApiApp(
      {
        auth: {
          resolve: async ({ authorization }) => {
            if (authorization === "Bearer search-owner") return owner.scope;
            if (authorization === "Bearer search-other") return other.scope;
            return undefined;
          },
        },
        repositories,
        threadSearch: new PgThreadSearchRepository(runtimePool, teams),
        archiveThread: new PgArchiveThreadCommand(runtimePool),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtimePool),
        cursorCodec: createThreadCursorCodec({
          activeKid: "search",
          keys: [{ kid: "search", secret: Buffer.alloc(32, 12).toString("base64url") }],
          clock: { now: () => timestamp(20) },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: { probe: async () => undefined },
        clock: { now: () => timestamp(20) },
        ids: {
          thread: () => owner.thread.id,
          workspace: () => owner.workspace.id,
          run: () => owner.run.id,
        },
      },
      { logger: false },
    );
    onTestFinished(() => app.close());
    const url = "/v1/user-app/threads/search";
    const request = (payload: { q: unknown; limit?: number }, actor = "owner") =>
      app.inject({
        method: "POST",
        url,
        headers: { authorization: `Bearer search-${actor}`, "x-tenant-id": privateTeam },
        payload,
      });
    const search = async (q: string, limit?: number, actor?: string) => {
      const response = await request({ q, ...(limit === undefined ? {} : { limit }) }, actor);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ data: ThreadSearchResponse }>().data;
    };
    const same = await search("检索");
    expect(same.items.map((item) => [item.title, item.space.kind])).toEqual([
      ["检索同名通知", "personal"],
      ["检索同名通知", "team"],
    ]);
    expect(await search("检索", 1)).toEqual({ items: same.items.slice(0, 1), hasMore: true });
    expect((await search("标题优先")).items.map((item) => item.threadId)).toEqual([
      "thread_search_title",
      owner.thread.id,
    ]);
    for (const q of [literal, "%", "_", "\\", "办", "办法", "WINDOW"]) {
      const result = (await search(q)).items[0];
      expect(result?.threadId).toBe(owner.thread.id);
      const message = result?.message;
      expect(message?.anchor).toMatchObject({ runId: owner.run.id, sequence: 2 });
      expect(
        message?.excerpt.slice(message.highlight.start, message.highlight.end).toUpperCase(),
      ).toBe(q);
    }
    const marked = (text: string, ranges: readonly { start: number; end: number }[] = []) =>
      ranges.map((range) => text.slice(range.start, range.end));
    // 多词：分散在正文、或标题与正文之间都算命中。
    const inBody = (await search("办法 window")).items[0];
    expect(inBody?.threadId).toBe(owner.thread.id);
    expect(inBody?.titleHighlights).toBeUndefined();
    expect(marked(inBody?.message?.excerpt ?? "", inBody?.message?.highlights)).toEqual([
      "WinDow",
      "办法",
    ]);
    expect(inBody?.message?.highlight).toEqual(inBody?.message?.highlights?.[0]);
    const split = await search("window　同名");
    expect(split.items.map((item) => item.threadId)).toEqual([owner.thread.id]);
    expect(marked(split.items[0]?.title ?? "", split.items[0]?.titleHighlights)).toEqual(["同名"]);
    const center = split.items[0]?.message?.highlight;
    expect(marked(split.items[0]?.message?.excerpt ?? "", center ? [center] : [])).toEqual([
      "WinDow",
    ]);
    const inTitle = await search("通知 检索");
    expect(inTitle.items.map((item) => item.space.kind)).toEqual(["personal", "team"]);
    expect(marked("检索同名通知", inTitle.items[0]?.titleHighlights)).toEqual(["检索", "通知"]);
    expect(inTitle.items[0]?.message).toBeUndefined();
    // 特殊字符仍按字面匹配；第六个词起忽略，重复词等同单词搜索。
    expect((await search("% _ \\ 〔2025〕")).items.map((item) => item.threadId)).toEqual([
      owner.thread.id,
    ]);
    expect((await search("window WINDOW")).items).toEqual((await search("window")).items);
    expect((await search("window 办法 100 plain 标题 缺席词")).items).toHaveLength(1);
    for (const q of [
      "window 缺席词",
      "window '",
      'window "',
      "window %%",
      "同名 attachment-needle",
      "同名 assistant-needle",
      "同名 other-personal-needle",
      "同名 colleague-needle",
      "window author-steer-needle",
    ]) {
      expect((await search(q)).items, q).toEqual([]);
    }
    expect((await search("同名 colleague-needle", undefined, "other")).items).toHaveLength(1);
    for (const q of [
      "attachment-needle",
      "selection-needle",
      "assistant-needle",
      "client-tool-needle",
      "other-personal-needle",
      "colleague-needle",
    ]) {
      expect((await search(q)).items).toEqual([]);
    }
    expect((await search("colleague-needle", undefined, "other")).items).toHaveLength(1);
    expect((await search("author-steer-needle")).items[0]).toMatchObject({
      space: { kind: "team", teamId: shared, displayName: "公文协作" },
      hasActiveRun: true,
      message: { anchor: { runId: "run_search_target", receiptId: "input_search" } },
    });
    expect((await search("author-steer-needle", undefined, "other")).items).toEqual([]);
    expect((await request({ q: "x" }, "anonymous")).statusCode).toBe(401);
    for (const invalid of [" ", "x\0y", "长".repeat(121), 123]) {
      expect((await request({ q: invalid })).statusCode).toBe(400);
    }
    await expect(
      new PgRenamePersonalThreadCommand(runtimePool).renamePersonalThread({
        scope: owner.scope,
        threadId: owner.thread.id,
        title: "最新批复",
      }),
    ).resolves.toMatchObject({ outcome: "renamed" });
    expect((await search("最新")).items[0]?.title).toBe("最新批复");
    expect((await search("检索")).items.map((item) => item.space.kind)).toEqual(["team"]);
    expect((await search("同名　author-steer-needle")).items.map((item) => item.threadId)).toEqual([
      "thread_search_shared",
    ]);
    const directoryBeforeLeaving = await teams.listForUser({ scope: owner.scope });
    await expect(teams.leave({ scope: ownerInTeam })).resolves.toMatchObject({
      outcome: "succeeded",
    });
    expect((await search("检索")).items).toEqual([]);
    expect((await search("author-steer-needle")).items).toEqual([]);
    expect((await search("同名 author-steer-needle")).items).toEqual([]);
    const staleDirectorySearch = new PgThreadSearchRepository(runtimePool, {
      listForUser: async () => directoryBeforeLeaving,
    });
    await expect(
      staleDirectorySearch.search(owner.scope, "author-steer-needle", 20),
    ).resolves.toEqual({
      items: [],
      hasMore: false,
    });
    await expect(teams.dissolve({ scope: otherInTeam })).resolves.toMatchObject({
      outcome: "succeeded",
    });
    expect((await search("检索同名", undefined, "other")).items).toEqual([]);
  });

  it("团队角色变更在真实 PostgreSQL 上拒绝 Admin 越权、最后 Owner 降级，并把已撤销成员视为不存在", async () => {
    const target = await createIsolatedMigrationTarget("team_role_change");
    const schema = target.context.schema;
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({ connectionString: operatorUrl.toString(), schema });
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const [owner, admin, member] = await Promise.all([
        createFixture("role_owner", core),
        createFixture("role_admin", core),
        createFixture("role_member", core),
      ]);
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active')",
        [owner.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const initial = await settings.read(owner.user.id);
      await settings.save(owner.user.id, {
        requestId: "role_settings_0",
        expectedGeneration: 0,
        team: { ...initial.team, maxMembersPerTeam: 3 },
        features: { ...initial.features, teams: true },
      });
      const teams = new PgTeamCollaborationRepository(teamPool);
      const invitations = new PgTeamLinkInvitationRepository(teamPool);
      const teamId = tenantId("team_role_change");
      const ownerScope = { tenantId: teamId, userId: owner.user.id };
      await expect(
        teams.create({
          scope: owner.scope,
          teamId,
          membershipId: membershipId("member_role_owner"),
          displayName: "角色变更团队",
          createdAt: timestamp(0),
        }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      const join = async (user: typeof owner, role: "admin" | "member", commandId: string) => {
        const link = await invitations.createLink({ scope: ownerScope, role, commandId });
        if (link.outcome !== "succeeded" || link.value.token === null)
          throw new Error("未生成角色测试邀请");
        await expect(
          invitations.accept({ actorUserId: user.user.id, proof: { token: link.value.token } }),
        ).resolves.toMatchObject({ outcome: "succeeded" });
      };
      await join(admin, "admin", "role_link_admin");
      await join(member, "member", "role_link_member");
      const changeRole = (
        actorUserId: typeof owner.user.id,
        targetUserId: typeof owner.user.id,
        role: "owner" | "admin" | "member",
      ) =>
        teams.changeRole({
          scope: { tenantId: teamId, userId: actorUserId },
          targetUserId,
          role,
        });

      // Admin 只能在 member 之间操作：不能改 owner，也不能把 member 提升为 admin。
      await expect(changeRole(admin.user.id, owner.user.id, "member")).resolves.toEqual({
        outcome: "not_authorized",
      });
      await expect(changeRole(admin.user.id, member.user.id, "admin")).resolves.toEqual({
        outcome: "not_authorized",
      });
      await expect(changeRole(admin.user.id, member.user.id, "member")).resolves.toMatchObject({
        outcome: "succeeded",
        value: { role: "member" },
      });

      // 唯一 Owner 不能降级为 admin 或 member，即使由自己发起。
      await expect(changeRole(owner.user.id, owner.user.id, "admin")).resolves.toEqual({
        outcome: "last_owner",
      });
      await expect(changeRole(owner.user.id, owner.user.id, "member")).resolves.toEqual({
        outcome: "last_owner",
      });

      // 已撤销成员不再是活动成员，角色变更按不存在处理，且不改变其成员记录。
      await expect(
        teams.removeMember({ scope: ownerScope, targetUserId: member.user.id }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(changeRole(owner.user.id, member.user.id, "admin")).resolves.toEqual({
        outcome: "not_found",
      });
    } finally {
      await Promise.all([operatorPool.end(), teamPool.end(), dispatcher.end(), appPool.end()]);
      await target.close();
    }
  });

  it("团队策略在真实 PostgreSQL 上保留旧团队、隔离成员资料并串行争夺最后席位", async () => {
    const target = await createIsolatedMigrationTarget("team_policy", { throughVersion: 78 });
    const schema = target.context.schema;
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({ connectionString: operatorUrl.toString(), schema });
    try {
      await migrateUp(target.pool, target.context);
      await migrateDown(target.pool, {
        ...target.context,
        targetVersion: 57,
        allowDestructive: true,
        environment: "test",
      });
      const core = new PgCoreRepositories(appPool);
      const [owner, other, candidateA, candidateB] = await Promise.all([
        createTenantFixture("policy_owner", core),
        createTenantFixture("policy_other", core),
        createTenantFixture("policy_candidate_a", core),
        createTenantFixture("policy_candidate_b", core),
      ]);
      // 旧团队的创建者已离队不等于解散，回填需要查看整个团队的活跃成员。
      await administrativePool.query(`
        INSERT INTO "${schema}".tenants(id,kind,display_name,created_by_user_id,created_at) VALUES
          ('team_legacy_active','team','业务运营','user_policy_owner',now()),
          ('team_legacy_dissolved','team','历史项目','user_policy_owner',now());
        INSERT INTO "${schema}".memberships(tenant_id,id,user_id,role,status,created_at) VALUES
          ('team_legacy_active','member_legacy_previous','user_policy_owner','owner','revoked',now()),
          ('team_legacy_active','member_legacy_current','user_policy_other','owner','active',now()),
          ('team_legacy_dissolved','member_legacy_dissolved','user_policy_owner','owner','revoked',now());
        INSERT INTO "${schema}".team_member_directory(team_id,user_id,display_name,role,status,joined_at,updated_at) VALUES
          ('team_legacy_active','user_policy_other','业务运营','owner','active',now(),now());
        INSERT INTO "${schema}".platform_control_operators(user_id,role,status) VALUES ('user_policy_other','admin','active');
        INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at,status) VALUES
          ('user_policy_owner','tenant_policy_owner','owner@example.invalid','owner@example.invalid','陆明','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now(),'active');
      `);
      await administrativePool.query(`
        INSERT INTO "${schema}".app_users(id,kind,created_at) VALUES ('int_legacy_team','integration',now());
        INSERT INTO "${schema}".memberships(tenant_id,id,user_id,role,status,created_at)
          VALUES ('team_legacy_dissolved','member_legacy_integration','int_legacy_team','member','active',now());
      `);
      await expect(migrateUp(target.pool, target.context)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
        cause: { code: "23514" },
      });
      await administrativePool.query(`UPDATE "${schema}".memberships SET status='revoked'
        WHERE tenant_id='team_legacy_dissolved' AND id='member_legacy_integration'`);
      await migrateUp(target.pool, target.context);
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const teams = new PgTeamCollaborationRepository(teamPool);
      const current = await settings.read(other.user.id);
      const policy = {
        creationMode: "allowlist" as const,
        creatorUserIds: [owner.user.id],
        maxTeamsPerCreator: 2,
        maxMembersPerTeam: 2,
      };
      await settings.save(other.user.id, {
        requestId: "team_policy_update_01",
        expectedGeneration: 0,
        features: current.features,
        team: policy,
      });
      await expect(teams.capabilities({ actorUserId: other.user.id })).resolves.toMatchObject({
        creation: { canCreate: false, reason: "TEAM_CREATION_FORBIDDEN" },
      });
      const command = (id: string) => ({
        scope: owner.scope,
        teamId: tenantId(id),
        membershipId: membershipId(`member_${id}`),
        displayName: "新品筹备",
        createdAt: timestamp(0),
      });
      const commands = [command("team_policy_1"), command("team_policy_2")] as const;
      const creations = await Promise.all(commands.map((item) => teams.create(item)));
      expect(creations.map(({ outcome }) => outcome).sort()).toEqual([
        "succeeded",
        "team_creation_limit_reached",
      ]);
      const [accepted, retry] =
        creations[0]?.outcome === "succeeded" ? commands : [commands[1], commands[0]];
      const ownerScope = { tenantId: accepted.teamId, userId: owner.user.id };
      await expect(
        teams.rename({ scope: ownerScope, displayName: "新品发布" }),
      ).resolves.toMatchObject({ outcome: "succeeded", value: { displayName: "新品发布" } });
      await expect(teams.create(accepted)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { displayName: "新品发布" },
      });
      await expect(teams.create({ ...accepted, displayName: "不同请求" })).resolves.toEqual({
        outcome: "conflict",
      });
      const invitations = new PgTeamLinkInvitationRepository(teamPool);
      const createLinkProof = async (
        scope: typeof ownerScope,
        role: "admin" | "member",
        commandId: string,
      ) => {
        const link = await invitations.createLink({ scope, role, commandId });
        if (link.outcome !== "succeeded" || link.value.token === null)
          throw new Error(`未生成团队邀请：${link.outcome}`);
        return { token: link.value.token };
      };
      const memberProof = await createLinkProof(ownerScope, "member", "policy_invite_member");
      const claims = [candidateA.user.id, candidateB.user.id] as const;
      const joined = await Promise.all(
        claims.map((actorUserId) => invitations.accept({ actorUserId, proof: memberProof })),
      );
      expect(joined.map(({ outcome }) => outcome).sort()).toEqual([
        "succeeded",
        "team_member_limit_reached",
      ]);
      const [admitted, unadmitted] =
        joined[0]?.outcome === "succeeded" ? claims : [claims[1], claims[0]];
      const memberScope = { tenantId: accepted.teamId, userId: admitted };
      const outsider = { tenantId: accepted.teamId, userId: other.user.id };
      await expect(teams.listMembers({ scope: memberScope })).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: owner.user.id,
            displayName: "陆明",
            email: "owner@example.invalid",
            avatarRef: null,
          }),
          expect.objectContaining({
            userId: admitted,
            displayName: null,
            email: null,
            avatarRef: null,
          }),
        ]),
      );
      await expect(teams.listMembers({ scope: outsider })).resolves.toBeUndefined();
      await expect(
        withTenantTransaction(teamPool, outsider, (client) =>
          client.query("SELECT * FROM team_active_member_profiles"),
        ),
      ).resolves.toMatchObject({ rows: [] });
      await expect(teamPool.query("SELECT password_hash FROM user_accounts")).rejects.toMatchObject(
        { code: "42501" },
      );
      await expect(
        appPool.query("SELECT * FROM team_active_member_profiles"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(teams.leave({ scope: ownerScope })).resolves.toEqual({ outcome: "last_owner" });
      await expect(teams.leave({ scope: memberScope })).resolves.toEqual({
        outcome: "succeeded",
        value: undefined,
      });
      await expect(teams.listForUser({ scope: memberScope })).resolves.toEqual([]);
      const adminProof = await createLinkProof(ownerScope, "admin", "policy_invite_admin");
      await expect(
        invitations.accept({ actorUserId: admitted, proof: adminProof }),
      ).resolves.toMatchObject({
        outcome: "succeeded",
        value: { membership: { role: "admin" } },
      });
      await expect(
        invitations.createLink({
          scope: memberScope,
          role: "admin",
          commandId: "policy_denied_admin",
        }),
      ).resolves.toEqual({ outcome: "not_found" });
      const promoted = {
        scope: ownerScope,
        targetUserId: unadmitted,
        role: "admin" as const,
      };
      await settings.save(other.user.id, {
        requestId: "team_policy_three_members",
        expectedGeneration: 1,
        features: current.features,
        team: { ...policy, maxMembersPerTeam: 3 },
      });
      await expect(
        invitations.accept({ actorUserId: unadmitted, proof: memberProof }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(teams.changeRole({ ...promoted, scope: memberScope })).resolves.toEqual({
        outcome: "not_authorized",
      });
      await expect(teams.changeRole(promoted)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { role: "admin" },
      });
      await expect(
        teams.removeMember({ scope: ownerScope, targetUserId: unadmitted }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
      const integrations = new PgIntegrationAdminRepository(operatorPool);
      const createKey = (target: string) =>
        integrations.createKey(other.user.id, target, {
          name: "团队集成",
          scopes: ["threads:read"],
        });
      const lastSeat = {
        actorUserId: unadmitted,
        proof: await createLinkProof(ownerScope, "member", "policy_invite_last_seat"),
      };
      const [invited, key] = await Promise.all([
        invitations.accept(lastSeat),
        createKey(ownerScope.tenantId).catch((error: unknown) => error),
      ]);
      await expect(teams.listMembers({ scope: ownerScope })).resolves.toHaveLength(3);
      if (invited.outcome === "succeeded") {
        expect(key).toMatchObject({ code: "TEAM_MEMBER_LIMIT_REACHED" });
        await teams.removeMember({ scope: ownerScope, targetUserId: unadmitted });
      } else {
        expect(invited).toEqual({ outcome: "team_member_limit_reached" });
        expect(key).toMatchObject({ key: { id: expect.any(String) } });
        const { key: created } = key as Awaited<ReturnType<typeof createKey>>;
        await integrations.revokeKey(other.user.id, ownerScope.tenantId, created.id);
      }
      const teamAccess = new PgTeamRuntimeAccess(appPool);
      const teamOwner = await core.tenants.get(ownerScope);
      if (!teamOwner) throw new Error("团队负责人上下文不可见");
      const teamThread = createThread({
        id: threadId("thread_team_gate_release"),
        tenant: teamOwner.tenant,
        user: teamOwner.user,
        membership: teamOwner.membership,
        title: "团队采购记录",
        now: timestamp(5),
      });
      const teamWorkspace = createWorkspace({
        id: workspaceId("workspace_team_gate_release"),
        thread: teamThread,
        now: timestamp(6),
      });
      const threadCreation = new PgThreadCreation(appPool);
      const createTeamThread = () =>
        threadCreation.createThread({
          scope: ownerScope,
          ...teamOwner,
          thread: teamThread,
          workspace: teamWorkspace,
          idempotency: { key: "team-gate-thread", requestHash: sha256Digest("a".repeat(64)) },
        });
      await expect(createTeamThread()).resolves.toMatchObject({ outcome: "created" });
      const teamRun = createRun({
        id: runId("run_team_gate_release"),
        thread: teamThread,
        now: timestamp(7),
      });
      const enqueueTeam = () =>
        new PgRunDispatchCreation(appPool).createQueuedRun({
          scope: ownerScope,
          thread: teamThread,
          run: teamRun,
          inputText: "整理会议纪要",
          idempotency: { key: "team-gate-run", requestHash: sha256Digest("a".repeat(64)) },
        });
      await expect(enqueueTeam()).resolves.toMatchObject({ outcome: "created" });
      const claimQueue = () =>
        new PgRunDispatchOutbox(appPool).claim({
          tenantId: accepted.teamId,
          dispatcherId: "team-runtime-gate",
          limit: 1,
          leaseMilliseconds: 2000,
        });
      const claimRun = () =>
        new PgExecutionPersistence(appPool).claim({
          scope: {
            tenantId: accepted.teamId,
            threadId: teamThread.id,
            workspaceId: teamWorkspace.id,
            runId: teamRun.id,
            rootRunId: teamRun.id,
          },
          workerId: "team-runtime-worker",
          leaseDurationMs: 30_000,
        });
      const webhooks = new PgWebhookRepository(appPool);
      const subscribe = (scope: typeof ownerScope, label: string) =>
        webhooks.create({
          scope,
          name: label,
          endpointUrl: "https://hooks.example.invalid/team-policy",
          eventTypes: ["run.succeeded"],
          secret: webhookSecret(label),
        });
      const teamHook = await subscribe(ownerScope, "team");
      const enqueueWebhook = (scope: typeof ownerScope, id: string) =>
        withTenantTransaction(appPool, scope, (client) =>
          enqueueRunStatusWebhook(client, {
            tenantId: scope.tenantId,
            runId: id,
            status: "succeeded",
            runVersion: 1,
            occurredAt: "2026-11-20T00:00:00.000Z",
          }),
        );
      await enqueueWebhook(ownerScope, teamRun.id);
      const webhookStore = new PgWebhookOutboxStore(dispatcher, { maxAttempts: 1 });
      const teamDelivery = await webhookStore.claim({ owner: "before-closure" });
      if (!teamDelivery) throw new Error("团队投递未领取");
      expect(teamDelivery).toMatchObject({ webhookId: teamHook.id, attempts: 1 });
      const resolving = Promise.withResolvers<void>();
      const resolved = Promise.withResolvers<void>();
      let startedRequest = false;
      const runner = new WebhookDispatcher({
        store: webhookStore,
        owner: "dns-race",
        cipher: {
          decrypt: () => {
            startedRequest = true;
            throw new Error("关停后不应解密密钥或开始请求");
          },
        },
        resolveTarget: async (raw) => {
          resolving.resolve();
          await resolved.promise;
          const url = new URL(raw);
          return {
            url,
            hostname: url.hostname,
            servername: url.hostname,
            hostHeader: url.host,
            address: "127.0.0.1",
            addresses: ["127.0.0.1"],
          };
        },
      });
      const waitingOnDns = runner.deliver(teamDelivery);
      await resolving.promise;
      await settings.save(other.user.id, {
        requestId: "team_policy_disable_02",
        expectedGeneration: 2,
        features: { ...current.features, teams: false },
        team: policy,
      });
      resolved.resolve();
      await waitingOnDns;
      expect(startedRequest).toBe(false);
      const paused = await administrativePool.query(
        `SELECT outbox.state,outbox.attempts,outbox.event_id,hook.disabled_at
         FROM "${schema}".webhook_outbox outbox JOIN "${schema}".tenant_webhooks hook
           ON hook.tenant_id=outbox.tenant_id AND hook.id=outbox.webhook_id
         WHERE outbox.tenant_id=$1 AND outbox.id=$2`,
        [teamDelivery.tenantId, teamDelivery.id],
      );
      expect(paused.rows).toEqual([
        { state: "pending", attempts: 0, event_id: teamDelivery.eventId, disabled_at: null },
      ]);
      await expect(webhookStore.claim({ owner: "paused" })).resolves.toBeUndefined();
      const personalHook = await subscribe(owner.scope, "personal");
      const personalRun = "run_personal_team_webhook_gate";
      await seedWebhookRun(target, owner.tenant.id, owner.user.id, personalRun);
      await enqueueWebhook(owner.scope, personalRun);
      const personalDelivery = await webhookStore.claim({ owner: "personal" });
      if (!personalDelivery) throw new Error("团队关停不应影响个人投递");
      expect(personalDelivery.webhookId).toBe(personalHook.id);
      await expect(webhookStore.startSend(personalDelivery, 0, () => true)).resolves.toEqual({
        outcome: "started",
        value: true,
      });
      await webhookStore.settle(personalDelivery, { kind: "delivered" });
      await expect(teams.listForUser({ scope: owner.scope })).resolves.toEqual([]);
      await expect(teamAccess.requireEnabled(accepted.teamId)).rejects.toMatchObject({
        feature: "teams",
      });
      await expect(teamAccess.requireEnabled(owner.scope.tenantId)).resolves.toBeUndefined();
      await expect(createTeamThread()).rejects.toMatchObject({ feature: "teams" });
      await expect(enqueueTeam()).rejects.toMatchObject({ feature: "teams" });
      await expect(
        new PgRunDispatchCreation(appPool).replayQueuedRun({
          scope: ownerScope,
          thread: teamThread,
          idempotency: { key: "team-gate-run", requestHash: sha256Digest("a".repeat(64)) },
        }),
      ).rejects.toMatchObject({ feature: "teams" });
      await expect(claimQueue()).resolves.toEqual([]);
      await expect(claimRun()).resolves.toEqual({ outcome: "busy" });
      await expect(teams.create(accepted)).rejects.toMatchObject({ feature: "teams" });
      await expect(invitations.accept(lastSeat)).rejects.toMatchObject({ feature: "teams" });
      await expect(teams.listMembers({ scope: ownerScope })).rejects.toMatchObject({
        feature: "teams",
      });
      await expect(createKey(ownerScope.tenantId)).rejects.toMatchObject({
        code: "TEAMS_DISABLED",
      });
      await expect(createKey(other.tenant.id)).resolves.toMatchObject({
        key: { id: expect.any(String) },
      });
      await settings.save(other.user.id, {
        requestId: "team_policy_enable_03",
        expectedGeneration: 3,
        features: current.features,
        team: { ...policy, maxMembersPerTeam: 1 },
      });
      const reopened = await webhookStore.claim({ owner: "reopened" });
      if (!reopened) throw new Error("团队投递未恢复");
      expect(reopened).toMatchObject({
        id: teamDelivery.id,
        eventId: teamDelivery.eventId,
        attempts: 1,
      });
      await expect(
        webhookStore.startSend(teamDelivery, 0, () => {
          throw new Error("旧租约不应再次启动");
        }),
      ).resolves.toEqual({ outcome: "skip" });
      await expect(webhookStore.startSend(reopened, 0, (value) => value)).resolves.toEqual({
        outcome: "started",
        value: webhookSecret("team"),
      });
      await webhookStore.settle(reopened, { kind: "delivered" });
      await expect(webhookStore.claim({ owner: "after-settlement" })).resolves.toBeUndefined();
      await expect(teamAccess.requireEnabled(accepted.teamId)).resolves.toBeUndefined();
      await expect(claimQueue()).resolves.toHaveLength(1);
      await expect(claimRun()).resolves.toMatchObject({ outcome: "claimed" });
      await expect(teams.listMembers({ scope: ownerScope })).resolves.toHaveLength(2);
      await expect(
        teams.dissolve({
          scope: { tenantId: tenantId("team_legacy_active"), userId: other.user.id },
        }),
      ).resolves.toEqual({ outcome: "succeeded", value: undefined });
      await expect(createKey("team_legacy_active")).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(teams.create(retry)).resolves.toMatchObject({ outcome: "succeeded" });
      const fullTeamProof = await createLinkProof(
        { tenantId: retry.teamId, userId: owner.user.id },
        "member",
        "policy_invite_full_team",
      );
      await expect(
        invitations.accept({ actorUserId: admitted, proof: fullTeamProof }),
      ).resolves.toEqual({
        outcome: "team_member_limit_reached",
      });
    } finally {
      await Promise.all([operatorPool.end(), teamPool.end(), dispatcher.end(), appPool.end()]);
      await target.close();
    }
  });

  it("升级 0062 精确关联旧消费者已受理但未结算的 Run，不认领同键普通输入", async () => {
    const target = await createIsolatedMigrationTarget("schedule_source_upgrade");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const previous = await mkdtemp(join(tmpdir(), "hoox-schedule-0061-"));
    try {
      for (const migration of await loadMigrations()) {
        if (migration.version > 61) continue;
        for (const direction of ["up", "down"]) {
          const name = `${String(migration.version).padStart(4, "0")}_${migration.name}.${direction}.sql`;
          await copyFile(join(sourceMigrationDirectory, name), join(previous, name));
        }
      }
      await migrateUp(target.pool, { ...target.context, directory: previous });
      const core = new PgCoreRepositories(appPool);
      const fixtures = [];
      for (const exact of [true, false]) {
        const f = await createThreadFixture(`schedule_upgrade_${exact}`, core);
        const space = createWorkspace({
          id: workspaceId(`schedule_upgrade_space_${exact}`),
          thread: f.thread,
          now: timestamp(4),
        });
        await core.workspaces.create(f.scope, space);
        const name = `旧定时任务 "${exact}"`;
        const instruction = "检查中文与反斜线 \\，以及换行\n保留原文";
        const scheduledFor = new Date(Date.now() - 60_000).toISOString();
        const taskId = `task-upgrade-${exact}`;
        const occurrenceId = `occurrence-upgrade-${exact}`;
        await withTenantTransaction(appPool, f.scope, async (client) => {
          await client.query(
            `INSERT INTO scheduled_tasks(tenant_id,id,owner_user_id,source_thread_id,target_thread_id,
            name,instruction,timezone,status,overlap_policy,current_revision,last_run_at)
            VALUES($1,$2,$3,$4,$4,$5,$6,'UTC','completed','coalesce',1,$7)`,
            [f.tenant.id, taskId, f.user.id, f.thread.id, name, instruction, scheduledFor],
          );
          await client.query(
            `INSERT INTO scheduled_task_revisions(tenant_id,task_id,revision,name,instruction,timezone,first_run_at,overlap_policy)
            VALUES($1,$2,1,$3,$4,'UTC',$5,'coalesce')`,
            [f.tenant.id, taskId, name, instruction, scheduledFor],
          );
          await client.query(
            `INSERT INTO scheduled_task_occurrences(tenant_id,id,task_id,task_revision,scheduled_for,state,dispatch_attempts)
            VALUES($1,$2,$3,1,$4,'dispatching',1)`,
            [f.tenant.id, occurrenceId, taskId, scheduledFor],
          );
        });
        const run = createRun({
          id: runId(`run_schedule_upgrade_${exact}`),
          thread: f.thread,
          now: timestamp(5),
        });
        const inputText = scheduledTaskInputText({ name, instruction });
        await expect(core.runs.create(f.scope, run)).resolves.toMatchObject({ outcome: "created" });
        const receiptId = `receipt-schedule-upgrade-${exact}`;
        // 夹具针对 0061；当前路由期望后续迁移新增的重放标记。
        await withTenantTransaction(appPool, f.scope, (client) =>
          client.query(
            `INSERT INTO thread_input_receipts(tenant_id,thread_id,receipt_id,client_request_id,
              request_digest,requested_mode,state,disposition,queued_run_id,queue_sequence,input_sequence,
              input_text,body_digest,body_size_bytes)
             VALUES($1,$2,$3,$4,$5,'follow_up','pending','queued',$6,1,1,$7,$8,$9)`,
            [
              f.tenant.id,
              f.thread.id,
              receiptId,
              `automation.${occurrenceId}`,
              exact ? digestCanonical([taskId, occurrenceId, inputText]) : "2".repeat(64),
              run.id,
              inputText,
              "3".repeat(64),
              Buffer.byteLength(inputText, "utf8"),
            ],
          ),
        );
        fixtures.push({ f, exact, run, receiptId });
      }
      await migrateUp(target.pool, target.context);
      await migrateUp(target.pool, target.context);
      for (const { f, exact, run, receiptId } of fixtures) {
        const linked = await withTenantTransaction(appPool, f.scope, (client) =>
          client.query(
            "SELECT state,run_id,receipt_id FROM scheduled_task_occurrences WHERE tenant_id=$1",
            [f.tenant.id],
          ),
        );
        expect(linked.rows).toEqual([
          exact
            ? { state: "enqueued", run_id: run.id, receipt_id: receiptId }
            : { state: "dispatching", run_id: null, receipt_id: null },
        ]);
        const storedReceipt = await withTenantTransaction(appPool, f.scope, (client) =>
          client.query(
            "SELECT legacy_request_digest FROM thread_input_receipts WHERE receipt_id=$1",
            [receiptId],
          ),
        );
        expect(storedReceipt.rows).toEqual([{ legacy_request_digest: !exact }]);
      }
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
      await rm(previous, { recursive: true, force: true });
    }
  });

  it("定时任务关闭时拒绝操作、停止派发，恢复后跳过历史循环并只补跑一次性任务", async () => {
    const target = await createIsolatedMigrationTarget("scheduled_gate");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({
      connectionString: operatorUrl.toString(),
      schema: target.context.schema,
    });
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const fixture = await createThreadFixture("scheduled_gate", core);
      const workspace = createWorkspace({
        id: workspaceId("workspace_scheduled_gate"),
        thread: fixture.thread,
        now: timestamp(4),
      });
      await core.workspaces.create(fixture.scope, workspace);
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active')",
        [fixture.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const initial = await settings.read(fixture.user.id);
      const toggle = (enabled: boolean, generation: number) =>
        settings.save(fixture.user.id, {
          requestId: `scheduled_gate_${generation}`,
          expectedGeneration: generation,
          features: { ...initial.features, scheduledTasks: enabled },
          team: initial.team,
        });
      const repository = new PgScheduledTaskRepository(appPool);
      const due = new PgScheduledTaskDueConsumer(appPool);
      const runDispatch = new PgRunDispatchOutbox(appPool);
      const createDue = (name: string, hoursAgo: number, recurring = false) => {
        const mutation = {
          action: "create",
          sourceThreadId: fixture.thread.id,
          targetThreadId: fixture.thread.id,
          name,
          instruction: "整理本期财务数据",
          firstRunAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
          timezone: "UTC",
          ...(recurring ? { rrule: "FREQ=DAILY;INTERVAL=1" } : {}),
        } satisfies Parameters<PgScheduledTaskRepository["mutate"]>[0]["mutation"];
        return repository.mutate({
          scope: fixture.scope,
          commandId: `scheduled_${name}`,
          requestDigest: digestCanonical(mutation),
          mutation,
        });
      };
      expect(await createDue("recurring", 48, true)).toMatchObject({ outcome: "applied" });
      const once = await createDue("once", 2);
      if (once.outcome !== "applied") throw new Error("一次性任务夹具未创建");
      const count = () =>
        withTenantTransaction(appPool, fixture.scope, (client) =>
          client.query("SELECT state,run_id,receipt_id FROM scheduled_task_occurrences"),
        );
      const runClaims = () =>
        runDispatch.claim({
          tenantId: fixture.tenant.id,
          dispatcherId: "scheduled-gate-test",
          limit: 1,
          leaseMilliseconds: 2000,
        });
      await toggle(false, 0);
      await expect(repository.list({ scope: fixture.scope })).rejects.toMatchObject({
        feature: "scheduledTasks",
      });
      await expect(createDue("disabled", 1)).rejects.toMatchObject({ feature: "scheduledTasks" });
      await expect(due.drainTenant(fixture.tenant.id)).resolves.toBe(0);
      expect((await count()).rowCount).toBe(0);
      await toggle(true, 1);
      await expect(due.drainTenant(fixture.tenant.id)).resolves.toBe(0);
      const [recurring] = (await repository.list({ scope: fixture.scope })).filter(
        ({ name }) => name === "recurring",
      );
      expect(Date.parse(recurring?.nextRunAt ?? "")).toBeGreaterThan(Date.now());
      await withTenantTransaction(appPool, fixture.scope, async (client) => {
        await client.query(
          `INSERT INTO scheduled_task_occurrences(tenant_id,id,task_id,task_revision,scheduled_for,state,dispatch_attempts)
          SELECT tenant_id,'occurrence-last-budget',id,current_revision,next_run_at,'failed',4
          FROM scheduled_tasks WHERE tenant_id=$1 AND id=$2`,
          [fixture.tenant.id, once.task.id],
        );
        await client.query(
          "UPDATE scheduled_tasks SET status='completed',next_run_at=NULL WHERE tenant_id=$1 AND id=$2",
          [fixture.tenant.id, once.task.id],
        );
      });
      let shutDownBeforeSubmit = false;
      const interrupted = new PgScheduledTaskDueConsumer({
        connect: async () => {
          const client = await appPool.connect();
          return {
            release: (error?: Error) => client.release(error),
            query: async (
              query: string | { text: string; values?: unknown[] },
              params?: unknown[],
            ) => {
              const text = typeof query === "string" ? query : query.text;
              if (!shutDownBeforeSubmit && text.includes("SELECT status FROM memberships")) {
                shutDownBeforeSubmit = true;
                await toggle(false, 2);
              }
              return client.query(query, params);
            },
          };
        },
      } as Pool);
      await expect(interrupted.drainTenant(fixture.tenant.id)).resolves.toBe(0);
      expect(shutDownBeforeSubmit).toBe(true);
      const paused = await withTenantTransaction(appPool, fixture.scope, (client) =>
        client.query(
          "SELECT state,dispatch_attempts,dispatch_claim_id,run_id FROM scheduled_task_occurrences WHERE id='occurrence-last-budget'",
        ),
      );
      expect(paused.rows).toEqual([
        { state: "failed", dispatch_attempts: 4, dispatch_claim_id: null, run_id: null },
      ]);
      await toggle(true, 3);
      expect(
        (
          await Promise.all([
            due.drainTenant(fixture.tenant.id),
            due.drainTenant(fixture.tenant.id),
          ])
        ).sort(),
      ).toEqual([0, 1]);
      expect((await count()).rows).toMatchObject([
        { state: "enqueued", run_id: expect.any(String), receipt_id: expect.any(String) },
      ]);
      await toggle(false, 4);
      await expect(runClaims()).resolves.toEqual([]);
      await toggle(true, 5);
      const [dispatch] = await runClaims();
      if (dispatch === undefined) throw new Error("一次性任务未恢复派发");
      const routing = new PgThreadInputRouting(appPool);
      const manual = async (id: string) => {
        const run = createRun({ id: runId(id), thread: fixture.thread, now: timestamp(5) });
        await expect(
          routing.submit({
            scope: fixture.scope,
            thread: fixture.thread,
            fallbackRun: run,
            inputText: id,
            attachments: [],
            mode: "follow_up",
            fallbackToFollowUp: false,
            idempotency: { key: id, requestHash: createHash("sha256").update(id).digest("hex") },
          }),
        ).resolves.toMatchObject({ outcome: "accepted", queuedRun: { id } });
        return run;
      };
      const firstManual = await manual("run_manual_before_shutdown");
      await toggle(false, 6);
      const secondManual = await manual("run_manual_after_shutdown");
      const worker = new PgExecutionPersistence(appPool);

      const claim = () =>
        worker.claim({
          scope: {
            tenantId: fixture.tenant.id,
            threadId: fixture.thread.id,
            workspaceId: workspace.id,
            runId: runId(dispatch.scope.runId),
            rootRunId: runId(dispatch.scope.rootRunId),
          },
          workerId: "scheduled-feature-test-worker",
          leaseDurationMs: 30_000,
        });
      await expect(claim()).resolves.toEqual({ outcome: "busy" });
      const compete = async () => (await Promise.all([runClaims(), runClaims()])).flat();
      for (const manualRun of [firstManual, secondManual]) {
        const deliveries = await compete();
        expect(deliveries.map((item) => item.scope.runId)).toEqual([manualRun.id]);
        const [delivery] = deliveries;
        if (!delivery) throw new Error("手动输入未派发");
        await runDispatch.acknowledge({ claim: dispatch, outcome: "dispatched" });
        const manualClaim = await worker.claim({
          scope: {
            tenantId: fixture.tenant.id,
            threadId: fixture.thread.id,
            runId: manualRun.id,
            rootRunId: manualRun.id,
            workspaceId: workspace.id,
          },
          workerId: "manual-worker",
          leaseDurationMs: 30_000,
        });
        if (manualClaim.outcome !== "claimed")
          throw new Error(`手动 Run 领取失败：${manualClaim.outcome}`);
        await runDispatch.acknowledge({ claim: delivery, outcome: "dispatched" });
        const steps = [
          { nextAttemptStatus: "running" },
          { nextAttemptStatus: "finalizing", nextStage: "finalizing" },
          {
            nextAttemptStatus: "succeeded",
            nextRunStatus: "succeeded",
            nextStage: "finished",
            releaseFences: true,
          },
        ] as const;
        for (const [expectedAttemptVersion, step] of steps.entries()) {
          const command = {
            schemaVersion: 1,
            idempotencyKey: `${manualRun.id}/${expectedAttemptVersion}`,
            fence: manualClaim.fence,
            expectedAttemptVersion,
            events: [],
            outbox: [],
            ...step,
          } as const;
          await expect(
            worker.mutate({ ...command, commandDigest: runtimeMutationDigest(command) }),
          ).resolves.toMatchObject({ outcome: "applied" });
        }
      }
      await expect(compete()).resolves.toEqual([]);
      await toggle(true, 7);
      const restored = await compete();
      expect(restored).toMatchObject([
        { outboxId: dispatch.outboxId, scope: { runId: dispatch.scope.runId } },
      ]);
      // 排队与已派发都不算执行中；Run 进入 running 后列表才标记本任务。
      const executing = async () =>
        Object.fromEntries(
          (await repository.list({ scope: fixture.scope })).map((task) => [
            task.name,
            task.executing,
          ]),
        );
      await expect(executing()).resolves.toEqual({ once: false, recurring: false });
      const scheduledClaim = await claim();
      if (scheduledClaim.outcome !== "claimed") throw new Error("定时 Run 未领取");
      const started = {
        schemaVersion: 1,
        idempotencyKey: "scheduled-run/running",
        fence: scheduledClaim.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "running",
        events: [],
        outbox: [],
      } as const;
      await expect(
        worker.mutate({ ...started, commandDigest: runtimeMutationDigest(started) }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(executing()).resolves.toEqual({ once: true, recurring: false });
      await expect(due.drainTenant(fixture.tenant.id)).resolves.toBe(0);
      expect((await count()).rowCount).toBe(1);
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end(), operatorPool.end()]);
      await target.close();
    }
  });

  it("个性化关停使真实 Runtime 与 Team Coordinator 拒绝设置，并省略 Worker 的既有偏好", async () => {
    const target = await createIsolatedMigrationTarget("feature_personalization");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({
      connectionString: operatorUrl.toString(),
      schema: target.context.schema,
    });
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("feature_per", new PgCoreRepositories(appPool));
      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active')",
        [fixture.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const preferences = new PgPersonalizationSettingsRepository(appPool, teamPool);
      const worker = new PgPersonalizationSettingsRepository(appPool);
      const personal = {
        scope: fixture.scope,
        content: "优先用中文回答",
        expectedVersion: 0,
        applyToTeamTasks: true,
      };
      await expect(preferences.updatePersonal(personal)).resolves.toMatchObject({
        outcome: "succeeded",
      });
      await expect(worker.resolveForRun(personal)).resolves.toEqual({
        user: { content: personal.content, version: 1 },
      });
      let providerStarts = 0;
      const invoke = () => ({ started: ++providerStarts });
      await expect(worker.withRunPersonalizationFeature(invoke)).resolves.toEqual({ started: 1 });
      const initial = await settings.read(fixture.user.id);
      await settings.save(fixture.user.id, {
        requestId: "disable_personalization",
        expectedGeneration: 0,
        team: initial.team,
        features: { ...initial.features, personalization: false },
      });
      await expect(preferences.getPersonal(personal)).rejects.toMatchObject({
        feature: "personalization",
      });
      await expect(preferences.updatePersonal(personal)).rejects.toMatchObject({
        feature: "personalization",
      });
      await expect(preferences.updateTeam(personal)).rejects.toMatchObject({
        feature: "personalization",
      });
      await expect(worker.withRunPersonalizationFeature(invoke)).rejects.toMatchObject({
        feature: "personalization",
      });
      expect(providerStarts).toBe(1);
      await expect(worker.resolveForRun(personal)).resolves.toEqual({});
      await settings.save(fixture.user.id, {
        requestId: "enable_personalization",
        expectedGeneration: 1,
        team: initial.team,
        features: initial.features,
      });
      await expect(preferences.getPersonal(personal)).resolves.toMatchObject({
        content: personal.content,
        version: 1,
      });
      await expect(worker.resolveForRun(personal)).resolves.toEqual({
        user: { content: personal.content, version: 1 },
      });
    } finally {
      await operatorPool.end();
      await teamPool.end();
      await dispatcher.end();
      await appPool.end();
      await target.close();
    }
  });

  it("展示档位按账号默认重要节点，只能读写自己的，个性化关停时拒绝", async () => {
    const target = await createIsolatedMigrationTarget("display_preferences");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    const operatorUrl = new URL(target.connectionString);
    operatorUrl.username = target.context.adminControlRole;
    const operatorPool = createPostgresPool({
      connectionString: operatorUrl.toString(),
      schema: target.context.schema,
    });
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const first = await createFixture("display_first", core);
      const second = await createFixture("display_second", core);
      const preferences = new PgPersonalizationSettingsRepository(appPool, teamPool);

      await expect(preferences.getDisplayPreferences(first.user.id)).resolves.toEqual({
        displayDetail: "milestones",
      });
      await preferences.updateDisplayPreferences(first.user.id, { displayDetail: "result" });
      await expect(
        preferences.updateDisplayPreferences(first.user.id, { displayDetail: "detailed" }),
      ).resolves.toEqual({ displayDetail: "detailed" });
      await expect(preferences.getDisplayPreferences(first.user.id)).resolves.toEqual({
        displayDetail: "detailed",
      });
      await expect(preferences.getDisplayPreferences(second.user.id)).resolves.toEqual({
        displayDetail: "milestones",
      });
      // 即使查询不带用户条件，运行时角色也只能看到和改到自己的行。
      await withTransaction(appPool, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [second.user.id]);
        await expect(client.query("SELECT 1 FROM user_display_preferences")).resolves.toMatchObject(
          { rowCount: 0 },
        );
        await expect(
          client.query("UPDATE user_display_preferences SET display_detail='result'"),
        ).resolves.toMatchObject({ rowCount: 0 });
      });

      await target.pool.query(
        "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active')",
        [first.user.id],
      );
      const settings = new PgUserAppFeatureSettingsRepository(operatorPool);
      const initial = await settings.read(first.user.id);
      await settings.save(first.user.id, {
        requestId: "disable_personalization",
        expectedGeneration: 0,
        team: initial.team,
        features: { ...initial.features, personalization: false },
      });
      await expect(preferences.getDisplayPreferences(first.user.id)).rejects.toMatchObject({
        feature: "personalization",
      });
      await expect(
        preferences.updateDisplayPreferences(first.user.id, { displayDetail: "result" }),
      ).rejects.toMatchObject({ feature: "personalization" });
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end(), operatorPool.end()]);
      await target.close();
    }
  });

  it("历史消息去掉节点标记并带回节点与过程定位，分支副本只保留节点文字", async () => {
    const target = await createIsolatedMigrationTarget("history_milestones");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const core = new PgCoreRepositories(appPool);
      const fixture = await createFixture("milestones", core);
      const { scope, thread, run, workspace } = fixture;
      const raw = "好的。【节点】任务已明确。【节点】日期核验无误。";
      const answer = "【节点】通知已经拟好。";
      const nodeId = milestoneId(run.id, "任务已明确。");
      const process = { runId: run.id, attemptId: "attempt_milestones", after: -1, before: 3 };
      await withTenantTransaction(appPool, scope, async (client) => {
        await client.query(
          `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
           VALUES($1,$2,$3,$4,$2,'示例输入','{"items":[],"schemaVersion":2,"checkpointId":"initial"}',repeat('a',64))`,
          [scope.tenantId, run.id, thread.id, workspace.id],
        );
        await client.query(
          `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage)
           VALUES($1,'attempt_milestones',$2,$3,$4,$2,'running','model_execution_started')`,
          [scope.tenantId, run.id, thread.id, workspace.id],
        );
        await client.query(
          `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
           VALUES($1,'attempt_milestones',3,1,'agent_event',$2::jsonb)`,
          [
            scope.tenantId,
            JSON.stringify({
              type: "milestone.recorded",
              id: nodeId,
              text: "任务已明确。",
              process,
            }),
          ],
        );
        await client.query(
          "INSERT INTO thread_context_streams(tenant_id,thread_id,next_sequence) VALUES($1,$2,3)",
          [scope.tenantId, thread.id],
        );
        for (const [index, body] of [
          { text: raw, stopReason: "toolUse" },
          { text: answer, stopReason: "stop", phase: "final_answer" },
        ].entries())
          await client.query(
            `INSERT INTO thread_context_entries(tenant_id,thread_id,sequence,entry_id,run_id,kind,body_inline,body_sha256,body_size)
             VALUES($1,$2,$3,$4,$5,'assistant_message',$6::jsonb,$7,$8)`,
            [
              scope.tenantId,
              thread.id,
              index + 1,
              `milestone_entry_${index}`,
              run.id,
              JSON.stringify(body),
              digestCanonical(body),
              Buffer.byteLength(JSON.stringify(body)),
            ],
          );
      });
      const reader = new PgThreadContextReadRepository(appPool, {} as BlobStore);
      const read = (threadIdValue: typeof thread.id) =>
        reader.listMessages({ scope, threadId: threadIdValue, after: 0, limit: 100 });
      await expect(read(thread.id)).resolves.toMatchObject({
        items: [
          {
            text: "好的。\n任务已明确。\n日期核验无误。",
            milestones: [
              { id: nodeId, text: "任务已明确。", process },
              { id: milestoneId(run.id, "日期核验无误。"), text: "日期核验无误。" },
            ],
          },
          { text: "通知已经拟好。", phase: "final_answer" },
        ],
      });
      const source = await read(thread.id);
      if (source.outcome !== "found") throw new Error("未读到源对话");
      expect(source.items[1]).not.toHaveProperty("milestones");

      const child = createThread({
        id: threadId("thread_milestones_child"),
        tenant: fixture.tenant,
        user: fixture.user,
        membership: fixture.membership,
        title: "分支",
        now: timestamp(5),
      });
      await core.threads.create(scope, child);
      await expect(
        new PgThreadForkRepository(appPool).seed({
          scope,
          childThreadId: child.id,
          sourceTenantId: scope.tenantId,
          sourceThreadId: thread.id,
          kind: "branch",
          hasClientToolHistory: false,
          messages: source.items.map((item) => ({
            role: "assistant" as const,
            text: item.text,
            createdAt: item.createdAt,
            ...(item.milestones
              ? { milestones: item.milestones.map(({ id, text }) => ({ id, text })) }
              : {}),
          })),
        }),
      ).resolves.toBe("seeded");
      const copied = await read(child.id);
      if (copied.outcome !== "found") throw new Error("未读到分支");
      expect(copied.items[0]?.milestones).toEqual([
        { id: nodeId, text: "任务已明确。" },
        { id: milestoneId(run.id, "日期核验无误。"), text: "日期核验无误。" },
      ]);
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
    }
  });

  it("历史回复按追加输入切开的段标明有没有过程，收起标志不算", async () => {
    const target = await createIsolatedMigrationTarget("history_process");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("history_process", new PgCoreRepositories(appPool));
      const { scope, thread, run } = fixture;
      const entries = [
        { kind: "user_message", body: { text: "起草通知" } },
        { kind: "tool_call", tool: "bash", callId: "call_1", body: {} },
        { kind: "tool_result", tool: "bash", callId: "call_1", call: 2, body: {} },
        { kind: "assistant_message", body: { text: "通知已起草。", phase: "final_answer" } },
        { kind: "user_message", body: { text: "再短一点" } },
        {
          kind: "tool_call",
          tool: "collapse_process_for_final_answer",
          callId: "call_2",
          body: {},
        },
        {
          kind: "tool_result",
          tool: "collapse_process_for_final_answer",
          callId: "call_2",
          call: 6,
          body: {},
        },
        { kind: "assistant_message", body: { text: "已经改短。", phase: "final_answer" } },
        { kind: "user_message", body: { text: "核对日期" } },
        { kind: "assistant_message", body: { text: "先查日历。", phase: "commentary" } },
        { kind: "tool_call", tool: "bash", callId: "call_3", body: {} },
        { kind: "tool_result", tool: "bash", callId: "call_3", call: 11, body: {} },
      ];
      await withTenantTransaction(appPool, scope, async (client) => {
        await client.query(
          "INSERT INTO thread_context_streams(tenant_id,thread_id,next_sequence) VALUES($1,$2,$3)",
          [scope.tenantId, thread.id, entries.length + 1],
        );
        for (const [index, entry] of entries.entries())
          await client.query(
            `INSERT INTO thread_context_entries(tenant_id,thread_id,sequence,entry_id,run_id,kind,
               tool_call_id,tool_name,tool_call_sequence,body_inline,body_sha256,body_size)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
            [
              scope.tenantId,
              thread.id,
              index + 1,
              `process_entry_${index}`,
              run.id,
              entry.kind,
              entry.callId ?? null,
              entry.tool ?? null,
              entry.call ?? null,
              JSON.stringify(entry.body),
              digestCanonical(entry.body),
              Buffer.byteLength(JSON.stringify(entry.body)),
            ],
          );
      });
      const reader = new PgThreadContextReadRepository(appPool, {} as BlobStore);
      const replies = async (after: number, limit: number) => {
        const read = await reader.listMessages({ scope, threadId: thread.id, after, limit });
        if (read.outcome !== "found") throw new Error("未读到对话");
        return read.items
          .filter((item) => item.role === "assistant")
          .map((item) => [item.text, item.hasProcess ?? false]);
      };
      await expect(replies(0, 100)).resolves.toEqual([
        ["通知已起草。", true],
        ["已经改短。", false],
        ["先查日历。", true],
      ]);
      // 工具调用落在上一页时，这一页的回复照样标明。
      await expect(replies(3, 1)).resolves.toEqual([["通知已起草。", true]]);
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
    }
  });

  it("没有收起标志时按工具调用顺序推断历史回复的最终回复", async () => {
    const target = await createIsolatedMigrationTarget("history_final_reply");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("history_final", new PgCoreRepositories(appPool));
      const { scope, thread, run } = fixture;
      const user = (text: string) => ({ kind: "user_message", body: { text } });
      const say = (text: string) => ({ kind: "assistant_message", body: { text } });
      const call = (callId: string, tool = "bash") => ({
        kind: "tool_call",
        tool,
        callId,
        body: {},
      });
      const result = (callId: string, callSequence: number, tool = "bash") => ({
        kind: "tool_result",
        tool,
        callId,
        call: callSequence,
        body: {},
      });
      const entries = [
        user("整理材料"),
        say("先读附件。"),
        call("call_1"),
        result("call_1", 3),
        say("开始起草。"),
        call("call_2"),
        result("call_2", 6),
        say("通知已经整理好。"),
        user("附上名单"),
        say("先找名单。"),
        call("call_3"),
        result("call_3", 11),
        say("名单已附上。"),
        call("call_4", "deliver_file"),
        result("call_4", 14, "deliver_file"),
        say(""),
      ];
      let sequence = 0;
      const append = (added: readonly (typeof entries)[number][]) =>
        withTenantTransaction(appPool, scope, async (client) => {
          for (const entry of added) {
            sequence += 1;
            await client.query(
              `INSERT INTO thread_context_entries(tenant_id,thread_id,sequence,entry_id,run_id,kind,
                 tool_call_id,tool_name,tool_call_sequence,body_inline,body_sha256,body_size)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)`,
              [
                scope.tenantId,
                thread.id,
                sequence,
                `final_entry_${sequence}`,
                run.id,
                entry.kind,
                "callId" in entry ? entry.callId : null,
                "tool" in entry ? entry.tool : null,
                "call" in entry ? entry.call : null,
                JSON.stringify(entry.body),
                digestCanonical(entry.body),
                Buffer.byteLength(JSON.stringify(entry.body)),
              ],
            );
          }
        });
      await withTenantTransaction(appPool, scope, (client) =>
        client.query(
          "INSERT INTO thread_context_streams(tenant_id,thread_id,next_sequence) VALUES($1,$2,100)",
          [scope.tenantId, thread.id],
        ),
      );
      await append(entries);
      const reader = new PgThreadContextReadRepository(appPool, {} as BlobStore);
      const finals = async (after = 0, limit = 100) => {
        const read = await reader.listMessages({ scope, threadId: thread.id, after, limit });
        if (read.outcome !== "found") throw new Error("未读到对话");
        return read.items
          .filter((item) => item.role === "assistant" && item.finalReply)
          .map((item) => item.sequence);
      };
      const setStatus = (status: string) =>
        withTenantTransaction(appPool, scope, async (client) => {
          const updated = await client.query(
            "UPDATE runs SET status=$3 WHERE tenant_id=$1 AND id=$2",
            [scope.tenantId, run.id, status],
          );
          expect(updated.rowCount).toBe(1);
        });
      // 停在工具调用上的停止、失败和等待回答不推断。
      for (const status of ["cancelled", "failed", "waiting"]) {
        await setStatus(status);
        await expect(finals()).resolves.toEqual([]);
      }
      // 运行成功：最终回复后面只剩交付调用时，最后一段正文就是回复；追加输入之前的段不算。
      await setStatus("succeeded");
      await expect(finals()).resolves.toEqual([13]);
      await expect(finals(7, 1)).resolves.toEqual([]);
      await expect(finals(12, 1)).resolves.toEqual([13]);
      // 最后一次工具调用之后的正文在任何状态下都是回复。
      await append([say("名单放在附件里。")]);
      for (const status of ["succeeded", "cancelled"]) {
        await setStatus(status);
        await expect(finals()).resolves.toEqual([17]);
      }
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
    }
  });

  it("个性化设置可连续改写与清空，只有过期版本号才冲突", async () => {
    const target = await createIsolatedMigrationTarget("personalization_versions");
    const { runtime: appPool, team: teamPool, dispatcher } = await webhookIsolatedPools(target);
    try {
      await migrateUp(target.pool, target.context);
      const fixture = await createFixture("per_versions", new PgCoreRepositories(appPool));
      const preferences = new PgPersonalizationSettingsRepository(appPool, teamPool);
      const { scope } = fixture;
      const save = (content: string, expectedVersion: number, applyToTeamTasks = true) =>
        preferences.updatePersonal({ scope, content, expectedVersion, applyToTeamTasks });

      // 没有记录时，非 0 版本号不能凭空写入。
      await expect(save("过期页面", 1)).resolves.toEqual({ outcome: "conflict" });
      await expect(save("首次保存", 0)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { content: "首次保存", version: 1 },
      });
      await expect(save("改过内容", 1)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { content: "改过内容", version: 2 },
      });
      await expect(save("", 2)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { content: "", version: 3 },
      });
      await expect(save("", 3, false)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { applyToTeamTasks: false, version: 4 },
      });
      // 两个窗口都基于版本 4：先到者成功，后到者与仍以为未创建的页面都冲突。
      await expect(save("窗口甲", 4)).resolves.toMatchObject({ outcome: "succeeded" });
      await expect(save("窗口乙", 4)).resolves.toEqual({ outcome: "conflict" });
      await expect(save("窗口丙", 0)).resolves.toEqual({ outcome: "conflict" });
      await expect(preferences.getPersonal({ scope })).resolves.toMatchObject({
        content: "窗口甲",
        version: 5,
      });

      const teamId = tenantId("team-per-versions");
      await withTenantTransaction(
        target.pool,
        { tenantId: teamId, userId: scope.userId },
        async (client) => {
          await client.query(
            `INSERT INTO tenants(id,kind,display_name,created_by_user_id,created_at,team_creation_name)
             VALUES ($1,'team','偏好团队',$2,clock_timestamp(),'偏好团队')`,
            [teamId, scope.userId],
          );
          await client.query(
            `INSERT INTO memberships(tenant_id,id,user_id,role,status,created_at)
             VALUES ($1,'member-per-versions',$2,'owner','active',clock_timestamp())`,
            [teamId, scope.userId],
          );
        },
      );
      const teamScope = { tenantId: teamId, userId: scope.userId };
      const saveTeam = (content: string, expectedVersion: number) =>
        preferences.updateTeam({ scope: teamScope, content, expectedVersion });
      await expect(saveTeam("过期页面", 1)).resolves.toEqual({ outcome: "conflict" });
      await expect(saveTeam("团队首版", 0)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { version: 1 },
      });
      await expect(saveTeam("团队改版", 1)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { content: "团队改版", version: 2 },
      });
      await expect(saveTeam("", 2)).resolves.toMatchObject({
        outcome: "succeeded",
        value: { content: "", version: 3 },
      });
      await expect(saveTeam("另一管理员", 2)).resolves.toEqual({ outcome: "conflict" });
      await expect(saveTeam("又一页面", 0)).resolves.toEqual({ outcome: "conflict" });
    } finally {
      await Promise.all([appPool.end(), teamPool.end(), dispatcher.end()]);
      await target.close();
    }
  });

  it("功能策略迁移保留旧账号、拒绝越权查询，串行处理代数及幂等写入", async () => {
    const target = await createIsolatedMigrationTarget("features", { throughVersion: 78 });
    const targetSchema = target.context.schema;
    const url = new URL(target.connectionString);
    url.username = target.context.adminControlRole;
    const controlPool = createPostgresPool({
      connectionString: url.toString(),
      schema: targetSchema,
    });
    const appPool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: targetSchema,
    });
    const features = {
      teams: true,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: true,
      skillCenter: true,
    };
    const defaults = {
      generation: 0,
      features,
      team: {
        creationMode: "all",
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: null,
        creatorUserIds: [],
      },
    };
    const down = () =>
      migrateDown(target.pool, {
        ...target.context,
        targetVersion: 55,
        allowDestructive: true,
        environment: "test",
      });
    try {
      const firstInstall = await migrateUp(target.pool, target.context);
      await down();
      await administrativePool.query(`INSERT INTO "${targetSchema}".app_users(id,created_at) VALUES
        ('user_features_operator',now()),('user_features_viewer',now()),('user_features_sales',now()),('user_features_retired',now());
        INSERT INTO "${targetSchema}".platform_control_operators(user_id,role,status) VALUES
        ('user_features_operator','operator','active'),('user_features_viewer','viewer','active');
        INSERT INTO "${targetSchema}".tenants(id,kind,owner_user_id,created_at) VALUES
        ('tenant_features_sales','personal','user_features_sales',now()),('tenant_features_retired','personal','user_features_retired',now());
        INSERT INTO "${targetSchema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at,status) VALUES
        ('user_features_sales','tenant_features_sales','sales@example.invalid','sales@example.invalid','陈颂','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now(),'active'),
        ('user_features_retired','tenant_features_retired','retired@example.invalid','retired@example.invalid','周平','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now(),'disabled');`);
      const upgraded = await migrateUp(target.pool, target.context);
      expect(upgraded.map(({ version }) => version)).toEqual(
        firstInstall.map(({ version }) => version),
      );
      const repo = new PgUserAppFeatureSettingsRepository(controlPool);
      const operatorId = "user_features_operator";
      await expect(repo.read(operatorId)).resolves.toEqual(defaults);
      await expect(repo.read("user_features_viewer")).rejects.toMatchObject({ kind: "forbidden" });
      await expect(
        repo.listTeamCreators(operatorId, { query: "example.invalid" }),
      ).resolves.toEqual([
        { userId: "user_features_sales", displayName: "陈颂", email: "sales@example.invalid" },
      ]);
      await expect(repo.listTeamCreators("user_features_viewer", {})).rejects.toMatchObject({
        kind: "forbidden",
      });
      await expect(repo.isInvitationMailConfigured(operatorId)).resolves.toBe(false);
      await expect(repo.isInvitationMailConfigured("user_features_viewer")).rejects.toMatchObject({
        kind: "forbidden",
      });
      await target.pool.query(
        `INSERT INTO identity_auth_configuration(
        singleton,version_token,configuration,secrets_ciphertext,secrets_nonce,secrets_tag,updated_by
      ) VALUES ('global',1,$1,decode('00','hex'),decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),$2)`,
        [
          {
            smtpHost: "smtp.example.invalid",
            smtpUsername: "placeholder",
            emailFromAddress: "sender@example.invalid",
            smtpPasswordConfigured: true,
            emailVerificationEnabled: false,
          },
          operatorId,
        ],
      );
      await expect(repo.isInvitationMailConfigured(operatorId)).resolves.toBe(true);
      await expect(
        appPool.query("SELECT * FROM feature_team_invitation_mail_configuration"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        controlPool.query("SELECT * FROM feature_team_invitation_mail_configuration"),
      ).resolves.toMatchObject({ rows: [] });
      await expect(
        withTransaction(controlPool, async (client) => {
          await client.query("SELECT set_config('app.user_id',$1,true)", [operatorId]);
          return (await client.query("SELECT secrets_ciphertext FROM identity_auth_configuration"))
            .rows;
        }),
      ).resolves.toEqual([]);
      await expect(appPool.query("SELECT * FROM team_creator_allowlist")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        appPool.query("SELECT * FROM feature_team_creator_accounts"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        controlPool.query("SELECT * FROM feature_team_creator_accounts"),
      ).resolves.toMatchObject({ rows: [] });
      await expect(
        controlPool.query("SELECT password_hash FROM user_accounts"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        withTransaction(
          appPool,
          async (client) => {
            await lockUserAppFeatures(client, ["teams"], "shared");
            return readUserAppFeatures(client);
          },
          { readOnly: true },
        ),
      ).resolves.toEqual(features);
      const command = {
        requestId: "features_command_01",
        expectedGeneration: 0,
        features: { ...features, teams: false },
        team: {
          creationMode: "allowlist" as const,
          maxTeamsPerCreator: 2,
          maxMembersPerTeam: 10,
          creatorUserIds: ["user_features_sales"],
        },
      };
      await expect(
        repo.save(operatorId, {
          ...command,
          team: { ...command.team, creatorUserIds: ["user_features_retired"] },
        }),
      ).rejects.toMatchObject({ kind: "invalid_creator" });
      await expect(repo.read(operatorId)).resolves.toEqual(defaults);
      const [first, resumed] = await Promise.all([
        repo.save(operatorId, command),
        repo.save(operatorId, command),
      ]);
      expect(first).toEqual({ generation: 1, features: command.features, team: command.team });
      expect(resumed).toEqual(first);
      await expect(repo.save(operatorId, { ...command, features })).rejects.toMatchObject({
        kind: "conflict",
      });
      const updates = await Promise.allSettled(
        ["features_command_02", "features_command_03"].map((requestId) =>
          repo.save(operatorId, { ...command, requestId, expectedGeneration: 1 }),
        ),
      );
      expect(updates.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await repo.read(operatorId)).toEqual({ ...first, generation: 2 });
      await expect(readUserAppFeatures(appPool)).resolves.toEqual(command.features);
      await expect(readSandboxResourceAccess(appPool)).resolves.toEqual({
        generation: "0",
        cloudDrive: true,
        skillCenter: true,
      });
      const narrowed = await repo.save(operatorId, {
        ...command,
        requestId: "features_command_04",
        expectedGeneration: 2,
        features: { ...command.features, cloudDrive: false, skillCenter: false },
      });
      await expect(readSandboxResourceAccess(appPool)).resolves.toEqual({
        generation: "1",
        cloudDrive: false,
        skillCenter: false,
      });
      await expect(down()).rejects.toMatchObject({ cause: { code: "P0001" } });
      await expect(repo.read(operatorId)).resolves.toEqual(narrowed);
    } finally {
      await controlPool.end();
      await appPool.end();
      await target.close();
    }
  });

  it("功能策略升级保留品牌数据，独立公开视图不回显功能开关", async () => {
    const target = await createIsolatedMigrationTarget("feature_legacy_branding", {
      throughVersion: 78,
    });
    const appPool = createPostgresPool({
      connectionString: target.runtimeConnectionString,
      schema: target.context.schema,
    });
    const down = () =>
      migrateDown(target.pool, {
        ...target.context,
        targetVersion: 55,
        allowDestructive: true,
        environment: "test",
      });
    const migrations = await loadMigrations();
    const beforeCutover =
      migrations.findIndex(
        (migration) => migration.name === "public_branding_without_feature_echo",
      ) - 1;
    const prior = migrations[beforeCutover];
    if (prior === undefined) throw new Error("缺少品牌视图切换前版本");
    const defaults = {
      teams: true,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: true,
      skillCenter: true,
    };
    const branding = `"${target.context.schema}".platform_branding`;
    const storedBranding = async () =>
      (await administrativePool.query(`SELECT configuration,generation FROM ${branding}`)).rows[0];
    try {
      await migrateUp(target.pool, target.context);
      await down();
      for (const [legacy, feature] of [
        ["team_spaces", "teams"],
        ["history_files", "cloudDrive"],
        ["skills", "skillCenter"],
        ["automations", "scheduledTasks"],
      ] as const) {
        const preserved = ["artifacts", "legacy_extension", "artifacts"];
        const configuration = {
          productName: "旧品牌",
          logoDataUrl: null,
          primaryColor: null,
          footerLinks: [],
          hiddenModules: [preserved[0], legacy, ...preserved.slice(1), legacy],
        };
        await administrativePool.query(
          `UPDATE ${branding} SET configuration=$1,generation=3 WHERE singleton`,
          [configuration],
        );
        await migrateUp(target.pool, target.context);
        await migrateUp(target.pool, target.context);
        await expect(readUserAppFeatures(appPool)).resolves.toEqual({
          ...defaults,
          [feature]: false,
        });
        await expect(storedBranding()).resolves.toEqual({
          generation: 4,
          configuration: { ...configuration, hiddenModules: preserved },
        });
        const publicBranding = () => appPool.query("SELECT configuration FROM public_branding");
        await expect(publicBranding()).resolves.toMatchObject({
          rows: [{ configuration: { ...configuration, hiddenModules: preserved } }],
        });
        const projected = [...preserved, legacy];
        await migrateDown(target.pool, {
          ...target.context,
          targetVersion: prior.version,
          allowDestructive: true,
          environment: "test",
        });
        await expect(publicBranding()).resolves.toMatchObject({
          rows: [{ configuration: { ...configuration, hiddenModules: projected } }],
        });
        await migrateUp(target.pool, target.context);
        await expect(publicBranding()).resolves.toMatchObject({
          rows: [{ configuration: { ...configuration, hiddenModules: preserved } }],
        });
        await down();
        await expect(storedBranding()).resolves.toEqual({
          generation: 5,
          configuration: { ...configuration, hiddenModules: projected },
        });
      }
    } finally {
      await appPool.end();
      await target.close();
    }
  }, 120_000);

  async function createConfigurationFixture(suffix: string) {
    const fixture = await createFixture(suffix);
    const tenants = [fixture.scope.tenantId];
    await migratorPool.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
      [fixture.user.id],
    );
    const cipher = new ModelProviderCredentialCipher("integration-runtime-root-at-least-32-bytes");
    const repository = new PgAdminControlRepository(adminControlPool, cipher);
    const service = new AdminControlService(
      repository,
      repository,
      { probeModel: async () => undefined, probeMemory: async () => undefined },
      [],
    );
    const runtime = new PgRuntimeControlConfigurationRepository(runtimePool, cipher);
    const context = (key: string) => ({
      actorUserId: fixture.user.id,
      idempotencyKey: `${suffix}-${key}`,
      requestDigest: "a".repeat(64),
    });
    const saveModel = async (modelId: string) =>
      await service.saveModelConfiguration(context(modelId), {
        providerKey: "runtime-main",
        displayName: "Runtime 测试模型",
        protocol: "openai-completions",
        baseUrl: "https://model.example.invalid/v1",
        apiKey: `integration-${modelId}-api-key`,
        defaultModelId: modelId,
        models: [
          {
            id: modelId,
            name: modelId,
            enabled: true,
            reasoning: false,
            input: ["text"],
            contextWindow: 128_000,
            maxTokens: 8_192,
          },
        ],
        expectedGeneration: await repository.generation(fixture.user.id),
      });
    const newRun = async (key: string) => {
      const next = await createFixture(`${suffix}_${key}`);
      tenants.push(next.scope.tenantId);
      return { tenantId: next.scope.tenantId, runId: next.run.id };
    };
    const close = async () => {
      await migratorPool.query(
        "DELETE FROM run_runtime_config_snapshots WHERE tenant_id=ANY($1::text[])",
        [tenants],
      );
      await migratorPool.query("DELETE FROM admin_control_audits WHERE actor_user_id=$1", [
        fixture.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_commands WHERE actor_user_id=$1", [
        fixture.user.id,
      ]);
      await migratorPool.query(
        "DELETE FROM admin_control_activation_events WHERE actor_user_id=$1",
        [fixture.user.id],
      );
      await migratorPool.query("DELETE FROM admin_control_active_configs WHERE activated_by=$1", [
        fixture.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_provider_probes WHERE actor_user_id=$1", [
        fixture.user.id,
      ]);
      await migratorPool.query("DELETE FROM admin_control_config_revisions WHERE created_by=$1", [
        fixture.user.id,
      ]);
      await migratorPool.query("DELETE FROM platform_control_operators WHERE user_id=$1", [
        fixture.user.id,
      ]);
    };
    return { fixture, cipher, repository, service, runtime, context, saveModel, newRun, close };
  }

  it("受限 runtime 角色只读当前 active 模型，不创建快照、不解析记忆且切换后重新读取", async () => {
    const test = await createConfigurationFixture("active_model_read");
    try {
      const role = await runtimePool.query(
        "SELECT current_user AS role,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
      );
      expect(role.rows).toEqual([{ role: runtimeRole, rolsuper: false, rolbypassrls: false }]);
      await expect(test.runtime.resolveActiveModelConfiguration()).resolves.toBeUndefined();
      const snapshotsBefore = await migratorPool.query(
        "SELECT count(*)::text AS total FROM run_runtime_config_snapshots",
      );
      const first = await test.saveModel("active-a");
      const otherCipher = new ModelProviderCredentialCipher(
        "integration-other-runtime-root-at-least-32-bytes",
      );
      const memoryRepository = new PgAdminControlRepository(adminControlPool, otherCipher);
      const memoryService = new AdminControlService(
        memoryRepository,
        memoryRepository,
        { probeModel: async () => undefined, probeMemory: async () => undefined },
        [],
      );
      await memoryService.saveMemoryConfiguration(test.context("memory-other-key"), {
        providerKey: "active-memory",
        displayName: "不应读取的记忆配置",
        providerKind: "mem0",
        baseUrl: "https://memory.example.invalid/",
        apiSecretRef: "managed:memory-api",
        scopeSecretRef: "platform:memory-scope",
        requestTimeoutMs: 10000,
        enabled: true,
        apiKey: "integration-memory-other-key",
        expectedGeneration: await test.repository.generation(test.fixture.user.id),
      });
      await expect(test.runtime.resolveActiveModelConfiguration()).resolves.toEqual({
        configuration: first.configuration,
        apiKey: "integration-active-a-api-key",
      });
      await expect(
        new PgRuntimeControlConfigurationRepository(
          runtimePool,
          test.cipher,
        ).resolveActiveModelConfiguration(),
      ).resolves.toEqual({
        configuration: first.configuration,
        apiKey: "integration-active-a-api-key",
      });
      const second = await test.saveModel("active-b");
      await expect(test.runtime.resolveActiveModelConfiguration()).resolves.toEqual({
        configuration: second.configuration,
        apiKey: "integration-active-b-api-key",
      });
      const snapshotsAfter = await migratorPool.query(
        "SELECT count(*)::text AS total FROM run_runtime_config_snapshots",
      );
      expect(snapshotsAfter.rows).toEqual(snapshotsBefore.rows);
      await expect(
        runtimePool.query(
          "UPDATE admin_control_active_configs SET reason='禁止写入' WHERE object_kind='model_provider'",
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await test.close();
    }
  });

  it("active 模型解密失败或缺失凭据必须抛错，不能返回无配置或采用部署回退", async () => {
    const test = await createConfigurationFixture("active_model_bad");
    try {
      const saved = await test.saveModel("bad-active");
      const wrongCipher = new ModelProviderCredentialCipher(
        "integration-wrong-runtime-root-at-least-32-bytes",
      );
      const reader = new PgRuntimeControlConfigurationRepository(
        runtimePool,
        wrongCipher,
        "integration-deployment-fallback-key",
      );
      await expect(reader.resolveActiveModelConfiguration()).rejects.toMatchObject({
        code: "UNEXPECTED",
        message: "读取已发布模型配置失败",
      });
      await migratorPool.query(
        `UPDATE admin_control_config_revisions
            SET configuration=jsonb_set(configuration,'{credential}',$1::jsonb)
          WHERE object_kind='model_provider' AND object_key='runtime-main' AND revision=$2`,
        [
          JSON.stringify(test.cipher.encrypt("different-provider", "integration-bad-aad-key")),
          saved.revision,
        ],
      );
      await expect(
        new PgRuntimeControlConfigurationRepository(
          runtimePool,
          test.cipher,
          "integration-deployment-fallback-key",
        ).resolveActiveModelConfiguration(),
      ).rejects.toMatchObject({ code: "UNEXPECTED" });
      await migratorPool.query(
        `UPDATE admin_control_config_revisions
            SET configuration=(configuration-'credential') || '{"secretRef":"deployment:model"}'::jsonb
          WHERE object_kind='model_provider' AND object_key='runtime-main' AND revision=$1`,
        [saved.revision],
      );
      await expect(test.runtime.resolveActiveModelConfiguration()).rejects.toMatchObject({
        code: "UNEXPECTED",
      });
      const legacyReader = new PgRuntimeControlConfigurationRepository(
        runtimePool,
        test.cipher,
        "integration-legacy-model-api-key",
      );
      await expect(legacyReader.resolveActiveModelConfiguration()).resolves.toMatchObject({
        configuration: { defaultModelId: "bad-active", credentialConfigured: false },
        apiKey: "integration-legacy-model-api-key",
      });
      const snapshots = await withTenantTransaction(runtimePool, test.fixture.scope, (client) =>
        client.query("SELECT run_id FROM run_runtime_config_snapshots"),
      );
      expect(snapshots.rows).toHaveLength(0);
    } finally {
      await test.close();
    }
  });

  it("真实 PG 新 Run 绑定工具模式和名单 revision，切换后新 Run 生效且重建仓储恢复旧选择", async () => {
    const test = await createConfigurationFixture("mode_snapshot");
    try {
      await test.saveModel("mode-model");
      const emptyInput = { tenantId: test.fixture.scope.tenantId, runId: test.fixture.run.id };
      const emptySnapshot = await test.runtime.resolveForRun(emptyInput);
      expect(emptySnapshot?.runtimeSettings).toBeUndefined();
      const settings = {
        workerMaxConcurrentRuns: 4,
        userMaxConcurrentRunsPerTenant: 2,
        toolCallingMode: "ptc",
        enabledTools: ["read", "skill"],
        compactionSoftLimitPercent: 90,
        compactionTargetPercent: 65,
        compactionRecentUserTokens: 2048,
        compactionMaxOutputTokens: 1024,
        compactionTimeoutMs: 45000,
      } as const;
      const ptc = await test.service.saveRuntimeSettingsConfiguration(test.context("ptc"), {
        ...settings,
        expectedGeneration: await test.repository.generation(test.fixture.user.id),
      });
      const ptcInput = await test.newRun("ptc");
      const ptcSnapshot = await test.runtime.resolveForRun(ptcInput);
      expect(ptcSnapshot?.runtimeSettings).toMatchObject({
        revision: ptc.revision,
        configuration: { toolCallingMode: "ptc", enabledTools: ["read", "skill"] },
      });
      const stored = await withTenantTransaction(runtimePool, ptcInput, (client) =>
        client.query(
          `SELECT runtime_settings_object_kind,runtime_settings_object_key,runtime_settings_revision::text
           FROM run_runtime_config_snapshots WHERE tenant_id=$1 AND run_id=$2`,
          [ptcInput.tenantId, ptcInput.runId],
        ),
      );
      expect(stored.rows).toEqual([
        {
          runtime_settings_object_kind: "runtime_settings",
          runtime_settings_object_key: "global",
          runtime_settings_revision: String(ptc.revision),
        },
      ]);
      const native = await test.service.saveRuntimeSettingsConfiguration(test.context("native"), {
        ...settings,
        toolCallingMode: "native",
        enabledTools: [],
        expectedGeneration: await test.repository.generation(test.fixture.user.id),
      });
      const nativeInput = await test.newRun("native");
      const nativeSnapshot = await test.runtime.resolveForRun(nativeInput);
      expect(nativeSnapshot?.runtimeSettings).toMatchObject({
        revision: native.revision,
        configuration: { toolCallingMode: "native", enabledTools: [] },
      });
      const restored = new PgRuntimeControlConfigurationRepository(runtimePool, test.cipher);
      await expect(restored.resolveForRun(ptcInput)).resolves.toEqual(ptcSnapshot);
      await expect(restored.resolveForRun(nativeInput)).resolves.toEqual(nativeSnapshot);
      await expect(restored.resolveForRun(emptyInput)).resolves.toEqual(emptySnapshot);
      expect(
        (await restored.resolveForRun(emptyInput))?.runtimeSettings?.configuration
          .toolCallingMode ?? "native",
      ).toBe("native");
      const emptyStored = await withTenantTransaction(runtimePool, emptyInput, (client) =>
        client.query(
          `SELECT runtime_settings_object_kind,runtime_settings_object_key,runtime_settings_revision
           FROM run_runtime_config_snapshots WHERE tenant_id=$1 AND run_id=$2`,
          [emptyInput.tenantId, emptyInput.runId],
        ),
      );
      expect(emptyStored.rows).toEqual([
        {
          runtime_settings_object_kind: null,
          runtime_settings_object_key: null,
          runtime_settings_revision: null,
        },
      ]);
      await migratorPool.query(
        `UPDATE admin_control_config_revisions SET configuration=configuration-'toolCallingMode'
          WHERE object_kind='runtime_settings' AND object_key='global' AND revision=$1`,
        [native.revision],
      );
      await test.service.saveRuntimeSettingsConfiguration(test.context("ptc-again"), {
        ...settings,
        expectedGeneration: await test.repository.generation(test.fixture.user.id),
      });
      const legacySnapshot = await new PgRuntimeControlConfigurationRepository(
        runtimePool,
        test.cipher,
      ).resolveForRun(nativeInput);
      expect(legacySnapshot?.runtimeSettings?.revision).toBe(native.revision);
      expect(legacySnapshot?.runtimeSettings?.configuration.toolCallingMode).toBe("native");
      expect(legacySnapshot?.runtimeSettings?.configuration.enabledTools).toEqual([]);
    } finally {
      await test.close();
    }
  });
});

describe("PostgreSQL Run dispatch 试跑让位", () => {
  type Origin = "normal" | "playground" | "evaluation";

  async function dispatchFixture(label: string) {
    const target = await createIsolatedMigrationTarget(label);
    const pools = await webhookIsolatedPools(target);
    onTestFinished(async () => {
      await pools.close();
      await target.close();
    });
    await migrateUp(target.pool, target.context);
    const schema = `"${target.context.schema}"`;
    const tenant = `tenant_${label}_${process.pid}`;
    const sql = (text: string, values: unknown[]) => administrativePool.query(text, values);
    for (const user of ["alice", "bob"]) {
      await sql(`INSERT INTO ${schema}.app_users(id,created_at) VALUES($1,clock_timestamp())`, [
        `${user}_${label}`,
      ]);
    }
    await sql(
      `INSERT INTO ${schema}.tenants(id,kind,created_by_user_id,display_name,created_at)
       VALUES($1,'team',$2,'试跑让位',clock_timestamp())`,
      [tenant, `alice_${label}`],
    );
    for (const user of ["alice", "bob"]) {
      await sql(
        `INSERT INTO ${schema}.memberships(tenant_id,id,user_id,role,status,created_at)
         VALUES($1,$2,$3,$4,'active',clock_timestamp())`,
        [tenant, user, `${user}_${label}`, user === "alice" ? "owner" : "member"],
      );
    }
    const outbox = new PgRunDispatchOutbox(pools.runtime);
    const claim = (limit = 1) =>
      outbox.claim({
        tenantId: tenant,
        dispatcherId: "trial-priority",
        limit,
        leaseMilliseconds: 60_000,
        userMaxConcurrentRunsPerTenant: 2,
      });
    const claimIds = async (limit = 1) => (await claim(limit)).map(({ scope }) => scope.runId);
    return {
      claim,
      claimIds,
      async queue(id: string, origin: Origin, user = "alice") {
        await sql(
          `INSERT INTO ${schema}.threads(tenant_id,id,created_by_user_id,title,status,
                                       is_playground,is_evaluation,created_at,updated_at)
           VALUES($1,$2,$3,'试跑让位','active',$4,$5,clock_timestamp(),clock_timestamp())`,
          [tenant, id, `${user}_${label}`, origin === "playground", origin === "evaluation"],
        );
        await sql(
          `INSERT INTO ${schema}.workspaces(tenant_id,id,thread_id,created_at,updated_at)
           VALUES($1,$2,$2,clock_timestamp(),clock_timestamp())`,
          [tenant, id],
        );
        await sql(
          `INSERT INTO ${schema}.runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
           VALUES($1,$2,$2,'queued',clock_timestamp(),clock_timestamp(),$3)`,
          [tenant, id, origin],
        );
        await withTenantTransaction(pools.runtime, { tenantId: tenant }, (client) =>
          enqueueThreadFollowUp(client, {
            tenantId: tenant,
            threadId: id,
            runId: id,
            clientRequestId: `trial-priority-${id}`,
            requestDigest: "a".repeat(64),
            inputText: id,
            inputDigest: inputDigest(id),
          }),
        );
      },
      /** 领取一条并断言来自指定 Run，随后结束投递以释放名额。 */
      async release(claimed: Awaited<ReturnType<typeof claim>>[number]) {
        await outbox.acknowledge({ claim: claimed, outcome: "dispatched" });
      },
      async age(id: string, minutes: number) {
        await sql(
          `UPDATE ${schema}.run_dispatch_outbox
              SET created_at=created_at-($3::int * interval '1 minute'),
                  next_attempt_at=next_attempt_at-($3::int * interval '1 minute')
            WHERE tenant_id=$1 AND run_id=$2`,
          [tenant, id, minutes],
        );
      },
      async expireLease(id: string) {
        await sql(
          `UPDATE ${schema}.run_dispatch_outbox SET lease_expires_at=clock_timestamp()-interval '1 second'
            WHERE tenant_id=$1 AND run_id=$2 AND state='claimed'`,
          [tenant, id],
        );
      },
    };
  }

  it("评测占满名额时下一个空位先给试跑，且不越过用户端运行", async () => {
    const f = await dispatchFixture("trial_next_slot");
    for (const id of ["eval_1", "eval_2", "eval_3"]) await f.queue(id, "evaluation");
    const [first, second] = await f.claim(10);
    if (!first || !second) throw new Error("评测未占满名额");
    expect([first.scope.runId, second.scope.runId]).toEqual(["eval_1", "eval_2"]);
    await f.queue("chat", "normal");
    await f.queue("trial", "playground");
    await expect(f.claimIds()).resolves.toEqual([]);
    await f.release(first);
    // 用户端运行本来就在评测之后入队，让位不会让它排到试跑后面。
    const [chat] = await f.claim();
    if (!chat) throw new Error("用户端运行未领取");
    expect(chat.scope.runId).toBe("chat");
    await f.release(second);
    await expect(f.claimIds(10)).resolves.toEqual(["trial"]);
  });

  it("连续试跑时等待过久的评测恢复正常排序", async () => {
    const f = await dispatchFixture("trial_no_starvation");
    await f.queue("eval_fresh", "evaluation");
    await f.queue("blocker", "normal");
    await f.queue("trial_1", "playground");
    // blocker 占住一个名额，只留一个名额给试跑和评测轮换。
    await f.age("blocker", 30);
    const [blocker, trial] = await f.claim(2);
    expect([blocker?.scope.runId, trial?.scope.runId]).toEqual(["blocker", "trial_1"]);
    if (!trial) throw new Error("试跑未领取");
    await f.queue("trial_2", "playground");
    await f.release(trial);
    const [next] = await f.claim();
    if (!next) throw new Error("第二次试跑未领取");
    expect(next.scope.runId).toBe("trial_2");
    await f.queue("trial_3", "playground");
    await f.age("eval_fresh", 11);
    await f.release(next);
    await expect(f.claimIds()).resolves.toEqual(["eval_fresh"]);
  });

  it("中断恢复的评测仍排在等待中的试跑之前", async () => {
    const f = await dispatchFixture("trial_recovery_first");
    await f.queue("eval_lost", "evaluation");
    await expect(f.claimIds()).resolves.toEqual(["eval_lost"]);
    await f.expireLease("eval_lost");
    await f.queue("trial", "playground");
    await expect(f.claimIds()).resolves.toEqual(["eval_lost"]);
    await expect(f.claimIds()).resolves.toEqual(["trial"]);
  });

  it("一个用户的试跑不影响另一用户评测的顺序", async () => {
    const f = await dispatchFixture("trial_per_user");
    await f.queue("alice_eval", "evaluation", "alice");
    await f.queue("bob_eval", "evaluation", "bob");
    await f.queue("alice_trial", "playground", "alice");
    await expect(f.claimIds(10)).resolves.toEqual(["bob_eval", "alice_trial", "alice_eval"]);
  });

  it("多个 Worker 并发领取时不重复且不超过用户名额", async () => {
    const f = await dispatchFixture("trial_concurrent");
    for (const user of ["alice", "bob"]) {
      for (const n of [1, 2, 3]) await f.queue(`${user}_eval_${n}`, "evaluation", user);
      await f.queue(`${user}_trial`, "playground", user);
    }
    const claimed = (await Promise.all(Array.from({ length: 6 }, () => f.claimIds(2)))).flat();
    expect(claimed).toHaveLength(4);
    expect(new Set(claimed).size).toBe(4);
    expect(claimed.filter((id) => id.endsWith("_trial")).sort()).toEqual([
      "alice_trial",
      "bob_trial",
    ]);
  });
});

externalToolRegistryTests(
  () => ({ control: adminControlPool, db: migratorPool }),
  migrationSecurity,
);
