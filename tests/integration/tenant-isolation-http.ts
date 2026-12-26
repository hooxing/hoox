import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  apiKeyScope,
  digestCanonical,
  isoTimestamp,
  runId,
  threadId,
  workspaceId,
} from "@hoox/domain";
import {
  createResourceFilesystemCapabilityCodec,
  HistoryFileLibraryService,
  ResourceAttachmentResolver,
  type ResourceUploadBlobWriter,
  ResourceUploadService,
} from "@hoox/resource";
import { expect } from "vitest";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../../runtime-ts/apps/api/src/capabilities.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
import { PgModelWireTraceReadRepository } from "../../runtime-ts/packages/persistence/src/model-wire-trace-read.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import { PgClientToolResults } from "../../runtime-ts/packages/persistence/src/pg-client-tool-calls.js";
import {
  PgArchiveThreadCommand,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgEvaluationAttachmentCommandHandler } from "../../runtime-ts/packages/persistence/src/pg-evaluation-attachment-proxy.js";
import { PgEvaluationCommand } from "../../runtime-ts/packages/persistence/src/pg-evaluation-command.js";
import { PgPlaygroundRepository } from "../../runtime-ts/packages/persistence/src/pg-playground.js";
import { PgResourceFilesystemCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-filesystem.js";
import { PgResourceCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-library.js";
import { PgResourceUploadRepository } from "../../runtime-ts/packages/persistence/src/pg-resource-upload.js";
import { PgRunDispatchCreation } from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import { PgThreadForkRepository } from "../../runtime-ts/packages/persistence/src/pg-team-collaboration.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgThreadInputRouting } from "../../runtime-ts/packages/persistence/src/pg-thread-input.js";
import { PgThreadSearchRepository } from "../../runtime-ts/packages/persistence/src/pg-thread-search.js";
import { PgTeamRuntimeAccess } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import { PgThreadContextReadRepository } from "../../runtime-ts/packages/persistence/src/thread-context.js";
import { PgThreadContinuityReadRepository } from "../../runtime-ts/packages/persistence/src/thread-continuity.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
  seedStableBlob,
} from "./tenant-isolation-fixture.js";

export type Actor = { authorization: string; endUser?: string };
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const keyScopes = [
  "threads:read",
  "threads:create",
  "runs:read",
  "runs:create",
  "tool-results:submit",
  "end-users:represent",
] as const;

/**
 * 在隔离数据库上装配接近生产的 API 应用：Thread、Run、文件、历史、SSE 等端口
 * 全部走运行角色连接的真实 PostgreSQL，只有对象存储字节由内存替身承载。
 */
export async function createHttpIsolation(): Promise<HttpIsolation> {
  const database = await createIsolationDatabase();
  try {
    return await assemble(database);
  } catch (error) {
    await database.close();
    throw error;
  }
}

async function assemble(database: Awaited<ReturnType<typeof createIsolationDatabase>>) {
  const tenants = await seedIsolationTenants(database);
  const { runtime, admin } = database;
  const objectBodies = new Map<string, Uint8Array>();
  const deliveryUrl = "https://objects.example.invalid/isolation-delivery";
  const unused = async () => {
    throw new Error("未配置此对象存储操作");
  };
  const blobs: BlobStore = {
    putStaging: unused,
    promote: unused,
    head: unused,
    async *read(scope, blob) {
      yield await blobs.getBytes(scope, blob);
    },
    deleteStaging: unused,
    async getBytes(scope, blob) {
      if (blob.kind !== "stable") throw new Error("测试对象尚未提交");
      const bytes = objectBodies.get(`${scope.tenantId}/${blob.physicalObjectKey}`);
      if (!bytes) throw new Error("测试对象不存在");
      return bytes;
    },
    presignDownload: async () => deliveryUrl,
  };

  async function persistBlob<Purpose extends "resource" | "trace">(
    input: Parameters<typeof seedStableBlob>[1],
    purpose: Purpose,
  ) {
    const seeded = await seedStableBlob(admin, input, purpose);
    objectBodies.set(`${input.tenantId}/${seeded.object.physicalObjectKey}`, input.body.slice());
    return seeded;
  }

  const writer: ResourceUploadBlobWriter = {
    persist: (input) => persistBlob(input, "resource"),
  };

  const filesystem = new PgResourceFilesystemCatalog(runtime);
  const clock = { now: currentTime };
  const app: ReturnType<typeof createApiApp> = createApiApp(
    {
      auth: {
        resolve: async (request) => tenants.identities.get(request.authorization ?? ""),
      },
      repositories: tenants.core,
      agentDefinitions: new PgAgentDefinitionRepository(runtime),
      playground: new PgPlaygroundRepository(runtime),
      evaluationCommand: new PgEvaluationCommand(runtime),
      evaluationAttachmentCommand: new PgEvaluationAttachmentCommandHandler(runtime, {
        copyFromSource: unused,
        readProtectedCopy: unused,
        deleteProtectedCopy: unused,
        fenceProtectedCopy: unused,
      }),
      apiKeys: new PgApiKeyRepository(runtime),
      clientToolResults: new PgClientToolResults(runtime),
      experience: new PgRunExperienceReadRepository(runtime),
      modelWireTraces: new PgModelWireTraceReadRepository(runtime),
      blobs,
      resourceUploads: new ResourceUploadService(writer, new PgResourceUploadRepository(runtime), {
        maxBytes: 16 * 1024 * 1024,
        now: () => isoTimestamp(new Date().toISOString()),
      }),
      resourceAttachments: new ResourceAttachmentResolver(new PgResourceCatalog(runtime)),
      historyFiles: new HistoryFileLibraryService(filesystem),
      resourceFilesystem: {
        catalog: filesystem,
        threadAttachments: filesystem,
        history: filesystem,
        resolveCloudDownload: (input) => filesystem.resolveCloudDownload(input),
        capabilities: createResourceFilesystemCapabilityCodec({ secret: randomBytes(32) }),
      },
      teamCollaboration: tenants.teams,
      teamInvitations: tenants.invitations,
      teamEmailInvitations: { configured: async () => true, repository: tenants.invitations },
      teamRuntimeAccess: new PgTeamRuntimeAccess(runtime),
      threadForks: new PgThreadForkRepository(runtime),
      threadSearch: new PgThreadSearchRepository(runtime, tenants.teams),
      threadContext: new PgThreadContextReadRepository(runtime, blobs),
      threadContinuity: new PgThreadContinuityReadRepository(runtime),
      createCapability: createApiCreateCapability({
        threadCreation: new PgThreadCreation(runtime),
        enqueueOutbox: new PgRunDispatchCreation(runtime),
        threadInputs: new PgThreadInputRouting(runtime, { historyFilesystemEnabled: true }),
      }),
      archiveThread: new PgArchiveThreadCommand(runtime),
      renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
      cursorCodec: createThreadCursorCodec({
        activeKid: "isolation",
        keys: [{ kid: "isolation", secret: randomBytes(32).toString("base64url") }],
        clock,
        ttlMilliseconds: 60_000,
        maximumTtlMilliseconds: 60_000,
      }),
      readiness: { probe: async () => undefined },
      clock,
      ids: {
        thread: () => threadId(`thread_${randomUUID()}`),
        run: () => runId(`run_${randomUUID()}`),
        workspace: () => workspaceId(`workspace_${randomUUID()}`),
      },
    },
    { logger: false },
  );

  /** 为一方创建带创建与读取全部权限的 Key，并与夹具里原有的只读 Key 区分。 */
  async function createKey(side: typeof tenants.a, name: string, scopes: readonly string[]) {
    const token = createApiKeyToken();
    const record = await new PgApiKeyRepository(admin).create({
      scope: side.owner.scope,
      createdBy: side.owner.user.id,
      keyHash: hashApiKey(token),
      prefix: token.slice(0, 12),
      name,
      scopes: scopes.map(apiKeyScope),
      now: currentTime(),
    });
    return { token, id: record.id, authorization: `Bearer ${token}` };
  }
  const full = {
    a: await createKey(tenants.a, "隔离全权限 a", keyScopes),
    b: await createKey(tenants.b, "隔离全权限 b", keyScopes),
  };

  function request(
    actor: Actor,
    method: Method,
    url: string,
    payload?: object | Buffer,
    options: { tenantId?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    return app.inject({
      method,
      url,
      headers: {
        authorization: actor.authorization,
        ...(actor.endUser === undefined ? {} : { "hoox-end-user": actor.endUser }),
        "idempotency-key": randomUUID(),
        ...(options.tenantId === undefined ? {} : { "x-tenant-id": options.tenantId }),
        ...options.headers,
      },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  function ok<T>(response: Response, status = 200) {
    expect(response.statusCode, response.body.slice(0, 300)).toBe(status);
    return response.json<{ data: T }>().data;
  }

  /** 拒绝类响应必须是约定的状态码，并带统一错误信封，不得夹带资源内容。 */
  function refuse(response: Response, statuses: readonly number[] = [404]) {
    expect(statuses, response.body.slice(0, 300)).toContain(response.statusCode);
    expect(response.json<{ error?: { code: string } }>().error?.code).toBeTruthy();
  }

  async function snapshot(tables: readonly string[]) {
    const rows: string[][] = [];
    for (const table of tables) {
      const result = await admin.query<{ value: string }>(
        `SELECT to_jsonb(row)::text AS value FROM ${table} AS row ORDER BY value`,
      );
      rows.push(result.rows.map(({ value }) => value));
    }
    return digestCanonical(rows);
  }

  /** 写操作被拒后，所列表的全部行逐字不变。 */
  async function unchanged(
    tables: readonly string[],
    send: () => Promise<Response>,
    statuses: readonly number[] = [404],
  ) {
    const before = await snapshot(tables);
    refuse(await send(), statuses);
    expect(await snapshot(tables)).toBe(before);
  }

  /** 上传一个小文件，返回资源与版本；需 runs:create 权限。 */
  async function upload(actor: Actor, name: string, body: Buffer, tenantId?: string) {
    const response = await request(actor, "POST", "/v1/resources/uploads", body, {
      ...(tenantId === undefined ? {} : { tenantId }),
      headers: {
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent(name),
        "x-file-media-type": "image/png",
      },
    });
    return ok<{ resourceId: string; versionId: string }>(response);
  }

  /** 用 admin 角色造一个已到达终态外的运行事件序列，供事件读取与 SSE 对照。 */
  async function seedEvents(conversation: {
    thread: { id: string; tenantId: string };
    run: { id: string };
  }) {
    const attempt = `attempt_${conversation.run.id}`;
    const tenant = conversation.thread.tenantId;
    await admin.query(
      `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,
         initial_projection,initial_projection_digest)
       SELECT r.tenant_id,r.id,r.thread_id,w.id,r.id,'隔离测试','{}'::jsonb,$3
         FROM runs r JOIN workspaces w ON w.tenant_id=r.tenant_id AND w.thread_id=r.thread_id
        WHERE r.tenant_id=$1 AND r.id=$2
       ON CONFLICT DO NOTHING`,
      [tenant, conversation.run.id, "a".repeat(64)],
    );
    await admin.query(
      `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage)
       SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'running','model_execution_started'
         FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2
       ON CONFLICT DO NOTHING`,
      [tenant, conversation.run.id, attempt],
    );
    for (const sequence of [0, 1]) {
      await admin.query(
        "INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload) VALUES($1,$2,$3,1,'agent_event',$4) ON CONFLICT DO NOTHING",
        [tenant, attempt, sequence, { type: "message.delta", text: `事件 ${tenant}` }],
      );
    }
    return attempt;
  }

  async function seedWireTrace(conversation: Parameters<typeof seedEvents>[0]) {
    const attempt = await seedEvents(conversation);
    const tenantId = conversation.thread.tenantId;
    const body = Buffer.from(`隔离诊断 ${conversation.run.id}`);
    const digest = createHash("sha256").update(body).digest("hex");
    const { referenceId } = await persistBlob(
      { tenantId, sha256: digest, mediaType: "application/octet-stream", body },
      "trace",
    );
    await admin.query(
      `INSERT INTO model_wire_trace_records(
         tenant_id,thread_id,run_id,attempt_id,workspace_id,root_run_id,model_turn,transport_attempt,part,
         command_digest,blob_operation_id,capture_status,persistence_status,sha256,size,
         blob_reference_id,blob_state,blob_purpose,blob_lifecycle_id,blob_incarnation_id,physical_object_key,expires_at)
       SELECT attempt.tenant_id,attempt.thread_id,attempt.run_id,attempt.attempt_id,attempt.workspace_id,
              attempt.root_run_id,0,0,'request',$4,reference.operation_id,'complete','stored',
              reference.sha256,reference.size,reference.reference_id,reference.state,reference.purpose,
              reference.lifecycle_id,reference.incarnation_id,reference.physical_object_key,
              clock_timestamp()+interval '1 day'
         FROM execution_attempts attempt JOIN blob_references reference USING (tenant_id)
        WHERE attempt.tenant_id=$1 AND attempt.attempt_id=$2 AND reference.reference_id=$3`,
      [tenantId, attempt, referenceId, digest],
    );
    return { attempt, body };
  }

  async function close() {
    try {
      await app.close();
    } finally {
      await database.close();
    }
  }

  return {
    database,
    tenants,
    listen: () => app.listen({ host: "127.0.0.1", port: 0 }),
    deliveryUrl,
    full,
    request,
    ok,
    refuse,
    snapshot,
    unchanged,
    upload,
    seedEvents,
    seedWireTrace,
    createKey,
    close,
  };
}

interface Response {
  statusCode: number;
  body: string;
  rawPayload: Buffer;
  json<Value>(): Value;
}

export type HttpIsolation = Awaited<ReturnType<typeof assemble>>;
