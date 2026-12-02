import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  isoTimestamp,
  membershipId,
  rehydrateThread,
  resourceId,
  resourceVersionId,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import { appendAttachmentsToLatestUserPrompt, ResourceUploadService } from "@hoox/resource";
import { digestAgentRevisionContent } from "@hoox/run-contracts";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  type AdminControlApiDependencies,
  createAdminControlApiApp,
} from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { evaluationAttachmentProxyClient } from "../../runtime-ts/apps/admin-control-api/src/evaluation-loop.js";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../../runtime-ts/apps/api/src/capabilities.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import {
  createS3EvaluationProtectedCopyReadStore,
  S3EvaluationAttachmentObjectStore,
} from "../../runtime-ts/packages/persistence/src/evaluation-attachment-store.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
  setLocalEvaluationRole,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import {
  loadMigrations,
  migrateDown,
  migrateUp,
} from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgBlobLifecycleRepository } from "../../runtime-ts/packages/persistence/src/pg-blob-lifecycle.js";
import {
  PgArchiveThreadCommand,
  PgCoreRepositories,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgEvaluationRepository } from "../../runtime-ts/packages/persistence/src/pg-evaluation.js";
import {
  cleanupStagedMaterializationEntries,
  createInProcessEvaluationAttachmentProxy,
  PgEvaluationAttachmentCommandHandler,
} from "../../runtime-ts/packages/persistence/src/pg-evaluation-attachment-proxy.js";
import {
  createEvaluationProtectedAttachmentMaterializer,
  PgEvaluationCommand,
} from "../../runtime-ts/packages/persistence/src/pg-evaluation-command.js";
import { PgEvaluationDriver } from "../../runtime-ts/packages/persistence/src/pg-evaluation-driver.js";
import {
  DEFAULT_IMPORTED_CASE_NAME,
  reclaimReleasedEvaluationBlobs,
} from "../../runtime-ts/packages/persistence/src/pg-evaluation-import.js";
import { evaluationMatrixRowsSql } from "../../runtime-ts/packages/persistence/src/pg-evaluation-matrix.js";
import { findFile } from "../../runtime-ts/packages/persistence/src/pg-resource-filesystem.js";
import { PgResourceUploadRepository } from "../../runtime-ts/packages/persistence/src/pg-resource-upload.js";
import { readRunAgentSnapshot } from "../../runtime-ts/packages/persistence/src/pg-run-agent-snapshot.js";
import { PgRunDispatchCreation } from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import { PgExecutionPersistence } from "../../runtime-ts/packages/persistence/src/pg-run-worker-state.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgThreadInputRouting } from "../../runtime-ts/packages/persistence/src/pg-thread-input.js";
import {
  createPostgresPool,
  type Pool,
  type PoolClient,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { DurableResourceBlobWriter } from "../../runtime-ts/packages/persistence/src/resource-blob-persistence-adapter.js";
import { DurableResourceUploadBlobAdapter } from "../../runtime-ts/packages/persistence/src/resource-upload-adapter.js";
import {
  S3BlobStore,
  type S3ObjectClient,
  S3StableBlobGarbageCollector,
} from "../../runtime-ts/packages/persistence/src/s3-blob-store.js";

const bootstrapUrl = process.env.DATABASE_BOOTSTRAP_URL;
const runtimeUrl = process.env.DATABASE_URL;
const suffix = `${process.pid}_${Date.now().toString(36)}`;
const schema = `it_eval_imp_${suffix}`;
const roles = {
  runtimeRole: `it_ei_rt_${suffix}`,
  migratorRole: `it_ei_mg_${suffix}`,
  skillPublisherRole: `it_ei_sp_${suffix}`,
  workerCoordinatorRole: `it_ei_wc_${suffix}`,
  teamCoordinatorRole: `it_ei_tc_${suffix}`,
  adminControlRole: `it_ei_ac_${suffix}`,
};
const evaluationRole = evaluationRoleName(roles.runtimeRole);
const security = { schema, ...roles };
const passwords = new Map(
  Object.values(roles).map((role) => [role, randomBytes(24).toString("hex")]),
);

function required<T>(value: T | null | undefined, context: string): T {
  assert.ok(value !== undefined && value !== null, context);
  return value;
}

function rolePool(role: string): Pool {
  const configuredUrl = role === roles.runtimeRole ? (runtimeUrl ?? bootstrapUrl) : bootstrapUrl;
  const url = new URL(required(configuredUrl, "缺少测试数据库连接配置"));
  url.username = role;
  url.password = required(passwords.get(role), "测试角色没有配置口令");
  return createPostgresPool({ connectionString: url.toString(), schema });
}

function beforeQuery(pool: Pool, inspect: (sql: string) => Promise<void> | void): Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property !== "connect") return Reflect.get(target, property, receiver);
      return async () => {
        const client = await target.connect();
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        const wrapped = Object.create(client) as PoolClient;
        wrapped.query = (async (...args: unknown[]) => {
          if (typeof args[0] === "string") await inspect(args[0]);
          return query(...args);
        }) as PoolClient["query"];
        return wrapped;
      };
    },
  });
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function createFakeObjectStorage(runtimePool: Pool) {
  const objects = new Map<string, { body: Uint8Array; sha256: string; mediaType: string }>();
  const faults = {
    failPutKeyContains: undefined as string | undefined,
    failDeleteOnce: false,
    failStagingDeleteOnce: false,
    beforeEvaluationPut: undefined as
      | ((key: string) => Promise<"rejected" | undefined>)
      | undefined,
    failEvaluationFence: false,
    beforeProtectedPut: undefined as ((key: string) => Promise<void>) | undefined,
    failProtectedReadSha256: undefined as string | undefined,
  };
  const s3Client = {
    async send(
      command: HeadObjectCommand | PutObjectCommand | GetObjectCommand | DeleteObjectCommand,
    ) {
      if (command instanceof HeadObjectCommand) {
        const entry = objects.get(command.input.Key ?? "");
        if (!entry) {
          const error = new Error("NotFound");
          error.name = "NotFound";
          throw error;
        }
        return {
          ContentLength: entry.body.byteLength,
          ContentType: entry.mediaType,
          Metadata: { sha256: entry.sha256 },
        };
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key ?? "";
        if (faults.failPutKeyContains && key.includes(faults.failPutKeyContains)) {
          throw new Error("Injected S3 PutObject failure");
        }
        if (command.input.IfNoneMatch === "*") await faults.beforeProtectedPut?.(key);
        if (command.input.IfNoneMatch === "*" && objects.has(key)) {
          const error = new Error("PreconditionFailed");
          error.name = "PreconditionFailed";
          throw error;
        }
        const raw = Uint8Array.from(command.input.Body as Uint8Array);
        objects.set(key, {
          body: raw,
          sha256: command.input.Metadata?.sha256 ?? sha256(raw),
          mediaType: command.input.ContentType ?? "application/octet-stream",
        });
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const key = command.input.Key ?? "";
        const entry = objects.get(key);
        if (!entry) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        if (
          faults.failProtectedReadSha256 !== undefined &&
          key.includes(`/sha256/${faults.failProtectedReadSha256}/`)
        ) {
          throw new Error("Injected protected copy read failure");
        }
        return {
          ContentLength: entry.body.byteLength,
          Body: {
            async transformToByteArray() {
              return Uint8Array.from(entry.body);
            },
          },
        };
      }
      if (command instanceof DeleteObjectCommand) {
        const key = command.input.Key ?? "";
        if (faults.failDeleteOnce) {
          faults.failDeleteOnce = false;
          throw new Error("Injected S3 DeleteObject failure");
        }
        if (!objects.has(key)) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        objects.delete(key);
        return {};
      }
      throw new Error("Unsupported command");
    },
  };

  const s3ObjectClient: S3ObjectClient = {
    async put(input) {
      const body = Uint8Array.from(input.body);
      objects.set(input.key, {
        body,
        sha256: input.descriptor.sha256,
        mediaType: input.descriptor.mediaType,
      });
    },
    async putEvaluationStaging(input) {
      if ((await faults.beforeEvaluationPut?.(input.key)) === "rejected") return "rejected";
      if (objects.has(input.key)) throw new Error("条件 PUT 被围栏拒绝");
      await this.put(input);
      return "written";
    },
    async fenceEvaluationStaging(key) {
      if (faults.failEvaluationFence) throw new Error("注入评测暂存围栏故障");
      const body = new Uint8Array();
      objects.set(key, { body, sha256: sha256(body), mediaType: "application/octet-stream" });
    },
    async head(key) {
      const entry = objects.get(key);
      return entry === undefined
        ? undefined
        : {
            size: entry.body.byteLength,
            mediaType: entry.mediaType,
            sha256: entry.sha256,
          };
    },
    async get(key) {
      const entry = objects.get(key);
      if (entry === undefined) return undefined;
      const bytes = Uint8Array.from(entry.body);
      return {
        contentLength: bytes.byteLength,
        body: (async function* () {
          yield bytes;
        })(),
      };
    },
    async copy(input) {
      const entry = objects.get(input.sourceKey);
      if (entry === undefined) {
        const error = new Error("NoSuchKey");
        error.name = "NoSuchKey";
        throw error;
      }
      objects.set(input.destinationKey, {
        body: Uint8Array.from(entry.body),
        sha256: entry.sha256,
        mediaType: entry.mediaType,
      });
    },
    async delete(key) {
      if (faults.failDeleteOnce) {
        faults.failDeleteOnce = false;
        throw new Error("Injected S3 DeleteObject failure");
      }
      if (key.includes("/staging/") && faults.failStagingDeleteOnce) {
        faults.failStagingDeleteOnce = false;
        throw new Error("注入 Blob 暂存对象删除故障");
      }
      objects.delete(key);
    },
    async presignGet(input) {
      return `https://objects.example.invalid/${input.key}`;
    },
  };

  const blobLifecycle = new PgBlobLifecycleRepository(runtimePool, {
    objectPrefix: "agent-worker",
  });
  const blobStore = new S3BlobStore(s3ObjectClient, blobLifecycle, {
    bucket: "it-eval-bucket",
    prefix: "agent-worker",
    maxBlobSizeBytes: 16 * 1_024 * 1_024,
  });
  const blobGc = new S3StableBlobGarbageCollector(
    s3ObjectClient,
    blobLifecycle,
    "agent-worker",
    16 * 1_024 * 1_024,
  );
  const attachmentStore = new S3EvaluationAttachmentObjectStore({
    bucket: "it-eval-bucket",
    region: "us-east-1",
    client: s3Client,
  });
  const protectedCopyReader = createS3EvaluationProtectedCopyReadStore({
    bucket: "it-eval-bucket",
    region: "us-east-1",
    client: s3Client,
  });
  const blobWriter = new DurableResourceBlobWriter(
    blobLifecycle,
    blobStore,
    16 * 1_024 * 1_024,
    blobGc,
    blobStore,
  );
  const resourceUploads = new ResourceUploadService(
    new DurableResourceUploadBlobAdapter(blobWriter),
    new PgResourceUploadRepository(runtimePool),
    {
      maxBytes: 16 * 1_024 * 1_024,
      now: () => isoTimestamp(new Date().toISOString()),
    },
  );
  const attachmentHandler = new PgEvaluationAttachmentCommandHandler(runtimePool, attachmentStore, {
    blobLifecycle,
    blobGc,
    blobWriter,
  });
  const attachmentProxy = createInProcessEvaluationAttachmentProxy(attachmentHandler);

  return {
    objects,
    faults,
    blobStore,
    blobLifecycle,
    blobGc,
    attachmentStore,
    protectedCopyReader,
    resourceUploads,
    attachmentHandler,
    attachmentProxy,
  };
}

let administrator!: Pool;
let migrator!: Pool;
let runtime!: Pool;
let control!: Pool;
const createdRoles: string[] = [];

describe("PostgreSQL D5 真实对话导入与受保护附件副本集成测试", () => {
  const sourceSecretInput = "请帮我核对附件发票金额 9876.50";
  const sourceAssistantReply = "发票金额已核对完成，总额为 9876.50 元。";
  const sourcePdfBytes = Buffer.from("%PDF-1.4\n实测真实对话附件二进制-SECRET-9876\n", "utf8");
  const sourcePngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  const evalSecretInput = "评测运行自己的私有提示词不得被导入";
  let sourceTenantId!: ReturnType<typeof tenantId>;
  let sourceUserId!: ReturnType<typeof userId>;
  let otherTenantId!: ReturnType<typeof tenantId>;
  let otherUserId!: ReturnType<typeof userId>;
  let formalThreadId!: ReturnType<typeof threadId>;
  let normalRunId!: ReturnType<typeof runId>;
  let apiRunId!: ReturnType<typeof runId>;
  let textOnlyUrlRunId!: ReturnType<typeof runId>;
  let crossTenantRunId!: ReturnType<typeof runId>;
  let wrongVersionRunId!: ReturnType<typeof runId>;
  let nonSearchableRunId!: ReturnType<typeof runId>;
  let evalRunId!: ReturnType<typeof runId>;
  let evalThreadId!: ReturnType<typeof threadId>;
  let playgroundRunId!: ReturnType<typeof runId>;
  let playgroundThreadId!: ReturnType<typeof threadId>;
  let sourceResourceId!: string;
  let sourceVersionId!: string;
  let sourceResourceKey!: string;
  let sourcePngResourceId!: string;
  let sourcePngVersionId!: string;
  let sourcePngKey!: string;
  let otherTenantResourceId!: string;
  let otherTenantVersionId!: string;
  const admin1UserId = "eval_imp_admin_1";
  const admin1TenantId = "tenant_eval_admin_1";
  const admin2UserId = "eval_imp_admin_2";
  const operatorUserId = "eval_imp_operator";
  const disabledAccountAdminId = "eval_imp_disabled_account";
  const disabledOperatorAdminId = "eval_imp_disabled_op";
  const viewerUserId = "eval_imp_viewer";
  const noAccountOperatorId = "eval_imp_no_acc_op";
  const noAccountAdminId = "eval_imp_no_acc_admin";
  let storage!: ReturnType<typeof createFakeObjectStorage>;

  beforeAll(async () => {
    if (!bootstrapUrl) throw new Error("缺少 DATABASE_BOOTSTRAP_URL");
    administrator = createPostgresPool({ connectionString: bootstrapUrl });
    for (const role of Object.values(roles)) {
      await administrator.query(
        `CREATE ROLE "${role}" LOGIN PASSWORD '${passwords.get(role)}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
      createdRoles.push(role);
    }
    const database = new URL(bootstrapUrl).pathname.slice(1).replaceAll('"', '""');
    await administrator.query(
      `GRANT CONNECT ON DATABASE "${database}" TO ${createdRoles.map((r) => `"${r}"`).join(",")}`,
    );
    await administrator.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
    await withTransaction(administrator, (client) =>
      bootstrapEvaluationRole(client, roles.runtimeRole),
    );
    migrator = rolePool(roles.migratorRole);
    runtime = rolePool(roles.runtimeRole);
    control = rolePool(roles.adminControlRole);
    await migrateUp(migrator, security);

    storage = createFakeObjectStorage(runtime);
    const repositories = new PgCoreRepositories(runtime);
    const threadInputs = new PgThreadInputRouting(runtime);

    // 1. 准备源用户与外部隔离租户、正式 Thread（含 structured attachment、PNG、text-only URL、cross-tenant、private resource）
    sourceUserId = userId(`user_src_${suffix}`);
    sourceTenantId = tenantId(`tenant_src_${suffix}`);
    otherUserId = userId(`user_other_${suffix}`);
    otherTenantId = tenantId(`tenant_other_${suffix}`);
    const t0 = isoTimestamp("2026-11-27T01:00:00.000Z");

    let srcPersonal!: ReturnType<typeof createPersonalTenant>;
    for (const [uid, tid, mid] of [
      [sourceUserId, sourceTenantId, `member_src_${suffix}`],
      [otherUserId, otherTenantId, `member_other_${suffix}`],
    ] as const) {
      const u = createUser(uid, t0);
      const personal = createPersonalTenant({
        id: tid,
        ownerMembershipId: membershipId(mid),
        owner: u,
        createdAt: t0,
      });
      if (uid === sourceUserId) srcPersonal = personal;
      await repositories.tenants.createPersonal({
        user: u,
        tenant: personal.tenant,
        membership: personal.ownerMembership,
      });
    }

    const srcScope = { tenantId: sourceTenantId, userId: sourceUserId };
    const srcUserEntity = createUser(sourceUserId, t0);

    formalThreadId = threadId(`thread_formal_${suffix}`);
    const formalThread = createThread({
      id: formalThreadId,
      tenant: srcPersonal.tenant,
      user: srcUserEntity,
      membership: srcPersonal.ownerMembership,
      title: "财务发票核对对话",
      now: t0,
    });
    await repositories.threads.create(srcScope, formalThread);
    await repositories.workspaces.create(
      srcScope,
      createWorkspace({
        id: workspaceId(`ws_formal_${suffix}`),
        thread: formalThread,
        now: t0,
      }),
    );

    const uploadedPdf = await storage.resourceUploads.upload({
      context: srcScope,
      idempotencyKey: `upload_src_${suffix}_1`,
      name: "invoice.pdf",
      mediaType: "application/pdf",
      body: sourcePdfBytes,
    });
    sourceResourceId = uploadedPdf.resourceId;
    sourceVersionId = uploadedPdf.versionId;
    const sourceFile = await withTenantTransaction(runtime, srcScope, (client) =>
      findFile(client, {
        tenantId: sourceTenantId,
        resourceId: resourceId(sourceResourceId),
        versionId: resourceVersionId(sourceVersionId),
      }),
    );
    if (!sourceFile) throw new Error("未找到源上传附件 invoice.pdf");
    sourceResourceKey = sourceFile.object.physicalObjectKey;

    const uploadedPng = await storage.resourceUploads.upload({
      context: srcScope,
      idempotencyKey: `upload_src_${suffix}_2`,
      name: "diagram.png",
      mediaType: "image/png",
      body: sourcePngBytes,
    });
    sourcePngResourceId = uploadedPng.resourceId;
    sourcePngVersionId = uploadedPng.versionId;
    const sourcePngFile = await withTenantTransaction(runtime, srcScope, (client) =>
      findFile(client, {
        tenantId: sourceTenantId,
        resourceId: resourceId(sourcePngResourceId),
        versionId: resourceVersionId(sourcePngVersionId),
      }),
    );
    if (!sourcePngFile) throw new Error("未找到源上传附件 diagram.png");
    sourcePngKey = sourcePngFile.object.physicalObjectKey;

    const otherScope = { tenantId: otherTenantId, userId: otherUserId };
    const uploadedOther = await storage.resourceUploads.upload({
      context: otherScope,
      idempotencyKey: `upload_other_${suffix}_1`,
      name: "other-secret.txt",
      mediaType: "text/plain",
      body: Buffer.from("OTHER-TENANT-SECRET", "utf8"),
    });
    otherTenantResourceId = uploadedOther.resourceId;
    otherTenantVersionId = uploadedOther.versionId;

    // 1a. 通过统一 V2 输入路由提交带双附件（PDF + PNG）的 normalRunId
    normalRunId = runId(`run_normal_${suffix}`);
    const normalPrompt = appendAttachmentsToLatestUserPrompt(sourceSecretInput, [
      sourceFile,
      sourcePngFile,
    ]);
    const submittedNormal = await threadInputs.submit({
      scope: srcScope,
      thread: formalThread,
      fallbackRun: createRun({ id: normalRunId, thread: formalThread, now: t0 }),
      inputText: normalPrompt,
      attachments: [
        { resourceId: resourceId(sourceResourceId), versionId: resourceVersionId(sourceVersionId) },
        {
          resourceId: resourceId(sourcePngResourceId),
          versionId: resourceVersionId(sourcePngVersionId),
        },
      ],
      mode: "auto",
      fallbackToFollowUp: true,
      idempotency: { key: `req_normal_${suffix}`, requestHash: sha256(Buffer.from(normalPrompt)) },
    });
    expect(submittedNormal.outcome).toBe("accepted");

    // 结算队首以便继续追加同 Thread 下其他测试 Run（模拟已完成轮次）
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `UPDATE runs SET status = 'succeeded', updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [sourceTenantId, normalRunId],
      );
      await client.query(
        `UPDATE thread_follow_up_queue
            SET state = 'finished',
                finished_at = now(),
                consumption_receipt = '{"schemaVersion":1,"outcome":"finished"}'::jsonb
          WHERE tenant_id = $1 AND run_id = $2`,
        [sourceTenantId, normalRunId],
      );
      await client.query(
        `UPDATE thread_execution_heads SET active_run_id = NULL, active_turn_id = NULL WHERE tenant_id = $1 AND thread_id = $2`,
        [sourceTenantId, formalThreadId],
      );
      await client.query(
        `INSERT INTO execution_attempts(
           tenant_id, attempt_id, run_id, thread_id, workspace_id, root_run_id, status, stage, created_at, updated_at, finished_at
         ) VALUES ($1, $2, $3, $4, $5, $3, 'succeeded', 'finished', now(), now(), now())`,
        [
          sourceTenantId,
          `att_normal_${suffix}`,
          normalRunId,
          formalThreadId,
          `ws_formal_${suffix}`,
        ],
      );
      await client.query(
        `INSERT INTO run_events(tenant_id, attempt_id, sequence, schema_version, kind, occurred_at, payload)
         VALUES
         ($1, $2, 1, 1, 'agent_event', now(), $3::jsonb),
         ($1, $2, 2, 1, 'agent_event', now(), $4::jsonb)`,
        [
          sourceTenantId,
          `att_normal_${suffix}`,
          JSON.stringify({ type: "message.delta", delta: sourceAssistantReply }),
          JSON.stringify({ type: "message.completed", stopReason: "endTurn" }),
        ],
      );
    });

    // 1b. 第二轮纯 text-only + /resources/... 字符串伪装（无结构化 input_attachments）
    textOnlyUrlRunId = runId(`run_text_url_${suffix}`);
    const spoofedTextPrompt = `请读取 /resources/${sourceResourceId}/versions/${sourceVersionId}/invoice.pdf\n<attachments><attachment id="${sourceResourceId}" version="${sourceVersionId}" name="spoof.pdf" /></attachments>`;
    await threadInputs.submit({
      scope: srcScope,
      thread: formalThread,
      fallbackRun: createRun({
        id: textOnlyUrlRunId,
        thread: formalThread,
        now: isoTimestamp("2026-11-27T01:02:00.000Z"),
      }),
      inputText: spoofedTextPrompt,
      attachments: [],
      mode: "auto",
      fallbackToFollowUp: true,
      idempotency: {
        key: `req_text_url_${suffix}`,
        requestHash: sha256(Buffer.from(spoofedTextPrompt)),
      },
    });

    // 1c. 构造被操纵回执（跨租户 resource、错误 version、非 searchable）与 apiRunId
    crossTenantRunId = runId(`run_cross_${suffix}`);
    wrongVersionRunId = runId(`run_badver_${suffix}`);
    nonSearchableRunId = runId(`run_priv_${suffix}`);
    apiRunId = runId(`run_api_${suffix}`);

    // 上传并降为 pending_explicit_commit 以模拟不可搜索资源
    const uploadedPrivate = await storage.resourceUploads.upload({
      context: srcScope,
      idempotencyKey: `upload_priv_${suffix}`,
      name: "private.pdf",
      mediaType: "application/pdf",
      body: sourcePdfBytes,
    });
    const privResId = uploadedPrivate.resourceId;
    const privVerId = uploadedPrivate.versionId;

    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `UPDATE runs SET status = 'succeeded', updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [sourceTenantId, textOnlyUrlRunId],
      );
      await client.query(
        `UPDATE thread_follow_up_queue
            SET state = 'finished',
                finished_at = now(),
                consumption_receipt = '{"schemaVersion":1,"outcome":"finished"}'::jsonb
          WHERE tenant_id = $1 AND run_id = $2`,
        [sourceTenantId, textOnlyUrlRunId],
      );
      await client.query(
        `UPDATE thread_execution_heads SET active_run_id = NULL, active_turn_id = NULL WHERE tenant_id = $1 AND thread_id = $2`,
        [sourceTenantId, formalThreadId],
      );

      await client.query(
        `UPDATE resources
            SET visibility = 'pending_explicit_commit',
                latest_version_number = 0,
                latest_version_id = NULL
          WHERE tenant_id = $1 AND id = $2`,
        [sourceTenantId, privResId],
      );

      for (const [rid, originVal, inputBody, inputAttJson, tsOffset] of [
        [
          crossTenantRunId,
          "normal",
          "跨租户伪造附件引用",
          JSON.stringify({ [otherTenantResourceId]: { [otherTenantVersionId]: 0 } }),
          "3 minutes",
        ],
        [
          wrongVersionRunId,
          "normal",
          "错误版本附件引用",
          JSON.stringify({ [sourceResourceId]: { [`ver_nonexistent_${suffix}`]: 0 } }),
          "4 minutes",
        ],
        [
          nonSearchableRunId,
          "normal",
          "不可搜索资源引用",
          JSON.stringify({ [privResId]: { [privVerId]: 0 } }),
          "5 minutes",
        ],
        [apiRunId, "api", `${sourceSecretInput}（API 二轮）`, "{}", "6 minutes"],
      ] as const) {
        const recId = `input-${randomUUID()}`;
        await client.query(
          `INSERT INTO runs(tenant_id, id, thread_id, status, origin, created_at, updated_at)
           VALUES ($1, $2, $3, 'succeeded', $4, $5::timestamptz + $6::interval, $5::timestamptz + $6::interval)`,
          [sourceTenantId, rid, formalThreadId, originVal, "2026-11-27T01:00:00.000Z", tsOffset],
        );
        await client.query(
          `INSERT INTO thread_input_receipts(
             tenant_id, thread_id, receipt_id, client_request_id, request_digest, requested_mode,
             state, disposition, input_sequence, queue_sequence, input_text, input_attachments, body_digest, body_size_bytes,
             queued_run_id, created_at, updated_at, consumed_at
           ) VALUES (
             $1, $2, $3, $4, $5, 'auto', 'consumed', 'queued',
             (SELECT COALESCE(MAX(input_sequence), 0) + 1 FROM thread_input_receipts WHERE tenant_id=$1 AND thread_id=$2),
             (SELECT COALESCE(MAX(queue_sequence), 0) + 1 FROM thread_input_receipts WHERE tenant_id=$1 AND thread_id=$2),
             $6, $7::jsonb, $5, octet_length($6), $8, now(), now(), now()
           )`,
          [
            sourceTenantId,
            formalThreadId,
            recId,
            `cli_${rid}`,
            sha256(Buffer.from(inputBody)),
            inputBody,
            inputAttJson,
            rid,
          ],
        );
        await client.query(
          `INSERT INTO run_execution_inputs(
             tenant_id, run_id, thread_id, workspace_id, root_run_id, base_revision_id,
             context_through_sequence, input_text, initial_projection, initial_projection_digest
           ) VALUES ($1, $2, $3, $4, $2, NULL, 0, $5, '{}'::jsonb, repeat('c', 64))`,
          [sourceTenantId, rid, formalThreadId, `ws_formal_${suffix}`, inputBody],
        );
      }
    });

    // 2. 准备被拒绝的 evaluation 与 playground 来源 Thread / Run
    evalThreadId = threadId(`thread_eval_${suffix}`);
    evalRunId = runId(`run_eval_${suffix}`);
    playgroundThreadId = threadId(`thread_pg_${suffix}`);
    playgroundRunId = runId(`run_pg_${suffix}`);
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `INSERT INTO threads(tenant_id, id, created_by_user_id, title, status, is_playground, is_evaluation, agent_definition_id, created_at, updated_at)
         VALUES
         ($1, $2, $3, '评测内部 Thread', 'active', false, true, 'agent_default', now(), now()),
         ($1, $4, $3, 'Playground Thread', 'active', true, false, 'agent_default', now(), now())`,
        [sourceTenantId, evalThreadId, sourceUserId, playgroundThreadId],
      );
      await client.query(
        `INSERT INTO runs(tenant_id, id, thread_id, status, origin, created_at, updated_at)
         VALUES
         ($1, $2, $3, 'succeeded', 'evaluation', now(), now()),
         ($1, $4, $5, 'succeeded', 'playground', now(), now())`,
        [sourceTenantId, evalRunId, evalThreadId, playgroundRunId, playgroundThreadId],
      );
      await client.query(
        `INSERT INTO run_execution_inputs(tenant_id, run_id, thread_id, workspace_id, root_run_id, base_revision_id, context_through_sequence, input_text, initial_projection, initial_projection_digest)
         VALUES
         ($1, $2, $3, 'ws_eval', $2, 'rev', 0, $4, '{}'::jsonb, repeat('a', 64)),
         ($1, $5, $6, 'ws_pg', $5, 'rev', 0, 'Playground 提示词', '{}'::jsonb, repeat('b', 64))`,
        [
          sourceTenantId,
          evalRunId,
          evalThreadId,
          evalSecretInput,
          playgroundRunId,
          playgroundThreadId,
        ],
      );
    });

    // 3. 准备各权限后台账号与个人空间（含缺失 user_accounts 行的伪活跃算例）
    const admin2TenantId = `tenant_eval_admin_2_${suffix}`;
    const disabledAccountTenantId = `tenant_eval_disabled_${suffix}`;
    for (const [uid, tid, memberPrefix] of [
      [admin1UserId, admin1TenantId, `member_admin1_${suffix}`],
      [admin2UserId, admin2TenantId, `member_admin2_${suffix}`],
      [disabledAccountAdminId, disabledAccountTenantId, `member_disabled_${suffix}`],
      [operatorUserId, `tenant_operator_${suffix}`, `member_operator_${suffix}`],
    ] as const) {
      const accountUser = createUser(userId(uid), t0);
      const personal = createPersonalTenant({
        id: tenantId(tid),
        ownerMembershipId: membershipId(memberPrefix),
        owner: accountUser,
        createdAt: t0,
      });
      await repositories.tenants.createPersonal({
        user: accountUser,
        tenant: personal.tenant,
        membership: personal.ownerMembership,
      });
    }
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      for (const id of [
        disabledOperatorAdminId,
        viewerUserId,
        noAccountOperatorId,
        noAccountAdminId,
      ]) {
        await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, now())", [id]);
      }
      await client.query(
        `INSERT INTO platform_control_operators(user_id, role, status) VALUES
         ($1, 'admin', 'active'),
         ($2, 'admin', 'active'),
         ($3, 'operator', 'active'),
         ($4, 'admin', 'active'),
         ($5, 'admin', 'disabled'),
         ($6, 'viewer', 'active'),
         ($7, 'operator', 'active'),
         ($8, 'admin', 'active')`,
        [
          admin1UserId,
          admin2UserId,
          operatorUserId,
          disabledAccountAdminId,
          disabledOperatorAdminId,
          viewerUserId,
          noAccountOperatorId,
          noAccountAdminId,
        ],
      );
      await client.query(
        `INSERT INTO user_accounts(
           user_id, personal_tenant_id, email, normalized_email, display_name,
           password_algorithm, password_salt, password_hash, status, created_at, updated_at
         ) VALUES
         ($1, $2, $3, $3, '主管理员', 'scrypt-v1', decode(repeat('00',16),'hex'), decode(repeat('00',32),'hex'), 'active', now(), now()),
         ($4, $5, $6, $6, '协同管理员', 'scrypt-v1', decode(repeat('00',16),'hex'), decode(repeat('00',32),'hex'), 'active', now(), now()),
         ($7, $8, $9, $9, '停用账户管理员', 'scrypt-v1', decode(repeat('00',16),'hex'), decode(repeat('00',32),'hex'), 'disabled', now(), now()),
         ($10, $11, $12, $12, '只读操作者', 'scrypt-v1', decode(repeat('00',16),'hex'), decode(repeat('00',32),'hex'), 'active', now(), now())`,
        [
          admin1UserId,
          admin1TenantId,
          `${admin1UserId}@example.invalid`,
          admin2UserId,
          admin2TenantId,
          `${admin2UserId}@example.invalid`,
          disabledAccountAdminId,
          disabledAccountTenantId,
          `${disabledAccountAdminId}@example.invalid`,
          operatorUserId,
          `tenant_operator_${suffix}`,
          `${operatorUserId}@example.invalid`,
        ],
      );
      await client.query(
        `INSERT INTO agent_revisions(id, definition_id, revision, status, content, content_digest, created_by)
         SELECT $1, d.id, 1001, 'draft', r.content, r.content_digest, $2
           FROM agent_definitions d
           JOIN agent_revisions r ON r.id = d.current_revision_id
          WHERE d.id = 'agent_default'`,
        [`eval_rev_${suffix}`, admin1UserId],
      );
    });
  });

  afterAll(async () => {
    storage?.attachmentProxy.close?.();
    await Promise.all([runtime?.end(), control?.end(), migrator?.end()]);
    if (administrator) {
      await administrator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await administrator.query(
        `DROP OWNED BY "${evaluationRole}"; DROP ROLE IF EXISTS "${evaluationRole}"`,
      );
      for (const role of createdRoles.reverse()) {
        await administrator.query(`DROP OWNED BY "${role}"; DROP ROLE IF EXISTS "${role}"`);
      }
      await administrator.end();
    }
  });

  it("1. 经由 API 内部代理与只读物化执行导入用例，附件（PDF+PNG）进入 Worker Claim", async () => {
    const proxyServer = createApiApp(
      {
        auth: { resolve: async () => undefined },
        repositories: new PgCoreRepositories(runtime),
        evaluationAttachmentCommand: storage.attachmentHandler,
        createCapability: createApiCreateCapability({
          threadCreation: new PgThreadCreation(runtime),
          enqueueOutbox: new PgRunDispatchCreation(runtime),
        }),
        archiveThread: new PgArchiveThreadCommand(runtime),
        renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
        cursorCodec: createThreadCursorCodec({
          activeKid: "eval-import-it",
          keys: [{ kid: "eval-import-it", secret: randomBytes(32).toString("base64url") }],
          clock: { now: () => isoTimestamp(new Date().toISOString()) },
          ttlMilliseconds: 60_000,
          maximumTtlMilliseconds: 60_000,
        }),
        readiness: {
          probe: async () => {
            await runtime.query("SELECT 1");
          },
        },
        clock: { now: () => isoTimestamp(new Date().toISOString()) },
        ids: {
          thread: () => threadId(`thread_${randomUUID()}`),
          run: () => runId(`run_${randomUUID()}`),
          workspace: () => workspaceId(`workspace_${randomUUID()}`),
        },
      },
      { logger: false },
    );
    const proxyAddress = await proxyServer.listen({ host: "127.0.0.1", port: 0 });
    const httpProxy = evaluationAttachmentProxyClient(proxyAddress);
    const repo = new PgEvaluationRepository(control, httpProxy);

    try {
      // 1. 搜索正式来源仅出现 normal/api（排除 evaluation / playground）
      const page = await repo.searchImportSourceRuns(admin1UserId, {
        tenantId: sourceTenantId,
        limit: 20,
      });
      expect(page.items.map((item) => item.runId)).toEqual(
        expect.arrayContaining([normalRunId, apiRunId]),
      );
      expect(page.items.map((item) => item.runId)).not.toContain(evalRunId);
      expect(page.items.map((item) => item.runId)).not.toContain(playgroundRunId);

      // 2. 列出正式 Thread 轮次（仅 trusted input_attachments 计入附件数，spoof text run 为 0）
      const turns = await repo.listImportThreadTurns(admin1UserId, sourceTenantId, formalThreadId);
      const normalTurn = turns?.find((item) => item.runId === normalRunId);
      const textOnlyTurn = turns?.find((item) => item.runId === textOnlyUrlRunId);
      const apiTurn = turns?.find((item) => item.runId === apiRunId);
      expect(normalTurn).toMatchObject({ origin: "normal", attachmentCount: 2 });
      expect(textOnlyTurn).toMatchObject({ origin: "normal", attachmentCount: 0 });
      expect(apiTurn).toMatchObject({ origin: "api", attachmentCount: 0 });

      // 3. 预览默认不带回复参考，开启时提取回复与断言模板
      const previewDefault = await repo.previewImportSourceRun(admin1UserId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        includeAssistantReply: false,
      });
      expect(previewDefault).toMatchObject({
        runId: normalRunId,
        origin: "normal",
        inputText: sourceSecretInput,
        suggestedAssertions: [],
      });
      expect(previewDefault?.attachments.map((a) => a.name)).toEqual([
        "invoice.pdf",
        "diagram.png",
      ]);
      expect(previewDefault?.assistantReply).toBeUndefined();

      const previewWithReply = await repo.previewImportSourceRun(admin1UserId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        includeAssistantReply: true,
      });
      expect(previewWithReply?.assistantReply).toBe(sourceAssistantReply);

      // 4. 通过 HTTP /internal/evaluation-attachment-command 代理导入含 PDF+PNG 用例
      const imported = await repo.importCaseFromRun(
        admin1UserId,
        "agent_default",
        `suite_exec_${suffix}`,
        {
          tenantId: sourceTenantId,
          runId: normalRunId,
          caseId: `case_exec_${suffix}`,
          caseName: "发票与附图核对",
          suiteName: "真实对话回归集",
        },
      );
      expect(imported?.testCase.inputText).toBe(sourceSecretInput);
      expect(
        imported?.testCase.attachments.map((a) => (a.kind === "protected_copy" ? a.name : "")),
      ).toEqual(["invoice.pdf", "diagram.png"]);

      // 5. 源租户 S3 对象被删后，admin2 仍可通过 HTTP 内部代理读集并下载受保护 PDF（带跨 ID 404 防护）
      storage.objects.delete(sourceResourceKey);
      storage.objects.delete(sourcePngKey);
      const suitesForAdmin2 = await repo.listSuites(admin2UserId, "agent_default");
      expect(
        suitesForAdmin2.some((s) => s.id === `suite_exec_${suffix}` && s.cases.length === 1),
      ).toBe(true);
      assert.ok(imported, "导入未返回用例");
      const pdfAtt = imported.testCase.attachments[0];
      assert.ok(pdfAtt?.kind === "protected_copy", "首项应为受保护 PDF");
      const downloaded = await repo.readProtectedAttachmentContent(admin2UserId, {
        definitionId: "agent_default",
        suiteId: `suite_exec_${suffix}`,
        caseId: `case_exec_${suffix}`,
        copyId: pdfAtt.copyId,
      });
      assert.ok(downloaded, "授权下载未返回附件");
      expect(Buffer.from(downloaded.body).toString("utf8")).toBe(sourcePdfBytes.toString("utf8"));

      // 跨 ID 校验返回 undefined（404）
      expect(
        await repo.readProtectedAttachmentContent(admin2UserId, {
          definitionId: "other_definition",
          suiteId: `suite_exec_${suffix}`,
          caseId: `case_exec_${suffix}`,
          copyId: pdfAtt.copyId,
        }),
      ).toBeUndefined();
      expect(
        await repo.readProtectedAttachmentContent(admin2UserId, {
          definitionId: "agent_default",
          suiteId: `suite_other_${suffix}`,
          caseId: `case_exec_${suffix}`,
          copyId: pdfAtt.copyId,
        }),
      ).toBeUndefined();

      // 6. 执行评测批次：使用只读 store 创建物化器并由真实 Worker claim 读取到结构化附件（含 image/png）
      const explorer = new PgAdminRunExplorerRepository(control);
      const materializer = createEvaluationProtectedAttachmentMaterializer(
        storage.protectedCopyReader,
        storage.resourceUploads,
        { blobLifecycle: storage.blobLifecycle, blobGc: storage.blobGc },
      );
      const command = new PgEvaluationCommand(runtime, materializer);
      const driver = new PgEvaluationDriver(
        control,
        (c) => command.execute(c),
        (a, t, r) => explorer.evaluationEvidence(a, t, r),
        { globalLimit: 2, leaseMs: 30_000, pollMs: 60_000 },
        undefined,
        () => repo.cleanupReleasedAttachments(),
      );

      const batchId = `eval_batch_${suffix}`;
      const runSummary = await repo.startRun(admin1UserId, {
        id: batchId,
        definitionId: "agent_default",
        suiteId: `suite_exec_${suffix}`,
        revisionId: `eval_rev_${suffix}`,
        maxConcurrency: 1,
      });
      expect(runSummary?.totalCases).toBe(1);

      const lease = await driver.claim();
      assert.ok(lease, "未领取预期评测批次");
      expect(lease?.tenantId).toBe(admin1TenantId);

      const approvedCols = await withTenantTransaction(
        runtime,
        { tenantId: tenantId(lease.tenantId), userId: userId(lease.userId) },
        async (client) => {
          await setLocalEvaluationRole(client);
          await client.query(
            "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.evaluation_token',$2,true),set_config('app.evaluation_generation',$3,true)",
            [lease.batchId, lease.token, lease.generation],
          );
          const scoped = await client.query<{ case_snapshot: unknown }>(
            "SELECT case_snapshot FROM evaluation_run_command WHERE planned_run_id=$1",
            [lease.plannedRunId],
          );
          expect(required(scoped.rows[0], "缺少执行租约快照").case_snapshot).not.toHaveProperty(
            "source",
          );
          return (
            await client.query(
              "SELECT * FROM evaluation_approved_attachment_copies WHERE planned_run_id=$1",
              [lease.plannedRunId],
            )
          ).rows;
        },
      );
      expect(approvedCols).toHaveLength(2);
      expect(Object.keys(required(approvedCols[0], "缺少首条准许副本"))).not.toContain(
        "source_tenant_id",
      );
      expect(Object.keys(required(approvedCols[0], "缺少首条准许副本"))).not.toContain(
        "source_run_id",
      );

      expect(await command.execute(lease)).toBe("active");

      // 用真实 ExecutionPersistence Worker claim 验证附件结构化列表（含 application/pdf 与 image/png）到达 Worker
      const outboxRow = await administrator.query<{ workspace_id: string }>(
        `SELECT workspace_id FROM "${schema}".run_dispatch_outbox WHERE tenant_id=$1 AND run_id=$2`,
        [admin1TenantId, lease.plannedRunId],
      );
      const worker = new PgExecutionPersistence(runtime);
      const claimed = await worker.claim({
        scope: {
          tenantId: tenantId(admin1TenantId),
          threadId: threadId(lease.plannedRunId),
          runId: runId(lease.plannedRunId),
          rootRunId: runId(lease.plannedRunId),
          workspaceId: workspaceId(
            required(outboxRow.rows[0], "缺少 Run 投递 outbox").workspace_id,
          ),
        },
        workerId: "it_worker_eval",
        leaseDurationMs: 30_000,
      });
      expect(claimed.outcome).toBe("claimed");
      if (claimed.outcome !== "claimed") throw new Error("期望 Worker 成功 claim 评测 Run");
      expect(claimed.snapshot.attachments).toHaveLength(2);
      const claimedMeta = await withTenantTransaction(
        runtime,
        { tenantId: tenantId(admin1TenantId), userId: userId(admin1UserId) },
        async (client) => {
          const out: Array<readonly [string, string]> = [];
          for (const ref of claimed.snapshot.attachments ?? []) {
            const file = await findFile(client, {
              tenantId: tenantId(admin1TenantId),
              resourceId: ref.resourceId,
              versionId: ref.versionId,
            });
            if (file) out.push([file.name, file.mediaType]);
          }
          return out;
        },
      );
      expect(claimedMeta).toEqual([
        ["invoice.pdf", "application/pdf"],
        ["diagram.png", "image/png"],
      ]);

      // 审计齐全：评测导入、评测正文读取、评测附件读取、评测重放
      const audits = await administrator.query<{ actor_user_id: string; reason: string }>(
        `SELECT actor_user_id, query_summary ->> 'reason' AS reason
           FROM "${schema}".admin_run_content_access_audits`,
      );
      expect(
        audits.rows.some((r) => r.actor_user_id === admin1UserId && r.reason === "评测导入"),
      ).toBe(true);
      expect(
        audits.rows.some((r) => r.actor_user_id === admin1UserId && r.reason === "评测重放"),
      ).toBe(true);
      expect(
        audits.rows.some((r) => r.actor_user_id === admin2UserId && r.reason === "评测正文读取"),
      ).toBe(true);
      expect(
        audits.rows.some((r) => r.actor_user_id === admin2UserId && r.reason === "评测附件读取"),
      ).toBe(true);

      await withTransaction(administrator, async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}"`);
        await client.query(
          `UPDATE agent_evaluation_case_jobs SET status='cancelled', claim_token=NULL, lease_until=NULL WHERE evaluation_run_id=$1`,
          [batchId],
        );
        await client.query(
          `UPDATE agent_evaluation_runs SET status='cancelled', cancelled_at=clock_timestamp(), finished_at=clock_timestamp() WHERE id=$1`,
          [batchId],
        );
      });
    } finally {
      await proxyServer.close();
      // 补放源附件供后续测试继续导入
      storage.objects.set(sourceResourceKey, {
        body: sourcePdfBytes,
        sha256: sha256(sourcePdfBytes),
        mediaType: "application/pdf",
      });
      storage.objects.set(sourcePngKey, {
        body: sourcePngBytes,
        sha256: sha256(sourcePngBytes),
        mediaType: "image/png",
      });
    }
  });

  it("2. 敏感名称与断言全链路脱敏、静态默认名、低权限防覆盖与缺 user_accounts 拒绝", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const sensitiveSuiteId = `suite_redact_${suffix}`;
    const sensitiveName = "SECRET_CUSTOM_CASE_TITLE_771";
    const sensitiveAssertion = "SECRET_ASSERTION_NEEDLE_771";

    // 未传 caseName 时使用固定静态默认名，绝不包含源输入或 runId
    const defaultNamed = await repo.importCaseFromRun(
      admin1UserId,
      "agent_default",
      sensitiveSuiteId,
      {
        tenantId: sourceTenantId,
        runId: apiRunId,
        caseId: `case_def_name_${suffix}`,
        suiteName: "脱敏校验集",
      },
    );
    expect(defaultNamed?.testCase.name).toBe(DEFAULT_IMPORTED_CASE_NAME);
    expect(defaultNamed?.testCase.name).not.toContain("9876");
    expect(defaultNamed?.testCase.name).not.toContain(apiRunId);

    // 显式指定敏感名称和断言，并创建一条批量 job
    await repo.importCaseFromRun(admin1UserId, "agent_default", sensitiveSuiteId, {
      tenantId: sourceTenantId,
      runId: normalRunId,
      caseId: `case_sensitive_${suffix}`,
      caseName: sensitiveName,
      assertions: [{ kind: "text_contains", value: sensitiveAssertion }],
    });
    const runForRedaction = await repo.startRun(admin1UserId, {
      id: `eval_batch_redact_${suffix}`,
      definitionId: "agent_default",
      suiteId: sensitiveSuiteId,
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    expect(runForRedaction?.totalCases).toBe(2);

    // 所有非 active-admin（含 operator、viewer、disabled 账号、以及无 user_accounts 行的 admin）均无权限
    for (const actor of [
      operatorUserId,
      disabledAccountAdminId,
      disabledOperatorAdminId,
      viewerUserId,
      noAccountOperatorId,
      noAccountAdminId,
    ]) {
      if (actor === viewerUserId || actor === disabledOperatorAdminId) {
        await expect(repo.checkImportContentAccess(actor)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      } else {
        expect(await repo.checkImportContentAccess(actor), actor).toEqual({ contentAccess: false });
      }
      await expect(repo.searchImportSourceRuns(actor, {})).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      await expect(
        repo.importCaseFromRun(actor, "agent_default", sensitiveSuiteId, {
          tenantId: sourceTenantId,
          runId: normalRunId,
        }),
      ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    }

    // 未授权操作者读取 listSuites / readRun / compareRuns 均不见敏感名称、断言、输入或附件
    await expect(repo.listSuites(noAccountAdminId, "agent_default")).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    for (const lowPrivActor of [operatorUserId]) {
      const suites = await repo.listSuites(lowPrivActor, "agent_default");
      const redactedSuite = required(
        suites.find((s) => s.id === sensitiveSuiteId),
        "缺少脱敏评测集",
      );
      expect(redactedSuite.contentAccess).toBe(false);
      expect(redactedSuite.cases.every((c) => c.name === "[已脱敏导入用例]")).toBe(true);
      expect(redactedSuite.cases.every((c) => c.inputText === "")).toBe(true);
      expect(redactedSuite.cases.every((c) => c.attachments.length === 0)).toBe(true);
      expect(redactedSuite.cases.every((c) => c.assertions.length === 0)).toBe(true);
      expect(redactedSuite.cases.every((c) => c.source === undefined)).toBe(true);
      const serializedSuites = JSON.stringify(redactedSuite);
      expect(serializedSuites).not.toContain(sensitiveName);
      expect(serializedSuites).not.toContain(sensitiveAssertion);
      expect(serializedSuites).not.toContain(sourceSecretInput);
      expect(serializedSuites).not.toContain("invoice.pdf");

      const detail = await repo.readRun(
        lowPrivActor,
        "agent_default",
        `eval_batch_redact_${suffix}`,
      );
      expect(detail?.results.every((r) => r.caseName === "[已脱敏导入用例]")).toBe(true);
      expect(JSON.stringify(detail)).not.toContain(sensitiveName);

      const cmp = await repo.compareRuns(
        lowPrivActor,
        "agent_default",
        `eval_batch_redact_${suffix}`,
        `eval_batch_redact_${suffix}`,
      );
      expect(cmp?.cases.every((c) => c.caseName === "[已脱敏导入用例]")).toBe(true);
    }

    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        `UPDATE agent_evaluation_case_jobs SET status='cancelled', claim_token=NULL, lease_until=NULL WHERE evaluation_run_id=$1`,
        [`eval_batch_redact_${suffix}`],
      );
      await client.query(
        `UPDATE agent_evaluation_runs SET status='cancelled', cancelled_at=clock_timestamp(), finished_at=clock_timestamp() WHERE id=$1`,
        [`eval_batch_redact_${suffix}`],
      );
    });

    // 基表列级权限撤销：control 角色直查 name / assertions / case_name / assertions_snapshot 全部被 42501 拒绝
    for (const colQuery of [
      "SELECT name FROM agent_evaluation_cases",
      "SELECT assertions FROM agent_evaluation_cases",
      "SELECT input_text FROM agent_evaluation_cases",
      "SELECT attachments FROM agent_evaluation_cases",
      "SELECT case_name FROM agent_evaluation_case_jobs",
      "SELECT assertions_snapshot FROM agent_evaluation_case_jobs",
      "SELECT import_source FROM agent_evaluation_case_jobs",
    ]) {
      await expect(control.query(colQuery)).rejects.toMatchObject({ code: "42501" });
    }

    // operator 不得保存，也不能把脱敏字段写回套件。
    await expect(
      repo.saveSuite(operatorUserId, {
        id: sensitiveSuiteId,
        definitionId: "agent_default",
        name: "脱敏校验集",
        description: "",
        cases: [],
      }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });

    const opView = (await repo.listSuites(operatorUserId, "agent_default")).find(
      (s) => s.id === sensitiveSuiteId,
    );
    assert.ok(opView, "缺少预期评测数据：opView");
    await expect(
      repo.saveSuite(operatorUserId, {
        ...opView,
        description: "operator 尝试修改描述并追加普通用例",
        cases: [
          ...opView.cases.map((c) => ({
            ...c,
            name: "尝试覆写导入名称",
            assertions: [{ kind: "text_contains" as const, value: "篡改断言" }],
          })),
          {
            id: `case_op_manual_${suffix}`,
            name: "普通手动用例",
            inputText: "",
            attachments: [],
            assertions: [{ kind: "text_contains" as const, value: "ok" }],
          },
        ],
      }),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    const adminCheck = (await repo.listSuites(admin1UserId, "agent_default")).find(
      (s) => s.id === sensitiveSuiteId,
    );
    assert.ok(adminCheck, "缺少预期评测数据：adminCheck");
    const intact = required(
      adminCheck.cases.find((c) => c.id === `case_sensitive_${suffix}`),
      "低权限更新后导入用例应保留",
    );
    expect(intact.name).toBe(sensitiveName);
    expect(intact.assertions).toEqual([{ kind: "text_contains", value: sensitiveAssertion }]);
    expect(intact.inputText).toBe(sourceSecretInput);
    expect(intact.attachments).toHaveLength(2);
  });

  it("3. 数据库边界、同事务审计、Migrator RLS 行关联、1/CASE 防下推与负向 ACL 校验", async () => {
    // 3a. 无审计、跨事务历史审计、过期审计均无法读取 admin_run_import_attachments
    const noAuditRows = await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
      const attachments = await client.query(
        "SELECT * FROM admin_run_import_attachments WHERE tenant_id=$1 AND run_id=$2",
        [sourceTenantId, normalRunId],
      );
      const input = await client.query(
        "SELECT input_text FROM admin_run_import_input_content WHERE tenant_id=$1 AND run_id=$2",
        [sourceTenantId, normalRunId],
      );
      return { attachments: attachments.rows, input: input.rows };
    });
    expect(noAuditRows).toEqual({ attachments: [], input: [] });

    // 写入跨事务审计（前一个 TX 提交的审计不能在后续 TX 中放行 admin_run_import_attachments）
    await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
      await client.query(
        `INSERT INTO admin_run_content_access_audits(
           audit_id, actor_user_id, tenant_id, run_id, attempt_id, query_summary, access_transaction
         ) VALUES ($1, $2, $3, $4, 'attempt_import_prior', '{"reason":"评测导入"}'::jsonb, pg_current_xact_id())`,
        [`audit_prior_${suffix}`, admin1UserId, sourceTenantId, normalRunId],
      );
    });
    const priorTxRows = await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
      return (
        await client.query(
          "SELECT * FROM admin_run_import_attachments WHERE tenant_id=$1 AND run_id=$2",
          [sourceTenantId, normalRunId],
        )
      ).rows;
    });
    expect(priorTxRows).toEqual([]);

    // 过期审计 (>60s) 与 wrong actor
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        `INSERT INTO admin_run_content_access_audits(
           audit_id, actor_user_id, tenant_id, run_id, attempt_id, query_summary, created_at
         ) VALUES ($1, $2, $3, $4, 'attempt_import_expired', '{"reason":"评测导入"}'::jsonb, clock_timestamp() - interval '90 seconds')`,
        [`audit_expired_${suffix}`, admin1UserId, sourceTenantId, normalRunId],
      );
    });
    const expiredRows = await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
      return (
        await client.query(
          "SELECT * FROM admin_run_import_attachments WHERE tenant_id=$1 AND run_id=$2",
          [sourceTenantId, normalRunId],
        )
      ).rows;
    });
    expect(expiredRows).toEqual([]);

    // 3b. 表达式下推测试（1 / CASE WHEN ... THEN 0 ELSE 1 END）：security_barrier 确保不触发 22012 除零
    await expect(
      withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id', $1, true)", [operatorUserId]);
        return client.query(
          `SELECT id FROM admin_evaluation_case_projection
            WHERE 1 / CASE WHEN input_text LIKE '%9876%' THEN 0 ELSE 1 END = 1`,
        );
      }),
    ).resolves.toBeDefined();
    await expect(
      withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
        return client.query(
          `SELECT run_id FROM admin_run_import_attachments
            WHERE 1 / CASE WHEN size_bytes > 0 THEN 0 ELSE 1 END = 1`,
        );
      }),
    ).resolves.toBeDefined();

    // 3c. _evaluation 角色按行关联 RLS（绑定租户 + 获批命令范围）：不得跨租户读取无关资源或回执
    const staleCmdToken = randomUUID();
    const validCmdId = `eval_cmd_rls_${suffix}`;
    const validCmdToken = randomUUID();
    const validIncarnationId = randomUUID();
    await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [admin1UserId]);
      await client.query(
        `INSERT INTO admin_run_content_access_audits(
           audit_id, actor_user_id, tenant_id, run_id, attempt_id, query_summary
         ) VALUES ($1, $2, $3, $4, 'attempt_import_rls', '{"reason":"评测导入"}'::jsonb)`,
        [`audit_rls_${suffix}`, admin1UserId, sourceTenantId, normalRunId],
      );
      await client.query(
        `INSERT INTO agent_evaluation_attachment_commands(
           command_id, command_token, action, actor_user_id, audit_id,
           source_tenant_id, source_thread_id, source_run_id,
           source_resource_id, source_version_id, copy_id, incarnation_id,
           sha256, size_bytes, media_type, source_physical_object_key, target_physical_object_key,
           status, expires_at
         ) VALUES (
           $1, $2::uuid, 'copy_from_source', $3, $4,
           $5, $6, $7, $8, $9, $10, $11::uuid,
           $12, $13, 'application/pdf', $14, $15,
           'issued', clock_timestamp() + interval '60 seconds'
         )`,
        [
          validCmdId,
          validCmdToken,
          admin1UserId,
          `audit_rls_${suffix}`,
          sourceTenantId,
          formalThreadId,
          normalRunId,
          sourceResourceId,
          sourceVersionId,
          `copy_rls_${suffix}`,
          validIncarnationId,
          sha256(sourcePdfBytes),
          sourcePdfBytes.byteLength,
          sourceResourceKey,
          `agent-worker/stable/evaluation_catalog/evaluation/sha256/${sha256(sourcePdfBytes)}/incarnations/${validIncarnationId}`,
        ],
      );
    });

    const evalScoped = await withTransaction(runtime, async (client) => {
      await setLocalEvaluationRole(client);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [sourceTenantId]);
      await client.query("SELECT set_config('app.evaluation_attachment_token', $1, true)", [
        validCmdToken,
      ]);
      const allowedView = await client.query(
        "SELECT command_id FROM evaluation_attachment_command_view WHERE command_id=$1",
        [validCmdId],
      );
      const otherTenantRes = await client.query("SELECT id FROM resources WHERE tenant_id=$1", [
        otherTenantId,
      ]);
      const otherTenantRec = await client.query(
        "SELECT receipt_id FROM thread_input_receipts WHERE tenant_id=$1",
        [otherTenantId],
      );
      // 表达式下推检查（错误 token 时不暴露任何行内容）
      await client.query("SELECT set_config('app.evaluation_attachment_token', $1, true)", [
        staleCmdToken,
      ]);
      const pushdownCmd = await client.query(
        `SELECT command_id FROM evaluation_attachment_command_view
          WHERE 1 / CASE WHEN length(actor_user_id) > 0 THEN 0 ELSE 1 END = 1`,
      );
      return {
        allowedCount: allowedView.rowCount,
        otherTenantCount: otherTenantRes.rowCount,
        otherTenantRecCount: otherTenantRec.rowCount,
        pushdownCount: pushdownCmd.rowCount,
      };
    });
    expect(evalScoped).toEqual({
      allowedCount: 1,
      otherTenantCount: 0,
      otherTenantRecCount: 0,
      pushdownCount: 0,
    });
    // 让后台按真实过期路径清理 ACL 测试签发但未被领取的命令。
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        "UPDATE agent_evaluation_attachment_commands SET expires_at=clock_timestamp()-interval '2 minutes' WHERE command_id=$1",
        [validCmdId],
      );
    });

    for (const projection of [
      "admin_evaluation_review_job",
      "admin_evaluation_execution_case",
      "admin_run_import_event_content",
    ]) {
      await expect(
        withTransaction(runtime, async (client) => {
          await setLocalEvaluationRole(client);
          return client.query(`SELECT 1 FROM ${projection}`);
        }),
      ).rejects.toMatchObject({ code: "42501" });
    }

    // 3d. 负向 ACLs：runtime/control 不能越权直读或更新
    for (const rel of [
      "agent_evaluation_case_attachments",
      "agent_evaluation_batch_attachments",
      "agent_evaluation_released_blobs",
      "agent_evaluation_attachment_commands",
      "admin_run_import_attachments",
      "evaluation_attachment_command_view",
      "evaluation_staging_cleanup_candidates_view",
    ]) {
      await expect(runtime.query(`SELECT * FROM ${rel}`)).rejects.toMatchObject({ code: "42501" });
    }
    expect(
      (await runtime.query("SELECT * FROM agent_evaluation_materialization_staging")).rowCount,
    ).toBe(0);
    await expect(
      runtime.query("DELETE FROM agent_evaluation_materialization_staging"),
    ).rejects.toMatchObject({ code: "42501" });
    for (const immutableTable of [
      "agent_evaluation_case_attachments",
      "agent_evaluation_released_blobs",
      "agent_evaluation_batch_attachments",
    ]) {
      await expect(
        control.query(`UPDATE ${immutableTable} SET copy_id = copy_id`),
      ).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("4. 结构化来源约束与 S3 前缀/代理隔离（纯文本 URL / 跨租户 / 错误版本 / evaluation/playground）", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);

    // 4a. 包含 /resources/... 与 XML 伪装文本但无 input_attachments 的 Run 不复制任何附件
    const spoofPreview = await repo.previewImportSourceRun(admin1UserId, {
      tenantId: sourceTenantId,
      runId: textOnlyUrlRunId,
      includeAssistantReply: false,
    });
    expect(spoofPreview?.attachments).toEqual([]);
    const spoofImported = await repo.importCaseFromRun(
      admin1UserId,
      "agent_default",
      `suite_spoof_${suffix}`,
      {
        tenantId: sourceTenantId,
        runId: textOnlyUrlRunId,
        suiteName: "伪造防护集",
      },
    );
    expect(spoofImported?.testCase.attachments).toEqual([]);

    // 4b. 跨租户资源、错误版本、非 searchable 资源均无法导出为有效导入附件
    for (const malformedRun of [crossTenantRunId, wrongVersionRunId, nonSearchableRunId]) {
      const prev = await repo.previewImportSourceRun(admin1UserId, {
        tenantId: sourceTenantId,
        runId: malformedRun,
        includeAssistantReply: false,
      });
      expect(prev?.attachments, malformedRun).toEqual([]);
    }

    const legacyText = "旧轮次仅有用户提示中的附件标记";
    const legacyPrompt = `${legacyText}\n\n# 用户在本轮上传的文件\n- ${JSON.stringify({
      文件名: "invoice.pdf",
      文件地址: `/resources/${sourceResourceId}/${sourceVersionId}/invoice.pdf`,
    })}`;
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "UPDATE run_execution_inputs SET input_text=$3 WHERE tenant_id=$1 AND run_id=$2",
        [sourceTenantId, wrongVersionRunId, legacyPrompt],
      );
      await client.query(
        "UPDATE thread_input_receipts SET input_text=$3, body_size_bytes=octet_length($3::text) WHERE tenant_id=$1 AND queued_run_id=$2",
        [sourceTenantId, wrongVersionRunId, legacyPrompt],
      );
    });
    await expect(
      repo.previewImportSourceRun(admin1UserId, {
        tenantId: sourceTenantId,
        runId: wrongVersionRunId,
        includeAssistantReply: false,
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION" });
    const beforeTextOnly = new Set(storage.objects.keys());
    const badLegacy = { tenantId: sourceTenantId, runId: wrongVersionRunId, textOnly: true };
    const onlyText = new PgEvaluationRepository(control, {
      ...storage.attachmentProxy,
      async copyFromSource() {
        throw new Error("仅文本模式不允许发出复制命令");
      },
    });
    for (const source of [badLegacy, { ...badLegacy, runId: normalRunId }]) {
      const preview = await onlyText.previewImportSourceRun(admin1UserId, {
        ...source,
        includeAssistantReply: false,
      });
      assert.ok(preview, "仅文本模式应允许读取旧轮次");
      expect(preview.attachments).toEqual([]);
      if (source.runId === wrongVersionRunId) expect(preview.inputText).toBe(legacyText);
      const copied = await onlyText.importCaseFromRun(
        admin1UserId,
        "agent_default",
        `suite_spoof_${suffix}`,
        source,
      );
      assert.ok(copied, "仅文本导入应受理");
      expect(copied.testCase.attachments).toEqual([]);
    }
    expect(new Set(storage.objects.keys())).toEqual(beforeTextOnly);

    // 4c. evaluation 与 playground 来源在 turns、preview、import 全链路被拒
    for (const [badThread, badRun] of [
      [evalThreadId, evalRunId],
      [playgroundThreadId, playgroundRunId],
    ] as const) {
      await expect(
        repo.listImportThreadTurns(admin1UserId, sourceTenantId, badThread),
      ).resolves.toBeUndefined();
      await expect(
        repo.previewImportSourceRun(admin1UserId, {
          tenantId: sourceTenantId,
          runId: badRun,
          includeAssistantReply: false,
        }),
      ).resolves.toBeUndefined();
      await expect(
        repo.importCaseFromRun(admin1UserId, "agent_default", `suite_spoof_${suffix}`, {
          tenantId: sourceTenantId,
          runId: badRun,
        }),
      ).resolves.toBeUndefined();
    }

    // 4d. 只读 protectedCopyReader 拒绝 */resource/*，store 拒绝租户前缀不匹配
    await expect(
      storage.protectedCopyReader.readProtectedCopy({
        physicalObjectKey: sourceResourceKey,
        expectedSha256: sha256(sourcePdfBytes),
        expectedSizeBytes: sourcePdfBytes.byteLength,
      }),
    ).rejects.toThrow("评测保护副本对象键或预期摘要无效");
    await expect(
      storage.attachmentStore.copyFromSource({
        sourcePhysicalObjectKey: sourceResourceKey,
        expectedSourceTenantId: otherTenantId,
        sha256: sha256(sourcePdfBytes),
        sizeBytes: sourcePdfBytes.byteLength,
        mediaType: "application/pdf",
        incarnationId: randomUUID(),
      }),
    ).rejects.toThrow("源附件物理对象键或摘要无效");
  });

  it("5. 两阶段物化失败/失活清理无孤儿资源，且在途批次钉选保护副本至批次结束", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const explorer = new PgAdminRunExplorerRepository(control);
    const materializer = createEvaluationProtectedAttachmentMaterializer(
      storage.protectedCopyReader,
      storage.resourceUploads,
      { blobLifecycle: storage.blobLifecycle, blobGc: storage.blobGc },
    );
    const command = new PgEvaluationCommand(runtime, materializer);
    const driver = new PgEvaluationDriver(
      control,
      (c) => command.execute(c),
      (a, t, r) => explorer.evaluationEvidence(a, t, r),
      { globalLimit: 4, leaseMs: 30_000, pollMs: 60_000 },
      undefined,
      () => repo.cleanupReleasedAttachments(),
    );

    const pinSuiteId = `suite_pin_${suffix}`;
    const imp = await repo.importCaseFromRun(admin1UserId, "agent_default", pinSuiteId, {
      tenantId: sourceTenantId,
      runId: normalRunId,
      caseId: `case_pin_${suffix}`,
      suiteName: "在途钉选集",
    });
    assert.ok(imp, "钉选用例导入失败");
    const pinned = imp.testCase.attachments[0];
    assert.ok(pinned?.kind === "protected_copy", "缺少预期的受保护钉选");
    const pinCopyId = pinned.copyId;
    const pinKeyRow = await administrator.query<{ physical_object_key: string }>(
      `SELECT physical_object_key FROM "${schema}".agent_evaluation_case_attachments WHERE copy_id=$1`,
      [pinCopyId],
    );
    const pinKey = required(pinKeyRow.rows[0], "缺少钉选对象键").physical_object_key;
    const beforeResources = await administrator.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "${schema}".resources WHERE tenant_id=$1`,
      [admin1TenantId],
    );

    // 5a. 第 2 个附件读取失败时：不产生任何 searchable resource，已暂存的第 1 个 blob 被同步清理
    const failBatchId = `eval_batch_fail_${suffix}`;
    await repo.startRun(admin1UserId, {
      id: failBatchId,
      definitionId: "agent_default",
      suiteId: pinSuiteId,
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    const lease1 = await driver.claim();
    assert.ok(lease1, "未领取预期失败批次");
    expect(lease1.batchId).toBe(failBatchId);

    storage.faults.failProtectedReadSha256 = sha256(sourcePngBytes);
    const resFail = await command.execute(lease1);
    storage.faults.failProtectedReadSha256 = undefined;
    expect(resFail).toBe("unavailable");

    const afterFailResources = await administrator.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM "${schema}".resources WHERE tenant_id=$1`,
      [admin1TenantId],
    );
    expect(afterFailResources.rows[0]?.cnt).toBe(beforeResources.rows[0]?.cnt);
    const remainingStaging = await administrator.query(
      `SELECT 1 FROM "${schema}".agent_evaluation_materialization_staging WHERE planned_run_id=$1 AND state='staged'`,
      [lease1.plannedRunId],
    );
    expect(remainingStaging.rowCount).toBe(0);

    // 过期 lease 重演必须返回 stale
    expect(
      await command.execute({
        ...lease1,
        token: randomUUID(),
      }),
    ).toBe("stale");

    // 5b. 批次运行期间修改用例移除附件：因 agent_evaluation_batch_attachments 钉选，S3 对象保留
    const loadedSuite = (await repo.listSuites(admin1UserId, "agent_default")).find(
      (s) => s.id === pinSuiteId,
    );
    assert.ok(loadedSuite, "缺少预期评测数据：loadedSuite");
    await repo.saveSuite(admin1UserId, {
      ...loadedSuite,
      cases: loadedSuite.cases.map((item) => ({ ...item, attachments: [] })),
    });
    expect(storage.objects.has(pinKey)).toBe(true);

    // 停用执行者账号期间：取消既有的挂起/运行批次并释放暂存均无需 active 账号即可完成
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(`UPDATE user_accounts SET status='disabled' WHERE user_id=$1`, [
        admin1UserId,
      ]);
      await client.query(
        `UPDATE agent_evaluation_case_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE evaluation_run_id=$1`,
        [failBatchId],
      );
    });
    const inactiveLease = await driver.claim();
    assert.ok(inactiveLease, "未重新领取失活批次");
    expect(inactiveLease.batchId).toBe(failBatchId);
    // 账号停用后 Pass 1 即拒绝物化且不会生成 Resource
    expect(await command.execute(inactiveLease)).toBe("unavailable");
    expect(
      await cleanupStagedMaterializationEntries(runtime, [], {
        blobLifecycle: storage.blobLifecycle,
        blobGc: storage.blobGc,
      }),
    ).toBe(0);

    // 恢复账号并取消批次：解除在途钉选后，reclaimReleasedEvaluationBlobs 立即清理受保护 S3 副本
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(`UPDATE user_accounts SET status='active' WHERE user_id=$1`, [
        admin1UserId,
      ]);
    });
    await repo.cancelRun(admin1UserId, "agent_default", failBatchId);
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        `UPDATE agent_evaluation_case_jobs SET status='cancelled', claim_token=NULL, lease_until=NULL WHERE evaluation_run_id=$1`,
        [failBatchId],
      );
      await client.query(
        `UPDATE agent_evaluation_runs SET status='cancelled', cancelled_at=clock_timestamp(), finished_at=clock_timestamp() WHERE id=$1`,
        [failBatchId],
      );
    });
    await reclaimReleasedEvaluationBlobs(control, storage.attachmentProxy);
    expect(storage.objects.has(pinKey)).toBe(false);
  });

  it("物化暂存能跨记录失败、事务第二次发布失败及引用/GC 失败继续回收", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const explorer = new PgAdminRunExplorerRepository(control);
    const suiteId = `suite_materialization_fault_${suffix}`;
    assert.ok(
      await repo.importCaseFromRun(admin1UserId, "agent_default", suiteId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        suiteName: "物化失败回收",
      }),
    );
    const countResources = async () =>
      (
        await administrator.query<{ count: number }>(
          `SELECT count(*)::int FROM "${schema}".resources WHERE tenant_id=$1`,
          [admin1TenantId],
        )
      ).rows[0]?.count;
    const stateFor = async (plannedRunId: string) =>
      (
        await administrator.query<{ state: string }>(
          `SELECT state FROM "${schema}".agent_evaluation_materialization_staging WHERE planned_run_id=$1 ORDER BY state`,
          [plannedRunId],
        )
      ).rows.map((row) => row.state);
    for (const mode of ["staging_record", "blob_commit_cleanup", "second_publication"] as const) {
      const baseline = await countResources();
      let publicationWrites = 0;
      let failed = false;
      const materializer = createEvaluationProtectedAttachmentMaterializer(
        storage.protectedCopyReader,
        storage.resourceUploads,
        {
          blobLifecycle: {
            async releaseUnattachedResourceReference(input) {
              if (mode === "staging_record") throw new Error("注入引用释放故障");
              return storage.blobLifecycle.releaseUnattachedResourceReference(input);
            },
          },
          blobGc: {
            async collectIfUnreachable() {
              throw new Error("注入对象 GC 故障");
            },
          },
        },
      );
      const command = new PgEvaluationCommand(
        beforeQuery(runtime, (sql) => {
          if (mode === "staging_record" && sql.includes("SET state='staged'")) {
            failed = true;
            throw new Error("注入稳定 Blob 已持久化但暂存记录尚未完成");
          }
          if (
            mode === "second_publication" &&
            sql.includes("INSERT INTO resources") &&
            ++publicationWrites === 2
          ) {
            failed = true;
            throw new Error("注入第二次资源发布失败");
          }
        }),
        materializer,
      );
      const driver = new PgEvaluationDriver(
        control,
        (c) => command.execute(c),
        (a, t, r) => explorer.evaluationEvidence(a, t, r),
        { globalLimit: 4, leaseMs: 30_000, pollMs: 60_000 },
      );
      const id = `eval_batch_mat_${mode}_${suffix}`;
      await repo.startRun(admin1UserId, {
        id,
        definitionId: "agent_default",
        suiteId,
        revisionId: `eval_rev_${suffix}`,
        maxConcurrency: 1,
      });
      const lease = required(await driver.claim(), "未领取物化回归批次");
      expect(lease.batchId).toBe(id);
      if (mode !== "second_publication") {
        storage.faults.failStagingDeleteOnce = mode === "blob_commit_cleanup";
        expect(await command.execute(lease)).toBe("unavailable");
        if (mode === "blob_commit_cleanup") failed = !storage.faults.failStagingDeleteOnce;
      } else {
        await expect(command.execute(lease)).rejects.toThrow("注入第二次资源发布失败");
        expect(publicationWrites).toBe(2);
      }
      expect(failed).toBe(true);
      expect(await countResources()).toBe(baseline);
      const outbox = await administrator.query(
        `SELECT 1 FROM "${schema}".run_dispatch_outbox WHERE run_id=$1`,
        [lease.plannedRunId],
      );
      expect(outbox.rowCount).toBe(0);
      const expectedCount = mode === "second_publication" ? 2 : 1;
      expect(await stateFor(lease.plannedRunId)).toEqual(
        Array.from({ length: expectedCount }, () => "release_pending"),
      );
      // 正常后台代理必须重新发现已进入待释放的操作，即使其上传回执未写入。
      await repo.cleanupReleasedAttachments(50, { includeStagingCleanup: true });
      expect(await stateFor(lease.plannedRunId)).toEqual(
        Array.from({ length: expectedCount }, () => "released"),
      );
      const detached = await administrator.query<{ state: string }>(
        `SELECT ref.state FROM "${schema}".blob_references ref
          JOIN "${schema}".agent_evaluation_materialization_staging stg
            ON stg.tenant_id=ref.tenant_id AND stg.blob_operation_id=ref.operation_id
          WHERE stg.planned_run_id=$1`,
        [lease.plannedRunId],
      );
      expect(detached.rows.map((row) => row.state)).toEqual(
        Array.from({ length: expectedCount }, () => "released"),
      );
      await administrator.query(`DELETE FROM "${schema}".agent_evaluation_runs WHERE id=$1`, [id]);
    }
  });

  it("来源轮次过滤无正文和并发新增后，审计精确记录实际返回页", async () => {
    const missing = `run_audit_missing_${suffix}`;
    const late = `run_audit_late_${suffix}`;
    const insertRun = (runId: string) =>
      administrator.query(
        `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
       VALUES ($1,$2,$3,'succeeded','normal','2025-01-01',now())`,
        [sourceTenantId, runId, formalThreadId],
      );
    await insertRun(missing);
    const keys = (items: readonly { tenantId: string; threadId: string; runId: string }[]) =>
      items.map(({ tenantId, threadId, runId }) => ({ tenantId, threadId, runId }));
    const audit = (stage: string) =>
      administrator.query<{ count: number; sources: unknown }>(
        `SELECT returned_run_count AS count, query_summary->'sources' AS sources
         FROM "${schema}".admin_run_content_access_audits
        WHERE actor_user_id=$1 AND query_summary->>'stage'=$2 ORDER BY created_at DESC LIMIT 1`,
        [admin1UserId, stage],
      );
    try {
      const repo = new PgEvaluationRepository(control);
      const beforeTurns = required(
        await repo.listImportThreadTurns(admin1UserId, sourceTenantId, formalThreadId),
        "缺少轮次",
      );
      expect(beforeTurns.length).toBeGreaterThan(1);
      expect(beforeTurns.map((item) => item.runId)).not.toContain(missing);
      expect((await audit("list_turns")).rows).toEqual([
        { count: beforeTurns.length, sources: keys(beforeTurns) },
      ]);
      const racing = new PgEvaluationRepository(
        beforeQuery(control, async (sql) => {
          if (!sql.includes("JOIN admin_run_import_input_content")) return;
          await insertRun(late);
          await administrator.query(
            `INSERT INTO "${schema}".run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,
             root_run_id,base_revision_id,context_through_sequence,input_text,initial_projection,initial_projection_digest)
           SELECT tenant_id,$3,thread_id,workspace_id,$3,base_revision_id,context_through_sequence,
                  '轮次列表结构匹配之后才出现的正文',initial_projection,initial_projection_digest
             FROM "${schema}".run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
            [sourceTenantId, normalRunId, late],
          );
        }),
      );
      const racedTurns = await racing.listImportThreadTurns(
        admin1UserId,
        sourceTenantId,
        formalThreadId,
      );
      expect(racedTurns).toEqual(beforeTurns);
      expect((await audit("list_turns")).rows).toEqual([
        { count: beforeTurns.length, sources: keys(beforeTurns) },
      ]);
      const later = await repo.listImportThreadTurns(admin1UserId, sourceTenantId, formalThreadId);
      expect(later?.map((item) => item.runId)).toContain(late);
      const page = await repo.searchImportSourceRuns(admin1UserId, {
        tenantId: sourceTenantId,
        threadId: formalThreadId,
        limit: 1,
      });
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeDefined();
      expect((await audit("search_runs")).rows).toEqual([{ count: 1, sources: keys(page.items) }]);
    } finally {
      await administrator.query(
        `DELETE FROM "${schema}".run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
        [sourceTenantId, late],
      );
      await administrator.query(`DELETE FROM "${schema}".runs WHERE tenant_id=$1 AND id=ANY($2)`, [
        sourceTenantId,
        [late, missing],
      ]);
    }
  });

  it("评测集列表在正文查询前提交降权或停用时不披露、不写返回审计", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const suiteId = `suite_revoked_list_${suffix}`;
    const imported = required(
      await repo.importCaseFromRun(admin1UserId, "agent_default", suiteId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        suiteName: "撤权审计回归",
        caseName: "不得返回的导入名称",
        assertions: [{ kind: "text_contains", value: "不得返回的导入断言" }],
      }),
      "撤权回归缺少导入用例",
    );
    expect(imported.testCase.attachments.length).toBeGreaterThan(0);
    const disclosureCount = async () =>
      (
        await administrator.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM "${schema}".admin_run_content_access_audits
          WHERE actor_user_id=$1 AND returned_run_count>0
            AND query_summary->>'reason'='评测正文读取'`,
          [admin1UserId],
        )
      ).rows[0]?.count;
    const setRole = (role: "admin" | "operator") =>
      administrator.query(
        `UPDATE "${schema}".platform_control_operators SET role=$2 WHERE user_id=$1`,
        [admin1UserId, role],
      );
    const setAccount = (status: "active" | "disabled") =>
      administrator.query(`UPDATE "${schema}".user_accounts SET status=$2 WHERE user_id=$1`, [
        admin1UserId,
        status,
      ]);
    for (const mode of ["role", "account"] as const) {
      expect(await repo.checkImportContentAccess(admin1UserId)).toEqual({ contentAccess: true });
      const before = await disclosureCount();
      let checkedInitialRole = false;
      const listRace = new PgEvaluationRepository(
        beforeQuery(control, async (sql) => {
          if (sql.includes("SELECT role") && sql.includes("FROM platform_control_operators")) {
            checkedInitialRole = true;
          }
          if (!sql.includes("AS suite FROM agent_evaluation_suites")) return;
          expect(checkedInitialRole).toBe(true);
          if (mode === "role") expect((await setRole("operator")).rowCount).toBe(1);
          else expect((await setAccount("disabled")).rowCount).toBe(1);
        }),
      );
      try {
        const listed = (await listRace.listSuites(admin1UserId, "agent_default")).find(
          (item) => item.id === suiteId,
        );
        expect(listed).toMatchObject({
          contentAccess: false,
          cases: [
            {
              id: imported.testCase.id,
              name: "[已脱敏导入用例]",
              inputText: "",
              attachments: [],
              assertions: [],
            },
          ],
        });
        expect(listed?.cases[0]?.source).toBeUndefined();
        expect(await disclosureCount()).toBe(before);
      } finally {
        if (mode === "role") await setRole("admin");
        else await setAccount("active");
      }
    }
  });

  it("审计固定列表与历史名称的读取集合；降权拒绝重放快照和助手回复", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const suiteId = `suite_audit_${suffix}`;
    const initial = { tenantId: sourceTenantId, runId: apiRunId, textOnly: true };
    const marker = "敏感的历史用例名称";
    await repo.importCaseFromRun(admin1UserId, "agent_default", suiteId, {
      ...initial,
      suiteName: "读取审计",
      caseName: marker,
      assertions: [{ kind: "text_contains", value: "不可跳过的断言" }],
    });
    const batch = (id: string) => ({
      id,
      definitionId: "agent_default",
      suiteId,
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    const setAccount = (status: "active" | "disabled") =>
      administrator.query(`UPDATE "${schema}".user_accounts SET status=$2 WHERE user_id=$1`, [
        admin1UserId,
        status,
      ]);
    const racedBatch = batch(`eval_batch_downgraded_${suffix}`);
    const replayRace = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql.includes("INSERT INTO agent_evaluation_case_jobs")) await setAccount("disabled");
      }),
    );
    try {
      await expect(replayRace.startRun(admin1UserId, racedBatch)).rejects.toMatchObject({
        code: "CONSTRAINT_VIOLATION",
      });
      expect(await repo.readRun(admin1UserId, "agent_default", racedBatch.id)).toBeUndefined();
    } finally {
      await setAccount("active");
    }
    const left = batch(`eval_batch_audit_left_${suffix}`);
    const right = batch(`eval_batch_audit_right_${suffix}`);
    await repo.startRun(admin1UserId, left);
    await repo.startRun(admin1UserId, right);
    const saved = await administrator.query<{ assertions_snapshot: unknown }>(
      `SELECT assertions_snapshot FROM "${schema}".agent_evaluation_case_jobs WHERE evaluation_run_id=$1`,
      [left.id],
    );
    expect(required(saved.rows[0], "缺少完整执行快照").assertions_snapshot).toEqual([
      { kind: "text_contains", value: "不可跳过的断言" },
    ]);
    expect((await repo.readRun(admin2UserId, "agent_default", left.id))?.results[0]?.caseName).toBe(
      marker,
    );
    expect(
      (await repo.compareRuns(admin2UserId, "agent_default", left.id, right.id))?.cases[0]
        ?.caseName,
    ).toBe(marker);
    const reads = await administrator.query<{ batch: string; count: number }>(
      `SELECT query_summary->>'evaluationRunId' AS batch, count(*)::int
         FROM "${schema}".admin_run_content_access_audits
        WHERE query_summary->>'reason'='评测正文读取' AND actor_user_id=$1 AND run_id=$2
          AND query_summary->>'suiteId'=$3
        GROUP BY 1`,
      [admin2UserId, apiRunId, suiteId],
    );
    expect(reads.rows).toEqual(
      expect.arrayContaining([
        { batch: left.id, count: 2 },
        { batch: right.id, count: 1 },
      ]),
    );
    const otherSuite = `suite_audit_other_${suffix}`;
    await repo.importCaseFromRun(admin1UserId, "agent_default", otherSuite, {
      ...initial,
      suiteName: "另一评测集",
      caseName: marker,
    });
    const other = { ...batch(`eval_batch_audit_other_${suffix}`), suiteId: otherSuite };
    await repo.startRun(admin1UserId, other);
    const countReads = () =>
      administrator.query(
        `SELECT count(*)::int AS count FROM "${schema}".admin_run_content_access_audits
       WHERE query_summary->>'reason'='评测正文读取' AND actor_user_id=$1`,
        [admin2UserId],
      );
    const app = createAdminControlApiApp({
      evaluations: repo,
      auth: { resolve: async () => ({ userId: userId(admin2UserId) }) },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    try {
      const before = await countReads();
      for (const path of [
        `agent_wrong/evaluations/runs/${left.id}`,
        `agent_wrong/evaluations/compare?leftRunId=${left.id}&rightRunId=${right.id}`,
        `agent_default/evaluations/compare?leftRunId=${left.id}&rightRunId=${other.id}`,
      ]) {
        const response = await app.inject({
          method: "GET",
          url: `/v1/admin/control/agent-definitions/${path}`,
          headers: { authorization: "Bearer test-placeholder" },
        });
        expect(response.statusCode).toBe(404);
        expect(response.body).not.toContain(marker);
        expect((await countReads()).rows).toEqual(before.rows);
      }
    } finally {
      await app.close();
      await repo.cancelRun(admin1UserId, "agent_default", other.id);
    }
    await repo.cancelRun(admin1UserId, "agent_default", left.id);
    await repo.cancelRun(admin1UserId, "agent_default", right.id);

    // 使用没有历史批次引用的用例，才能用受限 Control 的正常删除/导入路径复用 ID。
    const replaceableSuite = `suite_reused_case_${suffix}`;
    const reusableId = `case_reused_${suffix}`;
    const original = required(
      await repo.importCaseFromRun(admin1UserId, "agent_default", replaceableSuite, {
        ...initial,
        suiteName: "用例 ID 复用",
        caseId: reusableId,
        caseName: "替换前的名称",
      }),
      "缺少待替换的评测用例",
    );
    const lateCase = `case_late_audit_${suffix}`;
    const listRace = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (!sql.includes("AS suite FROM agent_evaluation_suites")) return;
        expect(await repo.deleteSuite(admin1UserId, "agent_default", replaceableSuite)).toBe(true);
        for (const caseId of [reusableId, lateCase]) {
          assert.ok(
            await repo.importCaseFromRun(admin1UserId, "agent_default", replaceableSuite, {
              ...initial,
              runId: normalRunId,
              suiteName: "用例 ID 复用",
              caseId,
              caseName: "审计后可返回的新来源名称",
            }),
          );
        }
      }),
    );
    const listed = await listRace.listSuites(admin1UserId, "agent_default");
    const listedCases = required(
      listed.find((item) => item.id === replaceableSuite)?.cases,
      "缺少用例列表",
    );
    expect(listedCases.map((item) => item.id).sort()).toEqual([reusableId, lateCase].sort());
    const matchedAudit = await administrator.query(
      `SELECT tenant_id, run_id, query_summary->>'threadId' AS thread_id,
              query_summary->>'importAuditId' AS import_audit_id, returned_run_count
         FROM "${schema}".admin_run_content_access_audits
        WHERE actor_user_id=$1 AND query_summary->>'reason'='评测正文读取'
          AND query_summary->>'suiteId'=$2
        ORDER BY query_summary->>'importAuditId'`,
      [admin1UserId, replaceableSuite],
    );
    const expectedAudits = listedCases.map((item) => {
      expect(item.name).toBe("审计后可返回的新来源名称");
      const source = required(item.source, "列表缺少新来源");
      expect(source.runId).toBe(normalRunId);
      expect(source.importAuditId).not.toBe(original.auditId);
      return {
        tenant_id: source.tenantId,
        run_id: source.runId,
        thread_id: source.threadId,
        import_audit_id: source.importAuditId,
        returned_run_count: 1,
      };
    });
    expect(matchedAudit.rows).toHaveLength(expectedAudits.length);
    expect(matchedAudit.rows).toEqual(expect.arrayContaining(expectedAudits));

    const withReply = {
      tenantId: sourceTenantId,
      runId: normalRunId,
      includeAssistantReply: true,
      textOnly: true,
    };
    assert.ok(
      (await repo.previewImportSourceRun(admin1UserId, withReply))?.assistantReply,
      "源轮次缺少助手回复",
    );
    const replyRace = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql.includes("FROM admin_run_import_event_content")) await setAccount("disabled");
      }),
    );
    try {
      const preview = await replyRace.previewImportSourceRun(admin1UserId, withReply);
      assert.ok(preview, "降权前用户输入应有审计");
      expect(preview.assistantReply).toBeUndefined();
    } finally {
      await setAccount("active");
    }
  });

  it("真实 API 单次代理：并发重放、认领后过期、终态写失败以及迟到 PUT 围栏", async () => {
    for (const mode of ["expired", "db_failure", "late_put"] as const) {
      const entered = Promise.withResolvers<string>();
      const resume = Promise.withResolvers<void>();
      let faultArmed = mode === "db_failure";
      const handler = new PgEvaluationAttachmentCommandHandler(
        beforeQuery(runtime, (sql) => {
          if (faultArmed && sql.includes("SET status=$3")) {
            faultArmed = false;
            throw new Error("注入终态登记故障");
          }
        }),
        storage.attachmentStore,
      );
      storage.faults.beforeProtectedPut = async (key) => {
        entered.resolve(key);
        await resume.promise;
      };
      let pending: ReturnType<typeof handler.execute> | undefined;
      let capturedStatus: string | undefined;
      const repo = new PgEvaluationRepository(control, {
        ...storage.attachmentProxy,
        async copyFromSource(input) {
          if (pending) return storage.attachmentProxy.copyFromSource(input);
          const command = { ...input, action: "copy_from_source" as const };
          pending = handler.execute(command).catch(() => ({ status: "unavailable" }));
          await Promise.race([
            entered.promise,
            pending.then(() => {
              throw new Error("代理未进入 PUT");
            }),
          ]);
          expect(await handler.execute(command)).toEqual({ status: "stale" });
          await administrator.query(
            `UPDATE "${schema}".agent_evaluation_attachment_commands
            SET expires_at=clock_timestamp()-interval '1 second' WHERE command_id=$1`,
            [input.commandId],
          );
          if (mode === "late_put") throw new Error("模拟代理调用先超时");
          resume.resolve();
          const result = await pending;
          capturedStatus = result.status;
          if (result.status !== "completed") throw new Error("复制未确认");
        },
      });
      try {
        const result = repo.importCaseFromRun(
          admin1UserId,
          "agent_default",
          `suite_proxy_${mode}_${suffix}`,
          {
            tenantId: sourceTenantId,
            runId: normalRunId,
            suiteName: "真实代理故障",
          },
        );
        if (mode === "expired") {
          assert.ok(await result, "认领后过期不应阻止终态提交");
          expect(capturedStatus).toBe("completed");
        } else {
          await expect(result).rejects.toMatchObject({ code: "UNAVAILABLE" });
          const key = await entered.promise;
          expect(storage.objects.get(key)?.body.byteLength).toBe(0);
          if (mode === "db_failure") expect(capturedStatus).toBe("unavailable");
          resume.resolve();
          expect(await pending).not.toMatchObject({ status: "completed" });
          expect(storage.objects.get(key)?.body.byteLength).toBe(0);
          const status = await administrator.query<{ status: string }>(
            `SELECT status FROM "${schema}".agent_evaluation_attachment_commands
              WHERE action='copy_from_source' AND target_physical_object_key=$1`,
            [key],
          );
          expect(status.rows).toEqual([{ status: "fenced" }]);
        }
      } finally {
        resume.resolve();
        await pending;
        storage.faults.beforeProtectedPut = undefined;
      }
    }
  });

  it("6. Commit-Unknown 对账、删除重试保留台账与受保护 Down 迁移护栏", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);

    // 6b. S3 删除瞬态失败时保留 released_blobs，下一轮重试成功释放
    const releaseSuiteId = `suite_release_retry_${suffix}`;
    const relImp = await repo.importCaseFromRun(admin1UserId, "agent_default", releaseSuiteId, {
      tenantId: sourceTenantId,
      runId: normalRunId,
      caseId: `case_rel_retry_${suffix}`,
      suiteName: "删除重试集",
    });
    assert.ok(relImp, "未导入待释放副本");
    const releasedCopy = relImp.testCase.attachments[0];
    assert.ok(releasedCopy?.kind === "protected_copy", "缺少待释放的受保护副本");
    const relCopyId = releasedCopy.copyId;
    const relKeyRow = (
      await administrator.query<{ physical_object_key: string }>(
        `SELECT physical_object_key FROM "${schema}".agent_evaluation_case_attachments WHERE copy_id=$1`,
        [relCopyId],
      )
    ).rows[0];
    const relKey = required(relKeyRow, "缺少待释放对象键").physical_object_key;
    storage.faults.failDeleteOnce = true;
    expect(await repo.deleteSuite(admin1UserId, "agent_default", releaseSuiteId)).toBe(true);
    // 因第一次 DeleteObject 注入失败，S3 对象与 released_blobs 均应安全保留
    expect(storage.objects.has(relKey)).toBe(true);
    const pendingRel = await administrator.query(
      `SELECT 1 FROM "${schema}".agent_evaluation_released_blobs WHERE copy_id=$1`,
      [relCopyId],
    );
    expect(pendingRel.rowCount).toBe(1);

    // 下一轮重试成功删除
    await reclaimReleasedEvaluationBlobs(control, storage.attachmentProxy);
    expect(storage.objects.has(relKey)).toBe(false);
    const clearedRel = await administrator.query(
      `SELECT 1 FROM "${schema}".agent_evaluation_released_blobs WHERE copy_id=$1`,
      [relCopyId],
    );
    expect(clearedRel.rowCount).toBe(0);

    // 6c. 存在孤儿 command 且过期后的后台回收清理
    const staleOrphanCopy = `copy_orphan_${suffix}`;
    const staleOrphanKey = `agent-worker/stable/evaluation_catalog/evaluation/sha256/${sha256(sourcePdfBytes)}/incarnations/${randomUUID()}`;
    storage.objects.set(staleOrphanKey, {
      body: sourcePdfBytes,
      sha256: sha256(sourcePdfBytes),
      mediaType: "application/pdf",
    });
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        `INSERT INTO agent_evaluation_attachment_commands(
           command_id, command_token, action, actor_user_id, audit_id,
           source_tenant_id, source_thread_id, source_run_id,
           source_resource_id, source_version_id, copy_id, incarnation_id,
           sha256, size_bytes, media_type, source_physical_object_key, target_physical_object_key,
           status, expires_at
         ) VALUES (
           $1, $2::uuid, 'copy_from_source', $3, $4,
           $5, $6, $7, $8, $9, $10, $11::uuid,
           $12, $13, 'application/pdf', $14, $15,
           'unknown', clock_timestamp() - interval '120 seconds'
         )`,
        [
          `cmd_orphan_${suffix}`,
          randomUUID(),
          admin1UserId,
          `audit_orphan_${suffix}`,
          sourceTenantId,
          formalThreadId,
          normalRunId,
          sourceResourceId,
          sourceVersionId,
          staleOrphanCopy,
          randomUUID(),
          sha256(sourcePdfBytes),
          sourcePdfBytes.byteLength,
          sourceResourceKey,
          staleOrphanKey,
        ],
      );
    });
    await reclaimReleasedEvaluationBlobs(control, storage.attachmentProxy);
    expect(storage.objects.get(staleOrphanKey)?.body.byteLength).toBe(0);

    // 6c-2. 提交结果未知（TransactionCommitUnknownError）对账：已落库保留活对象，未落库自动回收孤儿对象
    const unknownSuiteId = `suite_unknown_${suffix}`;
    function poolWithCommitFault(mode: "committed_drop" | "rolledback_drop"): Pool {
      let armed = true;
      return new Proxy(control, {
        get(target, prop, receiver) {
          if (prop === "connect") {
            return async () => {
              const client = await target.connect();
              const rawQuery = client.query.bind(client);
              let sawCaseInsert = false;
              const wrapped = Object.create(client) as typeof client;
              wrapped.query = ((...args: unknown[]) => {
                const sql =
                  typeof args[0] === "string"
                    ? args[0]
                    : typeof args[0] === "object" && args[0] !== null && "text" in args[0]
                      ? String((args[0] as { text: unknown }).text)
                      : "";
                if (sql.includes("INSERT INTO agent_evaluation_cases")) {
                  sawCaseInsert = true;
                }
                if (armed && sawCaseInsert && sql === "COMMIT") {
                  armed = false;
                  return (async () => {
                    await (rawQuery as (s: string) => Promise<unknown>)(
                      mode === "committed_drop" ? "COMMIT" : "ROLLBACK",
                    );
                    throw Object.assign(new Error("simulated network drop after commit"), {
                      code: "ECONNRESET",
                    });
                  })();
                }
                return (rawQuery as (...a: unknown[]) => unknown)(...args);
              }) as typeof client.query;
              return wrapped;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    const committedUnknownRepo = new PgEvaluationRepository(
      poolWithCommitFault("committed_drop"),
      storage.attachmentProxy,
    );
    const reconciled = await committedUnknownRepo.importCaseFromRun(
      admin1UserId,
      "agent_default",
      unknownSuiteId,
      {
        tenantId: sourceTenantId,
        runId: normalRunId,
        caseId: `case_unknown_committed_${suffix}`,
        suiteName: "未知提交对账集",
      },
    );
    expect(reconciled?.testCase.id).toBe(`case_unknown_committed_${suffix}`);
    const committedKeyRow = await administrator.query<{ physical_object_key: string }>(
      `SELECT physical_object_key FROM "${schema}".agent_evaluation_case_attachments
        WHERE suite_id=$1 AND case_id=$2 LIMIT 1`,
      [unknownSuiteId, `case_unknown_committed_${suffix}`],
    );
    expect(
      storage.objects.has(
        required(committedKeyRow.rows[0], "未知提交对账后缺少已绑定副本").physical_object_key,
      ),
    ).toBe(true);

    const rolledBackUnknownRepo = new PgEvaluationRepository(
      poolWithCommitFault("rolledback_drop"),
      storage.attachmentProxy,
    );
    const objectsBeforeAbort = new Set(storage.objects.keys());
    await expect(
      rolledBackUnknownRepo.importCaseFromRun(admin1UserId, "agent_default", unknownSuiteId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        caseId: `case_unknown_aborted_${suffix}`,
      }),
    ).rejects.toThrow();
    // 未落库的 orphan S3 对象必须被及时释放，不影响先前已提交的活对象
    expect([...storage.objects.keys()].sort()).toEqual([...objectsBeforeAbort].sort());
    expect(
      storage.objects.has(
        required(committedKeyRow.rows[0], "未知提交对账后缺少已绑定副本").physical_object_key,
      ),
    ).toBe(true);

    // 6d. Down 迁移护栏：存在已导入用例或受保护副本时拒绝降级；清理完成后顺利回滚并可再次前滚
    const migrations = await loadMigrations();
    const importMigration = required(
      migrations.find((migration) => migration.name === "evaluation_thread_import"),
      "缺少真实对话导入迁移",
    );
    const targetVersion =
      migrations.findLast((migration) => migration.version < importMigration.version)?.version ?? 0;
    await expect(
      migrateDown(migrator, {
        ...security,
        targetVersion,
        allowDestructive: true,
        environment: "test",
      }),
    ).rejects.toMatchObject({ cause: { code: "P0001" } });

    // 清理测试创建的导入用例/运行/待回收台账后验证 down + up
    await withTransaction(administrator, async (client) => {
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("DELETE FROM agent_evaluation_runs");
    });
    for (const suite of await repo.listSuites(admin1UserId, "agent_default")) {
      if (suite.cases.some((item) => item.source !== undefined)) {
        expect(await repo.deleteSuite(admin1UserId, "agent_default", suite.id)).toBe(true);
      }
    }
    // 模拟停发后留存的非复制命令与已写未绑定副本；不可直接清空台账绕过护栏。
    const pendingCopy = `cmd_pending_down_${suffix}`;
    const unresolvedId = randomUUID();
    const unresolvedKey = `agent-worker/stable/evaluation_catalog/evaluation/sha256/${sha256(sourcePdfBytes)}/incarnations/${unresolvedId}`;
    await administrator.query(
      `INSERT INTO "${schema}".agent_evaluation_attachment_commands(
         command_id,command_token,action,actor_user_id,audit_id,source_tenant_id,source_thread_id,source_run_id,
         source_resource_id,source_version_id,copy_id,incarnation_id,sha256,size_bytes,media_type,
         source_physical_object_key,target_physical_object_key,status,expires_at
       ) VALUES ($1,$2,'copy_from_source',$3,'audit_pending_down',$4,$5,$6,$7,$8,$9,$10,$11,$12,
                 'application/pdf',$13,$14,'completed',clock_timestamp()-interval '2 minutes')`,
      [
        pendingCopy,
        randomUUID(),
        admin1UserId,
        sourceTenantId,
        formalThreadId,
        normalRunId,
        sourceResourceId,
        sourceVersionId,
        `copy_pending_down_${suffix}`,
        unresolvedId,
        sha256(sourcePdfBytes),
        sourcePdfBytes.byteLength,
        sourceResourceKey,
        unresolvedKey,
      ],
    );
    storage.objects.set(unresolvedKey, {
      body: sourcePdfBytes,
      sha256: sha256(sourcePdfBytes),
      mediaType: "application/pdf",
    });
    await expect(
      migrateDown(migrator, {
        ...security,
        targetVersion,
        allowDestructive: true,
        environment: "test",
      }),
    ).rejects.toMatchObject({ cause: { code: "P0001" } });
    expect(storage.objects.has(unresolvedKey)).toBe(true);
    const nonCopy = await administrator.query<{ command_id: string }>(
      `INSERT INTO "${schema}".agent_evaluation_attachment_commands(command_id,command_token,action,status,expires_at)
       VALUES ($1,$2,'cleanup_staging','issued', clock_timestamp()-interval '2 minutes'),
              ($3,$4,'cleanup_staging','executing', clock_timestamp()-interval '2 minutes'),
              ($5,$6,'cleanup_staging','unknown', clock_timestamp()-interval '2 minutes') RETURNING command_id`,
      [
        `cmd_down_issued_${suffix}`,
        randomUUID(),
        `cmd_down_exec_${suffix}`,
        randomUUID(),
        `cmd_down_unknown_${suffix}`,
        randomUUID(),
      ],
    );
    await repo.cleanupReleasedAttachments(50, { includeStagingCleanup: true });
    expect(storage.objects.has(unresolvedKey)).toBe(false);
    const nonCopyStatus = await administrator.query<{ status: string }>(
      `SELECT status FROM "${schema}".agent_evaluation_attachment_commands WHERE command_id=ANY($1)`,
      [nonCopy.rows.map((row) => row.command_id)],
    );
    expect(nonCopyStatus.rows).toEqual([
      { status: "aborted" },
      { status: "aborted" },
      { status: "aborted" },
    ]);
    const remaining = await administrator.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int FROM "${schema}".agent_evaluation_attachment_commands
        WHERE (action='copy_from_source' AND status NOT IN ('reclaimed','fenced'))
           OR (action<>'copy_from_source' AND status IN ('issued','executing','unknown')) GROUP BY status`,
    );
    expect(remaining.rows, "未完成命令阻止 down").toEqual([]);
    await migrateDown(migrator, {
      ...security,
      targetVersion,
      allowDestructive: true,
      environment: "test",
    });
    await migrateUp(migrator, security);
  });

  it("未发、明确拒绝和可能迟到的物化 PUT 均安全收敛；真实排空后可 down/up", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const explorer = new PgAdminRunExplorerRepository(control);
    const suiteId = `suite_upload_permit_${suffix}`;
    assert.ok(
      await repo.importCaseFromRun(admin1UserId, "agent_default", suiteId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        suiteName: "物化上传许可回归",
      }),
    );
    const staging = async (runId: string) =>
      required(
        (
          await administrator.query<{
            blob_operation_id: string;
            state: string;
            upload_state: string;
            blob_status: string;
          }>(
            `SELECT stg.blob_operation_id, stg.state, stg.upload_state, op.status AS blob_status
       FROM "${schema}".agent_evaluation_materialization_staging stg JOIN "${schema}".blob_commits op
         ON op.tenant_id=stg.tenant_id AND op.operation_id=stg.blob_operation_id
       WHERE stg.planned_run_id=$1 ORDER BY stg.blob_operation_id LIMIT 1`,
            [runId],
          )
        ).rows[0],
        "缺少物化 PUT 台账",
      );
    const clean = () => repo.cleanupReleasedAttachments(50, { includeStagingCleanup: true });
    for (const mode of ["before_put", "rejected", "late_put", "drain"] as const) {
      let putCount = 0;
      const entered = Promise.withResolvers<string>();
      const resume = Promise.withResolvers<void>();
      storage.faults.beforeEvaluationPut = async (key) => {
        putCount += 1;
        entered.resolve(key);
        if (mode === "rejected") return "rejected";
        if (mode === "drain") throw new Error("注入 PUT 超时，写入结果未知");
        if (mode === "late_put") await resume.promise;
        return undefined;
      };
      const lifecycle = new PgBlobLifecycleRepository(
        beforeQuery(runtime, (sql) => {
          if (mode === "before_put" && sql.includes("SET upload_state='admitted'")) {
            throw new Error("Blob 操作已登记，发放写许可前退出");
          }
        }),
        { objectPrefix: "agent-worker" },
      );
      const writer = new DurableResourceBlobWriter(
        lifecycle,
        storage.blobStore,
        16 * 1_024 * 1_024,
        storage.blobGc,
        storage.blobStore,
      );
      const uploads = new ResourceUploadService(
        new DurableResourceUploadBlobAdapter(writer),
        new PgResourceUploadRepository(runtime),
        { maxBytes: 16 * 1_024 * 1_024, now: () => isoTimestamp(new Date().toISOString()) },
      );
      // 禁用请求内清理，模拟退出后只剩数据库台账与后台代理。
      const command = new PgEvaluationCommand(
        runtime,
        createEvaluationProtectedAttachmentMaterializer(storage.protectedCopyReader, uploads),
      );
      const driver = new PgEvaluationDriver(
        control,
        (c) => command.execute(c),
        (a, t, r) => explorer.evaluationEvidence(a, t, r),
        { globalLimit: 4, leaseMs: 30_000, pollMs: 60_000 },
      );
      const id = `eval_batch_upload_${mode}_${suffix}`;
      await repo.startRun(admin1UserId, {
        id,
        definitionId: "agent_default",
        suiteId,
        revisionId: `eval_rev_${suffix}`,
        maxConcurrency: 1,
      });
      const lease = required(await driver.claim(), "未领取物化上传回归批次");
      expect(lease.batchId).toBe(id);
      const pending = command.execute(lease);
      try {
        if (mode === "late_put") {
          await Promise.race([
            entered.promise,
            pending.then(() => {
              throw new Error("未发出物化 PUT");
            }),
          ]);
        } else {
          expect(await pending).toBe("unavailable");
        }
        const intent = await staging(lease.plannedRunId);
        expect(intent).toMatchObject({
          state: "preparing",
          blob_status: "upload_pending",
          upload_state:
            mode === "before_put" ? "not_admitted" : mode === "rejected" ? "rejected" : "admitted",
        });
        const key = `agent-worker/tenants/${admin1TenantId}/staging/resource/${intent.blob_operation_id}`;
        expect(putCount).toBe(mode === "before_put" ? 0 : 1);
        expect(storage.objects.has(key)).toBe(false);
        expect(await repo.cancelRun(admin1UserId, "agent_default", id)).toBe(true);
        await administrator.query(`DELETE FROM "${schema}".agent_evaluation_runs WHERE id=$1`, [
          id,
        ]);
        if (mode === "drain")
          expect(await repo.deleteSuite(admin1UserId, "agent_default", suiteId)).toBe(true);
        storage.faults.failEvaluationFence = true;
        await clean();
        if (mode === "before_put" || mode === "rejected") {
          expect(await staging(lease.plannedRunId)).toMatchObject({
            state: "released",
            blob_status: "abandoned",
            upload_state: intent.upload_state,
          });
          expect(storage.objects.has(key)).toBe(false);
          continue;
        }
        expect(await staging(lease.plannedRunId)).toMatchObject({
          state: "release_pending",
          blob_status: "upload_pending",
          upload_state: "admitted",
        });
        const migrations = await loadMigrations();
        const current = required(
          migrations.find((migration) => migration.name === "evaluation_thread_import"),
          "缺少真实对话导入迁移",
        );
        const targetVersion =
          migrations.findLast((migration) => migration.version < current.version)?.version ?? 0;
        const down = () =>
          migrateDown(migrator, {
            ...security,
            targetVersion,
            allowDestructive: true,
            environment: "test",
          });
        if (mode === "drain")
          await expect(down()).rejects.toMatchObject({ cause: { code: "P0001" } });
        storage.faults.failEvaluationFence = false;
        await clean();
        expect(await staging(lease.plannedRunId)).toMatchObject({
          state: "released",
          blob_status: "abandoned",
          upload_state: "fenced",
        });
        expect(storage.objects.get(key)?.body.byteLength).toBe(0);
        resume.resolve();
        expect(await pending).toBe("unavailable");
        expect(putCount).toBe(1);
        expect(storage.objects.get(key)?.body.byteLength).toBe(0);
        if (mode === "drain") {
          await down();
          await migrateUp(migrator, security);
          expect(storage.objects.get(key)?.body.byteLength).toBe(0);
        }
      } finally {
        resume.resolve();
        await pending;
        storage.faults.beforeEvaluationPut = undefined;
        storage.faults.failEvaluationFence = false;
      }
    }
  });
  async function seedReviewSuite(repo: PgEvaluationRepository, tag: string, withCopies = false) {
    const suiteId = `suite_review_${tag}_${suffix}`;
    const definitionId = "agent_default";
    const providerKey = `review_import_${suffix}`;
    const reviewerModel = {
      mode: "pinned" as const,
      providerKey,
      providerRevision: 1,
      providerDigest: "a".repeat(64),
      modelId: "review-model",
    };
    const reviewerRubric = "判断回复是否符合核对要求";
    await administrator.query(
      `INSERT INTO "${schema}".admin_control_config_revisions
       (object_kind,object_key,revision,configuration,configuration_digest,created_by)
       VALUES('model_provider',$1,1,$2::jsonb,$3,$4) ON CONFLICT DO NOTHING`,
      [
        providerKey,
        JSON.stringify({
          providerKey,
          displayName: "导入评审测试",
          protocol: "openai-compatible",
          baseUrl: "https://review.example.invalid/v1",
          defaultModelId: reviewerModel.modelId,
          models: [
            {
              id: reviewerModel.modelId,
              name: "测试评审模型",
              enabled: true,
              reasoning: false,
              input: ["text"],
              contextWindow: 8192,
              maxTokens: 256,
            },
          ],
          credential: {
            version: 1,
            nonce: "A".repeat(16),
            ciphertext: "placeholder",
            authTag: "A".repeat(22),
          },
        }),
        reviewerModel.providerDigest,
        admin1UserId,
      ],
    );
    await administrator.query(
      `INSERT INTO "${schema}".admin_control_active_configs
       (object_kind,object_key,revision,generation,activated_by,reason)
       VALUES('model_provider',$1,1,1,$2,'评测测试发布') ON CONFLICT DO NOTHING`,
      [providerKey, admin1UserId],
    );
    await repo.saveSuite(admin1UserId, {
      id: suiteId,
      definitionId,
      name: "导入并评审",
      description: "",
      reviewerModel,
      reviewerRubric,
      cases: [],
    });
    const name = "来源限定的用例名称";
    const imported = required(
      await repo.importCaseFromRun(admin1UserId, definitionId, suiteId, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        textOnly: !withCopies,
        caseName: name,
        assertions: [{ kind: "model_score", minimumScore: 0.8 }],
      }),
      "缺少导入用例",
    );
    return { suiteId, definitionId, reviewerModel, reviewerRubric, imported, name };
  }

  it("评测导入快照与评审出站共用重放审计；只在当前授权和来源审计下读取评分理由", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const { suiteId, definitionId, reviewerModel, reviewerRubric, imported, name } =
      await seedReviewSuite(repo, "import");
    expect(
      (await repo.listSuites(admin1UserId, definitionId)).find((item) => item.id === suiteId),
    ).toMatchObject({ reviewerModel, reviewerRubric });
    expect(
      (await repo.listSuites(operatorUserId, definitionId)).find((item) => item.id === suiteId),
    ).not.toHaveProperty("reviewerRubric");
    const setAccountStatus = (status: "active" | "disabled") =>
      administrator.query(`UPDATE "${schema}".user_accounts SET status=$2 WHERE user_id=$1`, [
        admin2UserId,
        status,
      ]);
    const listingDuringRevocation = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql.includes("AS suite FROM agent_evaluation_suites"))
          expect((await setAccountStatus("disabled")).rowCount).toBe(1);
      }),
    );
    try {
      const listed = (await listingDuringRevocation.listSuites(admin2UserId, definitionId)).find(
        (item) => item.id === suiteId,
      );
      expect(listed).toMatchObject({ contentAccess: false, cases: [{ name: "[已脱敏导入用例]" }] });
      expect(listed).not.toHaveProperty("reviewerModel");
      expect(listed).not.toHaveProperty("reviewerRubric");
    } finally {
      await setAccountStatus("active");
    }
    let sent = 0;
    let prepared = 0;
    let mode: "valid" | "before_settlement" | "before_reservation" = "valid";
    const scrubReplayAudit = (batchId: string) =>
      administrator.query(
        `UPDATE "${schema}".admin_run_content_access_audits
          SET query_summary=jsonb_set(query_summary,'{importAuditId}','"different-import"')
        WHERE query_summary->>'evaluationRunId'=$1 AND query_summary->>'reason'='评测重放'`,
        [batchId],
      );
    const reviewReason = "可能复述真实正文的自由文本";
    const command = new PgEvaluationCommand(runtime);
    const driver = new PgEvaluationDriver(
      control,
      (request) => command.execute(request),
      async () => ({ finalText: "已核对", toolNames: [], artifacts: [] }),
      { globalLimit: 1, leaseMs: 30_000, pollMs: 60_000 },
      async (request) => {
        prepared++;
        expect(request).toMatchObject({
          rubric: reviewerRubric,
          model: reviewerModel,
          caseInput: imported.testCase.inputText,
        });
        if (mode === "before_reservation")
          await scrubReplayAudit(`eval_review_before_reservation_${suffix}`);
        return async () => {
          sent++;
          return { score: 0.95, reason: reviewReason, inputTokens: 20, outputTokens: 8 };
        };
      },
    );
    for (const state of ["valid", "before_settlement", "before_reservation"] as const) {
      mode = state;
      const id = `eval_review_${state}_${suffix}`;
      await repo.startRun(admin1UserId, {
        id,
        suiteId,
        definitionId,
        revisionId: `eval_rev_${suffix}`,
        maxConcurrency: 1,
      });
      const lease = required(await driver.claim(), "缺少导入评审租约");
      expect(lease.batchId).toBe(id);
      expect(await command.execute(lease)).toBe("active");
      await administrator.query(`UPDATE "${schema}".runs SET status='succeeded' WHERE id=$1`, [
        lease.plannedRunId,
      ]);
      if (mode === "before_settlement") expect((await scrubReplayAudit(id)).rowCount).toBe(1);
      await driver.process(lease);
      const detail = await repo.readRun(admin2UserId, "agent_default", id);
      if (mode !== "valid") {
        expect(detail?.results[0]).toMatchObject({ outcome: "unknown" });
        expect(sent).toBe(1);
        continue;
      }
      expect(detail?.results[0]).toMatchObject({
        outcome: "passed",
        score: 0.95,
        reason: expect.stringContaining(reviewReason),
        caseName: name,
      });
      const cellPath = { suiteId, batchId: id, caseId: imported.testCase.id };
      const cell = await repo.getBatchCase(admin2UserId, cellPath);
      expect(cell).toMatchObject({
        contentAccess: true,
        content: {
          source: { runId: normalRunId, origin: "normal", importAuditId: imported.auditId },
          explanations: [{ assertionIndex: 0, reason: expect.stringContaining(reviewReason) }],
        },
        metrics: {
          reviewUsage: {
            tokens: { input: 20, output: 8, cacheRead: 0 },
            tokenCoverage: { state: "complete", samples: 1, population: 1 },
            costCoverage: { state: "missing" },
          },
        },
      });
      expect(
        (await repo.getMatrix(operatorUserId, suiteId, { batchIds: id })).rows[0],
      ).toMatchObject({ name: "[已脱敏导入用例]" });
      const direct = await withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [admin2UserId]);
        return client.query(
          "SELECT reason FROM agent_evaluation_model_review_results WHERE evaluation_run_id=$1",
          [id],
        );
      });
      expect(direct.rows).toEqual([]);
      for (const actor of [operatorUserId, disabledAccountAdminId]) {
        const redacted = await repo.readRun(actor, "agent_default", id);
        expect(redacted?.results[0]).toMatchObject({
          outcome: "passed",
          score: 0.95,
          caseName: "[已脱敏导入用例]",
          assertionResults: [{ passed: true, score: 0.95 }],
        });
        expect(JSON.stringify(redacted)).not.toContain(reviewReason);
        const comparison = await repo.compareRuns(actor, "agent_default", id, id);
        expect(comparison?.contentAccess).toBe(false);
        expect(comparison?.cases[0]?.caseName).toBe("[已脱敏导入用例]");
        expect(JSON.stringify(comparison)).not.toContain(reviewReason);
      }
      const setAdminRole = (role: "admin" | "operator") =>
        administrator.query(
          `UPDATE "${schema}".platform_control_operators SET role=$2 WHERE user_id=$1`,
          [admin2UserId, role],
        );
      const raced = new PgEvaluationRepository(
        beforeQuery(control, async (sql) => {
          if (sql.includes("SELECT job.case_id"))
            expect((await setAdminRole("operator")).rowCount).toBe(1);
        }),
      );
      try {
        const redacted = await raced.readRun(admin2UserId, "agent_default", id);
        expect(redacted).toMatchObject({
          contentAccess: false,
          results: [{ caseName: "[已脱敏导入用例]", score: 0.95 }],
        });
        expect(JSON.stringify(redacted)).not.toContain(reviewReason);
      } finally {
        await setAdminRole("admin");
      }
    }
    expect(prepared).toBe(2);
    expect(sent).toBe(1);
  });

  it("0041 拒绝用例及任一历史快照中的新版断言；回退失败保留数据和 ACL", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const suiteId = `suite_down_assertions_${suffix}`;
    const caseId = `case_down_assertions_${suffix}`;
    const batchId = `eval_down_assertions_${suffix}`;
    const definitionId = "agent_default";
    const compatible = { kind: "tool_called" as const, toolName: "refund" };
    const incompatible = {
      kind: "tool_called_args" as const,
      toolName: "refund",
      expectedArgs: { order_id: 123 },
    };
    await repo.saveSuite(admin1UserId, {
      id: suiteId,
      definitionId,
      name: "仅断言不兼容",
      description: "",
      cases: [
        { id: caseId, name: "旧用例", inputText: "", attachments: [], assertions: [compatible] },
      ],
    });
    const updateAssertions = async (assertion: typeof compatible | typeof incompatible) =>
      repo.independent.updateCases(admin1UserId, suiteId, {
        expectedContentVersion: (await repo.independent.getSuite(admin1UserId, suiteId))
          .contentVersion,
        operations: [{ op: "update", caseId, changes: { assertions: [assertion] } }],
      });
    const migrations = await loadMigrations();
    const migration = required(
      migrations.find((row) => row.name === "independent_evaluation_suites"),
      "缺少独立套件迁移",
    );
    const down = () =>
      migrateDown(migrator, {
        ...security,
        targetVersion: migrations.findLast((row) => row.version < migration.version)?.version ?? 0,
        allowDestructive: true,
        environment: "test",
      });
    const assertBlocked = async () => {
      await expect(down()).rejects.toMatchObject({ cause: { code: "P0001" } });
      const acl = await withTransaction(control, (client) =>
        client.query(`SELECT
          (SELECT bool_and(relforcerowsecurity) FROM pg_class WHERE oid IN (
            'agent_evaluation_cases'::regclass,'agent_evaluation_case_jobs'::regclass)) AS forced,
          has_column_privilege(current_user,'agent_evaluation_cases','assertions','SELECT') AS direct_assertions,
          has_column_privilege(current_user,'agent_evaluation_case_jobs','case_snapshot','SELECT') AS direct_snapshot`),
      );
      expect(acl.rows[0]).toEqual({
        forced: true,
        direct_assertions: false,
        direct_snapshot: false,
      });
    };
    await updateAssertions(incompatible);
    await assertBlocked();
    expect((await repo.independent.listCases(admin1UserId, suiteId, {})).items).toMatchObject([
      { caseId, content: { assertions: [incompatible] } },
    ]);

    await repo.startRun(admin1UserId, {
      id: batchId,
      definitionId,
      suiteId,
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    await updateAssertions(compatible);
    const snapshot = (
      outer: typeof compatible | typeof incompatible,
      inner: typeof compatible | typeof incompatible,
    ) =>
      administrator.query(
        `UPDATE "${schema}".agent_evaluation_case_jobs
          SET assertions_snapshot=$2::jsonb,case_snapshot=jsonb_set(case_snapshot,'{assertions}',$3::jsonb)
          WHERE evaluation_run_id=$1`,
        [batchId, JSON.stringify([outer]), JSON.stringify([inner])],
      );
    for (const [outer, inner] of [
      [incompatible, compatible],
      [compatible, incompatible],
    ] as const) {
      await snapshot(outer, inner);
      await assertBlocked();
      const { rows } = await administrator.query(
        `SELECT assertions_snapshot,case_snapshot->'assertions' AS assertions
           FROM "${schema}".agent_evaluation_case_jobs WHERE evaluation_run_id=$1`,
        [batchId],
      );
      expect(rows).toEqual([{ assertions_snapshot: [outer], assertions: [inner] }]);
    }
    await snapshot(compatible, compatible);
    await repo.cancelRun(admin1UserId, definitionId, batchId);
    await down();
    await migrateUp(migrator, security);
    expect(await repo.getBatch(operatorUserId, suiteId, batchId)).toMatchObject({
      status: "cancelled",
    });
  });

  it("独立套件迁移保留在途 D5 钉选和评审；跨 Agent 和文件路径遵循服务端权限", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const { suiteId: historySuite, imported } = await seedReviewSuite(repo, "migration", true);
    const copies = imported.testCase.attachments.filter((a) => a.kind === "protected_copy");
    expect(copies).toHaveLength(2);
    const keys = (
      await administrator.query<{ physical_object_key: string }>(
        `SELECT physical_object_key FROM "${schema}".agent_evaluation_case_attachments WHERE suite_id=$1`,
        [historySuite],
      )
    ).rows.map((row) => row.physical_object_key);
    const materializer = createEvaluationProtectedAttachmentMaterializer(
      storage.protectedCopyReader,
      storage.resourceUploads,
      { blobLifecycle: storage.blobLifecycle, blobGc: storage.blobGc },
    );
    const command = new PgEvaluationCommand(runtime, materializer);
    const reviewBatch = `eval_old_review_${suffix}`;
    await repo.startRun(admin1UserId, {
      id: reviewBatch,
      suiteId: historySuite,
      definitionId: "agent_default",
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    const driver = new PgEvaluationDriver(
      control,
      (request) => command.execute(request),
      async () => ({ finalText: "已核对", toolNames: [], artifacts: [] }),
      { globalLimit: 32, leaseMs: 30_000, pollMs: 60_000 },
      async () => async () => ({
        score: 0.95,
        reason: "历史评分理由",
        inputTokens: 20,
        outputTokens: 8,
      }),
    );
    const oldReviewLease = required(await driver.claim(), "缺少迁移前评审租约");
    expect(oldReviewLease.batchId).toBe(reviewBatch);
    expect(await command.execute(oldReviewLease)).toBe("active");
    await administrator.query(`UPDATE "${schema}".runs SET status='succeeded' WHERE id=$1`, [
      oldReviewLease.plannedRunId,
    ]);
    await driver.process(oldReviewLease);
    expect(await repo.getBatch(operatorUserId, historySuite, reviewBatch)).toMatchObject({
      metrics: { averageLatencyMs: null, latencyCoverage: { state: "missing", samples: 0 } },
    });
    // Run 先排队，第一次 Attempt 后又等待重试；只统计最后一次 Attempt 的 1750ms。
    await administrator.query(
      `INSERT INTO "${schema}".execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,
          status,stage,created_at,finished_at,model_execution_started)
        SELECT input.tenant_id,input.run_id || attempt.suffix,input.run_id,input.thread_id,input.workspace_id,input.root_run_id,
          attempt.status,'finished',r.created_at+attempt.started,r.created_at+attempt.finished,attempt.started_model
        FROM "${schema}".run_execution_inputs input JOIN "${schema}".runs r ON r.tenant_id=input.tenant_id AND r.id=input.run_id
        CROSS JOIN (VALUES ('_abandoned','abandoned',interval '1 minute',interval '2 minutes',false),
          ('_succeeded','succeeded',interval '5 minutes',interval '5 minutes 2.75 seconds',true))
          AS attempt(suffix,status,started,finished,started_model) WHERE input.tenant_id=$1 AND input.run_id=$2`,
      [admin1TenantId, oldReviewLease.plannedRunId],
    );
    for (const status of ["failed", "cancelled"]) {
      await administrator.query(
        `UPDATE "${schema}".execution_attempts SET status=$3,model_execution_started=false
         WHERE tenant_id=$1 AND attempt_id=$2`,
        [admin1TenantId, `${oldReviewLease.plannedRunId}_succeeded`, status],
      );
      expect(await repo.getBatch(operatorUserId, historySuite, reviewBatch)).toMatchObject({
        metrics: { averageLatencyMs: null, latencyCoverage: { state: "missing", samples: 0 } },
      });
    }
    await administrator.query(
      `UPDATE "${schema}".execution_attempts SET status='succeeded',model_execution_started=true
       WHERE tenant_id=$1 AND attempt_id=$2`,
      [admin1TenantId, `${oldReviewLease.plannedRunId}_succeeded`],
    );
    expect(await repo.getBatch(operatorUserId, historySuite, reviewBatch)).toMatchObject({
      metrics: { averageLatencyMs: null, latencyCoverage: { state: "missing", samples: 0 } },
    });
    await administrator.query(
      `INSERT INTO "${schema}".run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at)
       SELECT tenant_id,attempt_id,0,1,'attempt_state_changed','{"status":"running","stage":"model_execution_started"}',
              created_at+interval '1 second' FROM "${schema}".execution_attempts WHERE tenant_id=$1 AND attempt_id=$2`,
      [admin1TenantId, `${oldReviewLease.plannedRunId}_succeeded`],
    );
    expect(await repo.getBatch(operatorUserId, historySuite, reviewBatch)).toMatchObject({
      metrics: { averageLatencyMs: 1750, latencyCoverage: { state: "complete", samples: 1 } },
    });
    expect(
      await repo.previewBatch(admin1UserId, historySuite, {
        expectedContentVersion: (await repo.independent.getSuite(admin1UserId, historySuite))
          .contentVersion,
        targets: [{ definitionId: "agent_default", revisionId: `eval_rev_${suffix}` }],
        maxConcurrency: 1,
      }),
    ).toMatchObject({
      totalRuns: 1,
      estimate: { averageLatencyMs: 1750, reviewUsage: { tokens: { input: 20, output: 8 } } },
    });
    const second = required(
      await repo.importCaseFromRun(admin1UserId, "agent_default", historySuite, {
        tenantId: sourceTenantId,
        runId: normalRunId,
        textOnly: true,
        caseName: "第二条迁移用例",
      }),
      "缺少升级用例",
    );
    const activeBatch = `eval_migrating_${suffix}`;
    await repo.startRun(admin1UserId, {
      id: activeBatch,
      suiteId: historySuite,
      definitionId: "agent_default",
      revisionId: `eval_rev_${suffix}`,
      maxConcurrency: 1,
    });
    const migrations = await loadMigrations();
    const migration = required(
      migrations.find((row) => row.name === "independent_evaluation_suites"),
      "缺少独立套件迁移",
    );
    await migrateDown(migrator, {
      ...security,
      targetVersion: migrations.findLast((row) => row.version < migration.version)?.version ?? 0,
      allowDestructive: true,
      environment: "test",
    });
    const before = (
      await administrator.query(
        `SELECT
      (SELECT count(*)::text FROM "${schema}".agent_evaluation_batch_attachments WHERE evaluation_run_id=$1) AS pins,
      (SELECT count(*)::text FROM "${schema}".agent_evaluation_model_review_results WHERE suite_id=$2) AS reviews`,
        [activeBatch, historySuite],
      )
    ).rows[0];
    expect(Number(before?.pins)).toBeGreaterThan(0);
    expect(Number(before?.reviews)).toBeGreaterThan(0);
    await migrateUp(migrator, security);
    const old = await repo.getBatch(operatorUserId, historySuite, reviewBatch);
    expect(old).toMatchObject({
      target: { definitionId: "agent_default" },
      passedCases: 1,
      metrics: { reviewUsage: { tokens: { input: 20, output: 8 } } },
    });
    const redacted = await repo.independent.listCases(operatorUserId, historySuite, {});
    expect(redacted).toMatchObject({
      contentAccess: false,
      items: [
        { imported: true, name: "[已脱敏导入用例]" },
        { imported: true, name: "[已脱敏导入用例]" },
      ],
    });
    expect(redacted.items.every((item) => !("content" in item))).toBe(true);
    const lease = required(await driver.claim(), "独立迁移后应恢复旧队列");
    expect(lease.batchId).toBe(activeBatch);
    expect(await command.execute(lease)).toBe("active");
    expect(
      await repo.cancelIndependentBatch(noAccountOperatorId, historySuite, activeBatch),
    ).toMatchObject({ cancellation: "requested" });
    expect(
      await repo.cancelIndependentBatch(noAccountOperatorId, historySuite, activeBatch),
    ).toMatchObject({ cancellation: "already_requested" });
    await expect(
      repo.getBatch(operatorUserId, "suite_not_matching", activeBatch),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const original = await repo.independent.getSuite(admin1UserId, historySuite);
    await expect(
      repo.independent.exportCaseFile(admin1UserId, historySuite, {
        format: "csv",
        contentVersion: original.contentVersion,
      }),
    ).rejects.toMatchObject({
      details: { kind: "attachments_require_confirmation", affectedCaseCount: 1 },
    });
    await expect(
      repo.independent.exportCaseFile(operatorUserId, historySuite, {
        format: "csv",
        contentVersion: original.contentVersion,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const visible = await repo.independent.listCases(admin1UserId, historySuite, { limit: 1 });
    expect(visible.contentAccess && visible.items[0]?.content.source?.runId).toBe(normalRunId);
    expect(visible.nextCursor).toBeDefined();
    expect(
      (
        await repo.independent.listCases(admin1UserId, historySuite, {
          cursor: required(visible.nextCursor, "缺少用例第二页游标"),
          contentVersion: visible.contentVersion,
        })
      ).items,
    ).toHaveLength(1);
    const race = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql.includes("WITH scope AS MATERIALIZED"))
          await administrator.query(
            `UPDATE "${schema}".platform_control_operators SET role='operator' WHERE user_id=$1`,
            [admin1UserId],
          );
      }),
    );
    try {
      expect(await race.independent.listCases(admin1UserId, historySuite, {})).toMatchObject({
        contentAccess: false,
      });
    } finally {
      await administrator.query(
        `UPDATE "${schema}".platform_control_operators SET role='admin' WHERE user_id=$1`,
        [admin1UserId],
      );
    }

    const pinCounts = await administrator.query(
      `SELECT
      (SELECT count(*)::text FROM "${schema}".agent_evaluation_batch_attachments WHERE evaluation_run_id=$1) AS pins,
      (SELECT count(*)::text FROM "${schema}".agent_evaluation_model_review_results WHERE suite_id=$2) AS reviews`,
      [activeBatch, historySuite],
    );
    expect(pinCounts.rows[0]).toEqual(before);
    const copyId = required(copies[0], "缺少迁移前副本").copyId;
    const copied = await repo.readProtectedAttachmentContent(admin1UserId, {
      suiteId: historySuite,
      caseId: imported.testCase.id,
      copyId,
    });
    expect(copied?.body.byteLength).toBeGreaterThan(0);
    expect(
      await repo.readProtectedAttachmentContent(admin1UserId, {
        suiteId: "suite_mismatch",
        caseId: imported.testCase.id,
        copyId,
      }),
    ).toBeUndefined();
    await expect(
      repo.independent.updateCases(admin1UserId, historySuite, {
        expectedContentVersion: original.contentVersion,
        operations: [
          { op: "retire", caseId: imported.testCase.id },
          { op: "update", caseId: second.testCase.id, changes: { attachments: copies } },
        ],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await repo.independent.listCases(admin1UserId, historySuite, {})).toMatchObject({
      contentVersion: original.contentVersion,
      items: expect.arrayContaining([expect.objectContaining({ caseId: imported.testCase.id })]),
    });
    const edited = await repo.independent.updateCases(admin1UserId, historySuite, {
      expectedContentVersion: original.contentVersion,
      operations: [
        {
          op: "update",
          caseId: imported.testCase.id,
          changes: { name: "已编辑用例", attachments: copies },
        },
        { op: "retire", caseId: second.testCase.id },
      ],
    });
    expect(edited).toMatchObject({
      contentVersion: original.contentVersion + 1,
      changedCaseIds: [imported.testCase.id, second.testCase.id],
    });
    expect(await repo.independent.listCases(admin1UserId, historySuite, {})).toMatchObject({
      items: [
        { caseId: imported.testCase.id, name: "已编辑用例", content: { attachments: copies } },
      ],
    });
    await expect(
      repo.independent.listCases(admin1UserId, historySuite, {
        cursor: required(visible.nextCursor, "缺少用例游标"),
        contentVersion: visible.contentVersion,
      }),
    ).rejects.toMatchObject({
      details: { kind: "content_version", currentContentVersion: edited.contentVersion },
    });
    await repo.independent.archiveSuite(admin1UserId, historySuite, edited.contentVersion);
    expect(keys.every((key) => storage.objects.has(key))).toBe(true);
    expect(
      await repo.readProtectedAttachmentContent(admin1UserId, {
        suiteId: historySuite,
        caseId: imported.testCase.id,
        copyId,
      }),
    ).toBeUndefined();
    await administrator.query(`UPDATE "${schema}".runs SET status='cancelled' WHERE id=$1`, [
      lease.plannedRunId,
    ]);
    await driver.process(lease);
    await repo.cleanupReleasedAttachments(50, { includeStagingCleanup: false });
    expect(keys.some((key) => storage.objects.has(key))).toBe(false);
    const roleBoundaries = await withTransaction(control, async (client) => {
      await client.query("SELECT set_config('app.user_id',$1,true)", [operatorUserId]);
      return client.query(`SELECT
        has_column_privilege(current_user,'agent_evaluation_cases','input_text','SELECT') AS direct_body,
        has_column_privilege(current_user,'agent_evaluation_case_jobs','case_snapshot','SELECT') AS snapshot,
        has_column_privilege(current_user,'agent_evaluation_model_review_attempts','claim_token','UPDATE') AS attempt_write,
        (SELECT count(*)::int FROM agent_evaluation_commands) AS foreign_commands`);
    });
    expect(roleBoundaries.rows[0]).toEqual({
      direct_body: false,
      snapshot: false,
      attempt_write: false,
      foreign_commands: 0,
    });

    const anotherAgent = `agent_cross_${suffix}`;
    const revision = `revision_cross_${suffix}`;
    await administrator.query(
      `INSERT INTO "${schema}".agent_definitions(id,status) VALUES($1,'draft')`,
      [anotherAgent],
    );
    await administrator.query(
      `INSERT INTO "${schema}".agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
      SELECT $1,$2,1,'draft',content,content_digest,$3 FROM "${schema}".agent_revisions WHERE id=$4`,
      [revision, anotherAgent, admin1UserId, `eval_rev_${suffix}`],
    );
    const suite = await repo.independent.createSuite(admin1UserId, {
      name: "独立跨 Agent",
      description: "",
    });
    let actor = admin1UserId;
    const app = createAdminControlApiApp({
      independentEvaluations: repo,
      auth: { resolve: async () => ({ userId: userId(actor) }) },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    try {
      const base = `/v1/admin/control/evaluation-suites/${suite.suiteId}`;
      const payload =
        '{"name":"=1+2","inputText":"正文；不是公式","assertions":[{"kind":"text_contains","value":"不会出现"}]}\n';
      const headers = {
        "content-type": "application/x-ndjson",
        "idempotency-key": "test-case-file-0001",
      };
      const sources = "/v1/admin/control/evaluations/import-sources";
      actor = viewerUserId;
      expect(await app.inject({ url: `${sources}/access` })).toMatchObject({ statusCode: 403 });
      actor = operatorUserId;
      expect((await app.inject({ url: `${sources}/access` })).json().data).toEqual({
        contentAccess: false,
      });
      actor = admin1UserId;
      expect((await app.inject({ url: `${sources}/access` })).json().data).toEqual({
        contentAccess: true,
      });
      for (const [badThread, badRun] of [
        [playgroundThreadId, playgroundRunId],
        [evalThreadId, evalRunId],
        ["absent-thread", "absent-run"],
      ]) {
        expect(
          await app.inject({ url: `${sources}/threads/${sourceTenantId}/${badThread}/turns` }),
        ).toMatchObject({ statusCode: 404 });
        expect(
          await app.inject({
            method: "POST",
            url: `${sources}/preview`,
            payload: { tenantId: sourceTenantId, runId: badRun },
          }),
        ).toMatchObject({ statusCode: 404 });
      }
      const uploadChecks = [
        {
          format: "jsonl",
          contentType: 'Application/X-Ndjson; charset="UTF-8"',
          body: payload,
          status: 200,
        },
        {
          format: "csv",
          contentType: "text/csv; charset=utf-8",
          body: 'name_json,input_text_json,assertions_json\n"""name""","""input""",[]\n',
          status: 200,
        },
        {
          format: "csv",
          contentType: "application/x-ndjson; charset=utf-8",
          body: payload,
          status: 415,
        },
        {
          format: "jsonl",
          contentType: "application/x-ndjson; charset=latin1",
          body: payload,
          status: 415,
        },
      ];
      for (const { format, contentType, body, status } of uploadChecks) {
        const response = await app.inject({
          method: "POST",
          url: `${base}/cases/import?format=${format}&mode=validate`,
          headers: { "content-type": contentType },
          payload: body,
        });
        expect(response.statusCode, response.body).toBe(status);
        if (status === 200)
          expect(response.json().data.report).toMatchObject({ valid: true, rowCount: 1 });
      }
      const upload = `${base}/cases/import?format=jsonl&mode=commit&expectedContentVersion=1`;
      const spoof = await app.inject({
        method: "POST",
        url: upload,
        headers,
        payload: payload.replace(
          '"assertions"',
          '"attachments":[{"kind":"protected_copy","copyId":"copy_fake"}],"assertions"',
        ),
      });
      expect(spoof.statusCode, spoof.body).toBe(400);
      expect(spoof.json()).toMatchObject({ details: { kind: "invalid_case_file" } });
      expect(spoof.body).not.toContain("copy_fake");
      const uploaded = await app.inject({ method: "POST", url: upload, headers, payload });
      expect(uploaded.statusCode, uploaded.body).toBe(200);
      expect(uploaded.json().data).toMatchObject({ mode: "commit", contentVersion: 2 });
      expect(
        (await app.inject({ method: "POST", url: upload, headers, payload })).json().data,
      ).toEqual(uploaded.json().data);
      const mismatched = await app.inject({
        method: "POST",
        url: upload,
        headers,
        payload: payload.replace("=1+2", "=2+3"),
      });
      expect(mismatched.statusCode).toBe(409);
      const update = await app.inject({
        method: "PATCH",
        url: base,
        payload: { expectedContentVersion: 1, changes: { name: "失效写入" } },
      });
      expect(update.statusCode, update.body).toBe(409);
      expect(update.json()).toMatchObject({
        error: { code: "CONFLICT", retryable: false },
        details: { kind: "content_version", currentContentVersion: 2 },
      });
      const exported = await app.inject({
        url: `${base}/cases/export?format=csv&contentVersion=2`,
      });
      expect(exported.statusCode, exported.body).toBe(200);
      expect(exported.headers).toMatchObject({
        "content-type": "text/csv; charset=utf-8",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-evaluation-content-version": "2",
      });
      expect(exported.body).toContain('"""=1+2');
      expect(
        (
          await administrator.query(
            `SELECT count(*)::int AS count FROM "${schema}".agent_evaluation_export_audits WHERE suite_id=$1`,
            [suite.suiteId],
          )
        ).rows[0]?.count,
      ).toBe(1);
      const input = {
        expectedContentVersion: 2,
        maxConcurrency: 1,
        targets: [
          { definitionId: anotherAgent, revisionId: revision },
          { definitionId: "agent_default", revisionId: `eval_rev_${suffix}` },
        ],
      };
      const impossible = await app.inject({
        method: "POST",
        url: `${base}/batches`,
        headers: { "idempotency-key": "test-launch-mismatch-01" },
        payload: {
          ...input,
          targets: [input.targets[0], { definitionId: "agent_default", revisionId: revision }],
        },
      });
      expect(impossible.statusCode, impossible.body).toBe(400);
      const wrongTarget = await app.inject({
        method: "POST",
        url: `${base}/batches`,
        headers: { "idempotency-key": "test-launch-mismatch-02" },
        payload: {
          ...input,
          targets: [
            input.targets[0],
            { definitionId: anotherAgent, revisionId: `eval_rev_${suffix}` },
          ],
        },
      });
      expect(wrongTarget.statusCode, wrongTarget.body).toBe(404);
      expect((await repo.listBatches(admin1UserId, suite.suiteId, {})).items).toEqual([]);
      expect(await repo.previewBatch(admin1UserId, suite.suiteId, input)).toMatchObject({
        totalRuns: 2,
        estimate: null,
      });
      const launched = await app.inject({
        method: "POST",
        url: `${base}/batches`,
        headers: { "idempotency-key": "test-launch-cross-0001" },
        payload: input,
      });
      expect(launched.statusCode, launched.body).toBe(201);
      expect(launched.json().data.batches).toHaveLength(2);
      const batch = launched.json().data.batches[0];
      const peer = launched.json().data.batches[1];
      expect(peer.target.definitionId).toBe("agent_default");
      expect(
        await repo.cancelIndependentBatch(admin1UserId, suite.suiteId, peer.batchId),
      ).toMatchObject({ cancellation: "requested" });
      expect(batch).toMatchObject({
        target: { definitionId: anotherAgent, revisionId: revision },
        suiteVersion: 2,
        totalCases: 1,
      });
      expect(
        (
          await repo.independent.listSuites(operatorUserId, { definitionId: anotherAgent })
        ).items.map((x) => x.suiteId),
      ).toContain(suite.suiteId);
      const crossDriver = new PgEvaluationDriver(
        control,
        (request) => new PgEvaluationCommand(runtime).execute(request),
        async () => ({ finalText: "不同输出", toolNames: [], artifacts: [] }),
        { globalLimit: 32, leaseMs: 30_000, pollMs: 60_000 },
      );
      const cross = required(await crossDriver.claim(), "没有跨 Agent 任务");
      expect(cross.batchId).toBe(batch.batchId);
      expect(await new PgEvaluationCommand(runtime).execute(cross)).toBe("active");
      await administrator.query(`UPDATE "${schema}".runs SET status='succeeded' WHERE id=$1`, [
        cross.plannedRunId,
      ]);
      await crossDriver.process(cross);
      expect(await repo.getBatch(operatorUserId, suite.suiteId, batch.batchId)).toMatchObject({
        failedCases: 1,
        totalCases: 1,
      });
      const duplicate = await app.inject({
        method: "PATCH",
        url: `${base}/cases`,
        headers: { "content-type": "application/json" },
        payload:
          '{"expectedContentVersion":2,"operations":[{"op":"add","value":{"name":"表格用例","inputText":"","attachments":[],"assertions":[{"kind":"tool_called_args","toolName":"refund","expectedArgs":{"amount":25,"amount":50}}]}}]}',
      });
      expect(duplicate.statusCode, duplicate.body).toBe(400);
      const tableEdit = await app.inject({
        method: "PATCH",
        url: `${base}/cases`,
        payload: {
          expectedContentVersion: 2,
          operations: [
            {
              op: "add",
              value: { name: "表格用例", inputText: "正文", assertions: [], attachments: [] },
            },
          ],
        },
      });
      expect(tableEdit.statusCode, tableEdit.body).toBe(200);
      expect(tableEdit.json().data).toMatchObject({
        contentVersion: 3,
        changedCaseIds: [expect.any(String)],
      });
      const importedSource = await app.inject({
        method: "POST",
        url: `${base}/import-case`,
        payload: {
          tenantId: sourceTenantId,
          runId: normalRunId,
          expectedContentVersion: 3,
          textOnly: true,
        },
      });
      expect(importedSource.statusCode, importedSource.body).toBe(201);
      expect(importedSource.json().data).toMatchObject({
        contentVersion: 4,
        testCase: { imported: true, content: { attachments: [], source: { runId: normalRunId } } },
      });
      actor = operatorUserId;
      const denied = await app.inject({ method: "POST", url: upload, headers, payload });
      expect(denied.statusCode, denied.body).toBe(403);
      await expect(
        migrateDown(migrator, {
          ...security,
          targetVersion:
            migrations.findLast((row) => row.version < migration.version)?.version ?? 0,
          allowDestructive: true,
          environment: "test",
        }),
      ).rejects.toMatchObject({ cause: { code: "P0001" } });
    } finally {
      await app.close();
    }
  }, 30_000);

  it("旧写入口不覆盖新版表格；上传在接收正文前拒绝无权会话", async () => {
    const repo = new PgEvaluationRepository(control, storage.attachmentProxy);
    const suiteId = `suite_legacy_read_${suffix}`;
    const caseId = `case_legacy_read_${suffix}`;
    const definitionId = "agent_default";
    await repo.saveSuite(admin1UserId, {
      id: suiteId,
      definitionId,
      name: "旧版路径标签",
      description: "",
      cases: [{ id: caseId, name: "将退役用例", inputText: "", attachments: [], assertions: [] }],
    });
    let actor: string | undefined = admin1UserId;
    const app = createAdminControlApiApp({
      evaluations: repo,
      independentEvaluations: repo,
      auth: { resolve: async () => (actor ? { userId: userId(actor) } : undefined) },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    try {
      const legacy = `/v1/admin/control/agent-definitions/${definitionId}/evaluations`;
      const base = `/v1/admin/control/evaluation-suites/${suiteId}`;
      const oldForm = await app.inject({ method: "GET", url: legacy });
      expect(oldForm.statusCode).toBe(200);
      const stale = oldForm.json().data.find((suite: { id: string }) => suite.id === suiteId);
      expect(stale).toMatchObject({ cases: [{ id: caseId }] });
      const version = (await repo.independent.getSuite(admin1UserId, suiteId)).contentVersion;
      const edited = await app.inject({
        method: "PATCH",
        url: `${base}/cases`,
        payload: {
          expectedContentVersion: version,
          operations: [
            { op: "retire", caseId },
            {
              op: "add",
              value: { name: "新版用例", inputText: "", attachments: [], assertions: [] },
            },
          ],
        },
      });
      expect(edited.statusCode, edited.body).toBe(200);
      const edits = edited.json().data;
      const attempts = [
        { method: "PUT", url: legacy, payload: stale },
        { method: "DELETE", url: `${legacy}/${suiteId}` },
        {
          method: "POST",
          url: `${legacy}/${suiteId}/runs`,
          payload: {
            id: `eval_legacy_rejected_${suffix}`,
            revisionId: `eval_rev_${suffix}`,
            maxConcurrency: 1,
          },
        },
        {
          method: "POST",
          url: `${legacy}/suites/${suiteId}/import-case`,
          payload: { tenantId: sourceTenantId, runId: normalRunId },
        },
      ] as const;
      for (const request of attempts) {
        const result = await app.inject(request);
        expect(result.statusCode, `${request.method} ${request.url}: ${result.body}`).toBe(404);
      }
      expect(await repo.independent.listCases(admin1UserId, suiteId, {})).toMatchObject({
        contentVersion: edits.contentVersion,
        items: [{ name: "新版用例" }],
      });
      expect(
        (
          await administrator.query(
            `SELECT removed_at IS NOT NULL AS retired FROM "${schema}".agent_evaluation_cases WHERE id=$1`,
            [caseId],
          )
        ).rows,
      ).toEqual([{ retired: true }]);
      expect(await repo.listBatches(operatorUserId, suiteId, {})).toMatchObject({ items: [] });

      const endpoint = new URL(
        `${base}/cases/import?format=jsonl&mode=validate`,
        await app.listen({ host: "127.0.0.1", port: 0 }),
      );
      function statusBeforeBody() {
        return new Promise<number | undefined>((resolve, reject) => {
          const request = httpRequest(
            endpoint,
            {
              method: "POST",
              headers: {
                "content-type": "application/x-ndjson",
                "content-length": 128,
                connection: "close",
              },
              signal: AbortSignal.timeout(3000),
            },
            (response) => {
              response.resume();
              response.once("end", () => {
                resolve(response.statusCode);
                request.destroy();
              });
            },
          );
          request.once("error", reject);
          request.flushHeaders();
        });
      }
      actor = undefined;
      expect(await statusBeforeBody()).toBe(401);
      actor = operatorUserId;
      expect(await statusBeforeBody()).toBe(403);
      actor = disabledAccountAdminId;
      expect(await statusBeforeBody()).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("独立导入副本在失权、版本冲突和过期并发下不绑定并可回收", async () => {
    const base = new PgEvaluationRepository(control, storage.attachmentProxy);
    for (const mode of ["expiry", "disabled", "version"] as const) {
      const suite = await base.independent.createSuite(admin1UserId, {
        name: `未绑定对账 ${mode}`,
        description: "",
      });
      const reached = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const commandIds: string[] = [];
      const repo = new PgEvaluationRepository(control, {
        ...storage.attachmentProxy,
        async copyFromSource(input) {
          commandIds.push(input.commandId);
          await storage.attachmentProxy.copyFromSource(input);
          if (commandIds.length === 2) {
            reached.resolve();
            await resume.promise;
          }
        },
      });
      const result = repo
        .importIndependentCase(admin1UserId, suite.suiteId, {
          tenantId: sourceTenantId,
          runId: normalRunId,
          expectedContentVersion: suite.contentVersion,
        })
        .catch((error: unknown) => error);
      try {
        await Promise.race([
          reached.promise,
          result.then((value) => {
            throw new Error("复制未达到暂停点", { cause: value });
          }),
        ]);
        if (mode === "version") {
          const current = await base.independent.updateSuite(admin1UserId, suite.suiteId, {
            expectedContentVersion: suite.contentVersion,
            changes: { name: "复制中编辑" },
          });
          const keys = await administrator.query<{ key: string }>(
            `SELECT target_physical_object_key AS key FROM "${schema}".agent_evaluation_attachment_commands WHERE command_id=ANY($1)`,
            [commandIds],
          );
          expect(keys.rows).toHaveLength(2);
          expect(keys.rows.every(({ key }) => storage.objects.has(key))).toBe(true);
          resume.resolve();
          expect(await result).toMatchObject({
            code: "CONFLICT",
            details: { kind: "content_version", currentContentVersion: current.contentVersion },
          });
          await base.cleanupReleasedAttachments(50, { includeStagingCleanup: false });
          expect(keys.rows.every(({ key }) => !storage.objects.has(key))).toBe(true);
          expect((await base.independent.listCases(admin1UserId, suite.suiteId, {})).items).toEqual(
            [],
          );
          continue;
        }
        if (mode === "disabled") {
          await administrator.query(
            `UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id=$1`,
            [admin1UserId],
          );
          resume.resolve();
          expect(await result).toBeInstanceOf(Error);
        }
        const keys = await administrator.query<{
          target_physical_object_key: string;
          status: string;
        }>(
          `UPDATE "${schema}".agent_evaluation_attachment_commands
            SET expires_at=clock_timestamp()-interval '2 minutes' WHERE command_id=ANY($1)
            RETURNING target_physical_object_key,status`,
          [commandIds],
        );
        expect(keys.rows.map((row) => row.status)).toEqual(["completed", "completed"]);
        expect(keys.rows.every((row) => storage.objects.has(row.target_physical_object_key))).toBe(
          true,
        );
        expect(await base.cleanupReleasedAttachments(50, { includeStagingCleanup: false })).toBe(2);
        expect(keys.rows.every((row) => !storage.objects.has(row.target_physical_object_key))).toBe(
          true,
        );
        resume.resolve();
        expect(await result).toBeInstanceOf(Error);
      } finally {
        resume.resolve();
        await result;
        await administrator.query(
          `UPDATE "${schema}".user_accounts SET status='active' WHERE user_id=$1`,
          [admin1UserId],
        );
      }
    }
  });

  async function gateFixture(tag: string) {
    // 老门槛场景保留旧 schema；为现行 repository 补齐这批夹具原本显式写入的范围值。
    await migrator.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='agent_definitions'::regclass
        AND attname='availability_mode' AND NOT attisdropped) THEN
        ALTER TABLE agent_definitions ALTER COLUMN availability_mode SET DEFAULT 'all_tenants';
      END IF;
    END $$`);
    const agents = new PgAgentDefinitionRepository(control);
    const evaluations = new PgEvaluationRepository(control);
    const source = required(
      await agents.readAdminRevision(admin1UserId, "agent_default", "agent_default_revision_1"),
      "缺少默认 Agent 修订版",
    );
    const definitionId = `gate_agent_${tag}_${suffix}`;
    const revisionId = `gate_rev_${tag}_${suffix}`;
    const created = await agents.createDraft({
      actorUserId: admin1UserId,
      id: definitionId,
      revisionId,
      expectedGeneration: 0,
      idempotencyKey: `gate-create-${tag}-01`,
      content: source.content,
    });
    async function suite(name: string, cases = 1) {
      const { suiteId, contentVersion } = await evaluations.independent.createSuite(admin1UserId, {
        name,
        description: "",
      });
      const edit = await evaluations.independent.updateCases(admin1UserId, suiteId, {
        expectedContentVersion: contentVersion,
        operations: Array.from({ length: cases }, (_, i) => ({
          op: "add",
          value: { name: `用例 ${i}`, inputText: "评测正文占位", assertions: [], attachments: [] },
        })),
      });
      return { suiteId, contentVersion: edit.contentVersion };
    }
    async function launch(
      targetSuite: { suiteId: string; contentVersion: number },
      label: string,
      target = { definitionId, revisionId },
    ) {
      const result = await evaluations.launchBatches(
        admin1UserId,
        targetSuite.suiteId,
        {
          expectedContentVersion: targetSuite.contentVersion,
          maxConcurrency: 1,
          targets: [target],
        },
        `launch-${tag}-${label}`,
      );
      return required(result.batches[0], "缺少门槛测试批次");
    }
    async function database<T>(operation: (client: PoolClient) => Promise<T>) {
      return withTransaction(administrator, async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}"`);
        return operation(client);
      });
    }
    type Batch = Awaited<ReturnType<typeof launch>>;
    type Outcome = "passed" | "failed" | "unknown" | "cancelled";
    async function prepareRuns(client: PoolClient, batch: Batch, count: number) {
      const { rows } = await client.query<{ case_id: string; planned_run_id: string }>(
        "SELECT case_id,planned_run_id FROM agent_evaluation_case_jobs WHERE evaluation_run_id=$1 ORDER BY case_id",
        [batch.batchId],
      );
      for (const job of rows.slice(0, count)) {
        await client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,agent_definition_id,created_at,updated_at)
           VALUES($1,$2,$3,'门槛证据占位','active',true,$4,now(),now())`,
          [admin1TenantId, job.planned_run_id, admin1UserId, batch.target.definitionId],
        );
        await client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
           VALUES($1,$2,$2,'succeeded','evaluation',now(),now())`,
          [admin1TenantId, job.planned_run_id],
        );
      }
      return rows;
    }
    async function settle(
      client: PoolClient,
      batch: Batch,
      jobs: Awaited<ReturnType<typeof prepareRuns>>,
      outcomes: Outcome[],
      finishOrder: number,
      cancelled = false,
    ) {
      for (const [i, outcome] of outcomes.entries()) {
        const job = required(jobs[i], "缺少评测作业");
        await client.query(
          "UPDATE agent_evaluation_case_jobs SET status=$3,run_id=planned_run_id WHERE evaluation_run_id=$1 AND case_id=$2",
          [batch.batchId, job.case_id, outcome === "passed" ? "completed" : outcome],
        );
        await client.query(
          `INSERT INTO agent_evaluation_results(evaluation_run_id,suite_id,case_id,tenant_id,run_id,outcome,assertion_results)
           VALUES($1,$2,$3,$4,$5,$6,'[]'::jsonb)`,
          [batch.batchId, batch.suiteId, job.case_id, admin1TenantId, job.planned_run_id, outcome],
        );
      }
      await client.query(
        `UPDATE agent_evaluation_runs SET status='completed',finished_at='2026-01-01'::timestamptz+$2::int*interval '1 second',
            cancel_requested_at=CASE WHEN $3 THEN clock_timestamp() END
          WHERE id=$1`,
        [batch.batchId, finishOrder, cancelled],
      );
    }
    async function complete(
      client: PoolClient,
      batch: Batch,
      outcomes: Outcome[],
      finishOrder: number,
      cancelled = false,
    ) {
      const jobs = await prepareRuns(client, batch, outcomes.length);
      await settle(client, batch, jobs, outcomes, finishOrder, cancelled);
    }
    async function facts(commandKey: string) {
      return (
        await database((client) =>
          client.query(
            `SELECT d.generation::int,d.status,r.status AS revision_status,d.current_revision_id,
          (SELECT count(*)::int FROM agent_definition_audits WHERE definition_id=d.id AND action='published') AS publications,
          (SELECT count(*)::int FROM agent_definition_commands WHERE idempotency_key=$3) AS commands
         FROM agent_definitions d JOIN agent_revisions r ON r.definition_id=d.id AND r.id=$2 WHERE d.id=$1`,
            [definitionId, revisionId, commandKey],
          ),
        )
      ).rows[0];
    }
    return {
      agents,
      evaluations,
      definitionId,
      revisionId,
      generation: created.definition.generation,
      suite,
      launch,
      complete,
      prepareRuns,
      settle,
      database,
      facts,
    };
  }

  it("矩阵使用历史快照与选中批次；超过 0.15 才退步，详情失权后不返回正文", async () => {
    const f = await gateFixture("matrix");
    const initial = await f.suite("历史矩阵", 3);
    const baseline = await f.launch(initial, "baseline", {
      definitionId: "agent_default",
      revisionId: "agent_default_revision_1",
    });
    const [first, second, retired] = (
      await f.evaluations.independent.listCases(admin1UserId, initial.suiteId, {})
    ).items;
    assert.ok(first && second && retired);
    const edit = await f.evaluations.independent.updateCases(admin1UserId, initial.suiteId, {
      expectedContentVersion: initial.contentVersion,
      operations: [
        { op: "update", caseId: first.caseId, changes: { name: "改名后" } },
        { op: "retire", caseId: retired.caseId },
      ],
    });
    const candidate = await f.launch(
      { ...initial, contentVersion: edit.contentVersion },
      "candidate",
    );
    await f.database(async (client) => {
      await f.complete(client, baseline, ["passed", "passed", "passed"], 1);
      await f.complete(client, candidate, ["passed", "passed"], 2);
      await client.query(
        "UPDATE agent_evaluation_results SET score=0.90 WHERE evaluation_run_id=$1",
        [baseline.batchId],
      );
      await client.query(
        "UPDATE agent_evaluation_results SET score=CASE WHEN case_id=$2 THEN 0.75 ELSE 0.74999 END WHERE evaluation_run_id=$1",
        [candidate.batchId, first.caseId],
      );
      await client.query(
        "UPDATE agent_evaluation_case_jobs SET reviewer_model='{}'::jsonb,reviewer_rubric='只用于版本比较的夹具' WHERE evaluation_run_id=$1",
        [candidate.batchId],
      );
      const {
        rows: [job],
      } = await client.query<{ run_id: string }>(
        "SELECT run_id FROM agent_evaluation_case_jobs WHERE evaluation_run_id=$1 AND case_id=$2",
        [baseline.batchId, first.caseId],
      );
      assert.ok(job);
      await client.query(
        `INSERT INTO thread_continuity_metric_observations(tenant_id,observation_id,thread_id,run_id,metric_name,value,unit)
        SELECT $1,$2||'-'||metric,$2,$2,metric,val,unit FROM (VALUES
          ('model_input_tokens',10,'tokens'),('model_output_tokens',2,'tokens'),
          ('model_cache_read_tokens',8,'tokens'),('model_generation_duration_ms',42,'milliseconds')) v(metric,val,unit)`,
        [admin1TenantId, job.run_id],
      );
      await client.query(
        `INSERT INTO run_model_pricing_snapshots(tenant_id,run_id,model_id,currency,input_per_million,output_per_million,cache_read_per_million)
        VALUES($1,$2,'m','USD',2,4,1)`,
        [admin1TenantId, job.run_id],
      );
    });
    const matrix = await f.evaluations.getMatrix(operatorUserId, initial.suiteId, {});
    expect(matrix.baselineBatchId).toBe(baseline.batchId);
    const col = matrix.columns.findIndex((c) => c.batchId === candidate.batchId);
    expect(matrix.columns[col]).toMatchObject({
      suiteVersionDiffers: true,
      reviewerConfigDiffers: true,
    });
    expect(matrix.rows.find((r) => r.caseId === first.caseId)).toMatchObject({ name: first.name });
    expect(matrix.rows.find((r) => r.caseId === first.caseId)?.cells[col]).toMatchObject({
      change: "unchanged",
    });
    expect(matrix.rows.find((r) => r.caseId === second.caseId)?.cells[col]).toMatchObject({
      change: "regressed",
      changeReason: "score_drop",
    });
    expect(matrix.rows.find((r) => r.caseId === retired.caseId)?.cells[col]).toMatchObject({
      outcome: "not_in_batch",
      canOpenDetail: false,
    });
    const regressed = await f.evaluations.getMatrix(operatorUserId, initial.suiteId, {
      change: "regressed",
      limit: 1,
    });
    expect(regressed.rows.map((r) => r.caseId)).toEqual([second.caseId]);
    const page = await f.evaluations.getMatrix(operatorUserId, initial.suiteId, { limit: 1 });
    assert.ok(page.nextCursor);
    await expect(
      f.evaluations.getMatrix(operatorUserId, initial.suiteId, {
        cursor: page.nextCursor,
        change: "changed",
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(
      matrix.columns.find((c) => c.batchId === baseline.batchId)?.metrics.runUsage,
    ).toMatchObject({
      tokens: { input: 10, output: 2, cacheRead: 8 },
      tokenCoverage: { state: "partial", samples: 1, population: 3 },
      costCoverage: { state: "partial", samples: 1, population: 3 },
      costs: [{ currency: "USD" }],
    });
    const path = { suiteId: initial.suiteId, batchId: baseline.batchId, caseId: first.caseId };
    const detail = await f.evaluations.getBatchCase(admin1UserId, path);
    expect(detail).toMatchObject({
      contentAccess: true,
      name: first.name,
      run: { modelGenerationMs: 42 },
      evidenceStatus: "not_recorded",
      content: { inputText: "评测正文占位" },
    });
    expect(await f.evaluations.getBatchCase(operatorUserId, path)).not.toHaveProperty("content");
    await expect(
      f.evaluations.getCaseTrajectory(admin1UserId, path, { attemptId: "unrelated" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const doomed = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql === "SELECT * FROM admin_evaluation_cell_snapshot")
          await f.database((c) =>
            c.query("UPDATE user_accounts SET status='disabled' WHERE user_id=$1", [admin1UserId]),
          );
      }),
    );
    try {
      expect(await doomed.getBatchCase(admin1UserId, path)).toMatchObject({ contentAccess: false });
    } finally {
      await f.database((c) =>
        c.query("UPDATE user_accounts SET status='active' WHERE user_id=$1", [admin1UserId]),
      );
    }
    const audits = await f.database((c) =>
      c.query(
        `SELECT 1 FROM admin_run_content_access_audits WHERE actor_user_id=$1
      AND query_summary->>'reason'='评测结果详情' AND query_summary->>'caseId'=$2`,
        [admin1UserId, first.caseId],
      ),
    );
    expect(audits.rowCount).toBeGreaterThan(0);
  });

  it("证据读取失败的新结果不回退到最新 Attempt：详情不展示回复且标注未取证，轨迹不带 Attempt", async () => {
    const f = await gateFixture("unjudged");
    const target = await f.suite("未取证", 1);
    const batch = await f.launch(target, "unjudged");
    const command = new PgEvaluationCommand(runtime);
    const driver = new PgEvaluationDriver(
      control,
      (x) => command.execute(x),
      async () => {
        throw new Error("证据读取失败");
      },
      { globalLimit: 1, leaseMs: 30_000, pollMs: 60_000 },
    );
    // 在无其他排队任务时领取，保证领取的正是本批次。
    const lease = required(await driver.claim(), "缺少未取证租约");
    expect(lease.batchId).toBe(batch.batchId);
    expect(await command.execute(lease)).toBe("active");
    const visibleAttempt = `${lease.plannedRunId}_visible`;
    await f.database(async (c) => {
      await c.query("UPDATE runs SET status='succeeded' WHERE tenant_id=$1 AND id=$2", [
        lease.tenantId,
        lease.plannedRunId,
      ]);
      // 若错误地回退到最新 Attempt，下面的回复就会被展示。
      await c.query(
        `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,next_event_sequence,created_at,finished_at,model_execution_started)
        SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'succeeded','finished',3,now()+interval '1 hour',now()+interval '1 hour 1 second',true
        FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
        [lease.tenantId, lease.plannedRunId, visibleAttempt],
      );
      await c.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at) VALUES
        ($1,$2,0,1,'attempt_state_changed','{"status":"running","stage":"model_execution_started"}',now()),
        ($1,$2,1,1,'agent_event','{"type":"message.delta","delta":"不应展示"}',now()),
        ($1,$2,2,1,'agent_event','{"type":"message.completed","stopReason":"stop"}',now())`,
        [lease.tenantId, visibleAttempt],
      );
    });
    await driver.process(lease);
    const path = { suiteId: target.suiteId, batchId: batch.batchId, caseId: lease.caseId };
    const detail = await f.evaluations.getBatchCase(admin1UserId, path);
    expect(detail).toMatchObject({ content: { replyBasis: "unjudged" } });
    expect(detail).not.toHaveProperty("content.finalReply");
    const trajectory = await f.evaluations.getCaseTrajectory(admin1UserId, path, {});
    expect(trajectory).not.toHaveProperty("attemptId");
  });

  it("结算按有效租约读取已绑定 Attempt 参数；详情按序取证且到期不再返回参数", async () => {
    const f = await gateFixture("argument-detail");
    const target = await f.suite("取证", 0);
    const edit = await f.evaluations.independent.updateCases(admin1UserId, target.suiteId, {
      expectedContentVersion: target.contentVersion,
      operations: [
        {
          op: "add",
          value: {
            name: "取证用例",
            inputText: "测试",
            attachments: [],
            assertions: [
              { kind: "tool_called_args", toolName: "lookup", expectedArgs: { order: 1 } },
              {
                kind: "tool_called_args",
                toolName: "run_code",
                expectedArgs: { code: "return 1" },
              },
            ],
          },
        },
      ],
    });
    const batch = await f.launch({ ...target, contentVersion: edit.contentVersion }, "evidence");
    const command = new PgEvaluationCommand(runtime);
    const attemptId = `argument_attempt_${suffix}`;
    const driver = new PgEvaluationDriver(
      control,
      (x) => command.execute(x),
      async () => ({
        finalText: "已核对",
        toolNames: ["run_code", "lookup"],
        artifacts: [],
        attemptId,
      }),
      { globalLimit: 1, leaseMs: 30_000, pollMs: 60_000 },
    );
    const lease = required(await driver.claim(), "缺少参数结算租约");
    expect(lease.batchId).toBe(batch.batchId);
    expect(await command.execute(lease)).toBe("active");
    await f.database(async (c) => {
      await c.query("UPDATE runs SET status='succeeded' WHERE tenant_id=$1 AND id=$2", [
        lease.tenantId,
        lease.plannedRunId,
      ]);
      await c.query(
        `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,next_event_sequence,created_at,finished_at,model_execution_started)
        SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'succeeded','finished',5,now(),now()+interval '1125 milliseconds',true
        FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
        [lease.tenantId, lease.plannedRunId, attemptId],
      );
      await c.query(
        `INSERT INTO effect_invocations(tenant_id,attempt_id,call_id,tool_name) VALUES($1,$2,'ptc_root','run_code'),($1,$2,'argument_call','lookup')`,
        [lease.tenantId, attemptId],
      );
      await c.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at) VALUES
        ($1,$2,0,1,'attempt_state_changed','{"status":"running","stage":"model_execution_started"}',now()+interval '1 second'),
        ($1,$2,1,1,'agent_event','{"type":"tool.started","name":"run_code","callId":"ptc_root"}',now()),
        ($1,$2,2,1,'agent_event','{"type":"tool.started","name":"lookup","callId":"argument_call","parentCallId":"ptc_root"}',now()),
        ($1,$2,3,1,'agent_event','{"type":"message.delta","delta":"已核对"}',now()),
        ($1,$2,4,1,'agent_event','{"type":"message.completed","stopReason":"stop"}',now())`,
        [lease.tenantId, attemptId],
      );
    });
    // 第一条证据在回退事务开始时尚不可见；提交发生在回退等待排他锁期间。
    const writer = await migrator.connect();
    let down: Promise<unknown> | undefined;
    try {
      await writer.query("BEGIN");
      await writer.query(
        `INSERT INTO evaluation_tool_argument_evidence(tenant_id,run_id,attempt_id,call_id,tool_name,event_sequence,capture_status,arguments,argument_bytes,expires_at)
         VALUES($1,$2,$3,'argument_call','lookup',2,'available','{"order":1}',11,now()+interval '1 day')`,
        [lease.tenantId, lease.plannedRunId, attemptId],
      );
      down = migrateDown(migrator, {
        ...security,
        targetVersion: 43,
        allowDestructive: true,
        environment: "test",
      }).catch((error: unknown) => error);
      await vi.waitFor(
        async () => {
          const lock = await writer.query(
            `SELECT mode FROM pg_locks WHERE relation='evaluation_tool_argument_evidence'::regclass AND NOT granted`,
          );
          expect(lock.rows).toEqual([{ mode: "AccessExclusiveLock" }]);
        },
        { timeout: 3000 },
      );
      await writer.query("COMMIT");
      expect(await down).toMatchObject({ cause: { code: "P0001" } });
      expect(
        (
          await writer.query(
            "SELECT 1 FROM evaluation_tool_argument_evidence WHERE attempt_id=$1",
            [attemptId],
          )
        ).rowCount,
      ).toBe(1);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      await down;
    }
    if (process.env.HOOX_EVALUATION_MATRIX_EXPLAIN === "true") {
      await f.database(async (c) => {
        await c.query(
          `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,created_at,finished_at)
           SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'abandoned','finished',now()-interval '1 day',now()-interval '23 hours'
           FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
          [lease.tenantId, lease.plannedRunId, `${attemptId}_old`],
        );
        await c.query(
          `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
           SELECT $1,$2,s,1,'agent_event','{"type":"tool.started","name":"irrelevant","callId":"old"}'
           FROM generate_series(0,19999) s`,
          [lease.tenantId, `${attemptId}_old`],
        );
        await c.query("ANALYZE run_events");
      });
      await withTransaction(control, async (c) => {
        await c.query(
          `SELECT set_config('app.evaluation_batch',$1,true),set_config('app.user_id',$2,true),
          set_config('app.tenant_id',$3,true),set_config('app.evaluation_token',$4,true)`,
          [lease.batchId, lease.userId, lease.tenantId, lease.token],
        );
        const explain = await c.query(
          `EXPLAIN (ANALYZE,BUFFERS) SELECT started_name,capture_status,arguments FROM admin_evaluation_argument_review
           WHERE evaluation_run_id=$1 AND case_id=$2 AND ($3::text IS NULL OR attempt_id=$3) ORDER BY event_sequence LIMIT 129`,
          [lease.batchId, lease.caseId, attemptId],
        );
        const plan = explain.rows.map((row) => row["QUERY PLAN"]).join("\n");
        console.info(`[argument review] ${plan}`);
        expect(plan).toContain("run_events_pkey");
        expect(plan).not.toMatch(/Seq Scan on run_events /);
      });
    }
    await driver.process(lease);
    const path = { suiteId: target.suiteId, batchId: batch.batchId, caseId: lease.caseId };
    expect(await f.evaluations.getBatchCase(admin1UserId, path)).toMatchObject({
      assertions: [{ outcome: "passed" }, { outcome: "unknown" }],
      evidenceStatus: "partial",
      content: {
        finalReply: "已核对",
        actualToolCalls: [
          { toolName: "run_code" },
          { toolName: "lookup", arguments: { order: 1 } },
        ],
      },
      metrics: { averageLatencyMs: 125, latencyCoverage: { state: "complete" } },
    });
    async function recordArtifact(
      id: string,
      recordedAttempt: string,
      mediaType: string,
      published: boolean,
    ) {
      await f.database(async (c) => {
        // 此处只验证已发布元数据投影，不构造对象存储生命周期夹具。
        await c.query("SET LOCAL session_replication_role=replica");
        await c.query(
          `INSERT INTO artifact_publications(tenant_id,id,thread_id,run_id,attempt_id,workspace_id,root_run_id,resource_id,resource_version_id,name,purpose,blob_reference_id,blob_purpose,blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size)
           SELECT tenant_id,$2,thread_id,run_id,$3,workspace_id,root_run_id,'res','v1',$2,'diagnostic','ref','resource',gen_random_uuid(),gen_random_uuid(),'object',repeat('a',64),$4,1
           FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$5`,
          [lease.tenantId, id, recordedAttempt, mediaType, lease.plannedRunId],
        );
        if (published)
          await c.query(
            "INSERT INTO artifact_publication_settlements(tenant_id,artifact_id,target) VALUES($1,$2,'published')",
            [lease.tenantId, id],
          );
      });
    }
    expect(await f.evaluations.getBatchCase(admin2UserId, path)).toMatchObject({
      contentAccess: true,
      content: { actualArtifacts: [] },
    });
    await recordArtifact("结果.txt", attemptId, "text/plain", true);
    await recordArtifact("未发布.txt", attemptId, "text/plain", false);
    const crossTenant = await f.evaluations.getBatchCase(admin2UserId, path);
    expect(crossTenant).toMatchObject({
      contentAccess: true,
      run: { tenantId: admin1TenantId },
      content: { actualArtifacts: [{ name: "结果.txt", mediaType: "text/plain" }] },
    });
    expect(await f.evaluations.getBatchCase(operatorUserId, path)).not.toHaveProperty("content");
    const oldAudit = await f.database((c) =>
      c.query<{ audit_id: string }>(
        "SELECT audit_id FROM admin_run_content_access_audits WHERE actor_user_id=$1 AND attempt_id=$2 AND query_summary->>'reason'='评测结果详情' LIMIT 1",
        [admin2UserId, attemptId],
      ),
    );
    await withTransaction(control, async (c) => {
      await c.query(
        `SELECT set_config('app.user_id',$1,true),set_config('app.tenant_id',$2,true),
          set_config('app.evaluation_cell_suite',$3,true),set_config('app.evaluation_cell_batch',$4,true),
          set_config('app.evaluation_cell_case',$5,true),set_config('app.evaluation_cell_attempt',$6,true),
          set_config('app.evaluation_cell_audit',$7,true)`,
        [
          admin2UserId,
          lease.tenantId,
          path.suiteId,
          path.batchId,
          path.caseId,
          attemptId,
          required(oldAudit.rows[0], "缺少单格审计").audit_id,
        ],
      );
      expect((await c.query("SELECT * FROM admin_evaluation_cell_artifacts")).rows).toEqual([]);
      const audit = `cross_tenant_settlement_${suffix}`;
      await c.query(
        `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
         VALUES($1,$2,$3,$4,$5,'{"reason":"评测结算"}',1)`,
        [audit, admin2UserId, lease.tenantId, lease.plannedRunId, attemptId],
      );
      await c.query(
        "SELECT set_config('app.run_content_audit_id',$1,true),set_config('app.evaluation_cell_audit',$1,true)",
        [audit],
      );
      expect((await c.query("SELECT * FROM admin_evaluation_artifact_evidence")).rows).toEqual([]);
      expect((await c.query("SELECT * FROM admin_evaluation_cell_artifacts")).rows).toEqual([]);
    });
    const downgraded = new PgEvaluationRepository(
      beforeQuery(control, async (sql) => {
        if (sql.includes("FROM admin_evaluation_cell_artifacts"))
          await f.database((c) =>
            c.query("UPDATE platform_control_operators SET role='operator' WHERE user_id=$1", [
              admin2UserId,
            ]),
          );
      }),
    );
    try {
      const noLongerAllowed = await downgraded.getBatchCase(admin2UserId, path);
      expect(noLongerAllowed).toMatchObject({ contentAccess: false });
      expect(noLongerAllowed).not.toHaveProperty("content");
    } finally {
      await f.database((c) =>
        c.query("UPDATE platform_control_operators SET role='admin' WHERE user_id=$1", [
          admin2UserId,
        ]),
      );
    }
    await recordArtifact("类型超限.txt", attemptId, "x".repeat(129), true);
    await f.database((c) =>
      c.query(
        `UPDATE run_events SET payload=payload||jsonb_build_object('oversized',repeat('x',45000)) WHERE tenant_id=$1 AND attempt_id=$2 AND sequence<3`,
        [lease.tenantId, attemptId],
      ),
    );
    const overBudget = await f.evaluations.getBatchCase(admin2UserId, path);
    expect(overBudget).toMatchObject({ contentAccess: true });
    expect(overBudget).not.toHaveProperty("content.actualArtifacts");
    expect(overBudget).not.toHaveProperty("content.actualToolCalls");
    await f.database(async (c) => {
      await c.query(
        "UPDATE run_events SET payload=payload-'oversized' WHERE tenant_id=$1 AND attempt_id=$2 AND sequence<3",
        [lease.tenantId, attemptId],
      );
      await c.query(
        "DELETE FROM artifact_publication_settlements WHERE tenant_id=$1 AND artifact_id='类型超限.txt'",
        [lease.tenantId],
      );
    });
    const trajectory = await f.evaluations.getCaseTrajectory(admin1UserId, path, { limit: 3 });
    expect(trajectory.attemptId).toBe(attemptId);
    expect(trajectory.events[1]).not.toHaveProperty("content.arguments");
    expect(trajectory.events[2]).toMatchObject({
      sequence: 2,
      content: { arguments: { order: 1 } },
    });
    assert.ok(trajectory.nextCursor);
    expect(
      (
        await f.evaluations.getCaseTrajectory(admin1UserId, path, { cursor: trajectory.nextCursor })
      ).events.map((e) => e.sequence),
    ).toEqual([3, 4]);
    expect(
      (await f.evaluations.getCaseTrajectory(operatorUserId, path, {})).events[2],
    ).not.toHaveProperty("content");
    await f.database((c) =>
      c.query(
        "UPDATE evaluation_tool_argument_evidence SET capture_status='partial' WHERE attempt_id=$1",
        [attemptId],
      ),
    );
    expect(await f.evaluations.getBatchCase(admin1UserId, path)).toHaveProperty(
      "content.actualToolCalls",
      [{ toolName: "run_code" }, { toolName: "lookup" }],
    );
    await f.database((c) =>
      c.query(
        "UPDATE evaluation_tool_argument_evidence SET expires_at=now()-interval '1 second' WHERE attempt_id=$1",
        [attemptId],
      ),
    );
    expect(await f.evaluations.getBatchCase(admin1UserId, path)).toHaveProperty(
      "content.actualToolCalls",
      [{ toolName: "run_code" }, { toolName: "lookup" }],
    );
    const expired = await f.evaluations.getCaseTrajectory(admin1UserId, path, {});
    expect(expired.evidenceStatus).toBe("partial");
    expect(expired.events[2]).not.toHaveProperty("content.arguments");
    // 评分之后出现的更新 Attempt（回复不同）不得改写详情与默认轨迹，二者仍取评分记录的 Attempt。
    // 批次指标口径（最新 Attempt 的耗时）不在本用例断言范围内。
    await f.database(async (c) => {
      await c.query(
        `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,next_event_sequence,created_at,finished_at,model_execution_started)
        SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'succeeded','finished',3,now()+interval '1 hour',now()+interval '1 hour 1 second',true
        FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
        [lease.tenantId, lease.plannedRunId, `${attemptId}_later`],
      );
      await c.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at) VALUES
        ($1,$2,0,1,'attempt_state_changed','{"status":"running","stage":"model_execution_started"}',now()),
        ($1,$2,1,1,'agent_event','{"type":"message.delta","delta":"后续回复"}',now()),
        ($1,$2,2,1,'agent_event','{"type":"message.completed","stopReason":"stop"}',now())`,
        [lease.tenantId, `${attemptId}_later`],
      );
    });
    await recordArtifact("另一 Attempt.txt", `${attemptId}_later`, "text/plain", true);
    expect(await f.evaluations.getBatchCase(admin1UserId, path)).toMatchObject({
      content: {
        finalReply: "已核对",
        actualArtifacts: [{ name: "结果.txt", mediaType: "text/plain" }],
      },
    });
    expect((await f.evaluations.getCaseTrajectory(admin1UserId, path, {})).attemptId).toBe(
      attemptId,
    );
    await f.database((c) =>
      c.query("DELETE FROM run_events WHERE tenant_id=$1 AND attempt_id=$2", [
        lease.tenantId,
        attemptId,
      ]),
    );
    const expiredEvents = await f.evaluations.getBatchCase(admin1UserId, path);
    expect(expiredEvents).toMatchObject({ contentAccess: true, evidenceStatus: "expired" });
    expect(expiredEvents).not.toHaveProperty("content.actualToolCalls");
    const retentionIssues: string[] = [];
    const broken = new PgEvaluationDriver(
      control,
      async () => {
        throw new Error("故意让用例处理失败");
      },
      async () => {
        throw new Error("不应读证据");
      },
      {
        globalLimit: 1,
        leaseMs: 30_000,
        pollMs: 60_000,
        onArgumentRetentionIssue: (issue) => retentionIssues.push(issue),
      },
    );
    await f.launch({ ...target, contentVersion: edit.contentVersion }, "retention");
    await f.database(async (c) => {
      // 超过单轮预算一条，验证确实清理且调度处理随后失败不会回滚清理。
      await c.query(
        `INSERT INTO evaluation_tool_argument_evidence
          (tenant_id,run_id,attempt_id,call_id,tool_name,event_sequence,capture_status,argument_bytes,expires_at)
         SELECT $1,$2,$3,'budget-'||n,'lookup',2,'limit',0,now()-interval '2 seconds'
         FROM generate_series(1,1000) n`,
        [lease.tenantId, lease.plannedRunId, attemptId],
      );
    });
    await expect(broken.tick()).rejects.toThrow("故意让用例处理失败");
    expect(retentionIssues).toEqual(["backlog"]);
    expect(
      (await control.query("SELECT call_id FROM expired_evaluation_argument_evidence")).rows,
    ).toEqual([{ call_id: "argument_call" }]);
    await f.database(async (c) => {
      await c.query("LOCK TABLE evaluation_tool_argument_evidence IN ACCESS EXCLUSIVE MODE");
      const started = performance.now();
      await expect(broken.tick()).resolves.toBe(false);
      expect(performance.now() - started).toBeLessThan(3000);
    });
    expect(retentionIssues).toEqual(["backlog", "delete_failed"]);
    await expect(broken.tick()).resolves.toBe(false);
    expect(retentionIssues).toEqual(["backlog", "delete_failed"]);
    expect(
      (
        await f.database((c) =>
          c.query("SELECT 1 FROM evaluation_tool_argument_evidence WHERE attempt_id=$1", [
            attemptId,
          ]),
        )
      ).rowCount,
    ).toBe(0);
    expect((await f.evaluations.getBatchCase(admin1UserId, path)).assertions[0]).toMatchObject({
      outcome: "passed",
    });
  });

  it.runIf(process.env.HOOX_EVALUATION_MATRIX_EXPLAIN === "true")(
    "记录 10000 × 6 历史作业及结果的矩阵计划",
    async () => {
      const f = await gateFixture("explain");
      const target = await f.suite("矩阵预算夹具", 1);
      const baseline = (await f.launch(target, "explain-0")).batchId;
      const ids: [string, ...string[]] = [baseline];
      for (let i = 1; i < 6; i++) ids.push((await f.launch(target, `explain-${i}`)).batchId);
      await f.database(async (client) => {
        await client.query("SET LOCAL statement_timeout = '60s'");
        await client.query(
          `DELETE FROM agent_evaluation_case_jobs WHERE evaluation_run_id=ANY($1)`,
          [ids],
        );
        await client.query(
          `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,assertions)
        SELECT 'explain_case_'||lpad(i::text,5,'0'),$1,'矩阵预算用例','','[]'::jsonb FROM generate_series(1,10000) i`,
          [target.suiteId],
        );
        await client.query(
          `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,agent_definition_id,created_at,updated_at)
        VALUES($1,'explain_thread',$2,'矩阵预算','active',true,$3,now(),now())`,
          [admin1TenantId, admin1UserId, f.definitionId],
        );
        await client.query(
          `INSERT INTO agent_evaluation_case_jobs(evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot)
        SELECT b.id,b.suite_id,c.id,'completed',b.tenant_id,'{}'::jsonb,c.name,'[]'::jsonb FROM agent_evaluation_runs b
        JOIN agent_evaluation_cases c ON c.suite_id=b.suite_id AND c.id LIKE 'explain_case_%' WHERE b.id=ANY($1)`,
          [ids],
        );
        await client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
        SELECT tenant_id,planned_run_id,'explain_thread','succeeded','evaluation',now(),now() FROM agent_evaluation_case_jobs WHERE evaluation_run_id=ANY($1)`,
          [ids],
        );
        await client.query(
          `UPDATE agent_evaluation_case_jobs SET run_id=planned_run_id WHERE evaluation_run_id=ANY($1)`,
          [ids],
        );
        await client.query(
          `INSERT INTO agent_evaluation_results(evaluation_run_id,suite_id,case_id,tenant_id,run_id,outcome,assertion_results,score)
        SELECT evaluation_run_id,suite_id,case_id,tenant_id,run_id,'passed','[]'::jsonb,
          CASE WHEN evaluation_run_id=$1 OR case_id<'explain_case_09000' THEN 0.90 ELSE 0.74 END
        FROM agent_evaluation_case_jobs WHERE evaluation_run_id=ANY($2)`,
          [ids[0], ids],
        );
        await client.query(
          `UPDATE agent_evaluation_runs SET total_cases=10000,passed_cases=10000,status='completed',finished_at=now() WHERE id=ANY($1)`,
          [ids],
        );
        await client.query(
          `INSERT INTO thread_continuity_metric_observations(tenant_id,observation_id,thread_id,run_id,metric_name,value,unit)
          SELECT j.tenant_id,j.run_id||metric,'explain_thread',j.run_id,metric,value,'tokens'
          FROM agent_evaluation_case_jobs j CROSS JOIN (VALUES ('model_input_tokens',100),('model_output_tokens',50),('model_cache_read_tokens',25)) v(metric,value)
          WHERE j.evaluation_run_id=ANY($1) AND right(j.case_id,1)='0'`,
          [ids],
        );
        await client.query(
          `INSERT INTO run_model_pricing_snapshots(tenant_id,run_id,model_id,currency,input_per_million,output_per_million,cache_read_per_million)
          SELECT tenant_id,run_id,'m','USD',2,5,1 FROM agent_evaluation_case_jobs WHERE evaluation_run_id=ANY($1)`,
          [ids],
        );
        await client.query(
          "ANALYZE thread_continuity_metric_observations,run_model_pricing_snapshots",
        );
        await client.query("ANALYZE agent_evaluation_case_jobs,agent_evaluation_results,runs");
      });
      await withTransaction(control, async (client) => {
        await client.query(
          "SELECT set_config('app.user_id',$1,true),set_config('app.evaluation_usage_batch_ids',$2,true)",
          [operatorUserId, ids.join(",")],
        );
        for (const change of ["all", "regressed", "regressed"]) {
          const explain = await client.query(
            `EXPLAIN (ANALYZE,BUFFERS,FORMAT TEXT) ${evaluationMatrixRowsSql}`,
            [ids, target.suiteId, ids[0], ids, null, change, 51],
          );
          console.info(
            `[matrix ${change}] ${explain.rows.map((row) => row["QUERY PLAN"]).join("\n")}`,
          );
        }
        const explain = await client.query(
          "EXPLAIN (ANALYZE,BUFFERS,FORMAT TEXT) SELECT evaluation_run_id,count(input_tokens),avg(latency_ms),sum(cost) FROM admin_evaluation_selected_run_usage GROUP BY evaluation_run_id",
        );
        console.info(`[usage] ${explain.rows.map((row) => row["QUERY PLAN"]).join("\n")}`);
      });
      const page = await f.evaluations.getMatrix(operatorUserId, target.suiteId, {
        batchIds: ids.join(","),
        baselineBatchId: ids[0],
        change: "regressed",
        limit: 50,
      });
      expect(page.rows[0]?.caseId).toBe("explain_case_09000");
      assert.ok(page.nextCursor);
      const next = await f.evaluations.getMatrix(operatorUserId, target.suiteId, {
        batchIds: ids.join(","),
        baselineBatchId: ids[0],
        change: "regressed",
        limit: 50,
        cursor: page.nextCursor,
      });
      expect(next.rows[0]?.caseId).toBe("explain_case_09050");
    },
    100_000,
  );

  it("0050 保留门槛但不阻断发布，历史配置不影响发布审计", async () => {
    const migrations = await loadMigrations();
    const fence = required(
      migrations.find((row) => row.name === "bound_evaluation_gate_evidence"),
      "缺少发布围栏迁移",
    );
    const removal = required(
      migrations.find((row) => row.name === "p2_remove_evaluation_publication_gate"),
      "缺少发布围栏移除迁移",
    );
    const directory = await mkdtemp(join(tmpdir(), "hoox-before-gate-retirement-"));
    const down = () =>
      migrateDown(migrator, {
        ...security,
        targetVersion: migrations.findLast((row) => row.version < fence.version)?.version ?? 0,
        allowDestructive: true,
        environment: "test",
      });
    onTestFinished(async () => {
      try {
        await migrateUp(migrator, security);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    await down();
    const f = await gateFixture("cutover");
    const suite = await f.suite("退款处理评测集");
    const { generation } = await f.agents.replaceEvaluationGates({
      actorUserId: admin1UserId,
      definitionId: f.definitionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-rules-cutover-01",
      rules: [{ suiteId: suite.suiteId, minimumPassRateBps: 10000, mode: "block" }],
    });
    for (const migration of migrations.filter((row) => row.version <= removal.version)) {
      const name = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
      await writeFile(join(directory, `${name}.up.sql`), migration.upSql);
      await writeFile(join(directory, `${name}.down.sql`), migration.downSql);
    }
    await migrateUp(migrator, { ...security, directory });
    expect(await f.agents.getEvaluationGates(operatorUserId, f.definitionId)).toMatchObject({
      generation,
      rules: [{ suiteId: suite.suiteId, minimumPassRateBps: 10000, mode: "block" }],
    });
    const policy = await f.database((client) =>
      client.query<{ present: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND policyname='agent_bound_gate_publication') AS present",
      ),
    );
    expect(policy.rows).toEqual([{ present: false }]);
    const command = {
      actorUserId: operatorUserId,
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      expectedGeneration: generation,
      idempotencyKey: "gate-publish-cutover-01",
    };
    const published = await f.agents.publish(command);
    expect(published).toMatchObject({ status: "published", evaluationGateWarnings: [] });
    expect(await f.agents.publish(command)).toEqual(published);
    expect(await f.facts(command.idempotencyKey)).toMatchObject({
      status: "published",
      publications: 1,
      commands: 1,
    });
    const audit = await f.database((client) =>
      client.query(
        "SELECT evaluation_gate_details,evaluation_gate_evidence_version FROM agent_definition_audits WHERE definition_id=$1 AND action='published'",
        [f.definitionId],
      ),
    );
    expect(audit.rows).toEqual([
      { evaluation_gate_details: null, evaluation_gate_evidence_version: null },
    ]);
    await expect(down()).rejects.toMatchObject({ cause: { code: "P0001" } });
  });

  it("旧草稿核对原始摘要后可用既有评测发布，运行快照投影忽略回复语言", async () => {
    const f = await gateFixture("legacy-language");
    const draft = required(
      await f.agents.readAdminRevision(admin1UserId, f.definitionId, f.revisionId),
      "缺少草稿",
    );
    const legacyContent = { ...draft.content, replyLanguage: "zh-CN" };
    const legacyDigest = digestAgentRevisionContent(legacyContent);
    await f.database((client) =>
      client.query("UPDATE agent_revisions SET content=$2,content_digest=$3 WHERE id=$1", [
        f.revisionId,
        JSON.stringify(legacyContent),
        legacyDigest,
      ]),
    );
    expect(
      (await f.agents.readAdminRevision(admin1UserId, f.definitionId, f.revisionId))?.content,
    ).toEqual(draft.content);
    expect(
      (await f.agents.readRevisionForExport(admin1UserId, f.definitionId, f.revisionId))?.revision
        .content,
    ).toEqual(draft.content);
    const command = {
      actorUserId: operatorUserId,
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-publish-legacy-language",
    };
    const before = await f.facts(command.idempotencyKey);
    const setLegacyLanguage = (replyLanguage: string) =>
      f.database((client) =>
        client.query(
          "UPDATE agent_revisions SET content=jsonb_set(content,'{replyLanguage}',to_jsonb($2::text)) WHERE id=$1",
          [f.revisionId, replyLanguage],
        ),
      );
    // 即使只有不会进入运行快照投影的字段被改动，原始摘要不符仍不能发布。
    await setLegacyLanguage("en");
    await expect(f.agents.publish(command)).rejects.toMatchObject({ code: "UNEXPECTED" });
    expect(await f.facts(command.idempotencyKey)).toEqual(before);
    await setLegacyLanguage(legacyContent.replyLanguage);
    const published = await f.agents.publish(command);
    expect(published).toMatchObject({
      status: "published",
      currentRevisionId: f.revisionId,
      evaluationGateWarnings: [],
    });
    const history = await f.database((client) =>
      client.query("SELECT id,content,content_digest FROM agent_revisions WHERE definition_id=$1", [
        f.definitionId,
      ]),
    );
    expect(history.rows).toEqual([
      { id: f.revisionId, content: legacyContent, content_digest: legacyDigest },
    ]);
    const audit = await f.database((client) =>
      client.query(
        "SELECT revision_id,evaluation_gate_details FROM agent_definition_audits WHERE definition_id=$1 AND action='published'",
        [f.definitionId],
      ),
    );
    expect(audit.rows).toMatchObject([
      { revision_id: f.revisionId, evaluation_gate_details: null },
    ]);

    const now = isoTimestamp("2026-11-30T00:00:00.000Z");
    const scope = { tenantId: tenantId(admin1TenantId), userId: userId(admin1UserId) };
    const user = createUser(scope.userId, now);
    const { tenant, ownerMembership } = createPersonalTenant({
      id: scope.tenantId,
      ownerMembershipId: membershipId(`member_admin1_${suffix}`),
      owner: user,
      createdAt: now,
    });
    const thread = rehydrateThread(
      {
        id: `thread_legacy_published_${suffix}`,
        tenantId: scope.tenantId,
        createdByUserId: scope.userId,
        agentDefinitionId: f.definitionId,
        title: "旧草稿发布后的会话",
        status: "active",
        createdAt: now,
        updatedAt: now,
      },
      tenant,
      user,
      ownerMembership,
    );
    const repositories = new PgCoreRepositories(runtime);
    await expect(repositories.threads.create(scope, thread)).resolves.toMatchObject({
      outcome: "created",
    });
    const workspace = createWorkspace({
      id: workspaceId(`ws_legacy_published_${suffix}`),
      thread,
      now,
    });
    await expect(repositories.workspaces.create(scope, workspace)).resolves.toEqual({
      outcome: "created",
    });
    const run = createRun({ id: runId(`run_legacy_published_${suffix}`), thread, now });
    const inputText = "使用已发布版本";
    await expect(
      new PgRunDispatchCreation(runtime).createQueuedRun({
        scope,
        thread,
        run,
        inputText,
        idempotency: {
          key: "run-legacy-published",
          requestHash: sha256Digest(sha256(Buffer.from(inputText))),
        },
      }),
    ).resolves.toMatchObject({ outcome: "created" });
    const snapshot = await withTenantTransaction(runtime, scope, (client) =>
      readRunAgentSnapshot(client, {
        tenantId: scope.tenantId,
        threadId: thread.id,
        runId: run.id,
      }),
    );
    expect(snapshot).toEqual({
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      revisionDigest: legacyDigest,
      content: draft.content,
    });
    expect(snapshot?.content).not.toHaveProperty("replyLanguage");
  });

  async function useLegacyGateSchema() {
    const migrations = await loadMigrations();
    const retirement = required(
      migrations.find((row) => row.name === "retire_evaluation_gate_bindings"),
      "缺少门槛下线迁移",
    );
    onTestFinished(async () => {
      await migrateUp(migrator, security);
    });
    await migrateDown(migrator, {
      ...security,
      targetVersion: required(
        migrations.findLast((row) => row.version < retirement.version),
        "缺少门槛下线前的迁移",
      ).version,
      allowDestructive: true,
      environment: "test",
    });
  }

  it("退役前预检忽略等量错绑、跨租户或缺少结果的批次，且批次版本不可改写", async () => {
    await useLegacyGateSchema();
    const f = await gateFixture("binding");
    const seed = await f.suite("作业快照绑定", 3);
    const listed = await f.evaluations.independent.listCases(admin1UserId, seed.suiteId, {});
    const { caseId: retired } = required(listed.items[0], "缺少待退役用例");
    const suite = await f.evaluations.independent.updateCases(admin1UserId, seed.suiteId, {
      expectedContentVersion: seed.contentVersion,
      operations: [{ op: "retire", caseId: retired }],
    });
    const honest = await f.launch(suite, "honest");
    const { generation } = await f.agents.replaceEvaluationGates({
      actorUserId: admin1UserId,
      definitionId: f.definitionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-rules-binding-01",
      rules: [{ suiteId: suite.suiteId, minimumPassRateBps: 10000, mode: "block" }],
    });
    const preview = () =>
      f.agents.precheckEvaluationGates(operatorUserId, f.definitionId, f.revisionId);
    await f.database((client) => f.complete(client, honest, ["passed", "failed"], 1));
    for (const [index, kind] of ["case", "run", "tenant", "missing", "unsettled"].entries()) {
      const suspect = await f.launch(suite, kind);
      await f.database(async (client) => {
        await f.complete(client, suspect, ["passed", "passed"], index + 2);
        const { rows } = await client.query<{ case_id: string; run_id: string }>(
          "SELECT case_id,run_id FROM agent_evaluation_results WHERE evaluation_run_id=$1 ORDER BY case_id",
          [suspect.batchId],
        );
        const first = required(rows[0], "证据缺少首行");
        const second = required(rows[1], "证据缺少次行");
        // 模拟旧版外键仍会接受的异常历史；不改写批次的套件、版本或目标。
        const key = [suspect.batchId, first.case_id];
        if (kind === "case") {
          await client.query(
            "UPDATE agent_evaluation_results SET case_id=$3 WHERE evaluation_run_id=$1 AND case_id=$2",
            [...key, retired],
          );
        } else if (kind === "run") {
          await client.query(
            "UPDATE agent_evaluation_results SET run_id=$3 WHERE evaluation_run_id=$1 AND case_id=$2",
            [...key, second.run_id],
          );
        } else if (kind === "tenant") {
          await client.query(
            `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,is_evaluation,agent_definition_id,created_at,updated_at)
             VALUES($1,$2,$3,'跨租户错绑夹具','active',true,$4,now(),now())`,
            [sourceTenantId, first.run_id, sourceUserId, f.definitionId],
          );
          await client.query(
            "INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at) VALUES($1,$2,$2,'succeeded','evaluation',now(),now())",
            [sourceTenantId, first.run_id],
          );
          await client.query(
            "UPDATE agent_evaluation_results SET tenant_id=$3 WHERE evaluation_run_id=$1 AND case_id=$2",
            [...key, sourceTenantId],
          );
        } else if (kind === "missing") {
          await client.query(
            "DELETE FROM agent_evaluation_results WHERE evaluation_run_id=$1 AND case_id=$2",
            key,
          );
        } else {
          await client.query(
            "UPDATE agent_evaluation_case_jobs SET status='running' WHERE evaluation_run_id=$1 AND case_id=$2",
            key,
          );
        }
        const count = await client.query(
          "SELECT count(*)::int AS count FROM agent_evaluation_results WHERE evaluation_run_id=$1",
          [suspect.batchId],
        );
        expect(count.rows).toEqual([{ count: kind === "missing" ? 1 : 2 }]);
      });
      expect(await preview()).toMatchObject({
        decision: "block",
        rules: [{ batchId: honest.batchId, passRate: 0.5, state: "below_threshold" }],
      });
    }
    await expect(
      withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [operatorUserId]);
        await client.query(
          "UPDATE agent_evaluation_runs SET suite_version=suite_version+1 WHERE id=$1",
          [honest.batchId],
        );
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await f.database((client) =>
      client.query("UPDATE agent_evaluation_runs SET status='running' WHERE id=$1", [
        honest.batchId,
      ]),
    );
    const command = {
      actorUserId: operatorUserId,
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      expectedGeneration: generation,
      idempotencyKey: "gate-publish-binding-01",
    };
    await expect(f.agents.publish(command)).resolves.toMatchObject({
      status: "published",
      currentRevisionId: f.revisionId,
      evaluationGateWarnings: [],
    });
    expect(await f.facts(command.idempotencyKey)).toMatchObject({
      status: "published",
      revision_status: "published",
      publications: 1,
      commands: 1,
    });
  });

  it("退役前仍校验旧门槛配置权限，发布与归档不被门槛阻断", async () => {
    await useLegacyGateSchema();
    const f = await gateFixture("mixed");
    const main = await f.suite("阻断规则", 3);
    const warn = await f.suite("告警规则");
    const incomplete = await f.suite("未结算规则");
    const old = await f.suite("旧版本规则");
    const best = await f.launch(main, "best");
    const tie = await f.launch(main, "tie");
    const defective = await f.launch(main, "defective");
    const cancelled = await f.launch(main, "cancelled");
    await f.launch(main, "queued");
    await f.launch(incomplete, "incomplete");
    const obsolete = await f.launch(old, "old");
    const otherAgent = await f.launch(warn, "other-agent", {
      definitionId: "agent_default",
      revisionId: `eval_rev_${suffix}`,
    });
    await f.database(async (client) => {
      for (const batch of [best, tie])
        await f.complete(client, batch, ["passed", "failed", "unknown"], 1);
      await f.complete(client, defective, ["passed"], 3);
      await f.complete(client, cancelled, ["passed", "passed", "passed"], 4, true);
      await f.complete(client, obsolete, ["passed"], 2);
      await f.complete(client, otherAgent, ["passed"], 2);
    });
    const updatedOld = await f.evaluations.independent.updateSuite(admin1UserId, old.suiteId, {
      expectedContentVersion: old.contentVersion,
      changes: { name: "评测集新版本" },
    });
    let actor = admin1UserId;
    const app = createAdminControlApiApp({
      agents: f.agents,
      independentEvaluations: f.evaluations,
      auth: { resolve: async () => ({ userId: userId(actor) }) },
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
    const base = `/v1/admin/control/agent-definitions/${f.definitionId}`;
    const revisionPath = `${base}/revisions/${f.revisionId}`;
    const setRules = (key: string, expectedGeneration: number, bps: number) =>
      app.inject({
        method: "PUT",
        url: `${base}/evaluation-gates`,
        headers: { "idempotency-key": key },
        payload: {
          expectedGeneration,
          rules: [
            { suiteId: main.suiteId, minimumPassRateBps: bps, mode: "block" },
            ...[warn, incomplete, old].map(({ suiteId }) => ({
              suiteId,
              minimumPassRateBps: 9000,
              mode: "warn",
            })),
          ],
        },
      });
    const publish = (key: string, expectedGeneration: number, obsoleteField?: unknown) =>
      app.inject({
        method: "POST",
        url: `${revisionPath}/publish`,
        headers: { "idempotency-key": key },
        payload: {
          expectedGeneration,
          ...(obsoleteField === undefined ? {} : { evaluationGate: obsoleteField }),
        },
      });
    const key = "gate-publish-mixed-01";
    try {
      expect((await app.inject(`${base}/evaluation-gates`)).json().data).toEqual({
        definitionId: f.definitionId,
        generation: f.generation,
        rules: [],
        canManageGates: true,
      });
      const blockedPolicy = await setRules("gate-rules-mixed-01", f.generation, 3334);
      expect(blockedPolicy.statusCode, blockedPolicy.body).toBe(200);
      const generation = blockedPolicy.json().data.generation;
      expect(generation).toBe(f.generation + 1);
      expect((await setRules("gate-rules-mixed-01", f.generation, 3334)).json().data).toEqual(
        blockedPolicy.json().data,
      );
      expect((await setRules("gate-rules-mixed-01", f.generation, 3333)).statusCode).toBe(409);
      const invalid = await app.inject({
        method: "PUT",
        url: `${base}/evaluation-gates`,
        headers: { "idempotency-key": "gate-rules-invalid-01" },
        payload: {
          expectedGeneration: generation,
          rules: [
            { suiteId: main.suiteId, minimumPassRateBps: 0, mode: "warn" },
            { suiteId: "suite_nonexistent", minimumPassRateBps: 0, mode: "warn" },
          ],
        },
      });
      expect(invalid.statusCode, invalid.body).toBe(404);
      expect((await app.inject(`${base}/evaluation-gates`)).json().data).toEqual(
        blockedPolicy.json().data,
      );
      actor = operatorUserId;
      expect((await app.inject(`${base}/evaluation-gates`)).json().data.canManageGates).toBe(false);
      expect((await setRules("gate-rules-operator-denied", generation, 0)).statusCode).toBe(403);
      const direct = await withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [operatorUserId]);
        return client.query("DELETE FROM agent_evaluation_gates WHERE definition_id=$1", [
          f.definitionId,
        ]);
      });
      expect(direct.rowCount).toBe(0);
      actor = disabledAccountAdminId;
      expect((await setRules("gate-rules-disabled-denied", generation, 0)).statusCode).toBe(403);
      actor = viewerUserId;
      expect((await app.inject(`${revisionPath}/evaluation-gates`)).statusCode).toBe(403);
      actor = operatorUserId;
      const expectedStates = [
        {
          suiteId: main.suiteId,
          state: "below_threshold",
          batchId: [best.batchId, tie.batchId].sort().at(-1),
          passRate: 1 / 3,
        },
        { suiteId: warn.suiteId, state: "missing" },
        { suiteId: incomplete.suiteId, state: "incomplete" },
        { suiteId: old.suiteId, suiteVersion: updatedOld.contentVersion, state: "stale" },
      ];
      expect((await app.inject(`${revisionPath}/evaluation-gates`)).json().data).toMatchObject({
        decision: "block",
        rules: expect.arrayContaining(expectedStates.map((rule) => expect.objectContaining(rule))),
      });
      expect(
        (await app.inject(`${base}/revisions/eval_rev_${suffix}/evaluation-gates`)).statusCode,
      ).toBe(404);
      const initial = await f.facts(key);
      expect(initial).toMatchObject({
        status: "draft",
        revision_status: "draft",
        publications: 0,
        commands: 0,
      });
      expect((await publish(key, generation, null)).statusCode).toBe(400);
      const publishedUnderBlockingRules = await publish(key, generation);
      expect(publishedUnderBlockingRules.statusCode, publishedUnderBlockingRules.body).toBe(200);
      expect(publishedUnderBlockingRules.json().data).toMatchObject({
        status: "published",
        currentRevisionId: f.revisionId,
        evaluationGateWarnings: [],
      });
      expect(await f.facts(key)).toMatchObject({
        status: "published",
        publications: 1,
        commands: 1,
      });
      actor = admin1UserId;
      expect(
        (
          await f.evaluations.independent.listSuites(operatorUserId, {
            definitionId: f.definitionId,
            gatedOnly: true,
          })
        ).items,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ suiteId: warn.suiteId, gateDefinitionIds: [f.definitionId] }),
        ]),
      );
      const result = publishedUnderBlockingRules.json().data;
      expect(result.evaluationGateWarnings).toEqual([]);
      const allowedPolicy = await setRules("gate-rules-mixed-02", result.generation, 3333);
      expect(allowedPolicy.statusCode, allowedPolicy.body).toBe(200);
      const publishingGeneration = generation;
      actor = operatorUserId;
      expect((await app.inject(`${revisionPath}/evaluation-gates`)).json().data.decision).toBe(
        "allow_with_warnings",
      );
      expect(await f.facts(key)).toMatchObject({
        status: "published",
        revision_status: "published",
        publications: 1,
        commands: 1,
      });
      const audits = await f.database((client) =>
        client.query(
          `SELECT actor_user_id,action,generation::int,evaluation_gate_details FROM agent_definition_audits
          WHERE definition_id=$1 AND action IN ('published','evaluation_gates_changed') ORDER BY audit_id`,
          [f.definitionId],
        ),
      );
      expect(audits.rows).toMatchObject([
        {
          actor_user_id: admin1UserId,
          action: "evaluation_gates_changed",
          evaluation_gate_details: { before: [], after: expect.any(Array) },
        },
        {
          actor_user_id: operatorUserId,
          action: "published",
          evaluation_gate_details: null,
        },
        {
          actor_user_id: admin1UserId,
          action: "evaluation_gates_changed",
          evaluation_gate_details: { before: expect.any(Array), after: expect.any(Array) },
        },
      ]);
      actor = admin1UserId;
      const archive = await app.inject({
        method: "DELETE",
        url: `/v1/admin/control/evaluation-suites/${main.suiteId}`,
        headers: { "if-match": `"${main.contentVersion}"` },
      });
      expect(archive.statusCode, archive.body).toBe(200);
      const cleared = await f.agents.replaceEvaluationGates({
        actorUserId: actor,
        definitionId: f.definitionId,
        idempotencyKey: "gate-rules-clear-mixed",
        expectedGeneration: allowedPolicy.json().data.generation,
        rules: [],
      });
      expect(cleared.rules).toEqual([]);
      expect((await setRules("gate-rules-archived", cleared.generation, 0)).statusCode).toBe(409);
      actor = operatorUserId;
      expect((await publish(key, publishingGeneration)).json().data).toEqual(result);
      expect(await f.facts(key)).toMatchObject({
        publications: 1,
        commands: 1,
        generation: cleared.generation,
      });
    } finally {
      await app.close();
    }
    await expect(
      withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [operatorUserId]);
        await client.query(
          "INSERT INTO agent_evaluation_gates(definition_id,suite_id,minimum_pass_rate_bps,mode,updated_by) VALUES($1,$2,0,'warn',$3)",
          [f.definitionId, warn.suiteId, operatorUserId],
        );
      }),
    ).rejects.toMatchObject({ code: "42501" });
    const grants = await runtime.query(
      "SELECT has_table_privilege(current_user,'agent_evaluation_gates','SELECT,INSERT,UPDATE,DELETE') AS granted",
    );
    expect(grants.rows).toEqual([{ granted: false }]);
    const migrations = await loadMigrations();
    const gateMigration = required(
      migrations.find((row) => row.name === "agent_evaluation_gates"),
      "缺少门槛迁移",
    );
    await expect(
      migrateDown(migrator, {
        ...security,
        targetVersion:
          migrations.findLast((row) => row.version < gateMigration.version)?.version ?? 0,
        allowDestructive: true,
        environment: "test",
      }),
    ).rejects.toMatchObject({ cause: { code: "P0001" } });
  });

  it("并发配置变更仍校验 Agent generation，评测集变更不阻断发布", async () => {
    await useLegacyGateSchema();
    const f = await gateFixture("locks");
    const suite = await f.suite("并发门槛集");
    const batch = await f.launch(suite, "history");
    await f.database((client) => f.complete(client, batch, ["passed"], 1));
    const written = Promise.withResolvers<void>();
    const commitPolicy = Promise.withResolvers<void>();
    const writer = new PgAgentDefinitionRepository(
      beforeQuery(control, async (sql) => {
        if (!sql.includes("替换 Agent 发布门槛")) return;
        written.resolve();
        await commitPolicy.promise;
      }),
    );
    const rule = writer.replaceEvaluationGates({
      actorUserId: admin1UserId,
      definitionId: f.definitionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-rules-locks-01",
      rules: [{ suiteId: suite.suiteId, minimumPassRateBps: 10000, mode: "block" }],
    });
    const attempted = Promise.withResolvers<void>();
    const blockedByAgent = new PgAgentDefinitionRepository(
      beforeQuery(control, (sql) => {
        if (sql.includes("FROM agent_definitions WHERE id=$1 FOR UPDATE")) attempted.resolve();
      }),
    );
    const publication = {
      actorUserId: operatorUserId,
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      idempotencyKey: "gate-publish-locks-01",
      expectedGeneration: f.generation,
    };
    try {
      await Promise.race([
        written.promise,
        rule.then(() => {
          throw new Error("门槛写入未在持锁点暂停");
        }),
      ]);
      const result = blockedByAgent.publish(publication).catch((error: unknown) => error);
      await Promise.race([
        attempted.promise,
        result.then(() => {
          throw new Error("发布未尝试锁 Agent");
        }),
      ]);
      commitPolicy.resolve();
      expect(await result).toMatchObject({ code: "CONFLICT" });
    } finally {
      commitPolicy.resolve();
    }
    const { generation } = await rule;
    expect(
      (await f.agents.precheckEvaluationGates(operatorUserId, f.definitionId, f.revisionId))
        .decision,
    ).toBe("allow");
    const bumped = Promise.withResolvers<void>();
    const commitVersion = Promise.withResolvers<void>();
    const edit = f.database(async (client) => {
      await client.query(
        "UPDATE agent_evaluation_suites SET content_version=content_version+1 WHERE id=$1",
        [suite.suiteId],
      );
      bumped.resolve();
      await commitVersion.promise;
    });
    const publishWriteReached = Promise.withResolvers<void>();
    const continuePublish = Promise.withResolvers<void>();
    const publisher = new PgAgentDefinitionRepository(
      beforeQuery(control, async (sql) => {
        if (!sql.includes("UPDATE agent_definitions SET status='published'")) return;
        publishWriteReached.resolve();
        await continuePublish.promise;
      }),
    );
    try {
      await Promise.race([
        bumped.promise,
        edit.then(() => {
          throw new Error("套件编辑未在持锁点暂停");
        }),
      ]);
      const result = publisher.publish({ ...publication, expectedGeneration: generation });
      await publishWriteReached.promise;
      commitVersion.resolve();
      await edit;
      continuePublish.resolve();
      expect(await result).toMatchObject({
        status: "published",
        currentRevisionId: f.revisionId,
        evaluationGateWarnings: [],
      });
    } finally {
      commitVersion.resolve();
      continuePublish.resolve();
    }
    expect(await f.facts(publication.idempotencyKey)).toMatchObject({
      generation: generation + 1,
      status: "published",
      revision_status: "published",
      publications: 1,
      commands: 1,
    });
  });

  it("评测批次终态与发布并发时不参与发布判定", async () => {
    await useLegacyGateSchema();
    const f = await gateFixture("terminal");
    const suite = await f.suite("批次终态并发");
    const passing = await f.launch(suite, "passing");
    const failing = await f.launch(suite, "failing");
    const jobs = await f.database(async (client) => {
      await f.complete(client, passing, ["passed"], 1);
      // Run 已提交；只让 Worker 的作业、结果和批次终态与发布并发提交。
      return f.prepareRuns(client, failing, 1);
    });
    const { generation } = await f.agents.replaceEvaluationGates({
      actorUserId: admin1UserId,
      definitionId: f.definitionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-rules-terminal-01",
      rules: [{ suiteId: suite.suiteId, minimumPassRateBps: 10000, mode: "block" }],
    });
    const ready = Promise.withResolvers<void>();
    const commitBatch = Promise.withResolvers<void>();
    const terminal = f.database(async (client) => {
      await f.settle(client, failing, jobs, ["failed"], 2);
      ready.resolve();
      await commitBatch.promise;
    });
    const afterEvidence = Promise.withResolvers<void>();
    const continuePublish = Promise.withResolvers<void>();
    const publisher = new PgAgentDefinitionRepository(
      beforeQuery(control, async (sql) => {
        if (!sql.includes("UPDATE agent_definitions SET status='published'")) return;
        afterEvidence.resolve();
        await continuePublish.promise;
      }),
    );
    const command = {
      actorUserId: operatorUserId,
      definitionId: f.definitionId,
      revisionId: f.revisionId,
      idempotencyKey: "gate-publish-terminal-01",
      expectedGeneration: generation,
    };
    try {
      await Promise.race([
        ready.promise,
        terminal.then(() => {
          throw new Error("批次未在终态提交前暂停");
        }),
      ]);
      const publishing = publisher.publish(command);
      await Promise.race([
        afterEvidence.promise,
        publishing.then(() => {
          throw new Error("发布未到达写入阶段");
        }),
      ]);
      commitBatch.resolve();
      await terminal;
      continuePublish.resolve();
      expect(await publishing).toMatchObject({ status: "published", evaluationGateWarnings: [] });
    } finally {
      commitBatch.resolve();
      continuePublish.resolve();
    }
    const audit = await f.database((client) =>
      client.query(
        "SELECT evaluation_gate_details FROM agent_definition_audits WHERE definition_id=$1 AND action='published'",
        [f.definitionId],
      ),
    );
    expect(audit.rows).toMatchObject([{ evaluation_gate_details: null }]);
    expect(
      await f.agents.precheckEvaluationGates(operatorUserId, f.definitionId, f.revisionId),
    ).toMatchObject({
      decision: "block",
      rules: [{ batchId: failing.batchId, state: "below_threshold" }],
    });
    expect(await f.agents.publish(command)).toMatchObject({
      status: "published",
      evaluationGateWarnings: [],
    });
    expect(await f.facts(command.idempotencyKey)).toMatchObject({ publications: 1, commands: 1 });
  });

  it("下线旧门槛绑定后可归档，保留批次、结果和审计，仍校验权限与内容版本", async () => {
    await useLegacyGateSchema();
    const f = await gateFixture("retirement");
    const suite = await f.suite("迁移前已绑定的套件");
    const batch = await f.launch(suite, "history");
    await f.database((client) => f.complete(client, batch, ["failed"], 1));
    const { caseId } = required(
      (await f.evaluations.independent.listCases(admin1UserId, suite.suiteId, {})).items[0],
      "缺少历史用例",
    );
    const path = { suiteId: suite.suiteId, batchId: batch.batchId, caseId };
    const { suiteId, contentVersion } = suite;
    const rule = { suiteId, minimumPassRateBps: 10000, mode: "block" } as const;
    const command = {
      actorUserId: admin1UserId,
      definitionId: f.definitionId,
      expectedGeneration: f.generation,
      idempotencyKey: "gate-rules-retire-01",
      rules: [rule],
    };
    const { generation } = await f.agents.replaceEvaluationGates(command);
    expect(await f.evaluations.independent.getSuite(admin1UserId, suiteId)).toMatchObject({
      contentVersion,
      gateDefinitionIds: [f.definitionId],
    });
    const readBatch = () => f.evaluations.getBatch(operatorUserId, suiteId, batch.batchId);
    const readCase = () => f.evaluations.getBatchCase(operatorUserId, path);
    const readAudit = async () =>
      (
        await f.database((client) =>
          client.query(
            "SELECT evaluation_gate_details FROM agent_definition_audits WHERE definition_id=$1 AND action='evaluation_gates_changed'",
            [f.definitionId],
          ),
        )
      ).rows;
    const before = { batch: await readBatch(), cell: await readCase(), audit: await readAudit() };
    expect(before.cell).toMatchObject({ outcome: "failed", contentAccess: false });
    expect(before.cell).not.toHaveProperty("content");
    expect(before.audit).toEqual([{ evaluation_gate_details: { before: [], after: [rule] } }]);

    await migrateUp(migrator, security);
    expect(await f.agents.getEvaluationGates(admin1UserId, f.definitionId)).toMatchObject({
      generation,
      rules: [],
      canManageGates: false,
    });
    expect(
      await f.agents.precheckEvaluationGates(operatorUserId, f.definitionId, f.revisionId),
    ).toMatchObject({ decision: "allow", rules: [] });
    await expect(f.agents.replaceEvaluationGates(command)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(
      f.agents.replaceEvaluationGates({
        ...command,
        expectedGeneration: generation,
        idempotencyKey: "gate-rules-retire-02",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const insert = (client: PoolClient) =>
      client.query(
        `INSERT INTO agent_evaluation_gates(definition_id,suite_id,minimum_pass_rate_bps,mode,updated_by)
       VALUES($1,$2,10000,'block',$3)`,
        [f.definitionId, suiteId, admin1UserId],
      );
    await expect(
      withTransaction(control, async (client) => {
        await client.query("SELECT set_config('app.user_id',$1,true)", [admin1UserId]);
        await insert(client);
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(f.database(insert)).rejects.toMatchObject({
      code: "23514",
      constraint: "agent_evaluation_gates_retired",
    });

    const archive = (actor: string, version = contentVersion) =>
      f.evaluations.independent.archiveSuite(actor, suiteId, version);
    for (const actor of [operatorUserId, viewerUserId, disabledAccountAdminId]) {
      await expect(archive(actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(archive(admin1UserId, contentVersion - 1)).rejects.toMatchObject({
      code: "CONFLICT",
      details: { kind: "content_version", suiteId, currentContentVersion: contentVersion },
    });
    expect(await f.evaluations.independent.getSuite(admin1UserId, suiteId)).toMatchObject({
      contentVersion,
      status: "active",
      gateDefinitionIds: [],
    });
    expect(await archive(admin1UserId)).toEqual({
      suiteId,
      contentVersion: contentVersion + 1,
      status: "archived",
    });
    expect({ batch: await readBatch(), cell: await readCase(), audit: await readAudit() }).toEqual(
      before,
    );
    expect(await f.facts("gate-rules-retire-02")).toMatchObject({ generation, commands: 0 });
  });
});
