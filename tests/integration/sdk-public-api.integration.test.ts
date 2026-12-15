import { randomBytes, randomUUID } from "node:crypto";
import {
  apiKeyScope,
  createPersonalTenant,
  createUser,
  isoTimestamp,
  membershipId,
  resourceId,
  resourceVersionId,
  runId,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import {
  createResourceFilesystemCapabilityCodec,
  ResourceAttachmentResolver,
  type ResourceUploadBlobWriter,
  ResourceUploadService,
} from "@hoox/resource";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../../runtime-ts/apps/api/src/capabilities.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import { RuntimeApi } from "../../runtime-ts/apps/web/src/api.js";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import { PgPublicBrandingRepository } from "../../runtime-ts/packages/persistence/src/pg-branding.js";
import { PgClientToolResults } from "../../runtime-ts/packages/persistence/src/pg-client-tool-calls.js";
import {
  PgArchiveThreadCommand,
  PgCoreRepositories,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgResourceFilesystemCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-filesystem.js";
import { PgResourceCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-library.js";
import { PgResourceUploadRepository } from "../../runtime-ts/packages/persistence/src/pg-resource-upload.js";
import { PgRunDispatchCreation } from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import {
  PgRunEventWakeListener,
  RUN_EVENT_WAKE_CHANNEL,
  runEventWakeKey,
} from "../../runtime-ts/packages/persistence/src/pg-run-event-wake.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import { PgThreadInputRouting } from "../../runtime-ts/packages/persistence/src/pg-thread-input.js";
import { PgPublicUserAppRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import { readUserAppFeatures } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";

import {
  createPostgresPool,
  type Pool,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import { ClientTools, HooxClient } from "../../runtime-ts/packages/sdk/src/index.js";

const suffix = `${process.pid}_${randomBytes(5).toString("hex")}`;
const schema = `it_sdk_${suffix}`;
const roles = {
  runtimeRole: `it_sdk_rt_${suffix}`,
  migratorRole: `it_sdk_mg_${suffix}`,
  skillPublisherRole: `it_sdk_sp_${suffix}`,
  workerCoordinatorRole: `it_sdk_wc_${suffix}`,
  teamCoordinatorRole: `it_sdk_tc_${suffix}`,
  adminControlRole: `it_sdk_ac_${suffix}`,
};
const createdRoles: string[] = [];
const pools: Pool[] = [];
let admin: Pool;
let runtime: Pool;
let eventWake: PgRunEventWakeListener | undefined;
let schemaCreated = false;
let app: ReturnType<typeof createApiApp> | undefined;
let origin: string;
let apiKey: string;
let otherTenantKey: string;
let filesystem: PgResourceFilesystemCatalog;
const objectBodies = new Map<string, Uint8Array>();
const deliveryUrl = "https://objects.example.invalid/test-delivery";
const unusedBlobOperation = async () => {
  throw new Error("未配置此对象存储操作");
};
const blobs: BlobStore = {
  putStaging: unusedBlobOperation,
  promote: unusedBlobOperation,
  head: unusedBlobOperation,
  async *read(scope, blob) {
    yield await blobs.getBytes(scope, blob);
  },
  deleteStaging: unusedBlobOperation,
  async getBytes(scope, blob) {
    if (blob.kind !== "stable") throw new Error("测试对象尚未提交");
    const bytes = objectBodies.get(`${scope.tenantId}/${blob.physicalObjectKey}`);
    if (!bytes) throw new Error("测试对象不存在");
    return bytes;
  },
  presignDownload: async () => deliveryUrl,
};

// 只替换对象存储写入与签名；资源版本提交、Run 受理、Thread 文件路径授权使用真实 PostgreSQL。
const uploads: ResourceUploadBlobWriter = {
  async persist({ tenantId, sha256, mediaType, body }) {
    const id = randomUUID();
    const incarnationId = randomUUID();
    const physicalObjectKey = `sdk-integration/${id}`;
    const object = {
      tenantId,
      purpose: "resource" as const,
      sha256,
      size: body.byteLength,
      mediaType,
      incarnationId,
      physicalObjectKey,
    };
    await withTransaction(admin, async (client) => {
      await client.query(
        `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id)
        VALUES($1,$2,'resource',$3,$4,'active',$5)`,
        [tenantId, id, sha256, object.size, incarnationId],
      );
      await client.query(
        `INSERT INTO blob_incarnations(tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state)
        VALUES($1,$2,'resource',$3,$4,$5,$6,'active')`,
        [tenantId, id, sha256, object.size, incarnationId, physicalObjectKey],
      );
      await client.query(
        `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
        VALUES($1,$2,'completed',1,'{}'::jsonb)`,
        [tenantId, id],
      );
      await client.query(
        `INSERT INTO blob_references(tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
        staging_upload_id,lifecycle_id,incarnation_id,physical_object_key)
        VALUES($1,$2,$2,'stable','resource',$3,$4,$5,$2,$2::text::uuid,$6,$7)`,
        [tenantId, id, sha256, object.size, mediaType, incarnationId, physicalObjectKey],
      );
    });
    objectBodies.set(`${tenantId}/${physicalObjectKey}`, body.slice());
    return { referenceId: id, object };
  },
};

beforeAll(async () => {
  const bootstrap = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrap) throw new Error("SDK 集成测试需要 DATABASE_BOOTSTRAP_URL，且必须使用隔离数据库");
  const base = new URL(bootstrap);
  const database = base.pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/u.test(database)) throw new Error("测试数据库名称无效");
  admin = createPostgresPool({ connectionString: bootstrap, schema, maxConnections: 2 });
  let runtimeConnectionString = "";
  for (const role of Object.values(roles)) {
    const password = randomBytes(24).toString("hex");
    await admin.query(
      `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
    );
    createdRoles.push(role);
    await admin.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
    const url = new URL(bootstrap);
    url.username = role;
    url.password = password;
    if (role === roles.runtimeRole) runtimeConnectionString = url.href;
    const pool = createPostgresPool({ connectionString: url.href, schema, maxConnections: 4 });
    pools.push(pool);
  }
  await admin.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
  schemaCreated = true;
  const migrator = pools[1];
  if (!migrator || !pools[0]) throw new Error("隔离数据库角色未初始化");
  runtime = pools[0];
  await withTransaction(admin, (client) => bootstrapEvaluationRole(client, roles.runtimeRole));
  await migrateUp(migrator, { ...roles, schema });
  const repositories = new PgCoreRepositories(runtime);
  async function createIntegrationKey(label: string) {
    const now = isoTimestamp(new Date().toISOString());
    const owner = createUser(userId(`sdk_owner_${suffix}_${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`sdk_tenant_${suffix}_${label}`),
      ownerMembershipId: membershipId(`sdk_member_${suffix}_${label}`),
      owner,
      createdAt: now,
    });
    await repositories.tenants.createPersonal({
      user: owner,
      tenant: personal.tenant,
      membership: personal.ownerMembership,
    });
    const token = createApiKeyToken();
    await new PgApiKeyRepository(admin).create({
      scope: { tenantId: personal.tenant.id, userId: owner.id },
      createdBy: owner.id,
      keyHash: hashApiKey(token),
      prefix: token.slice(0, 12),
      name: "SDK 集成测试",
      scopes: [
        "threads:read",
        "threads:create",
        "runs:read",
        "runs:create",
        "tool-results:submit",
        "end-users:represent",
      ].map(apiKeyScope),
      now,
    });
    return token;
  }
  apiKey = await createIntegrationKey("primary");
  otherTenantKey = await createIntegrationKey("other");
  filesystem = new PgResourceFilesystemCatalog(runtime);
  eventWake = new PgRunEventWakeListener(
    createPostgresPool({ connectionString: runtimeConnectionString, schema, maxConnections: 1 }),
  );
  app = createApiApp(
    {
      auth: { resolve: async () => undefined },
      repositories,
      publicUserApp: new PgPublicUserAppRepository(runtime),
      publicBranding: new PgPublicBrandingRepository(runtime),
      readUserAppFeaturePolicy: () => readUserAppFeatures(runtime),
      apiKeys: new PgApiKeyRepository(runtime),
      clientToolResults: new PgClientToolResults(runtime),
      experience: new PgRunExperienceReadRepository(runtime, eventWake),
      blobs,
      resourceUploads: new ResourceUploadService(uploads, new PgResourceUploadRepository(runtime), {
        maxBytes: 16 * 1024 * 1024,
        now: () => isoTimestamp(new Date().toISOString()),
      }),
      resourceAttachments: new ResourceAttachmentResolver(new PgResourceCatalog(runtime)),
      resourceFilesystem: {
        catalog: filesystem,
        threadAttachments: filesystem,
        capabilities: createResourceFilesystemCapabilityCodec({ secret: randomBytes(32) }),
      },
      createCapability: createApiCreateCapability({
        threadCreation: new PgThreadCreation(runtime),
        enqueueOutbox: new PgRunDispatchCreation(runtime),
        threadInputs: new PgThreadInputRouting(runtime),
      }),
      archiveThread: new PgArchiveThreadCommand(runtime),
      renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
      cursorCodec: createThreadCursorCodec({
        activeKid: "sdk-test",
        keys: [{ kid: "sdk-test", secret: randomBytes(32).toString("base64url") }],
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
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await eventWake?.close();
  await Promise.all(pools.map((pool) => pool.end()));
  if (!admin) return;
  if (!schema.startsWith(`it_sdk_${process.pid}_`)) throw new Error("拒绝清理非本测试的资源");
  if (schemaCreated) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
  for (const role of createdRoles.reverse()) {
    await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
  }
  await admin.end();
});

// 只控制 Worker 的持久事件输入；HTTP 鉴权、终端用户映射、SSE 与工具结果提交均走真实实现。
async function waitingRun(
  thread: { id: string; tenantId: string },
  run: { id: string },
  count: number,
) {
  const attempt = `attempt_${randomUUID()}`;
  const callId = `call_${randomUUID()}`;
  const action = {
    threadId: thread.id,
    runId: run.id,
    callId,
    toolName: "lookup",
    arguments: { city: "上海" },
    deadline: new Date(Date.now() + 60_000).toISOString(),
  };
  await admin.query("UPDATE runs SET status='waiting' WHERE tenant_id=$1 AND id=$2", [
    thread.tenantId,
    run.id,
  ]);
  await admin.query(
    `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,model_execution_started,finished_at)
    SELECT tenant_id,$3,run_id,thread_id,workspace_id,root_run_id,'waiting','model_execution_started',true,clock_timestamp() FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2`,
    [thread.tenantId, run.id, attempt],
  );
  await admin.query(
    "INSERT INTO effect_invocations(tenant_id,attempt_id,call_id,tool_name) VALUES($1,$2,$3,'lookup')",
    [thread.tenantId, attempt, callId],
  );
  await admin.query(
    `INSERT INTO client_tool_calls(tenant_id,run_id,thread_id,attempt_id,call_id,tool_name,arguments,deadline) VALUES($1,$2,$3,$4,$5,'lookup',$6,$7)`,
    [thread.tenantId, run.id, thread.id, attempt, callId, action.arguments, action.deadline],
  );
  for (let sequence = 0; sequence <= count; sequence += 1) {
    await admin.query(
      "INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload) VALUES($1,$2,$3,1,$4,$5)",
      [
        thread.tenantId,
        attempt,
        sequence,
        sequence === count ? "run_waiting" : "agent_event",
        sequence === count ? action : { type: "message.delta", text: "消息" },
      ],
    );
  }
  return { attempt, callId };
}

describe("SDK 与本地公开 API / PostgreSQL", () => {
  it("Web 读取真实独立公开开关和绑定，并按实际分页、SSE 信封消费事件", async () => {
    const endUser = "Customer:Web";
    const client = new HooxClient({ baseUrl: origin, apiKey, endUser });
    const api = new RuntimeApi((input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.has("Authorization")) headers.set("Hoox-End-User", endUser);
      return fetch(input, { ...init, headers });
    }, origin);
    api.setAccessToken(apiKey);
    await expect(api.getPublicUserApp()).resolves.toMatchObject({
      status: "enabled",
      agent: { id: "agent_default", suggestedQuestions: [] },
    });
    await expect(api.getPublicUserAppFeatures()).resolves.toEqual({
      status: "ready",
      features: {
        teams: false,
        personalization: false,
        cloudDrive: false,
        scheduledTasks: false,
        skillCenter: false,
      },
    });
    const branding = await fetch(`${origin}/v1/public/branding`);
    expect(branding.status).toBe(200);
    expect(await branding.json()).toMatchObject({ data: { hiddenModules: [] } });

    const thread = await client.createThread(
      { title: "Web 事件信封" },
      { idempotencyKey: "web-events-thread" },
    );
    const run = await client.createRun(
      thread.id,
      { input: "检查事件" },
      { idempotencyKey: "web-events-run" },
    );
    const { attempt } = await waitingRun(thread, run, 1);
    const payload = { type: "provider.internal", detail: null };
    await admin.query(
      "UPDATE run_events SET payload=$3 WHERE tenant_id=$1 AND attempt_id=$2 AND sequence=0",
      [thread.tenantId, attempt, payload],
    );
    const page = await api.listEvents(thread.id, run.id);
    expect(page.items[0]).toEqual({
      eventId: `${attempt}-0`,
      sequence: 0,
      kind: "agent_event",
      type: "agent_event",
      payload,
      occurredAt: expect.any(String),
    });
    expect(page.items[1]).toMatchObject({ type: "requires_action" });
    const frames: Array<typeof page> = [];
    await expect(
      api.streamEvents(
        thread.id,
        run.id,
        { after: -1, attemptId: undefined },
        AbortSignal.timeout(5_000),
        (frame) => frames.push(frame),
      ),
    ).resolves.toBe("settled");
    expect(frames).toEqual([page]);
  });

  it.each(["credential", "membership"])("SSE 在 %s 撤销后停止投递", async (revocation) => {
    const endUser = `Customer:Revoked-${revocation}`;
    const client = new HooxClient({ baseUrl: origin, apiKey, endUser });
    const options = () => ({ idempotencyKey: randomUUID() });
    const thread = await client.createThread({ title: "撤销事件读取" }, options());
    const otherThread = await client.createThread({ title: "另一条对话" }, options());
    const run = await client.createRun(thread.id, { input: "订阅事件" }, options());
    const { attempt } = await waitingRun(thread, run, 1);
    await admin.query("UPDATE runs SET status='running' WHERE tenant_id=$1 AND id=$2", [
      thread.tenantId,
      run.id,
    ]);
    const headers = { Authorization: `Bearer ${apiKey}`, "Hoox-End-User": endUser };
    const endpoint = (id: string) => `${origin}/v1/threads/${id}/runs/${run.id}/events/stream`;
    const wrongThread = await fetch(endpoint(otherThread.id), { headers });
    expect(wrongThread.status).toBe(404);
    await wrongThread.body?.cancel();
    const otherTenant = await fetch(endpoint(thread.id), {
      headers: { ...headers, Authorization: `Bearer ${otherTenantKey}` },
    });
    expect(otherTenant.status).toBe(404);
    await otherTenant.body?.cancel();
    const response = await fetch(endpoint(thread.id), {
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("缺少事件流");
    const decoder = new TextDecoder();
    try {
      let first = "";
      while (!first.includes("\n\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("未收到首帧");
        first += decoder.decode(value, { stream: true });
      }
      expect(first).toContain(`${attempt}-`);
      if (revocation === "credential") {
        await admin.query("UPDATE api_keys SET revoked_at=clock_timestamp() WHERE key_hash=$1", [
          hashApiKey(apiKey),
        ]);
      } else {
        await admin.query("UPDATE memberships SET status='revoked' WHERE tenant_id=$1", [
          thread.tenantId,
        ]);
      }
      await admin.query(
        `WITH inserted AS (
           INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
           VALUES($1,$2,99,1,'agent_event',$3) RETURNING sequence
         )
         SELECT pg_notify($4,$5) FROM inserted`,
        [
          thread.tenantId,
          attempt,
          { type: "message.delta", delta: "撤销之后" },
          RUN_EVENT_WAKE_CHANNEL,
          runEventWakeKey(thread.tenantId, run.id),
        ],
      );
      // 服务端在通知唤醒后的补读遇到撤销时立即关闭 HTTP 流，不投递撤销后的事件。
      const tail = await reader.read().catch((error: unknown) => {
        if (!(error instanceof TypeError)) throw error;
        return { done: true };
      });
      expect(tail.done).toBe(true);
    } finally {
      await reader.cancel().catch(() => undefined);
      if (revocation === "credential") {
        await admin.query("UPDATE api_keys SET revoked_at=NULL WHERE key_hash=$1", [
          hashApiKey(apiKey),
        ]);
      }
    }
  });

  it.each([false, true])(
    "创建 Thread → 流式 Run → 工具回传 → 完成（断线=%s）",
    async (disconnect) => {
      let interrupted = false;
      const cursors: (string | null)[] = [];
      let run: { id: string };
      let thread: { id: string; tenantId: string };
      let attempt: string;
      const fetcher: typeof fetch = async (input, init) => {
        const response = await fetch(input, init);
        if (String(input).endsWith("/tool-results") && response.ok) {
          const result = await admin.query(
            "SELECT outcome,response_text FROM client_tool_calls WHERE tenant_id=$1 AND run_id=$2",
            [thread.tenantId, run.id],
          );
          expect(result.rows).toEqual([{ outcome: "succeeded", response_text: "上海：晴" }]);
          await admin.query("UPDATE runs SET status='succeeded' WHERE tenant_id=$1 AND id=$2", [
            thread.tenantId,
            run.id,
          ]);
          await admin.query(
            "INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload) VALUES($1,$2,36,1,'agent_event',$3)",
            [thread.tenantId, attempt, { type: "message.completed", text: "完成" }],
          );
        }
        if (!String(input).includes("/events/stream")) return response;
        cursors.push(new Headers(init?.headers).get("Last-Event-ID"));
        if (!disconnect || interrupted || !response.body) return response;
        interrupted = true;
        const reader = response.body.getReader();
        let text = "";
        const decoder = new TextDecoder();
        while (!text.includes("\n\n")) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value, { stream: true });
        }
        await reader.cancel();
        return new Response(text.slice(0, text.indexOf("\n\n") + 2), { headers: response.headers });
      };
      const client = new HooxClient({
        baseUrl: origin,
        apiKey,
        endUser: "Customer:SDK",
        fetch: fetcher,
      });
      thread = await client.createThread(
        { title: "SDK 流式对话" },
        { idempotencyKey: `thread-${randomUUID()}` },
      );
      run = await client.createRun(
        thread.id,
        { input: "查询上海天气" },
        { idempotencyKey: `run-${randomUUID()}` },
      );
      const fixture = await waitingRun(thread, run, disconnect ? 35 : 0);
      attempt = fixture.attempt;
      let executions = 0;
      const tools = new ClientTools().register("lookup", (args) => {
        expect(args).toEqual({ city: "上海" });
        executions += 1;
        return "上海：晴";
      });
      const ids: string[] = [];
      for await (const event of tools.stream(client, thread.id, run.id, {
        retry: { initialDelayMs: 1, maxDelayMs: 5 },
        signal: AbortSignal.timeout(15_000),
      })) {
        if (event.event === "run-events")
          ids.push(...event.data.page.items.map((item) => item.eventId));
      }
      expect(executions).toBe(1);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(disconnect ? 37 : 2);
      if (disconnect) expect(cursors).toContain(`${attempt}-31`);
      expect((await client.getRun(thread.id, run.id)).status).toBe("succeeded");
      const other = new HooxClient({ baseUrl: origin, apiKey, endUser: "Customer:Other" });
      await expect(other.getThread(thread.id)).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
    },
  );
});

it("公开 API 上传、附件入轮和交付下载遵守身份边界及关闭云盘后的 Thread 范围", async () => {
  const client = new HooxClient({ baseUrl: origin, apiKey, endUser: "Files:A" });
  const otherUser = new HooxClient({ baseUrl: origin, apiKey, endUser: "Files:B" });
  const otherTenant = new HooxClient({
    baseUrl: origin,
    apiKey: otherTenantKey,
    endUser: "Files:A",
  });
  const newThread = (sdk: HooxClient) =>
    sdk.createThread({ title: "文件对话" }, { idempotencyKey: randomUUID() });
  const thread = await newThread(client);
  const bytes = new TextEncoder().encode("名称,销量\n合成数据,2\n");
  await admin.query("UPDATE user_app_feature_settings SET cloud_drive=false");
  try {
    const {
      resourceId: id,
      versionId: version,
      path,
    } = await client.uploadResource(
      { name: "销量.csv", mediaType: "text/csv", bytes },
      { idempotencyKey: randomUUID() },
    );
    const attachment = { resourceId: id, versionId: version };
    const payload = { input: "", attachments: [attachment] };
    const request = { idempotencyKey: randomUUID() };
    await expect(
      client.createRun(thread.id, { input: "", attachments: [] }, request),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.createRun(thread.id, { ...payload, attachments: [attachment, attachment] }, request),
    ).rejects.toMatchObject({ status: 400 });
    for (const outsider of [otherUser, otherTenant]) {
      const ownThread = await newThread(outsider);
      await expect(outsider.createRun(ownThread.id, payload, request)).rejects.toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
      await expect(outsider.downloadThreadAttachment(thread.id, id, version)).rejects.toMatchObject(
        { status: 404 },
      );
    }
    const competingThread = await newThread(client);
    const competingUpload = await client.uploadResource(
      {
        name: "竞争.csv",
        mediaType: "text/csv",
        bytes: new TextEncoder().encode("名称,销量\n竞争用数据,3\n"),
      },
      { idempotencyKey: randomUUID() },
    );
    await expect(
      client.createRun(
        thread.id,
        { input: "", attachments: [{ resourceId: id, versionId: competingUpload.versionId }] },
        request,
      ),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    const [run, replay] = await Promise.all([
      client.createRun(thread.id, payload, request),
      client.createRun(thread.id, payload, request),
    ]);
    expect(replay).toEqual(run);
    await expect(client.createRun(thread.id, { input: "分析销量" }, request)).rejects.toMatchObject(
      { status: 409 },
    );
    await expect(
      client.createRun(competingThread.id, payload, { idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ status: 403, code: "FEATURE_DISABLED" });
    const {
      rows: [receipt],
    } = await admin.query(
      "SELECT input_text,input_attachments FROM thread_input_receipts WHERE tenant_id=$1 AND queued_run_id=$2",
      [thread.tenantId, run.id],
    );
    expect(receipt?.input_text).toContain(path);
    expect(receipt?.input_attachments).toEqual({ [id]: { [version]: 0 } });
    const competingClaims = await Promise.allSettled(
      [thread, competingThread].map(({ id }) =>
        client.createRun(
          id,
          {
            input: "",
            attachments: [
              { resourceId: competingUpload.resourceId, versionId: competingUpload.versionId },
            ],
          },
          { idempotencyKey: randomUUID() },
        ),
      ),
    );
    expect(competingClaims.filter((claim) => claim.status === "fulfilled")).toHaveLength(1);
    expect(competingClaims.find((claim) => claim.status === "rejected")).toMatchObject({
      reason: { status: 403, code: "FEATURE_DISABLED" },
    });
    const file = await filesystem.resolveCurrentThreadFile({
      tenantId: tenantId(thread.tenantId),
      threadId: thread.id,
      resourceId: resourceId(id),
      versionId: resourceVersionId(version),
    });
    expect(file).toMatchObject({ ...attachment, path });
    if (!file) throw new Error("Worker 无法解析当前 Thread 的附件");
    await expect(
      blobs.getBytes({ tenantId: thread.tenantId }, { ...file.object, kind: "stable" }),
    ).resolves.toEqual(bytes);
    await expect(client.downloadThreadAttachment(thread.id, id, version)).resolves.toMatchObject({
      url: deliveryUrl,
    });

    // 用合成 Worker 终态与发布事实验证公开交付路由；不调用外部模型或沙箱供应商。
    const { attempt } = await waitingRun(thread, run, 0);
    const artifactId = `artifact_${randomUUID()}`;
    const result = await client.uploadResource(
      { name: "结果.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("销量：2") },
      { idempotencyKey: randomUUID() },
    );
    await admin.query(
      "INSERT INTO artifact_deliverable_declarations(tenant_id,run_id,deliverable_key,name,requirement) VALUES($1,$2,'result',$3,'optional')",
      [thread.tenantId, run.id, result.name],
    );
    await admin.query(
      `INSERT INTO artifact_publications(tenant_id,id,thread_id,run_id,attempt_id,workspace_id,root_run_id,resource_id,resource_version_id,name,purpose,deliverable_key,blob_reference_id,blob_purpose,blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size)
      SELECT execution.tenant_id,$3,execution.thread_id,execution.run_id,$4,execution.workspace_id,execution.root_run_id,version.resource_id,version.id,$6,'deliverable','result',ref.reference_id,ref.purpose,ref.lifecycle_id,ref.incarnation_id,ref.physical_object_key,ref.sha256,ref.media_type,ref.size
        FROM run_execution_inputs execution JOIN resource_versions version ON version.tenant_id=execution.tenant_id AND version.id=$5
        JOIN blob_references ref ON ref.tenant_id=version.tenant_id AND ref.reference_id=version.blob_reference_id
       WHERE execution.tenant_id=$1 AND execution.run_id=$2`,
      [thread.tenantId, run.id, artifactId, attempt, result.versionId, result.name],
    );
    await expect(client.listArtifacts(thread.id, run.id)).resolves.toEqual({ items: [] });
    await admin.query(
      "INSERT INTO artifact_publication_settlements(tenant_id,artifact_id,target) VALUES($1,$2,'published')",
      [thread.tenantId, artifactId],
    );
    await expect(client.listArtifacts(thread.id, run.id)).resolves.toMatchObject({
      items: [{ id: artifactId, name: result.name }],
    });
    await expect(client.downloadArtifact(thread.id, run.id, artifactId)).resolves.toMatchObject({
      url: deliveryUrl,
    });
    expect(
      new TextDecoder().decode(await client.readArtifactContent(thread.id, run.id, artifactId)),
    ).toBe("销量：2");
    for (const outsider of [otherUser, otherTenant]) {
      await expect(outsider.listArtifacts(thread.id, run.id)).rejects.toMatchObject({
        status: 404,
      });
      await expect(outsider.downloadArtifact(thread.id, run.id, artifactId)).rejects.toMatchObject({
        status: 404,
      });
    }
  } finally {
    await admin.query("UPDATE user_app_feature_settings SET cloud_drive=true");
  }
});
