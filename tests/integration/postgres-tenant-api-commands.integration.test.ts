import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PgEvaluationRepository } from "../../runtime-ts/packages/persistence/src/pg-evaluation.js";
import { PgEvaluationDriver } from "../../runtime-ts/packages/persistence/src/pg-evaluation-driver.js";
import { withTransaction } from "../../runtime-ts/packages/persistence/src/postgres.js";
import { createHttpIsolation, type HttpIsolation } from "./tenant-isolation-http.js";

let fixture: HttpIsolation;

beforeAll(async () => {
  fixture = await createHttpIsolation();
}, 60_000);

afterAll(async () => fixture?.close());

const definitionId = "agent_default";
const revisionId = "agent_default_revision_platform_memory";

it("Agent 目录隔离各空间发布的私有定义", async () => {
  const { a, b, platformAdmin } = fixture.tenants;
  for (const [side, label] of [
    [a, "alpha"],
    [b, "beta"],
  ] as const) {
    const id = `agent_isolation_${label}`;
    await withTransaction(fixture.database.admin, async (client) => {
      await client.query(
        "INSERT INTO agent_definitions(id,status,generation,cli_workspace_id,runtime_public,current_revision_id) VALUES($1,'published',1,$2,false,$3)",
        [id, side.owner.scope.tenantId, `${id}_revision`],
      );
      await client.query(
        `INSERT INTO agent_revisions(id,definition_id,revision,status,content,content_digest,created_by)
         SELECT $1,$2,1,'published',content,content_digest,$3 FROM agent_revisions WHERE id=$4`,
        [`${id}_revision`, id, side.owner.user.id, revisionId],
      );
    });
  }
  for (const [actor, expected] of [
    [a.owner, [definitionId, "agent_isolation_alpha"]],
    [b.owner, [definitionId, "agent_isolation_beta"]],
    [a.member, [definitionId]],
    [platformAdmin, [definitionId]],
  ] as const) {
    const items = fixture.ok<{ items: { id: string }[] }>(
      await fixture.request(actor, "GET", "/v1/agents"),
    ).items;
    expect(items.map(({ id }) => id)).toEqual(expected);
  }
  fixture.refuse(
    await fixture.request(b.owner, "GET", "/v1/agents", undefined, {
      tenantId: a.owner.scope.tenantId,
    }),
    [403, 404],
  );
});

it("试跑只允许后台操作者在自己的个人空间受理", async () => {
  const { a, b } = fixture.tenants;
  const { admin } = fixture.database;
  await admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'operator','active')",
    [a.owner.user.id],
  );
  const path = "/v1/playground/runs";
  const body = { definitionId, revisionId, message: "试跑隔离验证" };
  expect(fixture.ok(await fixture.request(a.owner, "POST", path, body))).toMatchObject({
    tenantId: a.owner.scope.tenantId,
  });
  const tables = [
    "threads",
    "runs",
    "run_dispatch_outbox",
    "run_playground_mocks",
    "run_agent_snapshots",
  ];
  for (const actor of [a.member, b.owner]) {
    await fixture.unchanged(tables, () => fixture.request(actor, "POST", path, body), [403]);
  }
  await fixture.unchanged(
    tables,
    () => fixture.request(a.owner, "POST", path, body, { tenantId: b.owner.scope.tenantId }),
    [403, 404],
  );
});

it("内部评测命令只接受与空间、身份和计划运行匹配的租约", async () => {
  const { a, b } = fixture.tenants;
  const { admin, control } = fixture.database;
  const evaluations = new PgEvaluationRepository(control);
  for (const { owner } of [a, b]) {
    await admin.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active') ON CONFLICT (user_id) DO UPDATE SET role='admin'",
      [owner.user.id],
    );
    const suite = await evaluations.independent.createSuite(owner.user.id, {
      name: `评测 ${owner.user.id}`,
      description: "",
    });
    const edited = await evaluations.independent.updateCases(owner.user.id, suite.suiteId, {
      expectedContentVersion: suite.contentVersion,
      operations: [
        {
          op: "add",
          value: { name: "租约验证", inputText: "评测输入", assertions: [], attachments: [] },
        },
      ],
    });
    await evaluations.launchBatches(
      owner.user.id,
      suite.suiteId,
      {
        expectedContentVersion: edited.contentVersion,
        maxConcurrency: 1,
        targets: [{ definitionId, revisionId }],
      },
      randomUUID(),
    );
  }
  async function unused(): Promise<never> {
    throw new Error("测试只领取评测租约");
  }
  const driver = new PgEvaluationDriver(control, unused, unused, {
    globalLimit: 2,
    leaseMs: 60_000,
    pollMs: 1_000,
  });
  const first = await driver.claim();
  const second = await driver.claim();
  if (!first || !second) throw new Error("缺少评测租约");
  const tables = ["agent_evaluation_case_jobs", "runs", "threads", "run_dispatch_outbox"];
  const path = "/internal/evaluation-command";
  for (const [lease, otherLease] of [
    [first, second],
    [second, first],
  ] as const) {
    const { batchId, tenantId, userId, plannedRunId, generation } = lease;
    const body = { batchId, tenantId, userId, plannedRunId, generation };
    const actor = { authorization: `Bearer ${lease.token}` };
    await fixture.unchanged(tables, () =>
      fixture.request({ authorization: `Bearer ${otherLease.token}` }, "POST", path, body),
    );
    await fixture.unchanged(tables, () =>
      fixture.request(actor, "POST", path, { ...body, userId: a.member.user.id }),
    );
    await fixture.unchanged(tables, () =>
      fixture.request(actor, "POST", path, { ...body, tenantId: otherLease.tenantId }),
    );
    await fixture.unchanged(tables, () => fixture.request(a.member, "POST", path, body), [401]);
    const response = await fixture.request(actor, "POST", path, body);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "active" });
  }
});

it("内部附件命令绑定单独的短期凭据，拒绝时不消费命令", async () => {
  const { a, b } = fixture.tenants;
  const { admin } = fixture.database;
  const commands = await Promise.all(
    [a, b].map(async (side) => {
      const commandId = `cleanup_${side.owner.user.id}`;
      const token = randomUUID();
      await admin.query(
        `INSERT INTO agent_evaluation_attachment_commands(command_id,command_token,action,actor_user_id,expires_at)
       VALUES($1,$2,'cleanup_staging',$3,clock_timestamp()+interval '1 minute')`,
        [commandId, token, side.owner.user.id],
      );
      return { commandId, token, side };
    }),
  );
  const path = "/internal/evaluation-attachment-command";
  const tables = [
    "agent_evaluation_attachment_commands",
    "agent_evaluation_materialization_staging",
  ];
  for (const command of commands) {
    const other = commands.find(({ commandId }) => commandId !== command.commandId);
    if (!other) throw new Error("缺少独立附件命令");
    const payload = { commandId: command.commandId, action: "cleanup_staging" };
    await fixture.unchanged(tables, () =>
      fixture.request({ authorization: `Bearer ${other.token}` }, "POST", path, payload),
    );
    await fixture.unchanged(
      tables,
      () => fixture.request(command.side.member, "POST", path, payload),
      [401],
    );
    const actor = { authorization: `Bearer ${command.token}` };
    const response = await fixture.request(actor, "POST", path, payload);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "completed", cleaned: 0 });
    await fixture.unchanged(tables, () => fixture.request(actor, "POST", path, payload));
  }
});
