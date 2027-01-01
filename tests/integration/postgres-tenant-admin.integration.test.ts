import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  createRun,
  createThread,
  createWorkspace,
  rehydrateThread,
  runId,
  threadId,
  workspaceId,
} from "@hoox/domain";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  type AdminControlApiDependencies,
  createAdminControlApiApp,
} from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { createAdminAccessTokenAuthResolver } from "../../runtime-ts/apps/admin-control-api/src/session-auth.js";
import {
  AdminControlService,
  RunExplorerService,
} from "../../runtime-ts/packages/admin-control/src/index.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgAdminAccessTokenRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-access-tokens.js";
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgEvaluationRepository } from "../../runtime-ts/packages/persistence/src/pg-evaluation.js";
import type { EvaluationAttachmentProxyPort } from "../../runtime-ts/packages/persistence/src/pg-evaluation-attachment-proxy.js";
import { PgRunScreeningRepository } from "../../runtime-ts/packages/persistence/src/pg-run-screening.js";
import { PgUserAppRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import {
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { RunTrajectoryCipher } from "../../runtime-ts/packages/persistence/src/run-trajectory-cipher.js";
import { PgRunTrajectoryStore } from "../../runtime-ts/packages/persistence/src/run-trajectory-store.js";
import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
} from "../../runtime-ts/packages/protocol/src/admin-agent-definition.js";
import type { EvaluationRedesignResponse } from "../../runtime-ts/packages/protocol/src/admin-evaluation-redesign.js";
import { serializeAgentConfiguration } from "../../runtime-ts/packages/protocol/src/agent-configuration.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
  seedStableBlob,
} from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
let app: ReturnType<typeof createAdminControlApiApp>;
let accessTokens: PgAdminAccessTokenRepository;
let workspaces: { a: Workspace; b: Workspace };
let agents: PgAgentDefinitionRepository;
let evaluations: PgEvaluationRepository;
let controlService: AdminControlService;
const trajectoryCipher = new RunTrajectoryCipher(randomBytes(32).toString("hex"));
const artifactBodies = new Map<string, Uint8Array>();
const evaluationBodies = new Map<string, Uint8Array>();
const readEvaluationAttachment = vi.fn<EvaluationAttachmentProxyPort["readProtectedCopy"]>(
  async ({ commandId }) => {
    const { rows } = await database.admin.query<{ copy_id: string }>(
      "SELECT copy_id FROM agent_evaluation_attachment_commands WHERE command_id=$1 AND action='read_protected_copy'",
      [commandId],
    );
    const bytes = evaluationBodies.get(rows[0]?.copy_id ?? "");
    if (!bytes) throw new Error("缺少评测附件夹具");
    return bytes;
  },
);
const readArtifact = vi.fn<BlobStore["getBytes"]>(async ({ tenantId }, blob) => {
  if (blob.kind !== "stable" || blob.tenantId !== tenantId) throw new Error("无效的产物对象引用");
  const bytes = artifactBodies.get(blob.physicalObjectKey);
  if (!bytes) throw new Error("缺少运行产物夹具");
  return bytes;
});

type Side = typeof tenants.a;
type RunFixture = Pick<Side, "run" | "thread" | "workspace">;

async function seedWorkspaceAccess(side: Side) {
  const { scope } = side.owner;
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active')",
    [scope.userId],
  );
  const { token, accessToken } = await accessTokens.create(scope.userId, {
    name: `工作区 ${scope.tenantId}`,
    scopes: ["agent-config:write"],
    workspaceId: scope.tenantId,
  });

  const attemptId = await completeRun(side);
  const playgroundProof = createHash("sha256").update(token).digest("hex");
  return {
    authorization: `Bearer ${token}`,
    attemptId,
    side,
    playgroundProof,
    accessTokenId: accessToken.id,
  };
}

async function completeRun({ thread, run, workspace }: RunFixture) {
  const attemptId = `attempt_${run.id}`;
  await database.admin.query("UPDATE runs SET status='succeeded' WHERE tenant_id=$1 AND id=$2", [
    thread.tenantId,
    run.id,
  ]);
  await database.admin.query(
    `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
     VALUES($1,$2,$3,$4,$2,'测试输入','{}'::jsonb,repeat('0',64))`,
    [thread.tenantId, run.id, thread.id, workspace.id],
  );
  await database.admin.query(
    `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,finished_at)
     VALUES($1,$2,$3,$4,$5,$3,'succeeded','finished',clock_timestamp())`,
    [thread.tenantId, attemptId, run.id, thread.id, workspace.id],
  );
  return attemptId;
}

beforeAll(async () => {
  database = await createIsolationDatabase();
  tenants = await seedIsolationTenants(database);
  const { control } = database;
  accessTokens = new PgAdminAccessTokenRepository(control);
  agents = new PgAgentDefinitionRepository(control);
  evaluations = new PgEvaluationRepository(control, {
    readProtectedCopy: readEvaluationAttachment,
    copyFromSource: async () => {
      throw new Error("文本导入不应复制对象");
    },
    deleteReleasedCopy: async () => {
      throw new Error("本用例不应清理对象");
    },
  });
  const a = await seedWorkspaceAccess(tenants.a);
  const b = await seedWorkspaceAccess(tenants.b);
  workspaces = { a, b };
  const runRepository = new PgAdminRunExplorerRepository(control, { getBytes: readArtifact });
  const cipher = new ModelProviderCredentialCipher(randomBytes(32).toString("hex"));
  const controlRepository = new PgAdminControlRepository(control, cipher);
  controlService = new AdminControlService(
    controlRepository,
    controlRepository,
    {
      probeModel: async () => undefined,
      probeMemory: async () => undefined,
    },
    [],
  );
  const screening = new PgRunScreeningRepository(control, cipher);
  app = createAdminControlApiApp({
    auth: createAdminAccessTokenAuthResolver(accessTokens, {
      resolve: async ({ authorization }) => tenants.identities.get(authorization ?? ""),
    }),
    control: controlService,
    controlAccess: controlRepository,
    agents,
    independentEvaluations: evaluations,
    runs: new RunExplorerService(
      runRepository,
      randomUUID,
      new PgRunTrajectoryStore(control, {} as never, undefined, { cipher: trajectoryCipher }),
    ),
    runScreening: screening,
    userApp: new PgUserAppRepository(control),
    accessTokens,
    identity: {} as AdminControlApiDependencies["identity"],
    modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
    skills: {} as AdminControlApiDependencies["skills"],
    readiness: { probe: async () => undefined },
  });
}, 60_000);

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await database?.close();
  }
});

type Workspace = Awaited<ReturnType<typeof seedWorkspaceAccess>>;
type Method = "GET" | "PATCH" | "POST" | "PUT" | "DELETE";

function request(
  actor: { authorization: string },
  method: Method,
  url: string,
  payload?: object | string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { authorization: actor.authorization, "idempotency-key": randomUUID(), ...headers },
    ...(payload === undefined ? {} : { payload }),
  });
}

type Response = Awaited<ReturnType<typeof request>>;

function data<T>(response: Response, status = 200) {
  expect(response.statusCode).toBe(status);
  return response.json<{ data: T }>().data;
}

function denied(response: Response, status: 401 | 403 | 404) {
  expect(response.statusCode).toBe(status);
  expect(response.json<{ error: { code: string } }>().error.code).toBe(
    { 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND" }[status],
  );
}

const runBase = "/v1/admin/control/runs";
const screeningBase = "/v1/admin/control/run-screenings";
const agentBase = "/v1/admin/control/agent-definitions";

async function evaluationRows() {
  return (
    await database.admin.query(
      `SELECT to_jsonb(item) AS row FROM agent_evaluation_suites item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_cases item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_commands item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_runs item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_case_jobs item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_case_attachments item
       UNION ALL SELECT to_jsonb(item) FROM agent_evaluation_attachment_commands item
       ORDER BY row`,
    )
  ).rows;
}

function runUrl(side: Side, base = runBase) {
  return `${base}/${side.owner.scope.tenantId}/${side.run.id}`;
}

function screeningScope({ side }: Pick<Workspace, "side">) {
  return {
    tenantId: side.owner.scope.tenantId,
    runIds: [side.run.id],
    createdFrom: new Date(Date.now() - 86_400_000).toISOString(),
    createdTo: new Date(Date.now() + 86_400_000).toISOString(),
  };
}

async function screeningRows() {
  const result = await database.admin.query(
    `SELECT 'batch' AS kind,to_jsonb(batch) AS row FROM run_screening_batches batch
     UNION ALL SELECT 'item',to_jsonb(item) FROM run_screening_batch_runs item
     UNION ALL SELECT 'result',to_jsonb(result) FROM run_screening_results result
     ORDER BY kind,row`,
  );
  return result.rows;
}

async function createAgent(workspace: Workspace, tag: string) {
  const { side } = workspace;
  const { tenantId, userId } = side.owner.scope;
  const source = await agents.readAdminRevision(
    userId,
    "agent_default",
    "agent_default_revision_1",
  );
  if (!source) throw new Error("缺少内置 Agent 夹具");
  const definitionId = `agent_${tag}_${tenantId}`;
  const revisionId = `${definitionId}_revision`;
  const input = { actorUserId: userId, revisionId, expectedGeneration: 0 };
  const created = await request(workspace, "POST", agentBase, {
    id: definitionId,
    revisionId,
    expectedGeneration: 0,
    content: { ...source.content, displayName: definitionId },
  });
  expect(data(created, 201)).toMatchObject({
    definition: { id: definitionId },
    revision: { id: revisionId },
  });
  await agents.publish({ ...input, definitionId, idempotencyKey: randomUUID() });
  return { definitionId, revisionId };
}

async function createUserAppRun(workspaceAccess: Workspace, tag = "user_app") {
  const { side } = workspaceAccess;
  const { owner } = side;
  const { tenantId, userId } = owner.scope;
  const target = await createAgent(workspaceAccess, tag);
  const { definitionId } = target;
  const userApp = new PgUserAppRepository(database.control);
  const settings = await userApp.read(userId);
  await userApp.save(userId, {
    requestId: randomUUID(),
    expectedGeneration: settings.generation,
    agentDefinitionId: definitionId,
    enabled: true,
  });
  const now = currentTime();
  const thread = rehydrateThread(
    {
      ...createThread({
        id: threadId(`thread_${tag}_${tenantId}`),
        tenant: owner.personal.tenant,
        membership: owner.personal.ownerMembership,
        user: owner.user,
        title: "用户端对话",
        now,
      }),
      agentDefinitionId: definitionId,
    },
    owner.personal.tenant,
    owner.user,
    owner.personal.ownerMembership,
  );
  const run = createRun({ id: runId(`run_${tag}_${tenantId}`), thread, now });
  const workspace = createWorkspace({
    id: workspaceId(`workspace_${tag}_${tenantId}`),
    thread,
    now,
  });
  await expect(tenants.core.threads.create(owner.scope, thread)).resolves.toMatchObject({
    outcome: "created",
  });
  await expect(tenants.core.runs.create(owner.scope, run)).resolves.toMatchObject({
    outcome: "created",
  });
  await expect(tenants.core.workspaces.create(owner.scope, workspace)).resolves.toMatchObject({
    outcome: "created",
  });
  const attemptId = await completeRun({ thread, run, workspace });
  // 绑定投影保留提交 Run 当时的入口，当前的用户端配置可能已切换 Agent。
  const snapshot = await database.admin.query(
    "UPDATE run_agent_snapshots SET user_app=true WHERE tenant_id=$1 AND run_id=$2 RETURNING definition_id",
    [tenantId, run.id],
  );
  expect(snapshot.rows).toEqual([{ definition_id: definitionId }]);

  const cli = await addDelegation(workspaceAccess, "user-app-runs:read");
  return { side: { ...side, thread, run, workspace }, attemptId, target, ...cli };
}

async function addDelegation(
  { side }: Workspace,
  permission: "user-app-runs:read" | "user-app:write" | "validation-artifacts:read",
) {
  const { owner } = side;
  const { tenantId } = owner.scope;
  const token = `hoox_at_${randomBytes(32).toString("base64url")}`;
  const proof = createHash("sha256").update(token).digest("hex");
  const cliLogin = "/v1/admin/control/cli-login";
  const anonymous = { authorization: "" };
  const { code } = data<{ code: string }>(
    await request(anonymous, "POST", `${cliLogin}/start`, {
      name: "用户端委托",
      proofHash: proof,
    }),
  );
  expect(data(await request(owner, "POST", `${cliLogin}/inspect`, { code }))).toMatchObject({
    workspaceId: tenantId,
  });
  denied(await request(side.member, "POST", `${cliLogin}/inspect`, { code }), 403);
  const forbiddenScope =
    side === tenants.a ? tenants.b.owner.scope.tenantId : tenants.a.owner.scope.tenantId;
  const grant = { code, writeAccess: true, delegatedScopes: [permission] };
  denied(
    await request(owner, "POST", `${cliLogin}/approve`, { ...grant, workspaceId: forbiddenScope }),
    404,
  );
  expect(
    data(await request(owner, "POST", `${cliLogin}/approve`, { ...grant, workspaceId: tenantId })),
  ).toEqual({ authorized: true });
  const unrelated = `hoox_at_${randomBytes(32).toString("base64url")}`;
  expect(
    data(await request(anonymous, "POST", `${cliLogin}/redeem`, { token: unrelated })),
  ).toEqual({ status: "expired" });
  expect(data(await request(anonymous, "POST", `${cliLogin}/redeem`, { token }))).toMatchObject({
    status: "authorized",
  });
  return { authorization: `Bearer ${token}` };
}

async function seedValidationArtifact(workspace: Workspace) {
  const { side } = workspace;
  const { tenantId } = side.owner.scope;
  const conversation = await tenants.createConversation(side.owner.scope, `artifact_${tenantId}`);
  const { run, thread, workspace: files } = conversation;
  const validationAttempt = await completeRun(conversation);
  const bytes = Buffer.from(`合成产物 ${tenantId}`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const mediaType = "text/plain";
  const { referenceId, object } = await seedStableBlob(
    database.admin,
    { tenantId: thread.tenantId, sha256, mediaType, body: bytes },
    "resource",
  );
  artifactBodies.set(object.physicalObjectKey, bytes);
  const artifactId = `artifact_${run.id}`;
  const resourceId = `resource_${run.id}`;
  const versionId = `version_${run.id}`;
  const name = `${artifactId}.txt`;
  await withTransaction(database.admin, async (client) => {
    await client.query("UPDATE threads SET is_playground=true WHERE tenant_id=$1 AND id=$2", [
      thread.tenantId,
      thread.id,
    ]);
    await client.query("UPDATE runs SET origin='playground' WHERE tenant_id=$1 AND id=$2", [
      thread.tenantId,
      run.id,
    ]);
    await client.query(
      `INSERT INTO resources(tenant_id,id,name,normalized_name,origin,visibility)
       VALUES($1,$2,$3,$3,'artifact','pending_explicit_commit')`,
      [thread.tenantId, resourceId, name],
    );
    await client.query(
      `INSERT INTO resource_versions(tenant_id,resource_id,id,version_number,blob_reference_id,blob_purpose,
           blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size)
       VALUES($1,$2,$3,1,$4,'resource',$4::text::uuid,$5,$6,$7,$8,$9)`,
      [
        thread.tenantId,
        resourceId,
        versionId,
        referenceId,
        object.incarnationId,
        object.physicalObjectKey,
        sha256,
        mediaType,
        bytes.length,
      ],
    );
    await client.query(
      `INSERT INTO artifact_deliverable_declarations(tenant_id,run_id,deliverable_key,name,requirement)
       VALUES($1,$2,$3,$4,'optional')`,
      [thread.tenantId, run.id, artifactId, name],
    );
    await client.query(
      `INSERT INTO artifact_publications(tenant_id,id,thread_id,run_id,attempt_id,workspace_id,root_run_id,
           resource_id,resource_version_id,name,purpose,deliverable_key,blob_reference_id,blob_purpose,blob_lifecycle_id,
           blob_incarnation_id,physical_object_key,digest,media_type,size)
       SELECT tenant_id,$4,$5,$6,$7,$8,$6,resource_id,id,$9,'deliverable',$4,blob_reference_id,blob_purpose,
           blob_lifecycle_id,blob_incarnation_id,physical_object_key,digest,media_type,size
       FROM resource_versions WHERE tenant_id=$1 AND resource_id=$2 AND id=$3`,
      [
        thread.tenantId,
        resourceId,
        versionId,
        artifactId,
        thread.id,
        run.id,
        validationAttempt,
        files.id,
        name,
      ],
    );
    await client.query(
      "INSERT INTO artifact_publication_settlements(tenant_id,artifact_id,target) VALUES($1,$2,'published')",
      [thread.tenantId, artifactId],
    );
  });
  return { tenantId: thread.tenantId, runId: run.id, artifactId, name, bytes, object };
}

it("验证运行产物按委托空间及运行授权，下载拒绝时不读取对象", async () => {
  const { a, b } = workspaces;
  const artifactA = await seedValidationArtifact(a);
  const artifactB = await seedValidationArtifact(b);
  const accessA = await addDelegation(a, "validation-artifacts:read");
  const accessB = await addDelegation(b, "validation-artifacts:read");
  for (const [actor, other, workspace, artifact, foreign] of [
    [accessA, accessB, a, artifactA, artifactB],
    [accessB, accessA, b, artifactB, artifactA],
  ] as const) {
    const path = `${runBase}/${artifact.tenantId}/${artifact.runId}/artifacts`;
    const download = `${path}/${artifact.artifactId}/download`;
    const calls = readArtifact.mock.calls.length;
    for (const target of [path, download]) {
      denied(await request(other, "GET", target), 404);
      denied(await request(workspace, "GET", target), 403);
      denied(await request(workspace.side.member, "GET", target), 401);
      denied(await request(actor, "GET", target.replace(artifact.runId, foreign.runId)), 404);
    }
    denied(await request(actor, "GET", `${path}/${foreign.artifactId}/download`), 404);
    expect(readArtifact.mock.calls.length).toBe(calls);
    expect(data(await request(actor, "GET", path))).toEqual({
      items: [{ id: artifact.artifactId, name: artifact.name, sizeBytes: artifact.bytes.length }],
    });
    const response = await request(actor, "GET", download);
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(artifact.bytes);
    expect(readArtifact).toHaveBeenLastCalledWith({ tenantId: artifact.tenantId }, artifact.object);
  }
});

it("后台运行列表按工作流凭据绑定的空间过滤", async () => {
  const { a, b } = workspaces;
  for (const workspace of [a, b]) {
    const { tenantId } = workspace.side.owner.scope;
    const page = data<{ items: { runId: string; tenantId: string }[] }>(
      await request(workspace, "POST", runBase, { tenantId, origin: "normal" }),
    );
    expect(page.items.map((run) => [run.runId, run.tenantId])).toEqual([
      [workspace.side.run.id, tenantId],
    ]);
  }
  denied(await request(b, "POST", runBase, { tenantId: a.side.owner.scope.tenantId }), 404);
  const all = data<{ items: { runId: string }[] }>(
    await request(tenants.platformAdmin, "POST", runBase, { origin: "normal" }),
  );
  const allRuns = [a.side, b.side].flatMap((side) => [
    side.run.id,
    side.teamConversation.run.id,
    side.endUser.run.id,
  ]);
  expect(all.items.map(({ runId }) => runId).sort()).toEqual(allRuns.sort());
});

it("运行角色的试跑凭据视图只返回证明绑定的空间身份", async () => {
  const { a, b } = workspaces;
  const read = (workspace: Workspace, proof: string) =>
    withTenantTransaction(database.runtime, workspace.side.owner.scope, async (client) => {
      await client.query("SELECT set_config('app.cli_playground_proof',$1,true)", [proof]);
      const result = await client.query(
        "SELECT token_id,user_id,tenant_id FROM admin_cli_playground_principal",
      );
      return result.rows;
    });
  for (const workspace of [a, b]) {
    const { userId, tenantId } = workspace.side.owner.scope;
    await expect(read(workspace, workspace.playgroundProof)).resolves.toEqual([
      { token_id: workspace.accessTokenId, user_id: userId, tenant_id: tenantId },
    ]);
    await expect(read(workspace, "")).resolves.toEqual([]);
  }
});

async function seedTrajectory({ side, attemptId }: Pick<Workspace, "side" | "attemptId">) {
  const writer = new PgRunTrajectoryStore(database.runtime, {} as never, undefined, {
    cipher: trajectoryCipher,
  });
  await writer.persist({
    context: {
      tenantId: side.thread.tenantId,
      threadId: side.thread.id,
      runId: side.run.id,
      attemptId,
    },
    event: {
      schemaVersion: 1,
      sequence: 1,
      occurredAt: new Date().toISOString(),
      monotonicOffsetMs: 0,
      source: "runtime",
      type: "session_created",
      event: { model: side.run.id },
    },
  });
}

it.each(["", "/content", "/trajectory"])("后台运行读取 %s 校验空间和 Attempt", async (suffix) => {
  const { a, b } = workspaces;
  const path = (workspace: Workspace, attemptId = workspace.attemptId) =>
    `${runUrl(workspace.side)}${suffix}?attemptId=${attemptId}`;
  if (suffix === "/trajectory") await seedTrajectory(a);
  const own = data(await request(a, "GET", path(a)));
  expect(own).toMatchObject(
    suffix === "/trajectory"
      ? { events: [{ event: { model: a.side.run.id } }], hasMore: false }
      : { run: { runId: a.side.run.id }, attemptId: a.attemptId },
  );
  expect((await request(b, "GET", path(b))).statusCode).toBe(200);
  denied(await request(b, "GET", path(a)), 404);
  denied(await request(b, "GET", path(b, a.attemptId)), 404);
  denied(await request(a.side.member, "GET", path(a)), 401);
});

it("筛查批次和结果限定在所属空间，列表和预览按筛选范围返回", async () => {
  const { a, b } = workspaces;
  const batchA = data<{ id: string }>(
    await request(a, "POST", screeningBase, screeningScope(a)),
    202,
  );
  const batchB = data<{ id: string }>(
    await request(b, "POST", screeningBase, screeningScope(b)),
    202,
  );
  for (const [workspace, batch, other] of [
    [a, batchA, b],
    [b, batchB, a],
  ] as const) {
    const scope = screeningScope(workspace);
    expect(data(await request(workspace, "POST", `${screeningBase}/preview`, scope))).toMatchObject(
      { matchedRuns: 1, plannedRuns: 1 },
    );
    const path = `${screeningBase}/${scope.tenantId}/batches`;
    const { items } = data<{ items: { id: string }[] }>(
      await request(tenants.platformAdmin, "GET", path),
    );
    expect(items.map(({ id }) => id)).toEqual([batch.id]);
    expect(data(await request(workspace, "GET", `${path}/${batch.id}`))).toMatchObject({
      id: batch.id,
      tenantId: scope.tenantId,
    });
    const results = data<{ items: { runId: string }[] }>(
      await request(workspace, "GET", `${path}/${batch.id}/results`),
    );
    expect(results.items.map(({ runId }) => runId)).toEqual([workspace.side.run.id]);
    denied(await request(other, "GET", `${path}/${batch.id}`), 404);
    denied(await request(other, "GET", `${path}/${batch.id}/results`), 404);
    denied(await request(other.side.member, "GET", path), 401);
    denied(await request(other, "POST", `${screeningBase}/preview`, scope), 404);
  }
  const before = await screeningRows();
  denied(await request(b, "POST", screeningBase, screeningScope(a)), 404);
  denied(
    await request(b, "POST", screeningBase, { ...screeningScope(b), runIds: [a.side.run.id] }),
    404,
  );
  const foreignRun = { ...screeningScope(b), runIds: [a.side.run.id] };
  expect(data(await request(b, "POST", `${screeningBase}/preview`, foreignRun))).toMatchObject({
    matchedRuns: 0,
    plannedRuns: 0,
  });
  expect(await screeningRows()).toEqual(before);
});

it("筛查取消限定所属空间，拒绝时批次和批次条目保持原样", async () => {
  const { a, b } = workspaces;
  const scope = screeningScope(a);
  const batch = data<{ id: string }>(await request(a, "POST", screeningBase, scope), 202);
  const path = `${screeningBase}/${scope.tenantId}/batches/${batch.id}`;
  const before = await screeningRows();
  denied(await request(b, "POST", `${path}/cancel`), 404);
  denied(
    await request(
      b,
      "POST",
      `${screeningBase}/${b.side.owner.scope.tenantId}/batches/${batch.id}/cancel`,
    ),
    404,
  );
  expect(await screeningRows()).toEqual(before);
  expect(data(await request(a, "POST", `${path}/cancel`))).toMatchObject({
    id: batch.id,
    status: "cancelled",
  });
});

it("平台筛查按目标空间建立批次，工作流不能访问平台分组或借用另一空间的趋势", async () => {
  const { a, b } = workspaces;
  const admin = tenants.platformAdmin;
  const ordinary = a.side.member;
  const settings = `${screeningBase}/settings`;
  const groups = `${screeningBase}/groups`;
  const settingsState = async () =>
    (await database.admin.query("SELECT * FROM run_screening_shared_settings")).rows;
  const reject = async (method: Method, path: string, payload?: object) => {
    const before = await settingsState();
    const batches = await screeningRows();
    for (const [actor, statuses] of [
      [ordinary, [401, 403]],
      [a, [403]],
      [b, [403]],
    ] as const) {
      const response = await request(actor, method, path, payload);
      expect(statuses, `${method} ${path}`).toContain(response.statusCode);
      expect(await settingsState()).toEqual(before);
      expect(await screeningRows()).toEqual(batches);
    }
  };
  await reject("GET", settings);
  expect(data(await request(admin, "GET", settings))).toHaveProperty("credentialConfigured");
  await reject("PUT", settings, { apiKey: "test-screening-key" });
  expect(
    data(await request(admin, "PUT", settings, { apiKey: "test-screening-key" })),
  ).toMatchObject({ credentialConfigured: true });
  const scopes = [a, b].map((workspace) => {
    const { createdFrom, createdTo, tenantId } = screeningScope(workspace);
    return { createdFrom, createdTo, tenantId, selection: "all", limit: 10 };
  });
  const byTenant = new Map<string, string>();
  for (const [scope, workflow] of [
    [scopes[0], a],
    [scopes[1], b],
  ] as const) {
    if (!scope) throw new Error("缺少筛查范围夹具");
    await reject("POST", `${groups}/preview`, scope);
    const preview = data<{ confirmation: string }>(
      await request(admin, "POST", `${groups}/preview`, scope),
    );
    expect(preview).toMatchObject({
      spaces: [expect.objectContaining({ tenantId: scope.tenantId })],
    });
    const payload = { ...scope, confirmation: preview.confirmation };
    await reject("POST", groups, payload);
    const launched = data<{ id: string }>(await request(admin, "POST", groups, payload), 202);
    byTenant.set(scope.tenantId, launched.id);
    const groupPath = `${groups}/${launched.id}`;
    await reject("GET", groupPath);
    expect(data(await request(admin, "GET", groupPath))).toMatchObject({
      id: launched.id,
      scope: { tenantId: scope.tenantId },
    });
    await reject("GET", `${groupPath}/results`);
    const result = data<{ items: { runId: string }[] }>(
      await request(admin, "GET", `${groupPath}/results`),
    );
    expect(result.items.map(({ runId }) => runId)).toContain(workflow.side.run.id);

    const trend = `${screeningBase}/${scope.tenantId}/trends?days=2`;
    expect(data(await request(workflow, "GET", trend))).toHaveProperty("versions");
    denied(await request(workflow === a ? b : a, "GET", trend), 404);

    await reject("POST", `${groupPath}/cancel`);
    expect(data(await request(admin, "POST", `${groupPath}/cancel`))).toMatchObject({
      id: launched.id,
      status: "cancelled",
    });
  }
  await reject("GET", groups);
  const groupList = data<{ items: { id: string }[] }>(await request(admin, "GET", groups));
  expect(groupList.items.map(({ id }) => id).sort()).toEqual([...byTenant.values()].sort());
});

it("运行筛查的人工复核校验运行归属及后台角色", async () => {
  const { a, b } = workspaces;
  const path = `${screeningBase}/${a.side.owner.scope.tenantId}/runs/${a.side.run.id}`;
  const body = { category: "no_issue" };
  expect(data(await request(tenants.platformAdmin, "PATCH", path, body))).toMatchObject({
    category: "no_issue",
  });
  const before = await screeningRows();
  denied(await request(b.side.member, "PATCH", path, body), 401);
  const mismatched = `${screeningBase}/${b.side.owner.scope.tenantId}/runs/${a.side.run.id}`;
  denied(await request(tenants.platformAdmin, "PATCH", mismatched, body), 404);
  expect(await screeningRows()).toEqual(before);
});

it("用户端运行和筛查授权仅覆盖本工作区拥有的 Agent", async () => {
  const a = await createUserAppRun(workspaces.a);
  const b = await createUserAppRun(workspaces.b);
  const runRoot = "/v1/admin/control/user-app-runs";
  const screeningRoot = "/v1/admin/control/user-app-screenings";
  const scopeA = screeningScope(a);
  const scopeB = screeningScope(b);
  for (const [owner, other, scope] of [
    [a, b, scopeA],
    [b, a, scopeB],
  ] as const) {
    const page = data<{ items: { runId: string }[] }>(await request(owner, "POST", runRoot, {}));
    expect(page.items.map(({ runId }) => runId)).toEqual([owner.side.run.id]);
    await seedTrajectory(owner);
    for (const suffix of ["", "/content", "/trajectory"]) {
      const url = `${runUrl(owner.side, runRoot)}${suffix}?attemptId=${owner.attemptId}`;
      const response = await request(owner, "GET", url);
      expect(response.statusCode).toBe(200);
      if (suffix === "/trajectory")
        expect(data(response)).toMatchObject({ events: [{ event: { model: owner.side.run.id } }] });
      denied(await request(other, "GET", url), 404);
      const mismatched = `${runUrl(owner.side, runRoot)}${suffix}?attemptId=${other.attemptId}`;
      denied(await request(owner, "GET", mismatched), 404);
    }
    expect(data(await request(owner, "POST", `${screeningRoot}/preview`, scope))).toMatchObject({
      matchedRuns: 1,
      plannedRuns: 1,
    });
    expect(data(await request(other, "POST", `${screeningRoot}/preview`, scope))).toMatchObject({
      matchedRuns: 0,
      plannedRuns: 0,
    });
    const batch = data<{ id: string }>(await request(owner, "POST", screeningRoot, scope), 202);
    const batchUrl = `${screeningRoot}/${scope.tenantId}/batches/${batch.id}`;
    expect(data(await request(owner, "GET", batchUrl))).toMatchObject({ id: batch.id });
    const results = data<{ items: { runId: string }[] }>(
      await request(owner, "GET", `${batchUrl}/results`),
    );
    expect(results.items.map(({ runId }) => runId)).toEqual([owner.side.run.id]);
    denied(await request(other, "GET", batchUrl), 404);
    denied(await request(other, "GET", `${batchUrl}/results`), 404);
    const before = await screeningRows();
    denied(await request(other, "POST", screeningRoot, scope), 404);
    expect(await screeningRows()).toEqual(before);
  }
});

it("CLI 创建的评测集、用例和批次按凭据工作区隔离", async () => {
  const { a, b } = workspaces;
  const suites = "/v1/admin/control/evaluation-suites";
  const agentA = await createAgent(a, "evaluation");
  const agentB = await createAgent(b, "evaluation");
  async function seed(workspace: Workspace, target: typeof agentA) {
    const suite = data<{ suiteId: string; contentVersion: number }>(
      await request(workspace, "POST", suites, {
        name: `评测集 ${target.definitionId}`,
        description: "隔离检查",
      }),
      201,
    );
    const path = `${suites}/${suite.suiteId}`;
    const edited = data<{ contentVersion: number; changedCaseIds: string[] }>(
      await request(workspace, "PATCH", `${path}/cases`, {
        expectedContentVersion: suite.contentVersion,
        operations: [
          {
            op: "add",
            value: {
              name: "所属空间用例",
              inputText: `评测输入 ${target.definitionId}`,
              assertions: [],
              attachments: [],
            },
          },
        ],
      }),
    );
    const body = {
      expectedContentVersion: edited.contentVersion,
      maxConcurrency: 1,
      targets: [target],
    };
    const launched = data<{ batches: { batchId: string }[] }>(
      await request(workspace, "POST", `${path}/batches`, body),
      201,
    );
    return { ...suite, path, body, caseId: edited.changedCaseIds[0], batches: launched.batches };
  }
  const suiteA = await seed(a, agentA);
  const suiteB = await seed(b, agentB);
  for (const [workspace, suite, other] of [
    [a, suiteA, b],
    [b, suiteB, a],
  ] as const) {
    const list = data<{ items: { suiteId: string }[] }>(await request(workspace, "GET", suites));
    expect(list.items.map(({ suiteId }) => suiteId)).toEqual([suite.suiteId]);
    expect(data(await request(workspace, "GET", suite.path))).toMatchObject({
      suiteId: suite.suiteId,
    });
    expect(data(await request(tenants.platformAdmin, "GET", suite.path))).toMatchObject({
      suiteId: suite.suiteId,
    });
    expect(data(await request(workspace, "GET", `${suite.path}/batches`))).toMatchObject({
      items: suite.batches.map(({ batchId }) => ({ batchId })),
    });
    expect(
      data(await request(workspace, "POST", `${suite.path}/batch-preview`, suite.body)),
    ).toMatchObject({ suiteId: suite.suiteId, totalCases: 1 });
    const [batch] = suite.batches;
    if (!suite.caseId || !batch) throw new Error("缺少评测批次夹具");
    const batchPath = `/batches/${batch.batchId}`;
    const detail = `${batchPath}/cases/${suite.caseId}`;
    const trajectory = `${detail}/trajectory`;
    expect(data(await request(workspace, "GET", `${suite.path}${trajectory}`))).toMatchObject({
      events: [],
    });
    denied(await request(other, "GET", `${suite.path}${trajectory}`), 404);
    for (const suffix of [batchPath, detail, `/matrix?batchIds=${batch.batchId}`]) {
      data(await request(workspace, "GET", `${suite.path}${suffix}`));
      denied(await request(other, "GET", `${suite.path}${suffix}`), 404);
      denied(await request(other.side.member, "GET", `${suite.path}${suffix}`), 403);
    }
    const exportPath = `/cases/export?format=jsonl&contentVersion=${suite.body.expectedContentVersion}`;
    for (const suffix of ["", "/cases", "/batches"])
      denied(await request(other, "GET", `${suite.path}${suffix}`), 404);
    denied(await request(workspace, "GET", `${suite.path}${exportPath}`), 403);
    const exported = await request(tenants.platformAdmin, "GET", `${suite.path}${exportPath}`);
    expect(exported.statusCode).toBe(200);
    expect(exported.body).toContain("所属空间用例");
    denied(await request(other, "POST", `${suite.path}/batch-preview`, suite.body), 404);
    const change = {
      expectedContentVersion: suite.body.expectedContentVersion,
      changes: { description: "更新工作流评测集" },
    };
    const before = await evaluationRows();
    denied(await request(other, "PATCH", suite.path, change), 404);
    denied(await request(other.side.member, "PATCH", suite.path, change), 403);
    denied(await request(other, "DELETE", `${suite.path}${batchPath}`), 404);
    denied(await request(other.side.member, "DELETE", `${suite.path}${batchPath}`), 403);
    expect(await evaluationRows()).toEqual(before);
    const updated = data<{ contentVersion: number }>(
      await request(workspace, "PATCH", suite.path, change),
    );
    expect(updated).toMatchObject({
      description: change.changes.description,
    });
    suite.body.expectedContentVersion = updated.contentVersion;
    expect(data(await request(workspace, "DELETE", `${suite.path}${batchPath}`))).toMatchObject({
      batchId: batch.batchId,
    });
  }
  denied(
    await request(b, "POST", `${suiteB.path}/batch-preview`, { ...suiteB.body, targets: [agentA] }),
    404,
  );
  const before = await evaluationRows();
  const edit = { operations: [{ op: "retire", caseId: suiteA.caseId }] };
  denied(
    await request(b, "PATCH", `${suiteA.path}/cases`, {
      ...edit,
      expectedContentVersion: suiteA.body.expectedContentVersion,
    }),
    404,
  );
  denied(
    await request(b, "PATCH", `${suiteB.path}/cases`, {
      ...edit,
      expectedContentVersion: suiteB.body.expectedContentVersion,
    }),
    404,
  );
  expect(await evaluationRows()).toEqual(before);
});

it("另一个管理员可用 CLI 列出、读写并运行后台评测集，以及读取和比较批次", async () => {
  const { a, b } = workspaces;
  const suites = "/v1/admin/control/evaluation-suites";
  const { suiteId, contentVersion } = data<{ suiteId: string; contentVersion: number }>(
    await request(a.side.owner, "POST", suites, { name: "后台共用评测集", description: "" }),
    201,
  );
  const path = `${suites}/${suiteId}`;
  const listed = data<{ items: { suiteId: string }[] }>(await request(b, "GET", suites));
  expect(listed.items).toEqual(expect.arrayContaining([expect.objectContaining({ suiteId })]));
  expect(data(await request(b, "GET", path))).toEqual(
    data(await request(b.side.owner, "GET", path)),
  );

  const change = { expectedContentVersion: contentVersion, changes: { description: "更新说明" } };
  const readOnly = await accessTokens.create(b.side.owner.user.id, {
    name: "只读评测测试",
    scopes: ["agent-config:read"],
  });
  denied(await request({ authorization: `Bearer ${readOnly.token}` }, "PATCH", path, change), 403);
  const { contentVersion: updated } = data<{ contentVersion: number }>(
    await request(b, "PATCH", path, change),
  );
  expect(data(await request(a.side.owner, "GET", path))).toMatchObject(change.changes);

  await database.admin.query(
    "UPDATE platform_control_operators SET role='viewer' WHERE user_id=$1",
    [b.side.owner.user.id],
  );
  try {
    denied(await request(b.side.owner, "GET", path), 403);
    denied(await request(b, "GET", path), 403);
    denied(await request(b, "PATCH", path, change), 403);
  } finally {
    await database.admin.query(
      "UPDATE platform_control_operators SET role='admin' WHERE user_id=$1",
      [b.side.owner.user.id],
    );
  }

  const cases = data<{ contentVersion: number; changedCaseIds: string[] }>(
    await request(b, "PATCH", `${path}/cases`, {
      expectedContentVersion: updated,
      operations: [
        {
          op: "add",
          value: { name: "合成题", inputText: "合成输入", assertions: [], attachments: [] },
        },
      ],
    }),
  );
  expect(data(await request(b, "GET", `${path}/cases`))).toMatchObject({
    items: [{ caseId: cases.changedCaseIds[0], content: { inputText: "合成输入" } }],
  });
  const launch = {
    expectedContentVersion: cases.contentVersion,
    targets: [await createAgent(b, "shared_suite")],
    maxConcurrency: 1,
    repeats: 2,
  };
  expect(data(await request(b, "POST", `${path}/batch-preview`, launch))).toMatchObject({
    totalRuns: 2,
  });
  const { batches } = data<{ batches: { batchId: string }[] }>(
    await request(b, "POST", `${path}/batches`, launch),
    201,
  );
  expect(batches).toHaveLength(2);
  expect(data(await request(b, "GET", `${path}/batches`))).toMatchObject({
    items: expect.arrayContaining(
      batches.map(({ batchId }) => expect.objectContaining({ batchId })),
    ),
  });
  for (const { batchId } of batches)
    expect(data(await request(b, "GET", `${path}/batches/${batchId}`))).toMatchObject({ batchId });
  expect(
    data(
      await request(
        b,
        "GET",
        `${path}/matrix?batchIds=${batches.map(({ batchId }) => batchId).join(",")}`,
      ),
    ),
  ).toMatchObject({
    columns: batches.map(({ batchId }) => ({ batchId })),
    rows: [{ caseId: cases.changedCaseIds[0] }],
  });
});

it("后台评测集的真实用例仅向获准凭据开放正文和重放", async () => {
  const { a, b } = workspaces;
  const granted = await createUserAppRun(b, "shared_suite_source");
  const sourceText = "真实对话原文占位";
  const { tenantId } = b.side.owner.scope;
  const sourceRunId = granted.side.run.id;
  await database.admin.query(
    "UPDATE run_execution_inputs SET input_text=$3 WHERE tenant_id=$1 AND run_id=$2",
    [tenantId, sourceRunId, sourceText],
  );
  const root = "/v1/admin/control/evaluation-suites";
  const { suiteId } = data<{ suiteId: string }>(
    await request(a.side.owner, "POST", root, { name: "真实用例权限测试", description: "" }),
    201,
  );
  const path = `${root}/${suiteId}`;
  const imported = data<{ contentVersion: number; items: { caseId: string }[] }>(
    await request(a.side.owner, "POST", `${path}/import-cases`, {
      items: [
        { tenantId, runId: sourceRunId, textOnly: true, assertions: [{ kind: "local_grader" }] },
      ],
    }),
  );
  const importedCaseId = imported.items[0]?.caseId;
  expect(importedCaseId).toBeDefined();
  const updated = await request(b, "PATCH", path, {
    expectedContentVersion: imported.contentVersion,
    changes: { description: "更新说明" },
  });
  expect(updated.body.includes(sourceText)).toBe(false);
  const edited = await request(b, "PATCH", `${path}/cases`, {
    expectedContentVersion: data<{ contentVersion: number }>(updated).contentVersion,
    operations: [
      {
        op: "add",
        value: { name: "合成题", inputText: "合成输入", assertions: [], attachments: [] },
      },
    ],
  });
  expect(edited.body.includes(sourceText)).toBe(false);
  const { contentVersion, changedCaseIds } = data<{
    contentVersion: number;
    changedCaseIds: string[];
  }>(edited);
  const mixed = await request(b, "GET", `${path}/cases`);
  expect(data(mixed)).toMatchObject({
    contentAccess: true,
    items: [
      { caseId: importedCaseId, imported: true, name: "[已脱敏导入用例]" },
      { imported: false, content: { inputText: "合成输入" } },
    ],
  });
  expect(data(mixed)).not.toHaveProperty(["items", "0", "content"]);
  expect(mixed.body).not.toContain(sourceText);
  const readable = data(await request(granted, "GET", `${path}/cases`));
  expect(readable).toMatchObject({
    contentAccess: true,
    items: [
      { content: { inputText: sourceText } },
      { imported: false, content: { inputText: "合成输入" } },
    ],
  });
  const renamed = data<{ contentVersion: number }>(
    await request(b, "PATCH", `${path}/cases`, {
      expectedContentVersion: contentVersion,
      operations: [{ op: "update", caseId: importedCaseId, changes: { name: "新题名" } }],
    }),
  );
  expect(data(await request(granted, "GET", `${path}/cases`))).toMatchObject({
    items: [
      {
        name: "新题名",
        content: { inputText: sourceText, assertions: [{ kind: "local_grader" }] },
      },
      { imported: false, content: { inputText: "合成输入" } },
    ],
  });

  const launch = {
    expectedContentVersion: renamed.contentVersion,
    targets: [granted.target],
    maxConcurrency: 1,
  };
  const before = await evaluationRows();
  denied(await request(b, "POST", `${path}/batch-preview`, launch), 403);
  denied(await request(b, "POST", `${path}/batches`, launch), 403);
  expect(await evaluationRows()).toEqual(before);
  const safe = { ...launch, caseIds: changedCaseIds };
  expect(data(await request(b, "POST", `${path}/batch-preview`, safe))).toMatchObject({
    totalCases: 1,
  });
  expect(data(await request(b, "POST", `${path}/batches`, safe), 201)).toMatchObject({
    batches: [{ totalCases: 1 }],
  });

  const launchHeaders = { "idempotency-key": randomUUID() };
  const { batches } = data<{ batches: { batchId: string }[] }>(
    await request(granted, "POST", `${path}/batches`, launch, launchHeaders),
    201,
  );
  const beforeReplay = await evaluationRows();
  expect(
    data(await request(b, "POST", `${path}/batches`, launch, launchHeaders), 201),
  ).toMatchObject({ batches });
  expect(await evaluationRows()).toEqual(beforeReplay);
  const batchId = batches[0]?.batchId;
  expect(batchId).toBeDefined();
  const batch = `${path}/batches/${batchId}`;
  const cell = `${batch}/cases/${importedCaseId}`;
  const detail = await request(b, "GET", cell);
  expect(data(detail)).toMatchObject({ imported: true, contentAccess: false });
  expect(detail.body.includes(sourceText)).toBe(false);
  const matrix = await request(b, "GET", `${path}/matrix?batchIds=${batchId}`);
  expect(data(matrix)).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({ caseId: importedCaseId, imported: true }),
    ]),
  });
  expect(matrix.body.includes(sourceText)).toBe(false);
  denied(await request(b, "GET", `${cell}/grader-evidence`), 403);
  const ordinaryRuns = await request(b, "POST", runBase, { tenantId });
  expect(ordinaryRuns.statusCode).toBe(200);
  expect(ordinaryRuns.body.includes(sourceText)).toBe(false);
  denied(await request(b, "GET", `${runBase}/${tenantId}/${sourceRunId}/content`), 404);
});

it("评测文件导入和归档要求内容权限，拒绝时保留评测集及用例", async () => {
  const { a, b } = workspaces;
  const admin = tenants.platformAdmin;
  const suites = "/v1/admin/control/evaluation-suites";
  for (const [workspace, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const suite = data<{ suiteId: string; contentVersion: number }>(
      await request(workspace, "POST", suites, {
        name: `文件导入 ${workspace.side.owner.user.id}`,
        description: "合成评测集",
      }),
      201,
    );
    const path = `${suites}/${suite.suiteId}`;
    const upload = `${path}/cases/import?format=jsonl&mode=commit&expectedContentVersion=${suite.contentVersion}`;
    const body = `${JSON.stringify({ name: "合成用例", inputText: "合成输入", assertions: [] })}\n`;
    const content = { "content-type": "application/x-ndjson" };
    const before = await evaluationRows();
    for (const actor of [other, other.side.member, workspace]) {
      denied(await request(actor, "POST", upload, body, content), 403);
    }
    expect(await evaluationRows()).toEqual(before);
    const imported = data<{ contentVersion: number }>(
      await request(admin, "POST", upload, body, content),
    );
    expect(imported.contentVersion).toBeGreaterThan(suite.contentVersion);
    const afterImport = await evaluationRows();
    const revision = { "if-match": `"${imported.contentVersion}"` };
    for (const actor of [other, other.side.member, workspace]) {
      denied(await request(actor, "DELETE", path, undefined, revision), 403);
    }
    expect(await evaluationRows()).toEqual(afterImport);
    expect(data(await request(admin, "DELETE", path, undefined, revision))).toMatchObject({
      suiteId: suite.suiteId,
      status: "archived",
    });
  }
});

it("Agent 草稿、修订决策和恢复受工作流空间约束", async () => {
  const { a, b } = workspaces;
  const agentA = await createAgent(a, "maintenance");
  const agentB = await createAgent(b, "maintenance");
  const path = `${agentBase}/${agentA.definitionId}`;
  expect(data(await request(a.side.owner, "GET", `${path}/cli-ownership`))).toEqual({
    access: "mine",
  });
  expect(data(await request(b.side.owner, "GET", `${path}/cli-ownership`))).toEqual({
    access: "another",
  });
  denied(await request(b.side.member, "GET", `${path}/cli-ownership`), 403);
  const source = await agents.readAdminRevision(
    a.side.owner.user.id,
    agentA.definitionId,
    agentA.revisionId,
  );
  if (!source) throw new Error("缺少 Agent 修订夹具");
  const draft = {
    revisionId: `${agentA.definitionId}_next`,
    content: source.content,
    expectedGeneration: 1,
  };
  const state = () =>
    database.admin.query(
      `SELECT 'definitions' AS kind,id AS key,to_jsonb(definition) AS state FROM agent_definitions definition
     UNION ALL SELECT 'revisions',id,to_jsonb(revision) FROM agent_revisions revision
     UNION ALL SELECT 'audits',audit_id::text,to_jsonb(audit) FROM agent_definition_audits audit
     ORDER BY kind,key`,
    );
  async function rejectWrite(url: string, body: object, actor = b, status: 401 | 403 | 404 = 404) {
    const before = (await state()).rows;
    denied(await request(actor, "POST", url, body), status);
    expect((await state()).rows).toEqual(before);
  }
  await rejectWrite(
    agentBase,
    { id: "agent_member_denied", ...draft },
    { ...b, authorization: b.side.member.authorization },
    401,
  );
  await rejectWrite(`${path}/revisions`, draft);
  const next = data<{ id: string; definitionGeneration: number }>(
    await request(a, "POST", `${path}/revisions`, draft),
    201,
  );
  expect(next.id).toBe(draft.revisionId);
  expect(next.definitionGeneration).toBe(draft.expectedGeneration + 1);
  const declineUrl = `${path}/revisions/${next.id}/decline`;
  const decline = { expectedGeneration: next.definitionGeneration, reason: "另行核对" };
  await rejectWrite(declineUrl, decline);
  expect(data(await request(a, "POST", declineUrl, decline))).toMatchObject({
    outcome: "not_published",
  });
  denied(await request(b, "GET", `${path}/revisions/${next.id}`), 404);
  expect(
    data(
      await request(b, "GET", `${agentBase}/${agentB.definitionId}/revisions/${agentB.revisionId}`),
    ),
  ).toMatchObject({ id: agentB.revisionId });

  const revoked = await agents.revoke({
    ...agentA,
    actorUserId: a.side.owner.user.id,
    expectedGeneration: next.definitionGeneration,
    idempotencyKey: randomUUID(),
    reason: "准备恢复检查",
  });
  const restore = { revisionId: next.id, expectedGeneration: revoked.generation };
  await rejectWrite(`${path}/restore`, restore);
  expect(data(await request(a, "POST", `${path}/restore`, restore))).toMatchObject({
    id: agentA.definitionId,
    status: "published",
    currentRevisionId: next.id,
  });
});

it("Agent 目录、修订与 YAML 导入导出遵守工作流归属，浏览器管理操作须有后台权限", async () => {
  const { a, b } = workspaces;
  const agentA = await createAgent(a, "yaml");
  const agentB = await createAgent(b, "yaml");
  const state = async () =>
    (
      await database.admin.query(
        `SELECT to_jsonb(item) AS row FROM agent_definitions item
     UNION ALL SELECT to_jsonb(item) FROM agent_revisions item
     UNION ALL SELECT to_jsonb(item) FROM agent_definition_commands item
     UNION ALL SELECT to_jsonb(item) FROM agent_definition_audits item ORDER BY row`,
      )
    ).rows;
  const ordinary = a.side.member;
  const checked = async (
    actor: { authorization: string },
    method: Method,
    path: string,
    status: 401 | 403 | 404,
    payload?: object,
  ) => {
    const before = await state();
    denied(await request(actor, method, path, payload), status);
    expect(await state()).toEqual(before);
  };
  for (const [workflow, other, agent, foreign] of [
    [a, b, agentA, agentB],
    [b, a, agentB, agentA],
  ] as const) {
    const list = data<{ items: { definition: { id: string } }[] }>(
      await request(workflow, "GET", agentBase),
    );
    const ids = list.items.map(({ definition }) => definition.id);
    expect(ids).toContain(agent.definitionId);
    expect(ids).not.toContain(foreign.definitionId);
    const path = `${agentBase}/${agent.definitionId}`;
    const revisions = `${path}/revisions`;
    expect(data(await request(workflow, "GET", revisions))).toMatchObject({
      definition: { id: agent.definitionId },
      items: expect.arrayContaining([expect.objectContaining({ id: agent.revisionId })]),
    });
    await checked(other, "GET", revisions, 404);
    const exportPath = `${revisions}/${agent.revisionId}/export`;
    const exported = await request(workflow, "GET", exportPath);
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("application/yaml");
    await checked(other, "GET", exportPath, 404);
    await checked(ordinary, "GET", exportPath, 401);

    const source = await agents.readAdminRevision(
      workflow.side.owner.user.id,
      agent.definitionId,
      agent.revisionId,
    );
    if (!source) throw new Error("缺少 Agent 导出夹具");
    const importedId = `${agent.definitionId}_import`;
    const yaml = serializeAgentConfiguration({
      schemaVersion: 1,
      definition: { id: importedId },
      revision: { content: source.content },
    });
    const payload = { yaml, dryRun: false };
    await checked(ordinary, "POST", `${agentBase}/import`, 401, payload);
    expect(
      data(await request(workflow, "POST", `${agentBase}/import`, payload), 201),
    ).toMatchObject({ definition: { id: importedId } });

    const append = { yaml: exported.body, dryRun: false, expectedGeneration: 1 };
    await checked(other, "POST", `${path}/import`, 404, append);
    await checked(ordinary, "POST", `${path}/import`, 401, append);
    expect(data(await request(workflow, "POST", `${path}/import`, append), 201)).toMatchObject({
      status: "draft",
    });
    const ownership = { assigned: true, expectedGeneration: 2 };
    await checked(other, "PUT", `${path}/cli-ownership`, 403, ownership);
    await checked(ordinary, "PUT", `${path}/cli-ownership`, 403, ownership);
    const assigned = data<{ generation: number }>(
      await request(workflow.side.owner, "PUT", `${path}/cli-ownership`, ownership),
    );
    const deactivate = { expectedGeneration: assigned.generation };
    const deactivatePath = `${path}/deactivate`;
    await checked(other, "POST", deactivatePath, 404, deactivate);
    await checked(ordinary, "POST", deactivatePath, 401, deactivate);
    const headers = { "idempotency-key": randomUUID() };
    const disabled = data<{ generation: number }>(
      await request(workflow, "POST", deactivatePath, deactivate, headers),
    );
    expect(disabled).toMatchObject({
      id: agent.definitionId,
      status: "disabled",
      generation: assigned.generation + 1,
      currentRevisionId: agent.revisionId,
    });
    expect(data(await request(workflow, "POST", deactivatePath, deactivate, headers))).toEqual(
      disabled,
    );
    const { rows } = await database.admin.query(
      "SELECT actor_user_id, generation::text FROM agent_definition_audits WHERE definition_id=$1 AND action='disabled'",
      [agent.definitionId],
    );
    expect(rows).toEqual([
      { actor_user_id: workflow.side.owner.user.id, generation: String(disabled.generation) },
    ]);
    const tokenUse = await database.admin.query(
      "SELECT result FROM admin_access_token_audits WHERE token_id=$1 AND route=$2 ORDER BY result",
      [workflow.accessTokenId, `POST ${agentBase}/:definitionId/deactivate`],
    );
    expect(tokenUse.rows).toEqual(expect.arrayContaining([{ result: "scope_allowed" }]));
    const revoke = { expectedGeneration: disabled.generation, reason: "撤销合成发布版本" };
    const revokePath = `${revisions}/${agent.revisionId}/revoke`;
    await checked(other, "POST", revokePath, 403, revoke);
    await checked(ordinary, "POST", revokePath, 401, revoke);
    expect(data(await request(workflow.side.owner, "POST", revokePath, revoke))).toMatchObject({
      status: "revoked",
    });
  }
});

it("Agent 评测跨集分页，每个评测集按 Agent 汇总最近完成批次和次数", async () => {
  const admin = tenants.platformAdmin;
  const { a, b } = workspaces;
  const first = await createAgent(a, "history");
  const second = await createAgent(b, "history");
  const source = await agents.readAdminRevision(
    admin.user.id,
    first.definitionId,
    first.revisionId,
  );
  if (!source) throw new Error("缺少 Agent 历史夹具");
  const revisionPath = `${agentBase}/${first.definitionId}/revisions`;
  const evaluated = `${first.definitionId}_evaluated`;
  const draft = `${first.definitionId}_draft`;
  for (const [revisionId, expectedGeneration] of [
    [evaluated, 1],
    [draft, 2],
  ] as const) {
    data(
      await request(admin, "POST", revisionPath, {
        revisionId,
        expectedGeneration,
        content: { ...source.content, description: "只写在草稿里的简介" },
      }),
      201,
    );
  }
  const suites = "/v1/admin/control/evaluation-suites";
  const one = await evaluations.independent.createSuite(admin.user.id, {
    name: "历史甲",
    description: "",
  });
  const two = await evaluations.independent.createSuite(admin.user.id, {
    name: "历史乙",
    description: "",
  });
  const groupId = "history_samples";
  await database.admin.query(
    `INSERT INTO agent_evaluation_runs
       (id,definition_id,revision_id,suite_id,suite_version,tenant_id,created_by,status,
        max_concurrency,total_cases,passed_cases,failed_cases,created_at,finished_at,sample_group_id)
     VALUES
       ('history_finished',$1,$2,$3,1,$4,$5,'completed',1,2,2,0,now()-interval '4 hours',now()-interval '1 hour',$6),
       ('history_repeat',$1,$2,$3,1,$4,$5,'completed',1,2,1,1,now()-interval '3 hours',now()-interval '2 hours',$6),
       ('history_new',$1,$7,$3,1,$4,$5,'queued',1,2,0,0,now()-interval '30 minutes',NULL,NULL),
       ('history_other_suite',$1,$7,$8,1,$4,$5,'completed',1,1,1,0,now()-interval '1 hour',now(),NULL),
       ('history_other_agent',$9,$10,$3,1,$4,$5,'queued',1,2,0,0,now(),NULL,NULL)`,
    [
      first.definitionId,
      evaluated,
      one.suiteId,
      admin.scope.tenantId,
      admin.user.id,
      groupId,
      first.revisionId,
      two.suiteId,
      second.definitionId,
      second.revisionId,
    ],
  );
  const list = data<AdminAgentDefinitionList>(await request(admin, "GET", agentBase));
  expect(list.items.find(({ definition }) => definition.id === first.definitionId)).toMatchObject({
    description: source.content.description,
    pendingDraftRevisionId: draft,
    pendingDraftRevision: 3,
  });
  expect(list.items.find(({ definition }) => definition.id === second.definitionId)).toMatchObject({
    pendingDraftRevisionId: null,
    pendingDraftRevision: null,
  });
  const revisions = data<AdminAgentRevisionHistory>(await request(admin, "GET", revisionPath));
  expect(revisions.items.map(({ id, hasEvaluations }) => [id, hasEvaluations])).toEqual([
    [draft, false],
    [evaluated, true],
    [first.revisionId, true],
  ]);
  type BatchPage = EvaluationRedesignResponse<"listAgentBatches">["data"];
  type SuitePage = EvaluationRedesignResponse<"listSuiteAgents">["data"];
  const history = `/v1/admin/control/evaluations/batches?definitionId=${first.definitionId}`;
  const page = data<BatchPage>(await request(admin, "GET", `${history}&limit=1`));
  expect(page.items.map(({ batchId }) => batchId)).toEqual(["history_new"]);
  expect(page.nextCursor).toBeDefined();
  const tail = data<BatchPage>(await request(admin, "GET", `${history}&cursor=${page.nextCursor}`));
  expect(tail.items.map(({ batchId, suiteName }) => [batchId, suiteName])).toEqual([
    ["history_other_suite", "历史乙"],
    ["history_repeat", "历史甲"],
    ["history_finished", "历史甲"],
  ]);
  const filtered = `${history}&suiteId=${one.suiteId}&revisionId=${evaluated}`;
  expect((await request(admin, "GET", `${filtered}&cursor=${page.nextCursor}`)).statusCode).toBe(
    400,
  );
  const repeated = data<BatchPage>(await request(admin, "GET", filtered));
  expect(repeated.items).toMatchObject([
    {
      batchId: "history_repeat",
      revision: 2,
      passedCases: 1,
      totalCases: 2,
      sampleGroupId: groupId,
    },
    {
      batchId: "history_finished",
      revision: 2,
      passedCases: 2,
      totalCases: 2,
      sampleGroupId: groupId,
    },
  ]);
  expect(
    repeated.items[0]?.samples?.map(({ batchId, passedCases }) => [batchId, passedCases]),
  ).toEqual([
    ["history_finished", 2],
    ["history_repeat", 1],
  ]);
  expect(repeated.items[0]?.caseSetDigest).toBeUndefined();
  const latestEvaluated = data<BatchPage>(
    await request(admin, "GET", `${history}&revisionId=${evaluated}&latestPerSuite=true`),
  );
  expect(latestEvaluated.items.map(({ batchId }) => batchId)).toEqual(["history_repeat"]);
  const latestPage1 = data<BatchPage>(
    await request(admin, "GET", `${history}&latestPerSuite=true&limit=1`),
  );
  expect(latestPage1.items.map(({ batchId }) => batchId)).toEqual(["history_new"]);
  expect(latestPage1.nextCursor).toBeDefined();
  const latestPage2 = data<BatchPage>(
    await request(admin, "GET", `${history}&latestPerSuite=true&cursor=${latestPage1.nextCursor}`),
  );
  expect(latestPage2.items.map(({ batchId }) => batchId)).toEqual(["history_other_suite"]);
  expect(
    (await request(admin, "GET", `${history}&latestPerSuite=true&cursor=${page.nextCursor}`))
      .statusCode,
  ).toBe(400);
  const suiteAgents = `${suites}/${one.suiteId}/agents`;
  const agentsPage = data<SuitePage>(await request(admin, "GET", `${suiteAgents}?limit=1`));
  expect(agentsPage.nextCursor).toBeDefined();
  const agentsTail = data<SuitePage>(
    await request(admin, "GET", `${suiteAgents}?cursor=${agentsPage.nextCursor}`),
  );
  expect([...agentsPage.items, ...agentsTail.items]).toMatchObject([
    {
      definitionId: first.definitionId,
      displayName: source.content.displayName,
      batchCount: 3,
      latestCompletedBatch: { batchId: "history_finished", passedCases: 2, revision: 2 },
    },
    { definitionId: second.definitionId, batchCount: 1, latestCompletedBatch: null },
  ]);
  // 同 created_at 按 id DESC 排序，并在带真实用例作业时仅对 latestPerSuite 返回题目集合摘要。
  const tieTime = new Date(Date.now() - 10 * 60_000).toISOString();
  await database.admin.query(
    `INSERT INTO agent_evaluation_runs
       (id,definition_id,revision_id,suite_id,suite_version,tenant_id,created_by,status,
        max_concurrency,total_cases,passed_cases,failed_cases,created_at,finished_at)
     VALUES
       ('history_tie_a',$1,$2,$3,1,$4,$5,'completed',1,1,1,0,$6,$6),
       ('history_tie_b',$1,$2,$3,1,$4,$5,'completed',1,1,0,1,$6,$6)`,
    [first.definitionId, evaluated, one.suiteId, admin.scope.tenantId, admin.user.id, tieTime],
  );
  await database.admin.query(
    `INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text,assertions)
     VALUES ('case_digest_1',$1,'摘要题','输入','[]'::jsonb)
     ON CONFLICT (suite_id,id) DO NOTHING`,
    [one.suiteId],
  );
  await database.admin.query(
    `INSERT INTO agent_evaluation_case_jobs
       (evaluation_run_id,suite_id,case_id,status,tenant_id,case_snapshot,case_name,assertions_snapshot)
     VALUES ('history_tie_b',$1,'case_digest_1','completed',$2,'{}'::jsonb,'摘要题','[]'::jsonb)`,
    [one.suiteId, admin.scope.tenantId],
  );
  const tiedLatest = data<BatchPage>(
    await request(admin, "GET", `${history}&revisionId=${evaluated}&latestPerSuite=true`),
  );
  expect(tiedLatest.items.map(({ batchId }) => batchId)).toEqual(["history_tie_b"]);
  expect(tiedLatest.items[0]?.caseSetDigest).toMatch(/^[0-9a-f]{32}$/u);
  const plainAfterTie = data<BatchPage>(
    await request(admin, "GET", `${history}&revisionId=${evaluated}&limit=1`),
  );
  expect(plainAfterTie.items[0]?.caseSetDigest).toBeUndefined();
  denied(await request(b.side.member, "GET", history), 403);
  denied(await request(b.side.member, "GET", `${history}&latestPerSuite=true`), 403);
  denied(await request(b.side.member, "GET", suiteAgents), 403);
  denied(await request(a, "GET", history), 403);
  denied(await request(a, "GET", `${history}&latestPerSuite=true`), 403);
  denied(await request(a, "GET", suiteAgents), 403);
});

it("评测导入校验源运行所属空间和内容权限", async () => {
  const { a, b } = workspaces;
  const admin = tenants.platformAdmin;
  const root = "/v1/admin/control/evaluation-suites";
  const reviewerModels = "/v1/admin/control/evaluations/reviewer-models";
  expect(data(await request(admin, "GET", reviewerModels))).toMatchObject({ contentAccess: true });
  denied(await request(b.side.member, "GET", reviewerModels), 403);
  const suite = data<{ suiteId: string; contentVersion: number }>(
    await request(admin, "POST", root, {
      name: "运行导入对照",
      description: "测试导入来源",
    }),
    201,
  );
  const path = `${root}/${suite.suiteId}/import-case`;
  const input = {
    tenantId: a.side.owner.scope.tenantId,
    runId: a.side.run.id,
    expectedContentVersion: suite.contentVersion,
    caseName: "导入的运行",
    textOnly: true,
  };
  const rows = async () => {
    const result = await database.admin.query(
      `SELECT s.content_version, c.id,c.name FROM agent_evaluation_suites s
       LEFT JOIN agent_evaluation_cases c ON c.suite_id=s.id WHERE s.id=$1 ORDER BY c.id`,
      [suite.suiteId],
    );
    return result.rows;
  };
  const before = await rows();
  denied(await request(b.side.member, "POST", path, input), 403);
  denied(
    await request(admin, "POST", path, { ...input, tenantId: b.side.owner.scope.tenantId }),
    404,
  );
  expect(await rows()).toEqual(before);
  expect(data(await request(admin, "POST", path, input), 201)).toMatchObject({
    suiteId: suite.suiteId,
    testCase: { name: input.caseName, imported: true },
  });
});

it("评测来源和附件读取校验运行、对话、评测集与副本的标识组合", async () => {
  const { a, b } = workspaces;
  const admin = tenants.platformAdmin;
  const base = "/v1/admin/control/evaluations/import-sources";
  const suites = "/v1/admin/control/evaluation-suites";
  expect(data(await request(admin, "GET", `${base}/access`))).toEqual({ contentAccess: true });
  denied(await request(a.side.member, "GET", `${base}/access`), 403);
  for (const [workspace, other] of [
    [a, b],
    [b, a],
  ] as const) {
    const { side } = workspace;
    const { tenantId } = side.owner.scope;
    const source = { tenantId, runId: side.run.id, textOnly: true };
    const foreign = { ...source, tenantId: other.side.owner.scope.tenantId };
    const turns = `${base}/threads/${tenantId}/${side.thread.id}/turns`;
    const wrongTurns = `${base}/threads/${foreign.tenantId}/${side.thread.id}/turns`;
    expect(data(await request(admin, "POST", `${base}/runs`, { tenantId }))).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ runId: side.run.id })]),
    });
    const outside = data<{ items: { runId: string }[] }>(
      await request(admin, "POST", `${base}/runs`, { tenantId: foreign.tenantId }),
    );
    expect(outside.items.map(({ runId }) => runId)).not.toContain(side.run.id);
    denied(await request(other.side.member, "POST", `${base}/runs`, { tenantId }), 403);
    expect(data(await request(admin, "GET", turns))).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ runId: side.run.id })]),
    });
    denied(await request(admin, "GET", wrongTurns), 404);
    denied(await request(other.side.member, "GET", turns), 403);
    expect(data(await request(admin, "POST", `${base}/preview`, source))).toMatchObject({
      runId: source.runId,
    });
    denied(await request(admin, "POST", `${base}/preview`, foreign), 404);
    denied(await request(other.side.member, "POST", `${base}/preview`, source), 403);

    const suite = data<{ suiteId: string }>(
      await request(workspace, "POST", suites, {
        name: `来源 ${tenantId}`,
        description: "合成来源",
      }),
      201,
    );
    const { suiteId } = suite;
    const draftPath = `${base}/drafts`;
    const importPath = `${suites}/${suiteId}/import-cases`;
    const draft = { suiteId, items: [source] };
    const payload = { items: [{ ...source, assertions: [] }] };
    const before = await evaluationRows();
    denied(await request(other.side.member, "POST", draftPath, draft), 403);
    denied(await request(other, "POST", draftPath, draft), 403);
    denied(await request(other.side.member, "POST", importPath, payload), 403);
    denied(await request(other, "POST", importPath, payload), 403);
    expect(
      data(await request(admin, "POST", draftPath, { ...draft, items: [foreign] })),
    ).toMatchObject({
      items: [{ status: "failed" }],
    });
    expect(
      data(await request(admin, "POST", importPath, { items: [{ ...foreign, assertions: [] }] })),
    ).toMatchObject({
      items: [{ status: "failed" }],
    });
    expect(await evaluationRows()).toEqual(before);
    expect(data(await request(admin, "POST", draftPath, draft))).toMatchObject({
      items: [{ status: "ready", runId: side.run.id }],
    });
    const imported = data<{ items: { caseId: string; status: string }[] }>(
      await request(admin, "POST", importPath, payload),
    );
    expect(imported.items).toMatchObject([{ status: "added" }]);
    const [testCase] = imported.items;
    if (!testCase) throw new Error("缺少评测用例夹具");
    const copyId = `copy_${side.run.id}`;
    const bytes = Buffer.from(`评测附件 ${tenantId}`);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    evaluationBodies.set(copyId, bytes);
    await database.admin.query(
      `INSERT INTO agent_evaluation_case_attachments(copy_id,suite_id,case_id,source_tenant_id,
         source_thread_id,source_run_id,source_resource_id,source_version_id,name,media_type,size_bytes,
         sha256,incarnation_id,physical_object_key,imported_by_user_id,import_audit_id)
       VALUES($1,$2,$3,$4,$5,$6,'fixture_resource','fixture_version','fixture.txt','text/plain',
          $7,$8,$9,$10,$11,'fixture_import')`,
      [
        copyId,
        suiteId,
        testCase.caseId,
        tenantId,
        side.thread.id,
        side.run.id,
        bytes.length,
        sha256,
        randomUUID(),
        `fixture/protected/${copyId}`,
        admin.user.id,
      ],
    );
    const download = `${suites}/${suiteId}/cases/${testCase.caseId}/attachments/${copyId}/content`;
    const seeded = await evaluationRows();
    const calls = readEvaluationAttachment.mock.calls.length;
    for (const actor of [workspace, other, other.side.member]) {
      denied(await request(actor, "GET", download), 403);
    }
    denied(await request(admin, "GET", download.replace(copyId, `copy_${other.side.run.id}`)), 404);
    expect(await evaluationRows()).toEqual(seeded);
    expect(readEvaluationAttachment.mock.calls.length).toBe(calls);
    const response = await request(admin, "GET", download);
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(bytes);
  }
});

it("用户端绑定预览和 CLI 发布待办按所属工作区授权", async () => {
  const { a, b } = workspaces;
  const { definitionId, revisionId } = await createAgent(a, "publication");
  const authorizedA = await addDelegation(a, "user-app:write");
  const authorizedB = await addDelegation(b, "user-app:write");
  const { userId } = a.side.owner.scope;
  const userApp = new PgUserAppRepository(database.control);
  const initial = await userApp.read(userId);
  const body = { expectedGeneration: initial.generation };
  const path = `/v1/admin/control/user-app/cli-binding/${definitionId}`;
  expect(data(await request(authorizedA, "POST", path, body))).toMatchObject({
    status: "pending_confirmation",
    agent: { id: definitionId },
  });
  denied(await request(authorizedB, "POST", path, body), 404);
  denied(await request(a, "POST", path, body), 403);
  expect(await userApp.read(userId)).toEqual(initial);

  await userApp.save(userId, {
    ...body,
    requestId: randomUUID(),
    agentDefinitionId: definitionId,
    enabled: true,
  });
  const source = await agents.readAdminRevision(userId, definitionId, revisionId);
  if (!source) throw new Error("缺少绑定 Agent 的版本夹具");
  const revisions = `${agentBase}/${definitionId}/revisions`;
  const next = data<{ id: string; definitionGeneration: number }>(
    await request(a, "POST", revisions, {
      revisionId: `${definitionId}_next`,
      expectedGeneration: 1,
      content: source.content,
    }),
    201,
  );
  const proposal = data<{ status: string; confirmationUrl: string }>(
    await request(a, "POST", `${revisions}/${next.id}/publish`, {
      expectedGeneration: next.definitionGeneration,
    }),
  );
  expect(proposal.status).toBe("pending_confirmation");
  const requestId = new URL(proposal.confirmationUrl, "http://localhost").searchParams.get(
    "confirmPublication",
  );
  expect(requestId).toBeTruthy();
  const inspect = `${agentBase}/${definitionId}/cli-publications/${requestId}`;
  expect(data(await request(a.side.owner, "GET", inspect))).toMatchObject({
    id: requestId,
    definitionId,
    currentVersion: 1,
    targetVersion: 2,
  });
  denied(await request(b.side.owner, "GET", inspect), 404);
  const publicationState = () =>
    database.admin.query(
      "SELECT current_revision_id,generation FROM agent_definitions WHERE id=$1",
      [definitionId],
    );
  const before = (await publicationState()).rows;
  denied(
    await request(b, "POST", `${revisions}/${next.id}/publish`, {
      expectedGeneration: next.definitionGeneration,
    }),
    404,
  );
  denied(await request(b.side.owner, "POST", inspect, {}), 404);
  expect((await publicationState()).rows).toEqual(before);
  expect(data(await request(a.side.owner, "POST", inspect, {}))).toMatchObject({
    id: definitionId,
    currentRevisionId: next.id,
  });
});

it("只有 Agent 配置读取权限的 CLI 凭据无法读取运行，撤销后也不能读取权限状态", async () => {
  const { token, accessToken } = await accessTokens.create(tenants.platformAdmin.user.id, {
    name: "仅配置读取",
    scopes: ["agent-config:read"],
  });
  const cli = { authorization: `Bearer ${token}` };
  const probe = "/v1/admin/control/agent-access";
  expect((await request(cli, "GET", probe)).statusCode).toBe(200);
  denied(await request(cli, "GET", runUrl(tenants.a)), 403);
  await expect(accessTokens.revoke(accessToken.id)).resolves.toBe(true);
  denied(await request(cli, "GET", probe), 401);
});

it("平台模型和记忆配置只允许具备后台权限的账号查询及发布", async () => {
  const admin = tenants.platformAdmin;
  const outsider = tenants.b.owner;
  const unprivileged = tenants.b.member;
  const context = () => ({
    actorUserId: admin.user.id,
    idempotencyKey: randomUUID(),
    requestDigest: randomBytes(32).toString("hex"),
  });
  const memory = await controlService.createMemoryDraft(context(), {
    providerKey: "fixture_memory",
    displayName: "测试记忆",
    providerKind: "mem0",
    baseUrl: "https://memory.example.invalid/v1",
    apiSecretRef: "deployment:memory-api",
    scopeSecretRef: "deployment:memory-scope",
    requestTimeoutMs: 1000,
    enabled: true,
  });
  const model = await controlService.createModelDraft(context(), {
    providerKey: "fixture_model",
    displayName: "测试模型",
    baseUrl: "https://model.example.invalid/v1",
    protocol: "openai-completions",
    defaultModelId: "fixture-model",
    apiKey: randomBytes(24).toString("hex"),
    models: [
      {
        id: "fixture-model",
        name: "测试模型",
        enabled: true,
        reasoning: false,
        input: ["text"],
        contextWindow: 16_384,
        maxTokens: 2048,
      },
    ],
  });
  const memoryRoot = "/v1/admin/control/memory-providers";
  const modelRoot = "/v1/admin/control/model-providers";
  expect(data(await request(admin, "GET", memoryRoot))).toMatchObject({
    items: [{ configuration: { providerKey: memory.configuration.providerKey } }],
  });
  denied(await request(unprivileged, "GET", memoryRoot), 401);

  const snapshot = async () => {
    const { rows } = await database.admin.query(
      `WITH state AS (
         SELECT 'probe' AS kind,to_jsonb(probe) AS row FROM admin_control_provider_probes probe
         UNION ALL SELECT 'active',to_jsonb(active) FROM admin_control_active_configs active
         UNION ALL SELECT 'revision',to_jsonb(revision) FROM admin_control_config_revisions revision
         UNION ALL SELECT 'command',to_jsonb(command) FROM admin_control_commands command
         UNION ALL SELECT 'audit',to_jsonb(audit) FROM admin_control_audits audit
       )
       SELECT kind,encode(sha256(convert_to(row::text,'UTF8')),'hex') AS digest
       FROM state ORDER BY kind,digest`,
    );
    return rows;
  };
  const memoryPath = `${memoryRoot}/${memory.configuration.providerKey}/revisions/${memory.revision}`;
  const modelPath = `${modelRoot}/${model.configuration.providerKey}/revisions/${model.revision}`;
  for (const [path, versionToken] of [
    [memoryPath, memory.versionToken],
    [modelPath, model.versionToken],
  ] as const) {
    const probe = `${path}/probe`;
    const publish = `${path}/publish`;
    const probeBody = { expectedVersionToken: versionToken };
    const beforeProbe = await snapshot();
    denied(await request(unprivileged, "POST", probe, probeBody), 401);
    denied(await request(workspaces.b, "POST", probe, probeBody), 403);
    expect(await snapshot()).toEqual(beforeProbe);
    const probed = data<{ versionToken: number }>(await request(admin, "POST", probe, probeBody));
    expect(probed).toMatchObject({ probeStatus: "healthy" });

    const publishBody = { expectedVersionToken: probed.versionToken };
    const beforePublish = await snapshot();
    denied(await request(unprivileged, "POST", publish, publishBody), 401);
    denied(await request(workspaces.b, "POST", publish, publishBody), 403);
    expect(await snapshot()).toEqual(beforePublish);
    expect(data(await request(admin, "POST", publish, publishBody))).toMatchObject({
      status: "active",
    });
  }
  expect(data(await request(outsider, "GET", memoryRoot))).toMatchObject({
    items: [{ configuration: { providerKey: memory.configuration.providerKey } }],
  });
});
