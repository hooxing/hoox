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
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  type AdminControlApiDependencies,
  createAdminControlApiApp,
} from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { createAdminAccessTokenAuthResolver } from "../../runtime-ts/apps/admin-control-api/src/session-auth.js";
import {
  AdminControlService,
  RunExplorerService,
} from "../../runtime-ts/packages/admin-control/src/index.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgAdminAccessTokenRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-access-tokens.js";
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgAdminRunExplorerRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-run-explorer.js";
import { PgAgentDefinitionRepository } from "../../runtime-ts/packages/persistence/src/pg-agent-definition.js";
import { PgEvaluationRepository } from "../../runtime-ts/packages/persistence/src/pg-evaluation.js";
import { PgRunScreeningRepository } from "../../runtime-ts/packages/persistence/src/pg-run-screening.js";
import { PgUserAppRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import { withTenantTransaction } from "../../runtime-ts/packages/persistence/src/postgres.js";
import { PgRunTrajectoryStore } from "../../runtime-ts/packages/persistence/src/run-trajectory-store.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
} from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
let app: ReturnType<typeof createAdminControlApiApp>;
let accessTokens: PgAdminAccessTokenRepository;
let workspaces: { a: Workspace; b: Workspace };
let agents: PgAgentDefinitionRepository;
let evaluations: PgEvaluationRepository;
let controlService: AdminControlService;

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
  evaluations = new PgEvaluationRepository(control);
  const a = await seedWorkspaceAccess(tenants.a);
  const b = await seedWorkspaceAccess(tenants.b);
  workspaces = { a, b };
  const runRepository = new PgAdminRunExplorerRepository(control);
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
      new PgRunTrajectoryStore(control, {} as never, undefined),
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
type Method = "GET" | "PATCH" | "POST";

function request(actor: { authorization: string }, method: Method, url: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: { authorization: actor.authorization, "idempotency-key": randomUUID() },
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

async function createUserAppRun(workspaceAccess: Workspace) {
  const { side } = workspaceAccess;
  const { owner } = side;
  const { tenantId, userId } = owner.scope;
  const { definitionId } = await createAgent(workspaceAccess, "user_app");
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
        id: threadId(`thread_user_app_${tenantId}`),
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
  const run = createRun({ id: runId(`run_user_app_${tenantId}`), thread, now });
  const workspace = createWorkspace({
    id: workspaceId(`workspace_user_app_${tenantId}`),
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
  return { side: { ...side, thread, run, workspace }, attemptId, ...cli };
}

async function addDelegation(
  { side }: Workspace,
  permission: "user-app-runs:read" | "user-app:write",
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

it("后台运行列表按工作流凭据绑定的空间过滤", async () => {
  const { a, b } = workspaces;
  for (const workspace of [a, b]) {
    const { tenantId } = workspace.side.owner.scope;
    const page = data<{ items: { runId: string; tenantId: string }[] }>(
      await request(workspace, "POST", runBase, { tenantId }),
    );
    expect(page.items.map((run) => [run.runId, run.tenantId])).toEqual([
      [workspace.side.run.id, tenantId],
    ]);
  }
  denied(await request(b, "POST", runBase, { tenantId: a.side.owner.scope.tenantId }), 404);
  const all = data<{ items: { runId: string }[] }>(
    await request(tenants.platformAdmin, "POST", runBase, {}),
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

it.each(["", "/content", "/trajectory"])("后台运行读取 %s 校验空间和 Attempt", async (suffix) => {
  const { a, b } = workspaces;
  const path = (workspace: Workspace, attemptId = workspace.attemptId) =>
    `${runUrl(workspace.side)}${suffix}?attemptId=${attemptId}`;
  const own = data(await request(a, "GET", path(a)));
  expect(own).toMatchObject(
    suffix === "/trajectory"
      ? { events: [], hasMore: false }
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
    for (const suffix of ["", "/content", "/trajectory"]) {
      const url = `${runUrl(owner.side, runRoot)}${suffix}?attemptId=${owner.attemptId}`;
      expect((await request(owner, "GET", url)).statusCode).toBe(200);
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

it("评测集、用例和批次仅对所属工作流凭据可见", async () => {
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
    expect(data(await request(workspace, "GET", `${suite.path}/batches`))).toMatchObject({
      items: suite.batches.map(({ batchId }) => ({ batchId })),
    });
    expect(
      data(await request(workspace, "POST", `${suite.path}/batch-preview`, suite.body)),
    ).toMatchObject({ suiteId: suite.suiteId, totalCases: 1 });
    const [batch] = suite.batches;
    if (!suite.caseId || !batch) throw new Error("缺少评测批次夹具");
    const trajectory = `/batches/${batch.batchId}/cases/${suite.caseId}/trajectory`;
    expect(data(await request(workspace, "GET", `${suite.path}${trajectory}`))).toMatchObject({
      events: [],
    });
    denied(await request(other, "GET", `${suite.path}${trajectory}`), 404);
    const exportPath = `/cases/export?format=jsonl&contentVersion=${suite.body.expectedContentVersion}`;
    for (const suffix of ["", "/cases", "/batches"])
      denied(await request(other, "GET", `${suite.path}${suffix}`), 404);
    denied(await request(workspace, "GET", `${suite.path}${exportPath}`), 403);
    const exported = await request(tenants.platformAdmin, "GET", `${suite.path}${exportPath}`);
    expect(exported.statusCode).toBe(200);
    expect(exported.body).toContain("所属空间用例");
    denied(await request(other, "POST", `${suite.path}/batch-preview`, suite.body), 404);
  }
  denied(
    await request(b, "POST", `${suiteB.path}/batch-preview`, { ...suiteB.body, targets: [agentA] }),
    404,
  );
  const read = () =>
    database.admin.query(
      "SELECT suite_id,id,name,removed_at FROM agent_evaluation_cases ORDER BY suite_id,id",
    );
  const before = (await read()).rows;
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
  expect((await read()).rows).toEqual(before);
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
