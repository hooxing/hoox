import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import {
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  digestCanonical,
  isoTimestamp,
  membershipId,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import type { ExecutionFence, ExecutionScope, RuntimeMutation } from "@hoox/run-contracts";
import { runtimeMutationDigest } from "@hoox/run-contracts/mutation-protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  createArtifactExecutionAuthorizationAuthority,
  PgSimpleDeliveredFileRepository,
  SimpleArtifactDeliveryService,
} from "../../runtime-ts/packages/artifact/src/index.js";
import { cancelScopedRun } from "../../runtime-ts/packages/persistence/src/cancel-run.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgBlobLifecycleRepository } from "../../runtime-ts/packages/persistence/src/pg-blob-lifecycle.js";
import { PgCoreRepositories } from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { reconcileInterruptedRunHeads } from "../../runtime-ts/packages/persistence/src/pg-interrupted-run.js";
import {
  type PgClaimedRunDispatch,
  PgRunDispatchCreation,
  PgRunDispatchOutbox,
} from "../../runtime-ts/packages/persistence/src/pg-run-dispatch.js";
import { PgExecutionPersistence } from "../../runtime-ts/packages/persistence/src/pg-run-worker-state.js";
import { PgThreadCreation } from "../../runtime-ts/packages/persistence/src/pg-thread-creation.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { DurableResourceBlobWriter } from "../../runtime-ts/packages/persistence/src/resource-blob-persistence-adapter.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import {
  S3BlobStore,
  type S3PutObjectInput,
} from "../../runtime-ts/packages/persistence/src/s3-blob-store.js";
import { digestRunSkillSnapshot } from "../../runtime-ts/packages/skill/src/runtime.js";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const workerEntryPath = fileURLToPath(
  new URL("../../runtime-ts/apps/agent-worker/src/development-main.ts", import.meta.url),
);

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  const errors: unknown[] = [];
  while (cleanups.length > 0) {
    try {
      await cleanups.pop()?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "独立 Worker 测试资源清理失败");
});

class FatalWaitError extends Error {}

async function waitUntil<T>(
  description: string,
  check: () => Promise<T | undefined>,
  timeoutMs = 20_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      if (error instanceof FatalWaitError) throw error;
      lastError = error;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `等待条件超时（${description}）${lastError instanceof Error ? `：${lastError.message}` : ""}`,
  );
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

async function listenLoopback(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
): Promise<{ readonly server: Server; readonly origin: string }> {
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  let registered = false;
  try {
    await new Promise<void>((resolve, reject) =>
      server.once("error", reject).listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("无法分配回环端口");
    cleanups.push(close);
    registered = true;
    return { server, origin: `http://127.0.0.1:${address.port}` };
  } finally {
    if (!registered) await close();
  }
}

/** 轻量内存 S3 回环服务：满足 Worker 启动 readiness 与轨迹/Blob 持久化需求。 */
async function startLoopbackS3Server() {
  const objects = new Map<string, { readonly body: Buffer; readonly etag: string }>();
  const { origin } = await listenLoopback(async (request, response) => {
    const key = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const method = request.method ?? "GET";
    if (method === "HEAD") {
      const entry = objects.get(key);
      if (entry === undefined) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { etag: entry.etag, "content-length": String(entry.body.byteLength) })
        .end();
      return;
    }
    if (method === "PUT") {
      const body = await readBody(request);
      if (request.headers["if-none-match"] === "*" && objects.has(key)) {
        response.writeHead(412).end();
        return;
      }
      const etag = `"${createHash("md5").update(body).digest("hex")}"`;
      objects.set(key, { body, etag });
      response.writeHead(200, { etag }).end();
      return;
    }
    if (method === "GET") {
      const entry = objects.get(key);
      if (entry === undefined) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { etag: entry.etag, "content-length": String(entry.body.byteLength) })
        .end(entry.body);
      return;
    }
    if (method === "DELETE") {
      objects.delete(key);
      response.writeHead(204).end();
      return;
    }
    response.writeHead(405).end();
  });
  return { origin, objects };
}

/** 轻量 CubeSandbox 回环控制面：满足 Worker 沙箱配置探针，并统计创建调用次数。 */
async function startLoopbackSandboxServer() {
  let createCalls = 0;
  const { origin } = await listenLoopback(async (request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (request.method === "GET" && (pathname === "/v2/sandboxes" || pathname === "/sandboxes")) {
      response.writeHead(200, { "content-type": "application/json" }).end("[]");
      return;
    }
    if (request.method === "POST" && pathname === "/sandboxes") {
      createCalls += 1;
      await readBody(request);
      response.writeHead(500, { "content-type": "application/json" }).end('{"message":"unused"}');
      return;
    }
    response.writeHead(404).end();
  });
  return {
    origin,
    get createCalls() {
      return createCalls;
    },
  };
}

interface RecordedModelCall {
  readonly rawBody: string;
  readonly stream: boolean;
}

/** 可控 OpenAI Chat Completions 回环代理：支持挂起指定请求的响应，用于确定性触发进程中断。 */
async function startLoopbackModelServer(
  unavailableMs = 0,
  errorStatus = 503,
  closingToolCalls = 0,
) {
  let firstRequestAt: number | undefined;
  const calls: RecordedModelCall[] = [];
  const heldResponses: ServerResponse[] = [];
  let holdMarker: string | undefined;
  let heldArrivalResolve: (() => void) | undefined;
  let heldArrival = new Promise<void>((resolve) => {
    heldArrivalResolve = resolve;
  });
  const replyByMarker = new Map<string, string>();

  const writeSseReply = (
    response: ServerResponse,
    model: string,
    text: string,
    toolCall = false,
  ) => {
    const delta = toolCall
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `finish_${calls.length}`,
              type: "function",
              function: {
                name: "todo_write",
                arguments: JSON.stringify({
                  todos: [{ id: "wrong", content: "不允许修改", status: "pending" }],
                }),
              },
            },
          ],
        }
      : { role: "assistant", content: text };
    const chunk1 = JSON.stringify({
      id: "chatcmpl-takeover",
      object: "chat.completion.chunk",
      created: 1_764_000_000,
      model,
      choices: [{ index: 0, delta, finish_reason: null }],
    });
    const chunk2 = JSON.stringify({
      id: "chatcmpl-takeover",
      object: "chat.completion.chunk",
      created: 1_764_000_000,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
    });
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "close",
    });
    response.end(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`);
  };

  const { origin } = await listenLoopback(async (request, response) => {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (request.method !== "POST" || !pathname.endsWith("/chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    const rawBody = (await readBody(request)).toString("utf8");
    const parsed = JSON.parse(rawBody) as { readonly model?: string; readonly stream?: boolean };
    const model = parsed.model ?? "takeover-test-model";
    const stream = parsed.stream !== false;
    calls.push({ rawBody, stream });
    firstRequestAt ??= Date.now();
    if (Date.now() - firstRequestAt < unavailableMs) {
      response.writeHead(503, { "content-type": "application/json" }).end(
        JSON.stringify({
          error:
            errorStatus === 401
              ? { code: "invalid_api_key", message: "Invalid API key" }
              : { code: "service_unavailable", message: "Temporarily unavailable" },
        }),
      );
      return;
    }

    if (holdMarker !== undefined && rawBody.includes(holdMarker)) {
      heldResponses.push(response);
      heldArrivalResolve?.();
      return;
    }

    let replyText = "默认回复";
    for (const [marker, text] of replyByMarker) {
      if (rawBody.includes(marker)) {
        replyText = text;
        break;
      }
    }

    if (stream) {
      const toolCall = rawBody.includes("运行时收尾事实") && closingToolCalls > 0;
      if (toolCall) closingToolCalls--;
      writeSseReply(response, model, replyText, toolCall);
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: "chatcmpl-takeover-json",
        object: "chat.completion",
        created: 1_764_000_000,
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: replyText },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
      }),
    );
  });

  return {
    baseUrl: `${origin}/v1`,
    calls,
    countMatching: (marker: string) => calls.filter((call) => call.rawBody.includes(marker)).length,
    setReply: (marker: string, text: string) => {
      replyByMarker.set(marker, text);
    },
    holdWhenMatching: (marker: string) => {
      holdMarker = marker;
      heldArrival = new Promise<void>((resolve) => {
        heldArrivalResolve = resolve;
      });
      return heldArrival;
    },
    releaseHeldConnections: () => {
      holdMarker = undefined;
      while (heldResponses.length > 0) {
        heldResponses.pop()?.destroy();
      }
    },
  };
}

interface SpawnedWorker {
  readonly pid: number;
  readonly child: ChildProcess;
  readonly logs: () => string;
  killHard(): Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  stopGracefully(): Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>;
}

function spawnWorkerProcess(
  env: NodeJS.ProcessEnv,
  imports: readonly string[] = [],
): SpawnedWorker {
  const output: string[] = [];
  const ownProcessGroup = process.platform !== "win32";
  const child = spawn(
    process.execPath,
    ["--import", "tsx", ...imports.flatMap((path) => ["--import", path]), workerEntryPath],
    {
      cwd: repositoryRoot,
      env,
      detached: ownProcessGroup,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error("独立 Worker 子进程启动失败：缺少 PID");
  child.stdout?.on("data", (chunk) => output.push(String(chunk)));
  child.stderr?.on("data", (chunk) => output.push(String(chunk)));

  let exitResult:
    | { readonly code: number | null; readonly signal: NodeJS.Signals | null }
    | undefined;
  const exited = new Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => {
      exitResult = { code, signal };
      resolve(exitResult);
    });
  });

  const waitForExit = async () => {
    if (exitResult !== undefined) return exitResult;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        exited,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(resolve, 10_000, undefined);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  const killProcessGroup = () => {
    if (!ownProcessGroup) {
      if (exitResult === undefined) child.kill("SIGKILL");
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  let groupStopped = false;
  const killHard = async () => {
    if (!groupStopped) killProcessGroup();
    try {
      const result = await waitForExit();
      if (result === undefined) throw new Error(`等待独立 Worker ${pid} 被 SIGKILL 后退出超时`);
      groupStopped = true;
      return result;
    } finally {
      if (!groupStopped) killProcessGroup();
    }
  };

  const stopGracefully = async () => {
    if (exitResult !== undefined) return exitResult;
    child.kill("SIGTERM");
    return (await waitForExit()) ?? (await killHard());
  };

  cleanups.push(async () => {
    await killHard();
  });

  return {
    pid,
    child,
    logs: () => output.join(""),
    killHard,
    stopGracefully,
  };
}

async function createIsolatedWorkerDatabase() {
  const bootstrap = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrap) throw new Error("缺少 DATABASE_BOOTSTRAP_URL 测试管理连接");
  const bootstrapUrl = new URL(bootstrap);
  const suffix = randomBytes(6).toString("hex");
  const database = `it_worker_tk_${suffix}`;
  const schema = `worker_tk_${suffix}`;
  const password = randomBytes(24).toString("hex");
  const role = (name: string) => `it_wt_${name}_${suffix}`;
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

  const urlFor = (login?: string) => {
    const url = new URL(bootstrapUrl);
    url.pathname = `/${database}`;
    if (login !== undefined) {
      url.username = login;
      url.password = password;
    }
    return url.href;
  };

  const openPool = (login?: string, maxConnections = 4) => {
    const pool = createPostgresPool({ connectionString: urlFor(login), schema, maxConnections });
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
  const now = isoTimestamp("2026-12-01T12:00:00.000Z");
  const user = createUser(userId(`user_tk_${suffix}`), now);
  const personal = createPersonalTenant({
    id: tenantId(`tenant_tk_${suffix}`),
    ownerMembershipId: membershipId(`member_tk_${suffix}`),
    owner: user,
    createdAt: now,
  });
  await new PgCoreRepositories(runtime).tenants.createPersonal({
    user,
    tenant: personal.tenant,
    membership: personal.ownerMembership,
  });

  const enqueueRun = async (label: string, inputText: string, threadLabel = label) => {
    const thread = createThread({
      id: threadId(`thread_${threadLabel}_${suffix}`),
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      title: `接管测试-${threadLabel}`,
      now,
    });
    const workspace = createWorkspace({
      id: workspaceId(`ws_${threadLabel}_${suffix}`),
      thread,
      now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await new PgThreadCreation(runtime).createThread({
      scope,
      tenant: personal.tenant,
      user,
      membership: personal.ownerMembership,
      thread,
      workspace,
      idempotency: {
        key: `thread-${threadLabel}-${suffix}`,
        requestHash: sha256Digest(createHash("sha256").update(thread.id).digest("hex")),
      },
    });
    const run = createRun({ id: runId(`run_${label}_${suffix}`), thread, now });
    await new PgRunDispatchCreation(runtime).createQueuedRun({
      scope,
      thread,
      run,
      idempotency: {
        key: `run-${label}-${suffix}`,
        requestHash: sha256Digest(createHash("sha256").update(run.id).digest("hex")),
      },
      inputText,
    });
    const executionScope: ExecutionScope = {
      tenantId: personal.tenant.id,
      threadId: thread.id,
      runId: run.id,
      rootRunId: run.id,
      workspaceId: workspace.id,
    };
    return { thread, workspace, run, scope: executionScope };
  };

  const buildWorkerEnv = (input: {
    readonly workerId: string;
    readonly s3Origin: string;
    readonly sandboxOrigin: string;
    readonly modelBaseUrl: string;
    readonly dispatchLeaseMs?: number;
    readonly runLeaseMs?: number;
  }): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    NODE_ENV: "development",
    RUNTIME_ENV: "development",
    DATABASE_URL: urlFor(roles.runtimeRole),
    DATABASE_SCHEMA: schema,
    DATABASE_RUNTIME_ROLE: roles.runtimeRole,
    DATABASE_WORKER_COORDINATOR_URL: urlFor(roles.workerCoordinatorRole),
    DATABASE_WORKER_COORDINATOR_ROLE: roles.workerCoordinatorRole,
    S3_ENDPOINT: input.s3Origin,
    S3_BUCKET: "worker-takeover-bucket",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "takeover-s3-key",
    S3_SECRET_ACCESS_KEY: "takeover-s3-secret",
    S3_FORCE_PATH_STYLE: "true",
    SANDBOX_DEFAULT_PROVIDER: "cube",
    SANDBOX_ENABLED_PROVIDERS: "cube",
    CUBESANDBOX_API_URL: input.sandboxOrigin,
    CUBESANDBOX_TEMPLATE_ID: "takeover-template",
    CUBESANDBOX_API_KEY: "takeover-sandbox-key",
    CUBESANDBOX_SESSION_TTL_SECONDS: "3600",
    THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: "5000",
    THREAD_SANDBOX_SESSION_REUSE_ENABLED: "true",
    MODEL_BASE_URL: input.modelBaseUrl,
    MODEL_API_KEY: "takeover-model-api-key-placeholder",
    MODEL_CREDENTIAL_ENCRYPTION_KEY: "0".repeat(64),
    MODEL_ID: "takeover-test-model",
    MODEL_SUPPORTS_IMAGES: "false",
    MODEL_CONTEXT_WINDOW: "32768",
    MODEL_MAX_OUTPUT_TOKENS: "1024",
    MODEL_WIRE_TRACE_ENABLED: "false",
    MODEL_WIRE_TRACE_RETENTION_DAYS: "7",
    MODEL_WIRE_TRACE_MAX_BYTES: "65536",
    AGENT_WORKER_TENANT_ID: personal.tenant.id,
    AGENT_WORKER_ID: input.workerId,
    AGENT_WORKER_MAX_CONCURRENT_RUNS: "2",
    AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT: "2",
    AGENT_WORKER_POLL_INTERVAL_MS: "100",
    AGENT_WORKER_DISPATCH_LEASE_MS: String(input.dispatchLeaseMs ?? 1_000),
    AGENT_WORKER_RUN_LEASE_MS: String(input.runLeaseMs ?? 9_000),
    AGENT_WORKER_RUN_TIMEOUT_MS: "60000",
    DEV_AUTH_ENABLED: "true",
    DEV_AUTH_USER_A_ID: user.id,
    DEV_AUTH_USER_A_TENANT_ID: personal.tenant.id,
    PROCESS_SHUTDOWN_TIMEOUT_MS: "5000",
  });

  return {
    admin,
    runtime,
    tenantId: personal.tenant.id,
    userId: user.id,
    enqueueRun,
    buildWorkerEnv,
  };
}

describe("M4 独立 Worker 进程中断与跨进程接管（真实 PostgreSQL + 真实子进程）", () => {
  it.each(["resume", "cancelled", "feature_pause", "feature_changed"] as const)(
    "巡检兼容旧版中断队首并遵守取消和功能暂停（%s）",
    async (scenario) => {
      const env = await createIsolatedWorkerDatabase();
      const first = await env.enqueueRun("old_head", "旧版中断任务");
      const store = new PgExecutionPersistence(env.runtime);
      const claim = await store.claim({
        scope: first.scope,
        workerId: "old",
        leaseDurationMs: 30_000,
      });
      if (claim.outcome !== "claimed") throw new Error("缺少旧版 Attempt");
      const attemptId = claim.snapshot.attempt.attemptId;
      const paused = scenario === "feature_pause";
      const reason = scenario === "feature_changed" ? "FEATURE_POLICY_CHANGED" : "WORKER_SHUTDOWN";
      if (paused) {
        await env.admin.query("UPDATE user_app_feature_settings SET personalization=false");
      }
      const stopped: Omit<RuntimeMutation, "commandDigest"> = {
        schemaVersion: 1,
        idempotencyKey: `${attemptId}/shutdown`,
        fence: claim.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "abandoned",
        releaseFences: true,
        ...(paused
          ? { pauseForFeaturePolicy: true, nextRunStatus: "queued", nextStage: "finished" }
          : {}),
        events: paused
          ? []
          : [
              {
                schemaVersion: 1,
                sequence: 0,
                kind: "attempt_state_changed",
                payload: { status: "abandoned", stage: "claimed", code: reason },
              },
            ],
        outbox: [],
      };
      await expect(
        store.mutate({ ...stopped, commandDigest: runtimeMutationDigest(stopped) }),
      ).resolves.toMatchObject({ outcome: "applied" });
      if (!paused) {
        await env.admin.query(
          `UPDATE execution_attempts SET status='recovery_required' WHERE attempt_id=$1`,
          [attemptId],
        );
        await env.admin.query(
          `UPDATE run_events SET payload=jsonb_set(payload,'{status}','"recovery_required"')
             WHERE attempt_id=$1 AND kind='attempt_state_changed'`,
          [attemptId],
        );
      }
      const next = await env.enqueueRun("old_followup", "同会话后续", "old_head");
      const dispatch = new PgRunDispatchOutbox(env.runtime);
      const readHead = async () =>
        (
          await env.admin.query(
            `SELECT r.status,a.status AS attempt_status,head.active_run_id,queue.state AS followup_state
           FROM execution_attempts a JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id
           JOIN thread_execution_heads head ON head.tenant_id=a.tenant_id AND head.thread_id=a.thread_id
           JOIN thread_follow_up_queue queue ON queue.tenant_id=a.tenant_id AND queue.run_id=$2
          WHERE a.attempt_id=$1`,
            [attemptId, next.run.id],
          )
        ).rows[0];
      expect(await readHead()).toMatchObject({
        status: paused ? "queued" : "running",
        active_run_id: first.run.id,
        followup_state: "queued",
      });
      if (scenario === "cancelled") {
        await expect(
          cancelScopedRun(
            new PgCoreRepositories(env.runtime).runs,
            { tenantId: env.tenantId, userId: env.userId },
            first.thread.id,
            first.run.id,
            () => isoTimestamp(new Date().toISOString()),
          ),
        ).resolves.toMatchObject({ status: "cancelled" });
      }
      const reconcile = () =>
        withTenantTransaction(env.runtime, { tenantId: env.tenantId }, (client) =>
          reconcileInterruptedRunHeads(client, env.tenantId, 32),
        );
      if (scenario === "cancelled" || paused) {
        const before = await readHead();
        await expect(reconcile()).resolves.toBe(false);
        expect(await readHead()).toEqual(before);
        return;
      }
      const events = await new PgRunExperienceReadRepository(env.runtime).listEvents({
        scope: { tenantId: env.tenantId, userId: env.userId },
        runId: first.run.id,
        after: -1,
        limit: 16,
      });
      expect(events).toMatchObject({
        events: [{ payload: { status: "abandoned", code: reason } }],
      });
      await expect(reconcile()).resolves.toBe(true);
      if (scenario === "feature_changed") {
        expect(await readHead()).toEqual({
          status: "failed",
          attempt_status: "failed",
          active_run_id: next.run.id,
          followup_state: "active",
        });
        return;
      }
      expect(await readHead()).toEqual({
        status: "queued",
        attempt_status: "recovery_required",
        active_run_id: first.run.id,
        followup_state: "queued",
      });
      await expect(reconcile()).resolves.toBe(false);
      const delivery = await dispatch.claim({
        tenantId: env.tenantId,
        dispatcherId: "eligible",
        limit: 2,
        leaseMilliseconds: 30_000,
      });
      expect(delivery).toMatchObject([
        { scope: { runId: first.run.id, workspaceId: first.workspace.id } },
      ]);
      const resumed = await store.claim({
        scope: first.scope,
        workerId: "new",
        leaseDurationMs: 30_000,
      });
      expect(resumed).toMatchObject({
        outcome: "claimed",
        snapshot: { workspace: { id: first.workspace.id } },
      });
      expect(
        (
          await env.admin.query(
            `SELECT kind FROM thread_context_entries WHERE run_id=$1 AND kind='user_message'`,
            [first.run.id],
          )
        ).rowCount,
      ).toBe(1);
    },
  );

  it("同一 Run 接手后复用同名同内容的交付，内容变化仍创建交付", async () => {
    const env = await createIsolatedWorkerDatabase();
    const { scope } = await env.enqueueRun("delivery", "交付报告");
    const store = new PgExecutionPersistence(env.runtime);
    const lifecycle = new PgBlobLifecycleRepository(env.runtime);
    const objects = new Map<string, S3PutObjectInput>();
    const blobs = new S3BlobStore(
      {
        async put(input) {
          objects.set(input.key, input);
        },
        async head(key) {
          return objects.get(key)?.descriptor;
        },
        async get(key) {
          const object = objects.get(key);
          return object === undefined
            ? undefined
            : {
                body: (async function* () {
                  yield object.body;
                })(),
                contentLength: object.body.byteLength,
              };
        },
        async copy({ sourceKey, destinationKey }) {
          const object = objects.get(sourceKey);
          if (object === undefined) throw new Error("暂存内容不存在");
          objects.set(destinationKey, { ...object, key: destinationKey });
        },
        async delete(key) {
          objects.delete(key);
        },
        async presignGet() {
          throw new Error("用例不生成下载链接");
        },
      },
      lifecycle,
      { bucket: "worker-takeover-bucket", maxBlobSizeBytes: 1024 },
    );
    const delivery = new SimpleArtifactDeliveryService(
      new PgSimpleDeliveredFileRepository(env.runtime),
      new DurableResourceBlobWriter(lifecycle, blobs, 1024),
    );
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => 0 });
    const claim = async () => {
      const result = await store.claim({
        scope,
        workerId: "delivery-worker",
        leaseDurationMs: 30_000,
      });
      if (result.outcome !== "claimed") throw new Error(`交付领取失败：${result.outcome}`);
      return result;
    };
    const issue = async (
      claimed: Awaited<ReturnType<typeof claim>>,
      callId: string,
      version: number,
    ) => {
      const argsDigest = sha256Digest(createHash("sha256").update("report.txt").digest("hex"));
      const attemptId = claimed.snapshot.attempt.attemptId;
      const command = {
        schemaVersion: 1 as const,
        idempotencyKey: `${attemptId}/${callId}/start`,
        fence: claimed.fence,
        expectedAttemptVersion: version,
        nextAttemptStatus: "running" as const,
        nextStage: "model_execution_started" as const,
        events: [
          {
            schemaVersion: 1 as const,
            kind: "agent_event" as const,
            sequence: version,
            payload: { type: "tool.started" as const, callId, name: "deliver_file" },
          },
        ],
        outbox: [],
        effectInvocation: { callId, toolName: "deliver_file" },
      };
      const started = await store.mutate({
        ...command,
        commandDigest: runtimeMutationDigest(command),
      });
      if (started.outcome !== "applied") throw new Error(`未能开始交付：${started.outcome}`);
      const issued = await store.issueExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: started.attemptVersion,
        effect: "tool_execution",
        call: { callId, toolName: "deliver_file", argsDigest },
        permitDurationMs: 5_000,
      });
      if (issued.outcome !== "authorized") throw new Error(`未能签发交付许可：${issued.outcome}`);
      const consumed = await store.consumeExternalEffectPermit({
        fence: claimed.fence,
        expectedAttemptVersion: started.attemptVersion,
        permit: issued.permit,
      });
      if (consumed.outcome !== "consumed") throw new Error(`未能消费交付许可：${consumed.outcome}`);
      return (text: string) =>
        delivery.publish({
          authorization: authority.issuer.issue({
            attemptId,
            consumed: {
              permit: issued.permit,
              consumedAt: consumed.databaseNow,
              consumedAtMonotonicMs: 0,
              maxContinuationDelayMs: 250,
            },
          }),
          idempotencyKey: `${attemptId}/${callId}/deliver`,
          toolArgsDigest: argsDigest,
          sourcePath: "report.txt",
          name: "report.txt",
          body: Buffer.from(text),
        });
    };
    const initial = await claim();
    const publish = await issue(initial, "first-file", 0);
    const original = await publish("已完成的报告");
    await env.admin.query(
      "UPDATE run_claims SET expires_at=acquired_at+interval '1 millisecond' WHERE attempt_id=$1",
      [initial.snapshot.attempt.attemptId],
    );
    expect(await store.recoverExpiredAttempt({ scope, decision: "abandon" })).toBe("recovered");
    const readEvents = () =>
      new PgRunExperienceReadRepository(env.runtime).listEvents({
        scope: { tenantId: scope.tenantId, userId: env.userId },
        runId: scope.runId,
        after: -1,
        limit: 16,
      });
    expect(await readEvents()).toMatchObject({
      events: [
        { kind: "agent_event" },
        { kind: "attempt_state_changed", payload: { status: "abandoned", code: "WORKER_LOST" } },
      ],
    });
    await env.admin.query(
      `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
       VALUES($1,$2,2,1,'attempt_state_changed','{"status":"recovery_required","stage":"finished"}')`,
      [scope.tenantId, initial.snapshot.attempt.attemptId],
    );
    expect(await readEvents()).toMatchObject({
      events: [{}, {}, { sequence: 2, payload: { status: "abandoned", stage: "finished" } }],
    });
    await withTenantTransaction(env.runtime, { tenantId: scope.tenantId }, (client) =>
      reconcileInterruptedRunHeads(client, scope.tenantId, 32),
    );
    const resumed = await claim();
    const replay = await issue(resumed, "reissued-file", 0);
    await expect(replay("已完成的报告")).resolves.toEqual(original);
    await expect(replay("已完成的报告")).resolves.toEqual(original);
    await expect(replay("不同的文件内容")).rejects.toThrow("RESOURCE_BLOB_IDEMPOTENCY_CONFLICT");
    const publishUpdate = await issue(resumed, "updated-file", 1);
    const updated = await publishUpdate("更新后的报告");
    expect(updated.artifactId).not.toBe(original.artifactId);
    expect(
      (
        await env.admin.query(
          "SELECT id FROM artifact_publications WHERE run_id=$1 ORDER BY created_at",
          [scope.runId],
        )
      ).rows,
    ).toEqual([{ id: original.artifactId }, { id: updated.artifactId }]);
    expect(
      (
        await env.admin.query(
          "SELECT state, count(*)::int AS count FROM blob_references GROUP BY state ORDER BY state",
        )
      ).rows,
    ).toEqual([
      { state: "released", count: 1 },
      { state: "stable", count: 2 },
    ]);
  });

  it("明确的模型鉴权失败直接终结且不消耗重试窗口", async () => {
    const env = await createIsolatedWorkerDatabase();
    const model = await startLoopbackModelServer(60_000, 401),
      s3 = await startLoopbackS3Server(),
      sandbox = await startLoopbackSandboxServer();
    const run = await env.enqueueRun("denied", "测试模型拒绝");
    const worker = spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId: "denied",
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
        modelBaseUrl: model.baseUrl,
      }),
    );
    await waitUntil(
      "模型明确拒绝后立即失败",
      async () =>
        (
          await env.admin.query(
            "SELECT 1 FROM runs WHERE tenant_id=$1 AND id=$2 AND status='failed'",
            [env.tenantId, run.run.id],
          )
        ).rowCount === 1 || undefined,
      20_000,
    );
    expect(
      (await env.admin.query("SELECT status FROM execution_attempts WHERE run_id=$1", [run.run.id]))
        .rows,
    ).toEqual([{ status: "failed" }]);
    expect((await worker.stopGracefully()).code).toBe(0);
  }, 35_000);
  it("正常追问保留前轮的个性化输入，用户修改偏好只改变新输入", async () => {
    const env = await createIsolatedWorkerDatabase();
    const first = await env.enqueueRun("prefs", "第一个问题");
    const s3 = await startLoopbackS3Server(),
      sandbox = await startLoopbackSandboxServer(),
      model = await startLoopbackModelServer();
    await env.admin.query(
      "INSERT INTO user_personalization_settings(user_id,content,version) SELECT owner_user_id,$2,1 FROM tenants WHERE id=$1",
      [env.tenantId, "使用偏好甲"],
    );
    const worker = spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId: "prefs",
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
        modelBaseUrl: model.baseUrl,
      }),
    );
    const complete = (id: string) =>
      waitUntil(
        "测试 Run 成功",
        async () => {
          if (worker.child.exitCode !== null) throw new FatalWaitError("测试 Worker 提前退出");
          const row = (
            await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
              env.tenantId,
              id,
            ])
          ).rows[0];
          if (row?.status === "failed") throw new FatalWaitError("测试 Run 失败");
          return row?.status === "succeeded" || undefined;
        },
        20_000,
      );
    await complete(first.scope.runId);
    await env.admin.query(
      "UPDATE user_personalization_settings SET content=$2,version=version+1 WHERE user_id=(SELECT owner_user_id FROM tenants WHERE id=$1)",
      [env.tenantId, "使用偏好乙"],
    );
    const next = await env.enqueueRun("prefs_follow", "第二个问题", "prefs");
    await complete(next.scope.runId);
    const [a, b] = model.calls.map((call) => JSON.parse(call.rawBody));
    expect(JSON.stringify(a.messages)).toContain("使用偏好甲");
    expect(b.messages.slice(0, a.messages.length)).toEqual(a.messages);
    expect(JSON.stringify(b.messages.at(-1))).toContain("使用偏好乙");
    expect(b.tools).toEqual(a.tools);
    const third = await env.enqueueRun("prefs_same", "第三个问题", "prefs");
    await complete(third.scope.runId);
    const thirdCall = model.calls[2];
    if (!thirdCall) throw new Error("缺少第三次模型请求");
    const c = JSON.parse(thirdCall.rawBody);
    expect(c.messages.slice(0, b.messages.length)).toEqual(b.messages);
    expect(JSON.stringify(c.messages.at(-1))).not.toContain("使用偏好乙");
    await env.admin.query(
      "UPDATE user_personalization_settings SET content='',version=version+1 WHERE user_id=(SELECT owner_user_id FROM tenants WHERE id=$1)",
      [env.tenantId],
    );
    for (const label of ["clear", "after_clear"]) {
      const follow = await env.enqueueRun(label, label, "prefs");
      await complete(follow.run.id);
      const request = JSON.parse(model.calls.at(-1)?.rawBody ?? "null");
      expect(
        request.messages.filter((m: { content: unknown }) =>
          JSON.stringify(m.content).includes("用户已清除此前的个性化偏好，不再适用"),
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(request.messages.at(-1))).toContain(label);
    }
    expect((await worker.stopGracefully()).code).toBe(0);
  }, 45_000);
  it.runIf(process.env.RUN_WORKER_KILL_SOAK === "true")(
    "多轮任务累计 200 次随机 SIGKILL 后自动交付",
    async () => {
      const env = await createIsolatedWorkerDatabase();
      const s3 = await startLoopbackS3Server(),
        sandbox = await startLoopbackSandboxServer();
      let seed = 20261210;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
      };
      const totalKills = process.env.WORKER_SOAK_KILLS === "50" ? 50 : 200;
      let kills = 0,
        taskKills = 0,
        writes = 0;
      let consecutiveKills = 0;
      let held: ServerResponse | undefined;
      let expectedReplay: string | undefined;
      let fault: string | undefined;
      const model = await listenLoopback(async (request, response) => {
        const raw = (await readBody(request)).toString("utf8");
        if (expectedReplay && raw !== expectedReplay) fault = "重发请求前缀发生变化";
        expectedReplay = undefined;
        if (taskKills < 10 && consecutiveKills < 2 && (random() < 0.6 || writes >= 4)) {
          expectedReplay = raw;
          if (random() < 0.5) {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.write(
              "data: " +
                JSON.stringify({
                  id: "draft",
                  object: "chat.completion.chunk",
                  created: 1,
                  model: "takeover-test-model",
                  choices: [
                    {
                      index: 0,
                      delta: { role: "assistant", content: "正在处理" },
                      finish_reason: null,
                    },
                  ],
                }) +
                "\n\n",
            );
          }
          consecutiveKills++;
          held = response;
          return;
        }
        consecutiveKills = 0;
        const done = taskKills === 10 && writes >= 2;
        const id = `step_${++writes}`;
        const delta = done
          ? { role: "assistant", content: "全部步骤已完成" }
          : {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id,
                  type: "function",
                  function: {
                    name: "todo_write",
                    arguments: JSON.stringify({
                      todos: [{ id, content: id, status: "in_progress" }],
                      explanation: "推进至下一项工作",
                    }),
                  },
                },
              ],
            };
        const chunk = (content: unknown, reason: string | null) =>
          JSON.stringify({
            id: "test",
            object: "chat.completion.chunk",
            created: 1,
            model: "takeover-test-model",
            choices: [{ index: 0, delta: content, finish_reason: reason }],
          });
        response
          .writeHead(200, { "content-type": "text/event-stream" })
          .end(
            `data: ${chunk(delta, null)}\n\ndata: ${chunk({}, done ? "stop" : "tool_calls")}\n\ndata: [DONE]\n\n`,
          );
      });
      const boot = () =>
        spawnWorkerProcess(
          env.buildWorkerEnv({
            workerId: `soak-${kills}`,
            s3Origin: s3.origin,
            sandboxOrigin: sandbox.origin,
            modelBaseUrl: `${model.origin}/v1`,
            dispatchLeaseMs: 1000,
            runLeaseMs: 9000,
          }),
        );
      let worker = boot();
      for (let n = 0; n < totalKills / 10; n++) {
        taskKills = 0;
        writes = 0;
        const job = await env.enqueueRun(`soak_${n}`, "维护清单并给出结果");
        await waitUntil(
          "长任务的终态",
          async () => {
            if (fault || worker.child.exitCode !== null)
              throw new FatalWaitError(fault ?? "Worker 提前退出");
            if (held) {
              expect((await worker.killHard()).signal).toBe("SIGKILL");
              held.destroy();
              held = undefined;
              kills++;
              taskKills++;
              // 确认进程死亡后仅推进测试租约到期点。生产租约的真实墙钟另有独立用例。
              for (const sql of [
                "UPDATE run_claims SET expires_at=greatest(acquired_at+interval '1 millisecond',clock_timestamp()) WHERE run_id=$1 AND released_at IS NULL",
                "UPDATE workspace_write_leases SET expires_at=clock_timestamp() WHERE root_run_id=$1",
                "UPDATE thread_execution_heads SET writer_expires_at=clock_timestamp() WHERE active_run_id=$1 AND writer_token IS NOT NULL",
                "UPDATE thread_follow_up_queue SET claim_expires_at=clock_timestamp() WHERE run_id=$1 AND claim_token IS NOT NULL",
                "UPDATE run_dispatch_outbox SET lease_expires_at=clock_timestamp() WHERE run_id=$1 AND state='claimed'",
              ])
                await env.admin.query(sql, [job.run.id]);
              worker = boot();
            }
            const status = (
              await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
                env.tenantId,
                job.run.id,
              ])
            ).rows[0]?.status;
            if (status === "failed" || status === "cancelled")
              throw new FatalWaitError("可恢复故障错误终结");
            return status === "succeeded" || undefined;
          },
          300_000,
        );
        const effects = await env.admin.query(
          "SELECT 1 FROM run_events e JOIN execution_attempts a USING(tenant_id,attempt_id) WHERE a.run_id=$1 AND e.payload->>'type'='todo.updated'",
          [job.run.id],
        );
        expect(effects.rowCount).toBe(writes - 1);
      }
      expect(kills).toBe(totalKills);
      expect((await worker.stopGracefully()).code).toBe(0);
    },
    90 * 60_000,
  );

  it.runIf(process.env.RUN_PROVIDER_OUTAGE_WALL_CLOCK === "true")(
    "后台跨越 35 分钟模型服务不可用后自动交付",
    async () => {
      const env = await createIsolatedWorkerDatabase();
      const model = await startLoopbackModelServer(35 * 60_000);
      const s3 = await startLoopbackS3Server(),
        sandbox = await startLoopbackSandboxServer();
      const job = await env.enqueueRun("wallclock", "无人值守长时重试");
      const worker = spawnWorkerProcess(
        env.buildWorkerEnv({
          workerId: "clock-worker",
          s3Origin: s3.origin,
          sandboxOrigin: sandbox.origin,
          modelBaseUrl: model.baseUrl,
        }),
      );
      const started = Date.now();
      await waitUntil(
        "模型服务恢复后自动交付",
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          if (worker.child.exitCode !== null) throw new FatalWaitError("Worker 提前退出");
          const state = (
            await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
              env.tenantId,
              job.scope.runId,
            ])
          ).rows[0]?.status;
          if (state === "failed" || state === "cancelled")
            throw new FatalWaitError("模型服务恢复前错误终结");
          return state === "succeeded" || undefined;
        },
        45 * 60_000,
      );
      expect(Date.now() - started).toBeGreaterThanOrEqual(35 * 60_000);
      expect(model.calls.length).toBeGreaterThan(1);
      expect(new Set(model.calls.map((call) => call.rawBody)).size).toBe(1);
      expect((await worker.stopGracefully()).code).toBe(0);
    },
    46 * 60_000,
  );

  it("独立 Worker 进程领取 dispatch 后、副作用开始前被 SIGKILL，另一独立 Worker 进程接管同一 Run 并完成", async () => {
    const env = await createIsolatedWorkerDatabase();
    const s3 = await startLoopbackS3Server();
    const sandbox = await startLoopbackSandboxServer();
    const model = await startLoopbackModelServer();
    model.setReply("TAKEOVER_COMPLETE_MARKER", "独立进程接管完成");

    const job = await env.enqueueRun("complete", "请处理 TAKEOVER_COMPLETE_MARKER 任务");

    // 持有 workspaces 行锁，让 Worker 1 完成 run_dispatch_outbox 领取后阻塞在 Attempt claim 前，
    // 从而在不依赖固定 sleep 的前提下精确于副作用开始前中断 Worker 1。
    const barrier = await env.admin.connect();
    let oldClaim: PgClaimedRunDispatch;
    let worker1Pid: number;
    try {
      await barrier.query("BEGIN");
      await barrier.query("SELECT id FROM workspaces WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [
        job.scope.tenantId,
        job.scope.workspaceId,
      ]);

      const worker1 = spawnWorkerProcess(
        env.buildWorkerEnv({
          workerId: "worker-proc-1",
          s3Origin: s3.origin,
          sandboxOrigin: sandbox.origin,
          modelBaseUrl: model.baseUrl,
          dispatchLeaseMs: 300_000,
        }),
      );
      worker1Pid = worker1.pid;
      expect(worker1Pid).not.toBe(process.pid);

      const claimedRow = await waitUntil(
        "Worker 1 领取 run_dispatch_outbox",
        async () => {
          if (worker1.child.exitCode !== null) {
            throw new FatalWaitError(
              `Worker 1 提前退出（code=${worker1.child.exitCode}）：${worker1.logs()}`,
            );
          }
          const res = await env.admin.query<{
            readonly outbox_id: string;
            readonly generation: string;
            readonly claim_token: string;
            readonly claimed_by: string;
          }>(
            `SELECT outbox_id, generation::text, claim_token, claimed_by
                 FROM run_dispatch_outbox
                WHERE tenant_id=$1 AND run_id=$2 AND state='claimed' AND claimed_by='worker-proc-1'`,
            [job.scope.tenantId, job.scope.runId],
          );
          return res.rows[0];
        },
        20_000,
      );
      oldClaim = {
        outboxId: claimedRow.outbox_id,
        generation: Number(claimedRow.generation),
        claimToken: claimedRow.claim_token,
        scope: job.scope,
      };
      expect(model.countMatching("TAKEOVER_COMPLETE_MARKER")).toBe(0);
      expect(
        (
          await env.admin.query(
            "SELECT 1 FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2",
            [job.scope.tenantId, job.scope.runId],
          )
        ).rowCount,
      ).toBe(0);

      const killed = await worker1.killHard();
      expect(killed.signal).toBe("SIGKILL");
      await barrier.query("COMMIT");
    } catch (error) {
      await barrier.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      barrier.release();
    }

    // 旧 dispatch 租约为生产默认的五分钟；真实时钟下必须在两分钟内发现无 Attempt 的死队首。
    const worker2 = spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId: "worker-proc-2",
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
        modelBaseUrl: model.baseUrl,
        dispatchLeaseMs: 10_000,
      }),
    );
    expect(worker2.pid).not.toBe(worker1Pid);
    expect(worker2.pid).not.toBe(process.pid);

    await waitUntil(
      "Worker 2 接管 Run 并完成为 succeeded",
      async () => {
        if (worker2.child.exitCode !== null) {
          throw new FatalWaitError(
            `Worker 2 提前退出（code=${worker2.child.exitCode}）：${worker2.logs()}`,
          );
        }
        const res = await env.admin.query<{ readonly status: string }>(
          "SELECT status FROM runs WHERE tenant_id=$1 AND id=$2",
          [job.scope.tenantId, job.scope.runId],
        );
        return res.rows[0]?.status === "succeeded" ? true : undefined;
      },
      120_000,
    );

    // 等待 outbox 确认终结。
    const finalOutbox = await waitUntil("outbox 终结为 dispatched/terminal", async () => {
      const res = await env.admin.query<{
        readonly state: string;
        readonly generation: string;
        readonly last_error_code: string | null;
      }>(
        `SELECT state, generation::text, last_error_code
             FROM run_dispatch_outbox
            WHERE tenant_id=$1 AND run_id=$2`,
        [job.scope.tenantId, job.scope.runId],
      );
      return res.rows[0]?.state === "dispatched" ? res.rows[0] : undefined;
    });
    expect(Number(finalOutbox.generation)).toBeGreaterThan(oldClaim.generation);
    expect(finalOutbox.last_error_code).toBe("terminal");

    // 核对模型恰好调用一次，且 Attempt 由 Worker 2 执行完成。
    expect(model.countMatching("TAKEOVER_COMPLETE_MARKER")).toBe(1);
    expect(sandbox.createCalls).toBe(0);
    const claims = await env.admin.query<{
      readonly worker_id: string;
      readonly released_at: Date | null;
    }>("SELECT worker_id, released_at FROM run_claims WHERE tenant_id=$1 AND run_id=$2", [
      job.scope.tenantId,
      job.scope.runId,
    ]);
    expect(claims.rows).toHaveLength(1);
    expect(claims.rows[0]?.worker_id).toBe("worker-proc-2");
    expect(claims.rows[0]?.released_at).toBeInstanceOf(Date);

    // 用 Worker 1 的旧 dispatch claim token 迟到 ack 必须是安全 no-op，不能回退 outbox 状态。
    await new PgRunDispatchOutbox(env.runtime).acknowledge({
      claim: oldClaim,
      outcome: "defer",
      retryAfterMilliseconds: 1_000,
    });
    expect(
      (
        await env.admin.query(
          "SELECT state, last_error_code FROM run_dispatch_outbox WHERE tenant_id=$1 AND run_id=$2",
          [job.scope.tenantId, job.scope.runId],
        )
      ).rows,
    ).toEqual([{ state: "dispatched", last_error_code: "terminal" }]);

    // 核对回复正文已持久化在运行事件中。
    const events = await env.admin.query<{ readonly payload: unknown }>(
      `SELECT event.payload
           FROM run_events event
           JOIN execution_attempts attempt
             ON attempt.tenant_id=event.tenant_id AND attempt.attempt_id=event.attempt_id
          WHERE attempt.tenant_id=$1 AND attempt.run_id=$2
          ORDER BY event.sequence`,
      [job.scope.tenantId, job.scope.runId],
    );
    expect(JSON.stringify(events.rows)).toContain("独立进程接管完成");

    const shutdown = await worker2.stopGracefully();
    expect(shutdown.code).toBe(0);
  }, 150_000);

  it("连续三次内部 PROTOCOL 由模型给出收尾并保留真实错误码", async () => {
    const env = await createIsolatedWorkerDatabase();
    const run = await env.enqueueRun("protocol", "检查工作区");
    const store = new PgExecutionPersistence(env.runtime);
    for (let i = 0; i < 3; i++) {
      const claim = await store.claim({
        scope: run.scope,
        workerId: "protocol",
        leaseDurationMs: 30_000,
      });
      if (claim.outcome !== "claimed") throw new Error("未领取协议故障测试任务");
      const stop: Omit<RuntimeMutation, "commandDigest"> = {
        schemaVersion: 1,
        idempotencyKey: `${claim.snapshot.attempt.attemptId}/recovery/PROTOCOL`,
        fence: claim.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "abandoned",
        releaseFences: true,
        events: [
          {
            schemaVersion: 1,
            sequence: 0,
            kind: "attempt_state_changed",
            payload: { status: "abandoned", stage: "claimed", code: "PROTOCOL" },
          },
        ],
        outbox: [],
      };
      expect(
        (await store.mutate({ ...stop, commandDigest: runtimeMutationDigest(stop) })).outcome,
      ).toBe("applied");
      await withTenantTransaction(env.runtime, { tenantId: env.tenantId }, (client) =>
        reconcileInterruptedRunHeads(client, env.tenantId, 32),
      );
    }
    const model = await startLoopbackModelServer(),
      s3 = await startLoopbackS3Server(),
      sandbox = await startLoopbackSandboxServer();
    const answer = "工作区检查未能完成，已保存的内容仍可查看。";
    model.setReply("运行时收尾事实", answer);
    const worker = spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId: "closer",
        modelBaseUrl: model.baseUrl,
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
      }),
    );
    await waitUntil(
      "协议故障收尾",
      async () =>
        (await env.admin.query("SELECT 1 FROM runs WHERE id=$1 AND status='failed'", [run.run.id]))
          .rowCount === 1 || undefined,
    );
    expect(model.calls).toHaveLength(1);
    expect(
      (
        await env.admin.query(
          "SELECT body_inline->>'text' AS text FROM thread_context_entries WHERE run_id=$1 AND kind='assistant_message'",
          [run.run.id],
        )
      ).rows,
    ).toEqual([{ text: answer }]);
    expect(
      (
        await env.admin.query(
          "SELECT body_inline->>'code' AS code FROM thread_context_entries WHERE run_id=$1 AND kind='run_terminal'",
          [run.run.id],
        )
      ).rows,
    ).toEqual([{ code: "PROTOCOL" }]);
    expect((await worker.stopGracefully()).code).toBe(0);
  });
  it.each([0, 1, 2])("同一断点第八次终止并收尾，模型请求工具 %i 次", async (toolCalls) => {
    const env = await createIsolatedWorkerDatabase();
    const job = await env.enqueueRun("crash_budget", "连续失联");
    const next = await env.enqueueRun("after_budget", "后继", "crash_budget");
    const store = new PgExecutionPersistence(env.runtime);
    let crashes = 0;
    for (let i = 0; i < 9; i++) {
      const attempt = await store.claim({
        scope: job.scope,
        workerId: "budget",
        leaseDurationMs: 30_000,
      });
      if (attempt.outcome !== "claimed") throw new Error("缺少预算测试 Attempt");
      const graceful = i === 3;
      if (graceful) {
        const stop: Omit<RuntimeMutation, "commandDigest"> = {
          schemaVersion: 1,
          idempotencyKey: `${attempt.snapshot.attempt.attemptId}/shutdown`,
          fence: attempt.fence,
          expectedAttemptVersion: 0,
          nextAttemptStatus: "abandoned",
          releaseFences: true,
          events: [
            {
              schemaVersion: 1,
              sequence: 0,
              kind: "attempt_state_changed",
              payload: { status: "abandoned", stage: "claimed", code: "WORKER_SHUTDOWN" },
            },
          ],
          outbox: [],
        };
        expect(
          (await store.mutate({ ...stop, commandDigest: runtimeMutationDigest(stop) })).outcome,
        ).toBe("applied");
      } else {
        crashes++;
        await env.admin.query(
          "UPDATE run_claims SET expires_at=acquired_at + interval '1 millisecond' WHERE attempt_id=$1",
          [attempt.snapshot.attempt.attemptId],
        );
        await env.admin.query(
          "UPDATE workspace_write_leases SET expires_at=clock_timestamp() WHERE root_run_id=$1",
          [job.run.id],
        );
        expect(
          await store.recoverExpiredAttempt({
            scope: job.scope,
            decision: "abandon",
          }),
        ).toBe("recovered");
      }
      await withTenantTransaction(env.runtime, { tenantId: env.tenantId }, (c) =>
        reconcileInterruptedRunHeads(c, env.tenantId, 32),
      );
      const saved = (
        await env.admin.query(
          "SELECT r.status,extract(epoch from d.next_attempt_at-d.updated_at)::integer AS delay FROM runs r JOIN run_dispatch_outbox d ON d.tenant_id=r.tenant_id AND d.run_id=r.id WHERE r.id=$1",
          [job.run.id],
        )
      ).rows[0];
      if (crashes === 8) expect(saved).toEqual({ status: "queued", delay: 0 });
      else
        expect(saved).toEqual({
          status: "queued",
          delay: graceful || crashes < 3 ? 0 : Math.min(180, 10 * 2 ** (crashes - 3)),
        });
    }
    const s3 = await startLoopbackS3Server(),
      sandbox = await startLoopbackSandboxServer(),
      model = await startLoopbackModelServer(0, 503, toolCalls);
    model.setReply("运行时收尾事实", "已尝试执行，尚未产生可核实的结果。");
    const arrived = toolCalls === 0 ? model.holdWhenMatching("运行时收尾事实") : undefined;
    const launch = () =>
      spawnWorkerProcess(
        env.buildWorkerEnv({
          workerId: "closing",
          s3Origin: s3.origin,
          sandboxOrigin: sandbox.origin,
          modelBaseUrl: model.baseUrl,
        }),
      );
    let worker = launch();
    if (arrived) {
      await Promise.race([
        arrived,
        waitUntil(
          "首个收尾请求",
          async () => (worker.child.exitCode !== null ? true : undefined),
          20_000,
        ),
      ]);
      expect((await worker.killHard()).signal).toBe("SIGKILL");
      model.releaseHeldConnections();
      worker = launch();
    }
    await waitUntil(
      "保留真实失败并激活后继",
      async () =>
        (
          await env.admin.query("SELECT 1 FROM runs WHERE id=$1 AND status='succeeded'", [
            next.run.id,
          ])
        ).rowCount === 1 || undefined,
    );
    expect(
      (await env.admin.query("SELECT status FROM runs WHERE id=$1", [job.run.id])).rows,
    ).toEqual([{ status: "failed" }]);
    expect(
      (
        await env.admin.query(
          "SELECT body_inline->>'text' AS text FROM thread_context_entries WHERE run_id=$1 AND kind='assistant_message'",
          [job.run.id],
        )
      ).rows,
    ).toEqual(toolCalls < 2 ? [{ text: "已尝试执行，尚未产生可核实的结果。" }] : []);
    const terminal = await env.admin.query(
      "SELECT body_inline FROM thread_context_entries WHERE run_id=$1 AND kind='run_terminal'",
      [job.run.id],
    );
    expect(terminal.rows).toHaveLength(1);
    if (toolCalls === 2)
      expect(terminal.rows[0]?.body_inline.userFacingMessage).toBe("模型出错，请联系开发者");
    expect(
      (
        await env.admin.query(
          "SELECT 1 FROM run_events e JOIN execution_attempts a USING(tenant_id,attempt_id) WHERE a.run_id=$1 AND e.payload->>'type'='todo.updated'",
          [job.run.id],
        )
      ).rowCount,
    ).toBe(0);
    expect((await worker.stopGracefully()).code).toBe(0);
  });
  it("巡检可从闲置租户的旧 dispatched 队首恢复模型启动前的 Attempt，保留一次用户输入", async () => {
    const env = await createIsolatedWorkerDatabase();
    const job = await env.enqueueRun("idle_startup", "从初始化恢复");
    const queue = new PgRunDispatchOutbox(env.runtime);
    const persistence = new PgExecutionPersistence(env.runtime);
    const request = { workerId: "boot", scope: job.scope, leaseDurationMs: 30_000 };
    const dispatch = (
      await queue.claim({
        tenantId: env.tenantId,
        dispatcherId: "old",
        limit: 1,
        leaseMilliseconds: 30_000,
      })
    )[0];
    if (!dispatch) throw new Error("缺少初始 dispatch");
    const claim = await persistence.claim(request);
    if (claim.outcome !== "claimed") throw new Error("缺少初始 Attempt");
    const stopped: Omit<RuntimeMutation, "commandDigest"> = {
      schemaVersion: 1,
      idempotencyKey: "startup-internal",
      fence: claim.fence,
      expectedAttemptVersion: 0,
      nextAttemptStatus: "abandoned",
      releaseFences: true,
      events: [
        {
          schemaVersion: 1,
          sequence: 0,
          kind: "attempt_state_changed",
          payload: { status: "abandoned", stage: "claimed", code: "INTERNAL" },
        },
      ],
      outbox: [],
    };
    expect(
      (await persistence.mutate({ ...stopped, commandDigest: runtimeMutationDigest(stopped) }))
        .outcome,
    ).toBe("applied");
    await queue.acknowledge({ claim: dispatch, outcome: "dispatched" });
    await env.admin.query(
      "UPDATE worker_tenant_assignments SET state='idle',updated_at=clock_timestamp()-interval '16 seconds' WHERE tenant_id=$1",
      [env.tenantId],
    );
    const s3 = await startLoopbackS3Server();
    const sandbox = await startLoopbackSandboxServer();
    const model = await startLoopbackModelServer();
    const worker = spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId: "scanner",
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
        modelBaseUrl: model.baseUrl,
      }),
    );
    await waitUntil(
      "旧队首自动完成",
      async () => {
        if (worker.child.exitCode !== null)
          throw new FatalWaitError(`Worker 提前退出：${worker.logs()}`);
        return (
          (
            await env.admin.query(
              "SELECT 1 FROM runs WHERE tenant_id=$1 AND id=$2 AND status='succeeded'",
              [env.tenantId, job.scope.runId],
            )
          ).rowCount === 1 || undefined
        );
      },
      25_000,
    );
    expect(model.calls).toHaveLength(1);
    expect(
      (
        await env.admin.query(
          "SELECT status FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2 ORDER BY created_at",
          [env.tenantId, job.scope.runId],
        )
      ).rows,
    ).toEqual([{ status: "abandoned" }, { status: "succeeded" }]);
    expect(
      (
        await env.admin.query(
          "SELECT 1 FROM thread_context_entries WHERE tenant_id=$1 AND run_id=$2 AND kind='user_message'",
          [env.tenantId, job.scope.runId],
        )
      ).rowCount,
    ).toBe(1);
    expect((await worker.stopGracefully()).code).toBe(0);
  }, 45_000);

  it("内部错误按失败次数退避重排，收尾重试同样等待，次数耗尽后才失败", async () => {
    const env = await createIsolatedWorkerDatabase();
    const job = await env.enqueueRun("internal_backoff", "内部错误退避");
    const persistence = new PgExecutionPersistence(env.runtime);
    const delays: number[] = [];
    for (let failure = 1; failure <= 5; failure++) {
      const claim = await persistence.claim({
        scope: job.scope,
        workerId: `internal-${failure}`,
        leaseDurationMs: 30_000,
      });
      if (claim.outcome !== "claimed") throw new Error(`第 ${failure} 次领取失败`);
      const stopped: Omit<RuntimeMutation, "commandDigest"> = {
        schemaVersion: 1,
        idempotencyKey: `internal-backoff-${failure}`,
        fence: claim.fence,
        expectedAttemptVersion: 0,
        nextAttemptStatus: "abandoned",
        releaseFences: true,
        events: [
          {
            schemaVersion: 1,
            sequence: 0,
            kind: "attempt_state_changed",
            payload: { status: "abandoned", stage: "claimed", code: "INTERNAL" },
          },
        ],
        outbox: [],
      };
      expect(
        (await persistence.mutate({ ...stopped, commandDigest: runtimeMutationDigest(stopped) }))
          .outcome,
      ).toBe("applied");
      await withTenantTransaction(env.runtime, { tenantId: env.tenantId }, (c) =>
        reconcileInterruptedRunHeads(c, env.tenantId, 32),
      );
      const saved = (
        await env.admin.query(
          "SELECT r.status,extract(epoch from d.next_attempt_at-d.updated_at)::integer AS delay FROM runs r JOIN run_dispatch_outbox d ON d.tenant_id=r.tenant_id AND d.run_id=r.id WHERE r.id=$1",
          [job.run.id],
        )
      ).rows[0];
      if (saved.status === "failed") break;
      delays.push(saved.delay);
    }
    expect(delays).toEqual([2, 8, 30, 30]);
    expect(
      (await env.admin.query("SELECT status FROM runs WHERE id=$1", [job.run.id])).rows,
    ).toEqual([{ status: "failed" }]);
  });
  it("队首的初始投影损坏时终结 Run 并在同一事务中激活已排队的后继", async () => {
    const env = await createIsolatedWorkerDatabase();
    const first = await env.enqueueRun("broken_projection", "损坏投影");
    const next = await env.enqueueRun("valid_followup", "下一项", "broken_projection");
    await env.admin.query(
      "UPDATE run_execution_inputs SET initial_projection_digest=$3 WHERE tenant_id=$1 AND run_id=$2",
      [env.tenantId, first.scope.runId, "0".repeat(64)],
    );
    const persistence = new PgExecutionPersistence(env.runtime);
    expect(
      await persistence.claim({ scope: first.scope, workerId: "broken", leaseDurationMs: 30_000 }),
    ).toEqual({ outcome: "terminal" });
    expect(
      (
        await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
          env.tenantId,
          first.scope.runId,
        ])
      ).rows,
    ).toEqual([{ status: "failed" }]);
    expect(
      (
        await env.admin.query(
          "SELECT active_run_id FROM thread_execution_heads WHERE tenant_id=$1 AND thread_id=$2",
          [env.tenantId, first.scope.threadId],
        )
      ).rows,
    ).toEqual([{ active_run_id: next.scope.runId }]);
    expect(
      (
        await env.admin.query("SELECT 1 FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2", [
          env.tenantId,
          first.scope.runId,
        ])
      ).rowCount,
    ).toBe(0);
  });
  it.each(["SIGKILL", "SIGTERM", "PG_DISCONNECT"] as const)(
    "模型远端收件后 %s，接手者以新代数重发并推进 FIFO",
    async (signal) => {
      const env = await createIsolatedWorkerDatabase();
      const s3 = await startLoopbackS3Server();
      const sandbox = await startLoopbackSandboxServer();
      const model = await startLoopbackModelServer();
      const runAArrived = model.holdWhenMatching("RUN_A_REMOTE_START");
      model.setReply("RUN_B_NEXT_DISPATCH", "下一条任务成功");

      const runA = await env.enqueueRun("remote_a", "执行 RUN_A_REMOTE_START 远端调用");

      const worker1 = spawnWorkerProcess(
        env.buildWorkerEnv({
          workerId: "worker-crash-1",
          s3Origin: s3.origin,
          sandboxOrigin: sandbox.origin,
          modelBaseUrl: model.baseUrl,
          dispatchLeaseMs: 1_000,
          runLeaseMs: 9_000,
        }),
      );

      // 等待 Worker 1 真正发出模型 HTTP 请求并挂起在可控代理处。
      await Promise.race([
        runAArrived,
        waitUntil(
          "检测 Worker 1 是否异常提前退出",
          async () => {
            if (worker1.child.exitCode !== null) {
              throw new FatalWaitError(
                `Worker 1 提前退出（code=${worker1.child.exitCode}）：${worker1.logs()}`,
              );
            }
            return undefined;
          },
          20_000,
        ),
      ]);

      expect(
        model.calls.filter(
          ({ rawBody }) =>
            rawBody.includes("RUN_A_REMOTE_START") && !rawBody.includes("RUN_B_NEXT_DISPATCH"),
        ),
      ).toHaveLength(1);
      const inFlightAttempt = (
        await env.admin.query<{
          readonly attempt_id: string;
          readonly status: string;
          readonly stage: string;
          readonly version: string;
        }>(
          `SELECT attempt_id, status, stage, version::text
             FROM execution_attempts
            WHERE tenant_id=$1 AND run_id=$2`,
          [runA.scope.tenantId, runA.scope.runId],
        )
      ).rows[0];
      if (inFlightAttempt === undefined) throw new Error("缺少在途 execution_attempts 行");
      expect(inFlightAttempt.status).toBe("running");
      expect(inFlightAttempt.stage).toBe("model_execution_started");

      const inFlightClaim = (
        await env.admin.query<{
          readonly worker_id: string;
          readonly claim_token: string;
          readonly claim_epoch: string;
          readonly workspace_lease_epoch: string;
          readonly expires_at: Date;
        }>(
          `SELECT worker_id, claim_token, claim_epoch::text, workspace_lease_epoch::text, expires_at
             FROM run_claims
            WHERE tenant_id=$1 AND attempt_id=$2`,
          [runA.scope.tenantId, inFlightAttempt.attempt_id],
        )
      ).rows[0];
      if (inFlightClaim === undefined) throw new Error("缺少在途 run_claims 行");
      expect(inFlightClaim.worker_id).toBe("worker-crash-1");

      const inFlightOutbox = (
        await env.admin.query<{
          readonly outbox_id: string;
          readonly generation: string;
          readonly claim_token: string;
        }>(
          `SELECT outbox_id, generation::text, claim_token
             FROM run_dispatch_outbox
            WHERE tenant_id=$1 AND run_id=$2`,
          [runA.scope.tenantId, runA.scope.runId],
        )
      ).rows[0];
      if (inFlightOutbox === undefined) throw new Error("缺少在途 run_dispatch_outbox 行");

      const claimExpiresAt = isoTimestamp(inFlightClaim.expires_at.toISOString());
      const staleFence: ExecutionFence = {
        scope: runA.scope,
        runClaim: {
          token: inFlightClaim.claim_token,
          epoch: Number(inFlightClaim.claim_epoch),
          expiresAt: claimExpiresAt,
        },
        workspaceLease: {
          rootRunId: runA.scope.rootRunId,
          epoch: Number(inFlightClaim.workspace_lease_epoch),
          expiresAt: claimExpiresAt,
        },
      };
      const staleOutboxClaim: PgClaimedRunDispatch = {
        outboxId: inFlightOutbox.outbox_id,
        generation: Number(inFlightOutbox.generation),
        claimToken: inFlightOutbox.claim_token,
        scope: runA.scope,
      };

      const runB = await env.enqueueRun("next_b", "执行 RUN_B_NEXT_DISPATCH 任务", "remote_a");
      // 在模型收到请求后隔离旧执行者；数据库断线用例保留原 PID 到新代数提交后。
      try {
        if (signal === "SIGKILL") expect((await worker1.killHard()).signal).toBe("SIGKILL");
        else if (signal === "SIGTERM") expect((await worker1.stopGracefully()).code).toBe(0);
        else {
          expect(worker1.child.kill("SIGSTOP")).toBe(true);
          const disconnected =
            await env.admin.query(`SELECT pg_terminate_backend(pid) AS stopped FROM pg_stat_activity
            WHERE datname=current_database() AND usename<>current_user AND backend_type='client backend'`);
          expect(disconnected.rows.some((row) => row.stopped)).toBe(true);
        }
      } finally {
        model.releaseHeldConnections();
      }

      // 启动独立进程 Worker 2，不改写数据库时钟，等待真实 9s run lease 自然过期并由 Worker 2 收敛。
      const worker2 = spawnWorkerProcess(
        env.buildWorkerEnv({
          workerId: "worker-takeover-2",
          s3Origin: s3.origin,
          sandboxOrigin: sandbox.origin,
          modelBaseUrl: model.baseUrl,
          dispatchLeaseMs: 10_000,
          runLeaseMs: 9_000,
        }),
      );
      expect(worker2.pid).not.toBe(worker1.pid);

      await waitUntil(
        "Worker 2 在真实租约过期后释放队首并重发纯模型请求并完成 Run A",
        async () => {
          if (worker2.child.exitCode !== null) {
            throw new FatalWaitError(
              `Worker 2 提前退出（code=${worker2.child.exitCode}）：${worker2.logs()}`,
            );
          }
          const res = await env.admin.query<{
            readonly status: string;
            readonly released_at: Date | null;
          }>(
            `SELECT attempt.status, claim.released_at
               FROM execution_attempts attempt
               JOIN run_claims claim
                 ON claim.tenant_id=attempt.tenant_id AND claim.attempt_id=attempt.attempt_id
              WHERE attempt.tenant_id=$1 AND attempt.run_id=$2 ORDER BY attempt.created_at DESC LIMIT 1`,
            [runA.scope.tenantId, runA.scope.runId],
          );
          const row = res.rows[0];
          return row?.status === "succeeded" && row.released_at !== null ? row : undefined;
        },
        30_000,
      );

      expect(model.calls[1]?.rawBody).toBe(model.calls[0]?.rawBody);
      // 初始推理没有工具效果；新代数按原字节重发一次。
      expect(
        model.calls.filter(
          ({ rawBody }) =>
            rawBody.includes("RUN_A_REMOTE_START") && !rawBody.includes("RUN_B_NEXT_DISPATCH"),
        ),
      ).toHaveLength(2);
      expect(
        (
          await env.admin.query(
            "SELECT status, finished_at FROM execution_attempts WHERE tenant_id=$1 AND run_id=$2 ORDER BY created_at",
            [runA.scope.tenantId, runA.scope.runId],
          )
        ).rows,
      ).toEqual([
        { status: "abandoned", finished_at: expect.any(Date) },
        { status: "succeeded", finished_at: expect.any(Date) },
      ]);
      expect(
        (
          await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
            runA.scope.tenantId,
            runA.scope.runId,
          ])
        ).rows,
      ).toEqual([{ status: "succeeded" }]);
      expect(
        (
          await env.admin.query(
            "SELECT 1 FROM workspace_write_leases WHERE tenant_id=$1 AND workspace_id=$2 AND root_run_id=$3",
            [runA.scope.tenantId, runA.scope.workspaceId, runA.scope.runId],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await env.admin.query(
            "SELECT 1 FROM sandbox_lifecycle_effects WHERE tenant_id=$1 AND run_id=$2",
            [runA.scope.tenantId, runA.scope.runId],
          )
        ).rowCount,
      ).toBe(0);
      await waitUntil("Run A outbox 收敛为 dispatched", async () => {
        const res = await env.admin.query<{ readonly state: string }>(
          "SELECT state FROM run_dispatch_outbox WHERE tenant_id=$1 AND run_id=$2",
          [runA.scope.tenantId, runA.scope.runId],
        );
        return res.rows[0]?.state === "dispatched" ? true : undefined;
      });

      if (signal === "PG_DISCONNECT") expect(worker1.child.kill("SIGCONT")).toBe(true);
      // Worker 1 的旧 fence / claim token 全部失效（续租与 mutation 均被拒绝，旧 outbox ack 为 no-op）。
      const persistence = new PgExecutionPersistence(env.runtime);
      const renew = await persistence.inspectAndRenew({
        fence: staleFence,
        leaseDurationMs: 9_000,
      });
      expect(renew.outcome).toBe("fence_lost");
      const unsigned: Omit<RuntimeMutation, "commandDigest"> = {
        schemaVersion: 1,
        idempotencyKey: `${inFlightAttempt.attempt_id}/late-worker1-write`,
        fence: staleFence,
        expectedAttemptVersion: Number(inFlightAttempt.version),
        nextAttemptStatus: "running",
        events: [],
        outbox: [],
      };
      const lateWrite = await persistence.mutate({
        ...unsigned,
        commandDigest: runtimeMutationDigest(unsigned),
      });
      expect(lateWrite.outcome).toBe("fence_lost");
      await new PgRunDispatchOutbox(env.runtime).acknowledge({
        claim: staleOutboxClaim,
        outcome: "defer",
        retryAfterMilliseconds: 1_000,
      });
      expect(
        (
          await env.admin.query(
            "SELECT state FROM run_dispatch_outbox WHERE tenant_id=$1 AND run_id=$2",
            [runA.scope.tenantId, runA.scope.runId],
          )
        ).rows,
      ).toEqual([{ state: "dispatched" }]);

      // 验证接管后的同一 Worker 2 进程继续正常领取并完成下一条 dispatch（Run B）。
      await waitUntil(
        "Worker 2 完成下一条 dispatch（Run B）",
        async () => {
          const res = await env.admin.query<{ readonly status: string }>(
            "SELECT status FROM runs WHERE tenant_id=$1 AND id=$2",
            [runB.scope.tenantId, runB.scope.runId],
          );
          return res.rows[0]?.status === "succeeded" ? true : undefined;
        },
        20_000,
      );
      expect(model.countMatching("RUN_B_NEXT_DISPATCH")).toBe(1);
      expect(
        model.calls.filter(
          ({ rawBody }) =>
            rawBody.includes("RUN_A_REMOTE_START") && !rawBody.includes("RUN_B_NEXT_DISPATCH"),
        ),
      ).toHaveLength(2);
      expect(
        (
          await env.admin.query<{ readonly worker_id: string }>(
            "SELECT worker_id FROM run_claims WHERE tenant_id=$1 AND run_id=$2",
            [runB.scope.tenantId, runB.scope.runId],
          )
        ).rows,
      ).toEqual([{ worker_id: "worker-takeover-2" }]);

      const shutdown = await worker2.stopGracefully();
      expect(shutdown.code).toBe(0);
    },
    60_000,
  );
});

async function confirmedTodoTakeover(
  stop: "before" | "sent" | "unexecuted" | "unconfirmed" | "release",
) {
  const env = await createIsolatedWorkerDatabase();
  const s3 = await startLoopbackS3Server();
  const sandbox = await startLoopbackSandboxServer();
  let modelRequests = 0;
  const prefixes: string[] = [];
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  const model = await listenLoopback(async (request, response) => {
    const wire = (await readBody(request)).toString("utf8");
    const body = JSON.parse(wire);
    modelRequests++;
    const trusted = body.messages.filter((m: { role: string }) =>
      ["system", "developer"].includes(m.role),
    );
    const prefixParts = [...trusted, body.tools].map((value) => JSON.stringify(value));
    for (const part of prefixParts) expect(wire).toContain(part);
    prefixes.push(JSON.stringify(prefixParts));
    requests.push(body);
    if (modelRequests === 2 && stop === "sent") return;

    const calls = [
      {
        name: "todo_write",
        args: { todos: [{ id: "check", content: "核对文件", status: "in_progress" }] },
      },
    ];
    const delta =
      modelRequests === 1
        ? {
            role: "assistant",
            tool_calls: calls.map(({ name, args }, index) => ({
              index,
              id: `probe_${index}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { role: "assistant", content: "测试任务已完成" };
    const chunk = (content: unknown, finish: string | null) =>
      JSON.stringify({
        id: "chatcmpl-probe",
        object: "chat.completion.chunk",
        created: 1_764_000_000,
        model: body.model,
        choices: [{ index: 0, delta: content, finish_reason: finish }],
      });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${chunk(delta, null)}\n\ndata: ${chunk({}, modelRequests === 1 ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`,
    );
  });

  const job = await env.enqueueRun("tools", "记录一个任务然后给出结果");
  if (stop === "sent") {
    const { rows } = await env.admin.query(
      "SELECT content FROM run_agent_snapshots WHERE tenant_id=$1 AND run_id=$2",
      [env.tenantId, job.run.id],
    );
    const content = { ...rows[0].content, browserEnabled: true };
    const explicitInvocation = { invocationName: "browser", args: "使用指定技巧" };
    await env.admin.query(
      "UPDATE run_agent_snapshots SET content=$3,revision_digest=$4 WHERE tenant_id=$1 AND run_id=$2",
      [env.tenantId, job.run.id, content, digestCanonical(content)],
    );
    await env.admin.query(
      "UPDATE run_skill_snapshots SET explicit_invocation_name=$3,explicit_args=$4,snapshot_digest=$5 WHERE tenant_id=$1 AND run_id=$2",
      [
        env.tenantId,
        job.run.id,
        explicitInvocation.invocationName,
        explicitInvocation.args,
        digestRunSkillSnapshot({ items: [], explicitInvocation }),
      ],
    );
  }
  const worker = (workerId: string) =>
    spawnWorkerProcess(
      env.buildWorkerEnv({
        workerId,
        s3Origin: s3.origin,
        sandboxOrigin: sandbox.origin,
        modelBaseUrl: `${model.origin}/v1`,
        dispatchLeaseMs: 3000,
        runLeaseMs: 9000,
      }),
      stop === "release" && workerId === "todo-new"
        ? [new URL("./worker-prompt-upgrade.mjs", import.meta.url).href]
        : [],
    );
  const barrier = await env.admin.connect();
  try {
    if (stop !== "sent") {
      await barrier.query("select pg_advisory_lock(173201)");
      const target =
        stop === "unexecuted"
          ? "run_events FOR EACH ROW WHEN (NEW.payload->>'type'='todo.updated')"
          : stop === "unconfirmed"
            ? "runtime_rollout_entries FOR EACH ROW WHEN (NEW.kind='tool_result')"
            : "thread_context_history_audits FOR EACH ROW WHEN (NEW.through_sequence >= 4)";
      await barrier.query(`CREATE FUNCTION probe_hold() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_advisory_xact_lock(173201); RETURN NEW; END $$;
        CREATE TRIGGER probe BEFORE INSERT ON ${target} EXECUTE FUNCTION probe_hold()`);
    }
    const w1 = worker("todo-old");
    await waitUntil("真实模型派发边界", async () => {
      if (w1.child.exitCode !== null) throw new FatalWaitError("首个 Worker 退出");
      if (stop === "sent") return modelRequests === 2 ? true : undefined;
      return (
        await env.admin.query(
          "select 1 from pg_locks where locktype='advisory' and objid=173201 and not granted and database=(select oid from pg_database where datname=current_database())",
        )
      ).rowCount === 1
        ? true
        : undefined;
    });
    const effects = () =>
      env.admin.query("select 1 from run_events where payload->>'type'='todo.updated'");
    expect((await effects()).rowCount).toBe(stop === "unexecuted" ? 0 : 1);
    expect((await w1.killHard()).signal).toBe("SIGKILL");
    await barrier.query("select pg_advisory_unlock_all()");
    await env.admin.query("DROP TRIGGER IF EXISTS probe ON thread_context_history_audits");
    const w2 = worker("todo-new");
    await waitUntil(
      "接手后提交终答",
      async () => {
        if (w2.child.exitCode !== null)
          throw new FatalWaitError(
            `接手 Worker 退出 code=${w2.child.exitCode} signal=${w2.child.signalCode}`,
          );
        const r = await env.admin.query("SELECT status FROM runs WHERE tenant_id=$1 AND id=$2", [
          job.scope.tenantId,
          job.run.id,
        ]);
        if (r.rows[0]?.status === "failed") throw new FatalWaitError("可恢复的任务进入失败终态");
        return r.rows[0]?.status === "succeeded" || undefined;
      },
      45_000,
    );
    expect((await effects()).rowCount).toBe(stop === "unexecuted" ? 0 : 1);
    expect(modelRequests).toBe(stop === "sent" ? 3 : 2);
    expect(new Set(prefixes).size).toBe(stop === "release" ? 2 : 1);
    if (stop === "release")
      expect(w2.logs().split("运行接手时模型能力指纹已变化").length - 1).toBe(1);
    const last = requests.at(-1)?.messages ?? [];
    if (stop === "unexecuted" || stop === "unconfirmed") {
      expect(last.at(-1)?.role).toBe("user");
      expect(JSON.stringify(last.at(-1)?.content)).toContain("结果未知");
      expect(last.some((message) => message.role === "tool")).toBe(false);
    } else {
      expect(last.at(-1)?.role).toBe("tool");
      if (stop === "sent") expect(last).toEqual(requests[1]?.messages);
    }
    if (stop === "sent") {
      const first = requests[0]?.messages ?? [];
      const skill = first.find(
        (m) => m.role === "user" && JSON.stringify(m.content).includes("RUNTIME_SKILL_INSTRUCTION"),
      );
      if (!skill) throw new Error("首轮未收到显式技能说明");
      for (const phase of [requests[1], requests[2]])
        expect(JSON.stringify(phase?.messages.filter((m) => m.role === "user")[0])).toBe(
          JSON.stringify(skill),
        );
      const follow = await env.enqueueRun("skill_follow", "下一条提问", "tools");
      await waitUntil(
        "下一问保留之前用户指定的技能",
        async () =>
          (
            await env.admin.query("SELECT 1 FROM runs WHERE id=$1 AND status='succeeded'", [
              follow.run.id,
            ])
          ).rowCount === 1 || undefined,
      );
      expect(JSON.stringify(requests.at(-1)?.messages.filter((m) => m.role === "user")[0])).toBe(
        JSON.stringify(skill),
      );
    }
    expect((await w2.stopGracefully()).code).toBe(0);
  } finally {
    await barrier.query("select pg_advisory_unlock_all()");
    barrier.release();
  }
}
describe("通用轮次接手", () => {
  it.each(["before", "sent", "unexecuted", "unconfirmed", "release"] as const)(
    "工具断点 %s",
    confirmedTodoTakeover,
    65_000,
  );
});
