import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RunExplorerService } from "../../runtime-ts/packages/admin-control/src/index.js";
import type { ScreeningDecisionOutcome } from "../../runtime-ts/packages/admin-control/src/run-screening.js";
import type { BlobStore } from "../../runtime-ts/packages/persistence/src/blob-store.js";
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
import { PgBlobLifecycleRepository } from "../../runtime-ts/packages/persistence/src/pg-blob-lifecycle.js";
import { PgIntegrationAdminRepository } from "../../runtime-ts/packages/persistence/src/pg-integration-admin.js";
import { PgModelCallFailures } from "../../runtime-ts/packages/persistence/src/pg-model-call-failures.js";
import { PgRunFeedbackRepository } from "../../runtime-ts/packages/persistence/src/pg-run-feedback.js";
import { PgRunScreeningRepository } from "../../runtime-ts/packages/persistence/src/pg-run-screening.js";
import {
  enqueueRunStatusWebhook,
  enqueueWebhookEvent,
} from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { RunTrajectoryCipher } from "../../runtime-ts/packages/persistence/src/run-trajectory-cipher.js";
import {
  listRunTrajectoryCleanupTenants,
  PgRunTrajectoryStore,
} from "../../runtime-ts/packages/persistence/src/run-trajectory-store.js";
import { PgRunExperienceReadRepository } from "../../runtime-ts/packages/persistence/src/runtime.js";
import {
  S3BlobStore,
  S3StableBlobGarbageCollector,
  type S3ObjectClient,
  type S3PutObjectInput,
} from "../../runtime-ts/packages/persistence/src/s3-blob-store.js";
import { PgThreadContinuityMetrics } from "../../runtime-ts/packages/persistence/src/thread-continuity.js";
import { DurableTraceBlobPersistenceAdapter } from "../../runtime-ts/packages/persistence/src/trace-blob-persistence-adapter.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Run 浏览器集成测试缺少 ${name}；不会输出配置值`);
  return value;
}

const bootstrapUrl = requiredEnvironment("DATABASE_BOOTSTRAP_URL");
const unique = `${process.pid}_${Date.now().toString(36)}`;
const schema = `it_run_explorer_${unique}`;
const roles = {
  runtimeRole: `it_rex_runtime_${unique}`,
  migratorRole: `it_rex_migrator_${unique}`,
  skillPublisherRole: `it_rex_publisher_${unique}`,
  trajectoryDirectoryRole: `it_rex_directory_${unique}`,
  workerCoordinatorRole: `it_rex_worker_${unique}`,
  teamCoordinatorRole: `it_rex_team_${unique}`,
  adminControlRole: `it_rex_control_${unique}`,
};
const migrationSourceDirectory = fileURLToPath(
  new URL("../../runtime-ts/packages/persistence/migrations/", import.meta.url),
);
let migrationDirectory: string | undefined;
const security = { ...roles, schema };
const migrationOptions = () => ({
  ...security,
  ...(migrationDirectory === undefined ? {} : { directory: migrationDirectory }),
});
const passwords = new Map(
  Object.values(roles).map((role) => [role, randomBytes(24).toString("hex")]),
);
const secret = "SECRET-用户与模型正文";
let administrator!: Pool;
let migrator!: Pool;
let control!: Pool;
let runtime!: Pool;
let created = false;

function roleUrl(role: string): string {
  const url = new URL(bootstrapUrl);
  url.username = role;
  const password = passwords.get(role);
  if (password === undefined) throw new Error("测试数据库角色缺少凭据");
  url.password = password;
  return url.toString();
}

/**
 * 夹具只关心控制面读取边界：以数据库管理员身份在 replica 模式下直接写入 Run 相关行，
 * 跳过与本测试无关的外键链（工作区、执行输入等），检查约束仍然生效。
 */
async function seed(): Promise<void> {
  const client = await administrator.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      `INSERT INTO app_users(id,created_at) VALUES
         ('user_viewer',now()),('user_admin',now()),('user_owner_a',now()),('user_owner_b',now())`,
    );
    await client.query(
      `INSERT INTO tenants(id,kind,owner_user_id,display_name,created_by_user_id,created_at) VALUES
         ('tenant_a','personal','user_owner_a',NULL,NULL,now()),
         ('tenant_b','personal','user_owner_b',NULL,NULL,now()),
         ('tenant_admin','personal','user_admin',NULL,NULL,now()),
         ('tenant_team','team',NULL,'团队空间','user_admin',now())`,
    );
    await client.query(
      `INSERT INTO user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
       VALUES('user_admin','tenant_admin','admin@example.invalid','admin@example.invalid','平台管理员','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now())`,
    );
    await client.query(
      "UPDATE installation_state SET administrator_user_id='user_admin',initialized_at=now() WHERE singleton=true",
    );
    for (const [tenant, owner] of [
      ["tenant_a", "user_owner_a"],
      ["tenant_b", "user_owner_b"],
    ] as const) {
      await client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
         VALUES($1,'thread_1',$2,$3,'active',now(),now())`,
        [tenant, owner, `${secret} 标题`],
      );
    }
    const runsToCreate = [
      ["tenant_a", "run_a1", "succeeded", "2026-11-19T00:00:00Z"],
      ["tenant_a", "run_a2", "failed", "2026-11-19T01:00:00Z"],
      ["tenant_b", "run_b1", "succeeded", "2026-11-19T02:00:00Z"],
    ] as const;
    for (const [tenant, run, status, createdAt] of runsToCreate) {
      await client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
         VALUES($1,$2,'thread_1',$3,$4::timestamptz,$4::timestamptz + interval '30 seconds')`,
        [tenant, run, status, createdAt],
      );
      await client.query(
        `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,input_text,initial_projection,initial_projection_digest)
         VALUES($1,$2,'thread_1','workspace_1',$2,$3,'{}'::jsonb,repeat('a',64))`,
        [tenant, run, `请分析 ${run} 的故障并给出原因`],
      );
      await client.query(
        `INSERT INTO execution_attempts(
           tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,
           created_at,updated_at,finished_at
         ) VALUES($1,$2,$3,'thread_1','workspace_1',$3,$4,'finished',
           $5::timestamptz + interval '1 second',$5::timestamptz + interval '20 seconds',
           $5::timestamptz + interval '20 seconds')`,
        [tenant, `${run}_attempt`, run, status, createdAt],
      );
    }
    const events: readonly [string, string, unknown][] = [
      ["agent_event", "0", { type: "thinking.delta", delta: `${secret} 推理` }],
      ["agent_event", "1", { type: "thinking.completed" }],
      [
        "agent_event",
        "2",
        {
          type: "tool.started",
          callId: "call_1",
          name: "read",
          presentation: { action: "read", title: `${secret}.md` },
        },
      ],
      [
        "agent_event",
        "3",
        {
          type: "tool.completed",
          callId: "call_1",
          name: "read",
          isError: true,
          failure: { code: "NOT_FOUND", message: secret },
        },
      ],
      ["agent_event", "4", { type: "message.delta", delta: `${secret} 回复` }],
      ["agent_event", "5", { type: "message.completed", stopReason: "stop" }],
      ["agent_event", "6", { type: "queue.updated", steering: [secret], followUp: [] }],
      ["agent_event", "7", { type: "error", code: "PROVIDER", message: secret }],
      ["run_waiting", "8", { question: secret, checkpointId: "checkpoint_1" }],
    ];
    for (const [kind, sequence, payload] of events) {
      await client.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at)
         VALUES('tenant_a','run_a2_attempt',$1::bigint,1,$2::text,$3::jsonb,
           '2026-11-19T01:00:02Z'::timestamptz + make_interval(secs => $4::integer))`,
        // 序号与时间偏移分开传参：同一参数出现在不同类型位置会让 PostgreSQL 推断失败。
        [Number(sequence), kind, JSON.stringify(payload), Number(sequence)],
      );
    }
    for (const [metric, value, unit] of [
      ["model_input_tokens", 100, "tokens"],
      ["model_output_tokens", 20, "tokens"],
      ["model_cache_read_tokens", 50, "tokens"],
      // 上报 0：与没有观测行（历史 Run）区分。
      ["model_cache_write_tokens", 0, "tokens"],
      ["model_generation_duration_ms", 1000, "milliseconds"],
    ] as const) {
      for (const observation of ["turn_1", "turn_2"]) {
        await client.query(
          `INSERT INTO thread_continuity_metric_observations(
             tenant_id,observation_id,thread_id,run_id,metric_name,value,unit
           ) VALUES('tenant_a',$1,'thread_1','run_a2',$2,$3,$4)`,
          [`${observation}:${metric}`, metric, value, unit],
        );
      }
    }
    await client.query(
      `INSERT INTO platform_control_operators(user_id,role,status) VALUES
         ('user_viewer','viewer','active'),('user_admin','admin','active')`,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  administrator = createPostgresPool({ connectionString: bootstrapUrl });
  const database = new URL(bootstrapUrl).pathname.slice(1).replaceAll('"', '""');
  for (const role of Object.values(roles)) {
    await administrator.query(
      `CREATE ROLE "${role}" LOGIN PASSWORD '${passwords.get(role)}'
         NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
    );
  }
  created = true;
  await administrator.query(
    `GRANT CONNECT ON DATABASE "${database}" TO ${Object.values(roles)
      .map((role) => `"${role}"`)
      .join(",")};
     CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`,
  );
  migrator = createPostgresPool({ connectionString: roleUrl(roles.migratorRole), schema });
  control = createPostgresPool({ connectionString: roleUrl(roles.adminControlRole), schema });
  runtime = createPostgresPool({ connectionString: roleUrl(roles.runtimeRole), schema });
  await withTransaction(administrator, (client) =>
    bootstrapEvaluationRole(client, roles.runtimeRole),
  );
  migrationDirectory = await mkdtemp(join(tmpdir(), "hoox-admin-run-explorer-migrations-"));
  // 回退套件固定在 0078，再追加运行目录所需的独立投影迁移。
  for (const migration of (await loadMigrations()).filter(
    (entry) =>
      entry.version <= 78 ||
      [
        "model_cache_write_tokens",
        "run_screening",
        "admin_run_screening_list",
        "run_screening_quota",
        "run_screening_quota_acl",
        "run_screening_full_context",
        "run_screening_decision_snapshots",
        "admin_run_initiator",
        "run_screening_shared_settings",
        "admin_run_archived_threads",
        "run_model_call_failures",
        "run_trajectory_inline",
      ].includes(entry.name),
  )) {
    const prefix = String(migration.version).padStart(4, "0");
    for (const direction of ["up", "down"] as const) {
      await copyFile(
        join(migrationSourceDirectory, `${prefix}_${migration.name}.${direction}.sql`),
        join(migrationDirectory, `${prefix}_${migration.name}.${direction}.sql`),
      );
    }
  }
  await migrateUp(migrator, migrationOptions());
  await seed();
});

afterAll(async () => {
  await control?.end();
  await runtime?.end();
  await migrator?.end();
  if (created) {
    await administrator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await administrator.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
    for (const role of Object.values(roles)) {
      await administrator.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
    }
  }
  await administrator?.end();
  if (migrationDirectory !== undefined) {
    await rm(migrationDirectory, { recursive: true, force: true });
  }
});

let auditSequence = 0;

const resetSharedSettings = () =>
  `UPDATE "${schema}".run_screening_shared_settings SET credential=NULL,credential_binding=NULL,
     rate_scope=NULL,profiles=NULL,enabled_since=NULL,agent_definition_ids='{}',
     automatic_all_spaces=false,actor_user_id=NULL`;

function service(auditIds: string[] = []) {
  return new RunExplorerService(new PgAdminRunExplorerRepository(control), () => {
    const id = `run_content_audit_${unique}_${auditSequence++}`;
    auditIds.push(id);
    return id;
  });
}

async function auditRows() {
  const result = await administrator.query(
    `SELECT actor_user_id,tenant_id,run_id,attempt_id FROM "${schema}".admin_run_content_access_audits
      WHERE attempt_id IS NOT NULL
      ORDER BY created_at`,
  );
  return result.rows;
}

describe("真实 Admin Control 角色的 Run 浏览器边界", () => {
  it("全部工作区的筛查摘要按租户与 Run 匹配，在分页前过滤且绑定本次正文审计", async () => {
    const repository = new PgRunScreeningRepository(
      control,
      new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
    );
    const auditIds: string[] = [];
    const explorer = service(auditIds);
    const client = await control.connect();
    try {
      await administrator.query(`INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at)
        VALUES ('tenant_b','run_a1','thread_1','succeeded','2026-11-19T03:00:00Z','2026-11-19T03:00:01Z')`);
      await repository.review("user_admin", "tenant_b", "run_a1", { category: "no_issue" });
      await repository.review("user_admin", "tenant_a", "run_a2", {
        category: "tool",
        label: "wrong_tool",
        evidence: { attemptId: "run_a2_attempt", sequence: 3 },
      });
      await repository.review("user_admin", "tenant_a", "run_a1", {
        category: "tool",
        label: "wrong_tool",
      });

      const all = await explorer.listRuns("user_admin");
      expect(
        all.items.map(({ tenantId, runId, screening }) => [tenantId, runId, screening?.category]),
      ).toEqual([
        ["tenant_b", "run_a1", "no_issue"],
        ["tenant_b", "run_b1", undefined],
        ["tenant_a", "run_a2", "tool"],
        ["tenant_a", "run_a1", "tool"],
      ]);
      const filter = {
        screeningCategory: "has_issue",
        screeningLabel: "wrong_tool",
        screeningStatus: "completed",
        limit: 1,
      } as const;
      const first = await explorer.listRuns("user_admin", filter);
      expect(first.items.map(({ runId }) => runId)).toEqual(["run_a2"]);
      expect(first.items[0]?.screening).toEqual({
        status: "completed",
        category: "tool",
        label: "wrong_tool",
        source: "manual",
      });
      if (!first.nextCursor) throw new Error("筛选结果未返回下一页游标");
      const second = await explorer.listRuns("user_admin", { ...filter, cursor: first.nextCursor });
      expect(second.items.map(({ runId }) => runId)).toEqual(["run_a1"]);
      expect(second.nextCursor).toBeUndefined();
      expect(
        (await explorer.listRuns("user_admin", { screeningStatus: "not_screened" })).items.map(
          ({ runId }) => runId,
        ),
      ).toEqual(["run_b1"]);

      const finalAudit = await administrator.query(
        `SELECT audit_id,returned_run_count,query_summary FROM "${schema}".admin_run_content_access_audits WHERE audit_id=$1`,
        [auditIds[1]],
      );
      expect(finalAudit.rows[0]).toMatchObject({
        returned_run_count: 1,
        query_summary: { tenantId: null, screeningCategory: "has_issue" },
      });
      expect((await explorer.listRuns("user_viewer")).items.every((item) => !item.screening)).toBe(
        true,
      );
      await expect(
        explorer.listRuns("user_viewer", { screeningCategory: "has_issue" }),
      ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
      await expect(runtime.query("SELECT * FROM admin_run_screening_list")).rejects.toMatchObject({
        code: "42501",
      });

      await client.query("BEGIN");
      await client.query("SELECT set_config('app.user_id','user_admin',true)");
      expect((await client.query("SELECT * FROM run_screening_results")).rows).toEqual([]);
      expect((await client.query("SELECT * FROM admin_run_screening_list")).rows).toEqual([]);
      const scopedId = randomUUID();
      await client.query(
        `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,query_summary)
          VALUES($1,'user_admin','tenant_b','*','{"type":"run_list_screening_scope"}')`,
        [scopedId],
      );
      await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [scopedId]);
      expect(
        (await client.query("SELECT tenant_id, run_id FROM admin_run_screening_list")).rows,
      ).toEqual([{ tenant_id: "tenant_b", run_id: "run_a1" }]);
      await client.query("COMMIT");
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.user_id','user_admin',true),set_config('app.run_content_audit_id',$1,true)",
        [scopedId],
      );
      expect((await client.query("SELECT * FROM admin_run_screening_list")).rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await administrator.query(`DELETE FROM "${schema}".run_screening_results WHERE run_id IN ('run_a1','run_a2');
        DELETE FROM "${schema}".runs WHERE tenant_id='tenant_b' AND id='run_a1'`);
      await administrator.query(
        `DELETE FROM "${schema}".admin_run_content_access_audits
        WHERE audit_id=ANY($1::text[]) OR query_summary->>'type'='run_list_screening_scope'`,
        [auditIds],
      );
    }
  });

  it("运行筛查支持规则、费用预览、自动发现、人工覆核和租户过滤", async () => {
    const decide = vi.fn(async () => ({
      tokens: 123,
      result: {
        status: "completed" as const,
        source: "decision" as const,
        category: "tool" as const,
        candidates: [{ category: "tool" as const, probability: 0.9 }],
      },
    }));
    const screening = new PgRunScreeningRepository(
      control,
      new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
      decide,
    );
    const scope = {
      tenantId: "tenant_a",
      createdFrom: "2026-11-19T00:00:00Z",
      createdTo: "2026-11-20T00:00:00Z",
      runIds: ["run_a2"],
    };
    const auditIds: string[] = [];
    const quotaTable = `"${schema}".run_screening_key_rate`;
    const releaseBudget = () =>
      administrator.query(`UPDATE ${quotaTable} SET available_at='-infinity'`);
    async function quotaWaitMs() {
      const result = await administrator.query<{ wait: number }>(
        `SELECT EXTRACT(EPOCH FROM available_at-clock_timestamp())::float8 * 1000 AS wait FROM ${quotaTable} ORDER BY available_at DESC LIMIT 1`,
      );
      return result.rows[0]?.wait;
    }
    try {
      await administrator.query(
        `UPDATE "${schema}".runs SET origin='normal' WHERE tenant_id='tenant_a' AND id='run_a2'`,
      );
      expect(await screening.settings("user_admin")).toMatchObject({
        credentialConfigured: false,
        automatic: { enabled: false },
      });
      await expect(screening.settings("user_viewer")).rejects.toMatchObject({
        code: "NOT_AUTHORIZED",
      });
      await expect(
        screening.launch("user_admin", { ...scope, tenantId: "tenant_b" }, "ineligible-run"),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await screening.preview("user_admin", scope)).toMatchObject({
        matchedRuns: 1,
        suspiciousRuns: 1,
        plannedRuns: 1,
      });
      const batch = await screening.launch("user_admin", scope, "screening-idempotency-key");
      expect(
        await screening.launch("user_admin", scope, "screening-idempotency-key"),
      ).toMatchObject({ id: batch.id });
      expect(await screening.tick()).toBe(true);
      expect(decide).not.toHaveBeenCalled();
      expect(await screening.listResults("user_admin", "tenant_a", batch.id, {})).toMatchObject({
        items: [
          {
            runId: "run_a2",
            screening: {
              category: "insufficient_evidence",
              source: "rule",
              reasonText: {
                zh: expect.stringContaining("工具调用返回错误"),
                en: expect.stringContaining("This tool call returned an error"),
              },
            },
          },
        ],
      });
      await administrator.query(
        `BEGIN;
         SET LOCAL session_replication_role=replica;
         INSERT INTO "${schema}".api_end_users(integration_tenant_id,created_by_api_key_id,created_by_integration_user_id,external_id,user_id,personal_tenant_id,created_at)
         VALUES('tenant_team','key_screening','user_admin','Screening:A','user_owner_a','tenant_a',now());
         COMMIT`,
      );
      try {
        expect(await screening.listResults("user_admin", "tenant_a", batch.id, {})).toMatchObject({
          items: [{ run: { userDisplayName: "Screening:A", userSource: "api_mapping" } }],
        });
      } finally {
        await administrator.query(
          `DELETE FROM "${schema}".api_end_users WHERE external_id='Screening:A'`,
        );
      }
      const cancelledBatch = await screening.launch(
        "user_admin",
        { ...scope, runIds: ["run_a1"] },
        "cancel-screening-test",
      );
      expect(await screening.cancel("user_admin", "tenant_a", cancelledBatch.id)).toMatchObject({
        status: "cancelled",
        cancelled: 1,
      });
      expect(await screening.tick()).toBe(false);
      await screening.saveSettings("user_admin", {
        apiKey: "example-test-key",
        automatic: { enabled: true, agentDefinitionIds: [] },
      });
      expect(await screening.preview("user_admin", scope)).toMatchObject({
        estimatedInputTokens: 3000,
      });
      await administrator.query(
        `UPDATE "${schema}".runs SET origin='api',updated_at=clock_timestamp() WHERE tenant_id='tenant_a' AND id='run_a1'`,
      );
      await administrator.query(
        `INSERT INTO "${schema}".run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload)
        SELECT 'tenant_a','run_a1_attempt',num,1,'agent_event',
          CASE WHEN num=20 THEN '{"type":"tool.completed","name":"deliver_file","isError":false}'::jsonb
            WHEN num=321 THEN '{"type":"message.completed","stopReason":"stop"}'::jsonb
            ELSE jsonb_build_object('type','message.delta','delta',num::text||' ') END
        FROM generate_series(20,321) num`,
      );
      expect(await screening.tick()).toBe(true);
      expect(decide).toHaveBeenCalledTimes(1);
      expect(decide).toHaveBeenCalledWith(
        expect.objectContaining({
          reply: expect.stringMatching(/^21 .*320 $/u),
          events: [
            expect.objectContaining({ sequence: 20, type: "tool_success", name: "deliver_file" }),
            expect.objectContaining({ sequence: 321, type: "message.completed" }),
          ],
        }),
        "example-test-key",
        expect.any(Function),
      );
      const explorer = service(auditIds);
      expect(
        (
          await explorer.listRuns("user_admin", {
            tenantId: "tenant_a",
            screeningStatus: "needs_review",
          })
        ).items.map((run) => run.runId),
      ).toEqual(["run_a2"]);
      const filtered = await explorer.listRuns("user_admin", {
        tenantId: "tenant_a",
        screeningCategory: "tool",
        limit: 1,
      });
      expect(filtered.items.map((run) => run.runId)).toEqual(["run_a1"]);
      expect(await explorer.getRunDetail("user_admin", "tenant_a", "run_a1")).toMatchObject({
        run: { screening: { candidates: [{ category: "tool", probability: 0.9 }] } },
      });
      await screening.review("user_admin", "tenant_a", "run_a1", {
        category: "model",
        label: "invalid_tool_parameters",
      });
      expect(
        (await explorer.listRuns("user_admin", { tenantId: "tenant_a", screeningCategory: "tool" }))
          .items,
      ).toEqual([]);
      expect(
        (
          await explorer.listRuns("user_admin", {
            tenantId: "tenant_a",
            screeningLabel: "invalid_tool_parameters",
            limit: 1,
          })
        ).items.map((run) => run.runId),
      ).toEqual(["run_a1"]);
      expect(
        (
          await explorer.listRuns("user_admin", {
            tenantId: "tenant_b",
            screeningCategory: "model",
          })
        ).items,
      ).toEqual([]);
      const selected = { ...scope, runIds: ["run_a1"] };
      const reused = await screening.launch("user_admin", selected, "reuse-decision-test");
      expect(reused).toMatchObject({ processed: 1, inputTokens: 123, reusedRuns: 1 });
      expect(reused.reusedFinishedAt).toBeDefined();
      const { runIds: _runIds, ...window } = selected;
      await expect(
        screening.launch("user_admin", { ...window, refresh: true }, "invalid-refresh-test"),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      const refresh = { ...selected, refresh: true as const };
      const refreshed = await screening.launch("user_admin", refresh, "refresh-decision-test");
      expect(refreshed).toMatchObject({ status: "queued", total: 1 });
      expect(await screening.launch("user_admin", refresh, "refresh-decision-test")).toMatchObject({
        id: refreshed.id,
      });
      const runner = new PgRunScreeningRepository(
        control,
        new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
        decide,
      );
      await releaseBudget();
      expect(await runner.tick()).toBe(true);
      expect(decide).toHaveBeenCalledTimes(2);
      expect(await screening.listResults("user_admin", "tenant_a", refreshed.id, {})).toMatchObject(
        {
          items: [{ runId: "run_a1", screening: { source: "manual", category: "model" } }],
        },
      );
      const limitedBatch = await screening.launch("user_admin", refresh, "refresh-rate-limit-test");
      const other = await screening.launch(
        "user_admin",
        { ...refresh, tenantId: "tenant_b", runIds: ["run_b1"] },
        "quota-other-workspace-test",
      );
      const limited = vi
        .fn(
          async (): Promise<ScreeningDecisionOutcome> => ({
            tokens: 0,
            result: {
              status: "needs_review" as const,
              failure: "provider_rate_limited" as const,
              providerError: { httpStatus: 429, code: "resource_exhausted" as const },
            },
          }),
        )
        .mockResolvedValueOnce({
          tokens: 0,
          result: { status: "needs_review", failure: "provider_rate_limited" },
          retryAfterMs: 45_000,
        });
      const limitedRunner = new PgRunScreeningRepository(
        control,
        new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
        limited,
      );
      await releaseBudget();
      expect(await limitedRunner.tick()).toBe(true);
      expect(await quotaWaitMs()).toBeGreaterThan(44_000);
      // 两个空间共用一把密钥，一处 429 让另一个空间也等待同一冷却。
      expect(await runner.tick()).toBe(false);
      expect(decide).toHaveBeenCalledTimes(2);
      expect(limited).toHaveBeenCalledTimes(1);
      expect(await screening.cancel("user_admin", "tenant_b", other.id)).toMatchObject({
        status: "cancelled",
      });
      expect(await screening.getBatch("user_admin", "tenant_a", limitedBatch.id)).toMatchObject({
        total: 1,
        processed: 0,
        failed: 0,
        status: "queued",
      });
      await releaseBudget();
      expect(await limitedRunner.tick()).toBe(true);
      expect(await quotaWaitMs()).toBeGreaterThan(29_000);
      await releaseBudget();
      expect(await limitedRunner.tick()).toBe(true);
      expect(await quotaWaitMs()).toBeGreaterThan(59_000);
      await releaseBudget();
      expect(await limitedRunner.tick()).toBe(true);
      expect(limited).toHaveBeenCalledTimes(4);
      expect(await screening.getBatch("user_admin", "tenant_a", limitedBatch.id)).toMatchObject({
        processed: 1,
        failed: 1,
        status: "completed",
      });
      const persisted = await administrator.query(
        `SELECT machine->>'failure' AS failure, machine->>'decisionFailure' AS decision_failure
          FROM "${schema}".run_screening_results
          WHERE tenant_id='tenant_a' AND machine ? 'decisionFailure'`,
      );
      expect(persisted.rows).toEqual([
        { failure: "provider_unavailable", decision_failure: "provider_rate_limited" },
      ]);
      expect(
        await screening.listResults("user_admin", "tenant_a", limitedBatch.id, {}),
      ).toMatchObject({
        items: [
          {
            screening: {
              source: "manual",
              providerError: { httpStatus: 429, code: "resource_exhausted" },
            },
          },
        ],
      });
      const recovery = await screening.launch("user_admin", refresh, "refresh-after-rate-limit");
      await releaseBudget();
      expect(await limitedRunner.tick()).toBe(true);
      expect(await quotaWaitMs()).toBeGreaterThan(119_000);
      await releaseBudget();
      expect(await runner.tick()).toBe(true);
      expect(await screening.getBatch("user_admin", "tenant_a", recovery.id)).toMatchObject({
        processed: 1,
        failed: 0,
        inputTokens: 123,
      });
      await screening.saveSettings("user_admin", {
        context: { default: { mode: "full", redact: false, includeFiles: false }, agents: [] },
        automatic: { enabled: false, agentDefinitionIds: [] },
      });
      expect(await screening.preview("user_admin", selected)).toMatchObject({
        estimatedInputTokens: 24_000,
      });
      const fullRunner = new PgRunScreeningRepository(
        control,
        new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
        async (input) => {
          expect(input.profile).toEqual({ mode: "full", redact: false, includeFiles: false });
          expect(input.full?.sections).toContainEqual(
            expect.objectContaining({ source: "attempts" }),
          );
          return {
            tokens: 8100,
            result: {
              status: "completed",
              source: "decision",
              category: "model",
              metrics: {
                questionSetVersion: "full-context-v1",
                coverage: { missing: [], reduced: [] },
                completed: false,
                constraints: "current",
                facts: "conflict",
                improvement: {
                  kind: "fewer_steps",
                  evidence: { attemptId: "run_a1_attempt", sequence: 20 },
                },
              },
            },
          };
        },
      );
      const fullBatch = await screening.launch("user_admin", selected, "refresh-after-mode-change");
      expect(fullBatch).toMatchObject({ status: "queued" });
      expect(await fullRunner.tick()).toBe(true);
      expect(await screening.listResults("user_admin", "tenant_a", fullBatch.id, {})).toMatchObject(
        {
          items: [
            {
              screening: { source: "manual", metrics: { completed: false } },
              snapshot: {
                profile: { mode: "full", redact: false, includeFiles: false },
                inputTokens: 8100,
                retries: 0,
                reused: false,
              },
            },
          ],
        },
      );
      expect(await screening.getBatch("user_admin", "tenant_a", recovery.id)).toMatchObject({
        historicalResults: true,
        inputTokens: 123,
        failed: 0,
      });
      expect(await screening.listResults("user_admin", "tenant_a", recovery.id, {})).toMatchObject({
        items: [
          {
            screening: { category: "model", assessment: { version: "summary-v1" } },
            snapshot: {
              profile: { mode: "summary", redact: true, includeFiles: false },
              inputTokens: 123,
              retries: 1,
            },
          },
        ],
      });
      expect(
        await screening.listResults("user_admin", "tenant_a", limitedBatch.id, {}),
      ).toMatchObject({
        items: [{ screening: { failure: "provider_rate_limited" }, snapshot: { retries: 3 } }],
      });
      expect(
        await explorer.listRuns("user_admin", {
          tenantId: "tenant_a",
          screeningMetric: "fact_conflict",
          screeningCategory: "no_issue",
        }),
      ).toMatchObject({ items: [], qualityCoverage: { judged: 0, unjudged: 0 } });
      await expect(
        control.query("UPDATE run_screening_decision_snapshots SET retries=0"),
      ).rejects.toMatchObject({ code: "42501" });
      for (const screeningMetric of [
        "incomplete",
        "constraint_violation",
        "fact_conflict",
        "better_path",
      ] as const) {
        expect(
          (await explorer.listRuns("user_admin", { screeningMetric })).items.map(
            (item) => item.runId,
          ),
        ).toEqual(["run_a1"]);
        await expect(explorer.listRuns("user_viewer", { screeningMetric })).rejects.toMatchObject({
          code: "NOT_AUTHORIZED",
        });
      }
      await expect(runtime.query("SELECT * FROM run_screening_settings")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        runtime.query("SELECT * FROM run_screening_decision_quota"),
      ).rejects.toMatchObject({
        code: "42501",
      });
      await expect(
        runtime.query("SELECT * FROM run_screening_shared_settings"),
      ).rejects.toMatchObject({ code: "42501" });
      const metadata = await administrator.query(
        `SELECT credential->>'ciphertext' AS ciphertext FROM "${schema}".run_screening_shared_settings`,
      );
      expect(metadata.rows[0]?.ciphertext).toBeTruthy();
      expect(metadata.rows[0]?.ciphertext).not.toBe("example-test-key");
    } finally {
      await releaseBudget();
      await administrator.query(`DELETE FROM "${schema}".run_screening_batches WHERE tenant_id IN ('tenant_a','tenant_b');
        DELETE FROM "${schema}".run_screening_results WHERE tenant_id IN ('tenant_a','tenant_b');
        DELETE FROM "${schema}".run_screening_settings WHERE tenant_id IN ('tenant_a','tenant_b');
        ${resetSharedSettings()};
        DELETE FROM "${schema}".run_events WHERE tenant_id='tenant_a' AND attempt_id='run_a1_attempt' AND sequence BETWEEN 20 AND 321;
        UPDATE "${schema}".runs SET origin='normal',updated_at=created_at+interval '30 seconds' WHERE tenant_id='tenant_a' AND id IN ('run_a1','run_a2')`);
      await administrator.query(
        `DELETE FROM "${schema}".admin_run_content_access_audits
        WHERE audit_id=ANY($1::text[]) OR query_summary->>'reason'='run_screening'`,
        [auditIds],
      );
    }
  });

  it("一把密钥覆盖多个空间：预览确认、按总条数抽样、幂等重放、分页与取消", async () => {
    const cipher = new ModelProviderCredentialCipher("example-screening-credential-encryption-key");
    const decide = vi.fn(async () => ({
      tokens: 7,
      result: {
        status: "completed" as const,
        source: "decision" as const,
        category: "tool" as const,
      },
    }));
    const screening = new PgRunScreeningRepository(control, cipher, decide);
    const window = {
      createdFrom: "2026-11-19T00:00:00Z",
      createdTo: "2026-11-20T00:00:00Z",
      selection: "recent" as const,
    };
    const release = () =>
      administrator.query(`UPDATE "${schema}".run_screening_key_rate SET available_at='-infinity'`);
    try {
      await administrator.query(
        `UPDATE "${schema}".runs SET origin='normal' WHERE (tenant_id,id) IN (('tenant_a','run_a1'),('tenant_a','run_a2'),('tenant_b','run_b1'))`,
      );
      await screening.saveSettings("user_admin", { apiKey: "example-shared-key" });
      await expect(screening.previewGroup("user_viewer", window)).rejects.toMatchObject({
        code: "NOT_AUTHORIZED",
      });

      // 条数边界：1、超过匹配数、等于单批上限、超过单批上限。
      expect(await screening.previewGroup("user_admin", { ...window, limit: 1 })).toMatchObject({
        matchedRuns: 3,
        plannedRuns: 1,
        maximumRuns: 1000,
        spaces: [
          { tenantId: "tenant_a", matchedRuns: 2, plannedRuns: 0 },
          { tenantId: "tenant_b", matchedRuns: 1, plannedRuns: 1 },
        ],
      });
      expect(await screening.previewGroup("user_admin", { ...window, limit: 999 })).toMatchObject({
        matchedRuns: 3,
        plannedRuns: 3,
      });
      expect(await screening.previewGroup("user_admin", { ...window, limit: 1000 })).toMatchObject({
        matchedRuns: 3,
        plannedRuns: 3,
      });
      await expect(
        screening.previewGroup("user_admin", { ...window, limit: 1001 }),
      ).rejects.toMatchObject({
        code: "INVALID_INPUT",
        detail: "单批最多 1000 条。请缩小时间范围，分几批筛查。",
      });
      expect(
        await screening.previewGroup("user_admin", { ...window, tenantId: "tenant_a" }),
      ).toMatchObject({ matchedRuns: 2, spaces: [{ tenantId: "tenant_a" }] });

      const preview = await screening.previewGroup("user_admin", window);
      expect(preview).toMatchObject({ plannedRuns: 3, estimatedInputTokens: 9000 });
      const request = { ...window, confirmation: preview.confirmation };
      // 预览后配置变化，原确认失效。
      await screening.saveSettings("user_admin", {
        context: { default: { mode: "summary", redact: true, includeFiles: false }, agents: [] },
      });
      await expect(
        screening.launchGroup("user_admin", request, "group-stale"),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const confirmed = {
        ...window,
        confirmation: (await screening.previewGroup("user_admin", window)).confirmation,
      };
      const [first, second] = await Promise.all([
        screening.launchGroup("user_admin", confirmed, "group-launch-key"),
        screening.launchGroup("user_admin", confirmed, "group-launch-key"),
      ]);
      expect(second.id).toBe(first.id);
      expect(first).toMatchObject({
        status: "queued",
        total: 3,
        spaces: [
          { tenantId: "tenant_a", total: 2 },
          { tenantId: "tenant_b", total: 1 },
        ],
      });
      await expect(
        screening.launchGroup("user_admin", { ...confirmed, limit: 1 }, "group-launch-key"),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(
        (
          await administrator.query(
            `SELECT count(*)::int AS n FROM "${schema}".run_screening_batches`,
          )
        ).rows[0]?.n,
      ).toBe(2);

      for (let index = 0; index < 3; index += 1) {
        await release();
        expect(await screening.tick()).toBe(true);
      }
      expect(decide).toHaveBeenCalledTimes(3);
      for (const call of decide.mock.calls)
        expect((call as unknown as unknown[])[1]).toBe("example-shared-key");

      const pages: { tenantId: string; runId: string }[] = [];
      let cursor: string | undefined;
      do {
        const page = await screening.listGroupResults("user_admin", first.id, {
          limit: 1,
          ...(cursor ? { cursor } : {}),
        });
        pages.push(...page.items.map(({ tenantId, runId }) => ({ tenantId, runId })));
        cursor = page.nextCursor;
      } while (cursor);
      expect(pages).toEqual([
        { tenantId: "tenant_a", runId: "run_a1" },
        { tenantId: "tenant_a", runId: "run_a2" },
        { tenantId: "tenant_b", runId: "run_b1" },
      ]);
      expect(await screening.listGroups("user_admin", {})).toMatchObject({
        items: [{ id: first.id, status: "completed", processed: 3, inputTokens: 21 }],
      });
      await expect(screening.getGroup("user_viewer", first.id)).rejects.toMatchObject({
        code: "NOT_AUTHORIZED",
      });
      const audited = await administrator.query(
        `SELECT DISTINCT tenant_id FROM "${schema}".admin_run_content_access_audits
          WHERE query_summary->>'reason' IN ('run_screening','run_screening_results') ORDER BY 1`,
      );
      expect(audited.rows.map((row) => row.tenant_id)).toEqual(["tenant_a", "tenant_b"]);

      // 相同范围再次发起全部复用，组视图汇总各空间的条数和时间。
      expect(
        await screening.launchGroup(
          "user_admin",
          {
            ...window,
            confirmation: (await screening.previewGroup("user_admin", window)).confirmation,
          },
          "group-reuse-key",
        ),
      ).toMatchObject({
        status: "completed",
        reusedRuns: 3,
        reusedFinishedAt: expect.any(String),
      });
      expect(decide).toHaveBeenCalledTimes(3);

      // 取消停止两个空间的领取。
      const next = { ...window, limit: 3 };
      await screening.saveSettings("user_admin", {
        context: { default: { mode: "full", redact: true, includeFiles: false }, agents: [] },
      });
      const again = await screening.launchGroup(
        "user_admin",
        { ...next, confirmation: (await screening.previewGroup("user_admin", next)).confirmation },
        "group-cancel-key",
      );
      expect(await screening.cancelGroup("user_admin", again.id)).toMatchObject({
        status: "cancelled",
        cancelled: 3,
      });
      await release();
      expect(await screening.tick()).toBe(false);
      expect(decide).toHaveBeenCalledTimes(3);
    } finally {
      await administrator.query(`DELETE FROM "${schema}".run_screening_batches;
        DELETE FROM "${schema}".run_screening_results;
        DELETE FROM "${schema}".run_screening_settings;
        ${resetSharedSettings()};
        DELETE FROM "${schema}".admin_run_content_access_audits
          WHERE query_summary->>'reason' IN ('run_screening','run_screening_results')`);
      await release();
    }
  });

  it("删除密钥后不再外发，自动筛查按设置覆盖各空间", async () => {
    const cipher = new ModelProviderCredentialCipher("example-screening-credential-encryption-key");
    const outbound = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", outbound);
    // 在取证完成、请求发出之前删除密钥。
    const screening: PgRunScreeningRepository = new PgRunScreeningRepository(
      control,
      cipher,
      async (_evidence, _key, request = fetch) => {
        await screening.saveSettings("user_admin", { apiKey: null });
        await expect(
          request("https://example.invalid/decide", { method: "POST" }),
        ).rejects.toThrow();
        await request("https://example.invalid/files/1", { method: "DELETE" });
        return { tokens: 5, result: { status: "completed", source: "decision", category: "tool" } };
      },
    );
    const release = () =>
      administrator.query(`UPDATE "${schema}".run_screening_key_rate SET available_at='-infinity'`);
    const scope = {
      tenantId: "tenant_a",
      createdFrom: "2026-11-19T00:00:00Z",
      createdTo: "2026-11-20T00:00:00Z",
      runIds: ["run_a1"],
    };
    try {
      await screening.saveSettings("user_admin", { apiKey: "example-shared-key" });
      const batch = await screening.launch("user_admin", scope, "revoked-key-test");
      await release();
      expect(await screening.tick()).toBe(true);
      expect(outbound).toHaveBeenCalledTimes(1);
      expect(outbound).toHaveBeenCalledWith("https://example.invalid/files/1", {
        method: "DELETE",
      });
      expect(await screening.listResults("user_admin", "tenant_a", batch.id, {})).toMatchObject({
        items: [{ screening: { status: "failed", failure: "configuration_changed" } }],
      });

      // 开启自动筛查覆盖全部空间；删除密钥即关闭并取消排队。
      await screening.saveSettings("user_admin", {
        apiKey: "example-shared-key",
        automatic: { enabled: true, agentDefinitionIds: [] },
      });
      expect(await screening.settings("user_admin")).toMatchObject({
        automatic: { enabled: true, allSpaces: true },
      });
      await administrator.query(
        `UPDATE "${schema}".runs SET updated_at=clock_timestamp() WHERE (tenant_id,id) IN (('tenant_a','run_a2'),('tenant_b','run_b1'))`,
      );
      for (let index = 0; index < 4; index += 1) await screening.discoverAutomatic();
      expect(
        (
          await administrator.query(
            `SELECT tenant_id,run_id FROM "${schema}".run_screening_results WHERE automatic_since IS NOT NULL ORDER BY 1,2`,
          )
        ).rows,
      ).toEqual([
        { tenant_id: "tenant_a", run_id: "run_a2" },
        { tenant_id: "tenant_b", run_id: "run_b1" },
      ]);
      await screening.saveSettings("user_admin", { apiKey: null });
      expect(
        (
          await administrator.query(
            `SELECT DISTINCT state FROM "${schema}".run_screening_results WHERE automatic_since IS NOT NULL`,
          )
        ).rows,
      ).toEqual([{ state: "cancelled" }]);
      expect(await screening.tick()).toBe(false);
      expect(outbound).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      await administrator.query(`DELETE FROM "${schema}".run_screening_batches;
        DELETE FROM "${schema}".run_screening_results;
        DELETE FROM "${schema}".run_screening_settings;
        ${resetSharedSettings()};
        UPDATE "${schema}".runs SET updated_at=created_at+interval '30 seconds';
        DELETE FROM "${schema}".admin_run_content_access_audits
          WHERE query_summary->>'reason' IN ('run_screening','run_screening_results')`);
      await release();
    }
  });

  it("按历史 Agent 版本和 UTC 日期汇总质量趋势，区分筛查范围与指标分母", async () => {
    const repository = new PgRunScreeningRepository(
      control,
      new ModelProviderCredentialCipher("example-screening-credential-encryption-key"),
    );
    const tested = [
      {
        tenant: "tenant_a",
        id: "trend_delivered",
        revision: 1,
        origin: "normal",
        age: 0,
        metrics: {
          expectedOutcome: "deliver",
          completed: true,
          constraints: "followed",
          facts: "supported",
          replyQuality: { value: 3.4, confidence: 0.9, levels: [0, 0, 0, 0.6, 0.4] },
        },
        category: "no_issue",
      },
      {
        tenant: "tenant_a",
        id: "trend_unfinished",
        revision: 1,
        origin: "api",
        age: 1,
        metrics: {
          expectedOutcome: "deliver",
          completed: false,
          constraints: "current",
          facts: "conflict",
          replyQuality: { value: 1, confidence: 1, levels: [0, 1, 0, 0, 0] },
        },
        category: "tool",
        reviewedCategory: "model",
      },
      {
        tenant: "tenant_a",
        id: "trend_abstained",
        revision: 1,
        origin: "normal",
        age: 0,
        metrics: {},
        category: "insufficient_evidence",
      },
      {
        tenant: "tenant_a",
        id: "trend_clarification",
        revision: 1,
        origin: "normal",
        age: 0,
        metrics: { expectedOutcome: "clarify" },
        category: "no_issue",
      },
      {
        tenant: "tenant_a",
        id: "trend_summary",
        revision: 2,
        origin: "normal",
        age: 0,
        category: "tool",
      },
      { tenant: "tenant_a", id: "trend_unscreened", revision: 2, origin: "normal", age: 0 },
      {
        tenant: "tenant_a",
        id: "trend_other_question_set",
        revision: 2,
        origin: "normal",
        age: 0,
        metrics: {
          questionSetVersion: "future-version",
          expectedOutcome: "deliver",
          completed: true,
        },
        category: "tool",
      },
      {
        tenant: "tenant_a",
        id: "trend_provider_failure",
        revision: 2,
        origin: "normal",
        age: 0,
        failure: "provider_unavailable",
        category: "insufficient_evidence",
      },
      {
        tenant: "tenant_b",
        id: "trend_delivered",
        revision: 1,
        origin: "normal",
        age: 0,
        metrics: { expectedOutcome: "deliver", completed: false },
        category: "instructions",
      },
    ];
    const ids = tested.map((item) => item.id);
    try {
      await withTransaction(administrator, async (client) => {
        await client.query(`SET LOCAL search_path TO "${schema}"`);
        await client.query("SET LOCAL session_replication_role=replica");
        for (const item of tested) {
          await client.query(
            `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
             VALUES($1,$2,'thread_1','succeeded',$3,now()-$4::int*interval '1 day',now())`,
            [item.tenant, item.id, item.origin, item.age],
          );
          await client.query(
            `INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content)
             SELECT $1,$2,'thread_1',definition_id,id,content_digest,content
             FROM agent_revisions WHERE definition_id='agent_default' AND revision=$3`,
            [item.tenant, item.id, item.revision],
          );
          if (!item.category) continue;
          await client.query(
            `INSERT INTO run_screening_results(tenant_id,run_id,actor_user_id,state,machine,review,reviewed_by,reviewed_at)
             VALUES($1,$2,'user_admin','done',$3,$4,CASE WHEN $4::jsonb IS NOT NULL THEN 'user_admin' END,
               CASE WHEN $4::jsonb IS NOT NULL THEN now() END)`,
            [
              item.tenant,
              item.id,
              JSON.stringify({
                status: "completed",
                source: "decision",
                category: item.category,
                ...(item.failure ? { failure: item.failure } : {}),
                ...(item.metrics
                  ? { metrics: { questionSetVersion: "full-context-v3", ...item.metrics } }
                  : {}),
              }),
              item.reviewedCategory ? JSON.stringify({ category: item.reviewedCategory }) : null,
            ],
          );
        }
      });
      await expect(repository.trends("user_viewer", "tenant_a", {})).rejects.toMatchObject({
        code: "NOT_AUTHORIZED",
      });
      const trend = await repository.trends("user_admin", "tenant_a", {
        days: 7,
        agentDefinitionId: "agent_default",
      });
      expect(trend.totalVersions).toBe(2);
      expect(trend.versions).toMatchObject([
        {
          agentName: "Hoox 默认助手",
          revision: 1,
          counts: {
            eligible: 4,
            screened: 4,
            full: 4,
            completionApplicable: 3,
            completionJudged: 2,
            completed: 1,
            qualityBands: [0, 1, 0, 1, 0],
            constraintsJudged: 2,
            violations: 1,
            factsJudged: 2,
            conflicts: 1,
          },
          categories: { model: 1 },
          days: [
            { eligible: 1, completed: 0 },
            { eligible: 3, completed: 1 },
          ],
        },
        { revision: 2, counts: { eligible: 4, screened: 2, full: 0 }, categories: {} },
      ]);
      const apiOnly = await repository.trends("user_admin", "tenant_a", {
        days: 7,
        agentDefinitionId: "agent_default",
        origin: "api",
      });
      expect(apiOnly.versions).toMatchObject([
        { revision: 1, counts: { eligible: 1, conflicts: 1 } },
      ]);
      const otherTenant = await repository.trends("user_admin", "tenant_b", {
        days: 7,
        agentDefinitionId: "agent_default",
      });
      expect(otherTenant.versions).toMatchObject([
        { revision: 1, counts: { eligible: 1, completed: 0 }, categories: { instructions: 1 } },
      ]);
      expect(JSON.stringify(trend)).not.toContain("trend_delivered");
      const audit = await administrator.query(
        `SELECT actor_user_id,tenant_id,run_id FROM "${schema}".admin_run_content_access_audits
         WHERE query_summary->>'type'='run_screening_trends' ORDER BY created_at`,
      );
      expect(audit.rows).toEqual([
        { actor_user_id: "user_admin", tenant_id: "tenant_a", run_id: "*" },
        { actor_user_id: "user_admin", tenant_id: "tenant_a", run_id: "*" },
        { actor_user_id: "user_admin", tenant_id: "tenant_b", run_id: "*" },
      ]);
    } finally {
      await administrator.query(
        `DELETE FROM "${schema}".run_screening_results WHERE run_id=ANY($1)`,
        [ids],
      );
      await administrator.query(
        `DELETE FROM "${schema}".run_agent_snapshots WHERE run_id=ANY($1)`,
        [ids],
      );
      await administrator.query(`DELETE FROM "${schema}".runs WHERE id=ANY($1)`, [ids]);
      await administrator.query(
        `DELETE FROM "${schema}".admin_run_content_access_audits WHERE query_summary->>'type'='run_screening_trends'`,
      );
    }
  });

  it("终端用户反馈绑定 Revision、仅本人可读写并进入无正文聚合", async () => {
    await administrator.query(
      `BEGIN; SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".run_agent_snapshots(
         tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content
       ) VALUES('tenant_b','run_b1','thread_1','agent_pinned','revision_pinned',repeat('a',64),'{}'::jsonb);
       COMMIT`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".memberships(tenant_id,id,user_id,role,status,created_at) VALUES
       ('tenant_b','member_owner_b','user_owner_b','owner','active',now()),
       ('tenant_b','member_viewer_b','user_viewer','member','active',now())`,
    );
    const repository = new PgRunFeedbackRepository(runtime);
    const scope = { tenantId: "tenant_b", userId: "user_owner_b" } as never;
    const saved = await repository.execute({
      scope,
      threadId: "thread_1",
      runId: "run_b1",
      operation: "put",
      feedback: { rating: "up", comment: "可用" },
    });
    expect(saved).toMatchObject({
      feedback: { revisionId: "revision_pinned", rating: "up", comment: "可用" },
    });
    const updated = await repository.execute({
      scope,
      threadId: "thread_1",
      runId: "run_b1",
      operation: "put",
      feedback: { rating: "down" },
    });
    expect(updated).toMatchObject({ feedback: { rating: "down" } });
    expect(
      await repository.execute({
        scope: { tenantId: "tenant_b", userId: "user_viewer" } as never,
        threadId: "thread_1",
        runId: "run_b1",
        operation: "get",
      }),
    ).toBe("not_found");
    for (const operation of ["put", "delete"] as const) {
      expect(
        await repository.execute({
          scope: { tenantId: "tenant_b", userId: "user_viewer" } as never,
          threadId: "thread_1",
          runId: "run_b1",
          operation,
          ...(operation === "put" ? { feedback: { rating: "down" as const } } : {}),
        }),
      ).toBe("not_found");
    }
    expect(
      await repository.execute({
        scope,
        threadId: "thread_1",
        runId: "run_b1",
        operation: "get",
      }),
    ).toMatchObject({ feedback: { rating: "down" } });
    const privateRows = await withTenantTransaction(
      runtime,
      { tenantId: "tenant_b", userId: "user_viewer" } as never,
      async (client) => {
        const selected = await client.query(
          "SELECT run_id FROM run_feedback WHERE tenant_id='tenant_b' AND run_id='run_b1'",
        );
        const changed = await client.query(
          "UPDATE run_feedback SET rating='up' WHERE tenant_id='tenant_b' AND run_id='run_b1' AND user_id='user_owner_b'",
        );
        return { selected: selected.rowCount, changed: changed.rowCount };
      },
    );
    expect(privateRows).toEqual({ selected: 0, changed: 0 });
    await expect(
      withTenantTransaction(
        runtime,
        { tenantId: "tenant_b", userId: "user_viewer" } as never,
        (client) =>
          client.query(
            `INSERT INTO run_feedback(tenant_id,run_id,revision_id,user_id,rating)
             VALUES('tenant_b','run_b1','revision_pinned','user_viewer','up')`,
          ),
      ),
    ).rejects.toThrow();
    expect(
      await repository.execute({
        scope: { tenantId: "tenant_a", userId: "user_owner_a" } as never,
        threadId: "thread_1",
        runId: "run_b1",
        operation: "put",
        feedback: { rating: "up" },
      }),
    ).toBe("not_found");
    expect(
      await repository.execute({
        scope,
        threadId: "thread_1",
        runId: "run_b1",
        operation: "put",
        feedback: { rating: "up", comment: "x".repeat(2001) },
      }),
    ).toBe("bad_request");
    expect(
      await repository.execute({
        scope,
        threadId: "thread_1",
        runId: "run_b1",
        operation: "delete",
      }),
    ).toEqual({ feedback: null });
    const forbidden = await administrator.query(
      `INSERT INTO "${schema}".run_feedback(tenant_id,run_id,revision_id,user_id,rating,comment)
       VALUES('tenant_b','run_b1','revision_pinned','user_owner_b','up','已审核内容') RETURNING run_id`,
    );
    expect(forbidden.rows).toHaveLength(1);
    const noContent = await new PgAdminRunExplorerRepository(control).getRun({
      actorUserId: "user_admin",
      tenantId: "tenant_b",
      runId: "run_b1",
    });
    expect(noContent?.feedback).toBeUndefined();
    const auditedContent = await new PgAdminRunExplorerRepository(control).getRun({
      actorUserId: "user_admin",
      tenantId: "tenant_b",
      runId: "run_b1",
      inputAuditId: `feedback_audit_${unique}`,
    });
    expect(auditedContent?.feedback).toMatchObject([{ rating: "up", comment: "已审核内容" }]);
    const feedbackMetrics = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_admin",
      from: "2026-11-19T02:00:00.000Z",
      to: "2026-11-19T03:00:00.000Z",
    });
    expect(feedbackMetrics).toMatchObject([
      {
        feedbackUpCount: 1,
        feedbackDownCount: 0,
        feedbackUpRate: 1,
        feedbackDownRate: 0,
        revisionLabel: "已删除的版本",
      },
    ]);
    await administrator.query(
      `DELETE FROM "${schema}".run_feedback WHERE tenant_id='tenant_b' AND run_id='run_b1'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".run_agent_snapshots WHERE tenant_id='tenant_b' AND run_id='run_b1'`,
    );
  });

  it("Agent 指标仅呈现无正文的按小时聚合且默认排除 Playground 与评测来源", async () => {
    await administrator.query(
      `INSERT INTO "${schema}".user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
       VALUES('user_owner_a','tenant_a','lin@example.invalid','lin@example.invalid','林晓','scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now())`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
       VALUES('tenant_a','run_evaluation_metrics','thread_1','running',
         '2026-11-19T04:00:00Z','2026-11-19T04:00:20Z','evaluation')`,
    );
    await administrator.query(
      `BEGIN;
       SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".execution_attempts(
         tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,
         created_at,updated_at,finished_at
       ) VALUES('tenant_a','run_evaluation_attempt','run_evaluation_metrics','thread_1',
         'workspace_1','run_evaluation_metrics','recovery_required','finished',
         '2026-11-19T04:00:01Z','2026-11-19T04:00:20Z','2026-11-19T04:00:20Z');
       COMMIT;`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
       VALUES('tenant_a','run_waiting_metrics','thread_1','waiting',
         '2026-11-19T05:00:00Z','2026-11-19T05:01:00Z','normal')`,
    );
    await administrator.query(
      `BEGIN;
       SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".execution_attempts(
         tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,
         created_at,updated_at,finished_at
       ) VALUES('tenant_a','run_waiting_attempt','run_waiting_metrics','thread_1',
         'workspace_1','run_waiting_metrics','waiting','finished',
         '2026-11-19T05:00:01Z','2026-11-19T05:01:00Z','2026-11-19T05:01:00Z');
       COMMIT;`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".run_model_pricing_snapshots(
         tenant_id,run_id,model_id,currency,input_per_million,output_per_million,cache_read_per_million
       ) VALUES('tenant_a','run_a2','model-a','USD',1,2,0.5)`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".thread_continuity_metric_observations(
         tenant_id,observation_id,thread_id,run_id,metric_name,value,unit
       ) VALUES('tenant_a','model-rounds-metric','thread_1','run_a2','model_generation_count',2,'count')`,
    );
    await administrator.query(
      `INSERT INTO "${schema}".thread_continuity_metric_observations(
         tenant_id,observation_id,thread_id,run_id,metric_name,value,unit
       ) VALUES('tenant_a','unpriced-model-round','thread_1','run_a1','model_generation_count',1,'count')`,
    );
    const rows = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_admin",
      from: "2026-11-19T00:00:00.000Z",
      to: "2026-11-20T00:00:00.000Z",
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => !["playground", "evaluation"].includes(row.origin))).toBe(true);
    expect(
      rows.find(
        (row) => row.tenantId === "tenant_a" && row.origin === "normal" && row.currency === "USD",
      ),
    ).toMatchObject({
      tenantName: "林晓的个人空间",
      tenantKind: "personal",
      tenantOwner: "林晓",
      originLabel: "工作台",
      agentName: "Hoox 默认助手",
      revisionLabel: "未记录版本",
      cost: expect.closeTo(0.00033),
      averageModelRounds: 2,
      failedToolCalls: 1,
      toolFailureRate: 1,
      failureRate: 1,
      resolvedCount: 1,
      latencyP50Ms: 20_000,
    });
    expect(
      rows.find(
        (row) => row.tenantId === "tenant_a" && row.origin === "normal" && row.currency === null,
      ),
    ).toMatchObject({ runCount: 1, averageModelRounds: 1, cost: null });
    // 只有取消的时段：比率都为零，分母仍是取消数。
    await administrator.query(
      `INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
       VALUES('tenant_a','run_cancelled_metrics','thread_1','cancelled',
         '2026-11-19T08:00:00Z','2026-11-19T08:00:20Z','normal')`,
    );
    const cancelledOnly = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_admin",
      from: "2026-11-19T08:00:00.000Z",
      to: "2026-11-19T09:00:00.000Z",
    });
    expect(cancelledOnly).toMatchObject([
      { runCount: 1, succeededCount: 0, resolvedCount: 1, successRate: 0 },
    ]);
    await administrator.query(
      `DELETE FROM "${schema}".runs WHERE tenant_id='tenant_a' AND id='run_cancelled_metrics'`,
    );
    await administrator.query(
      `UPDATE "${schema}".user_accounts SET status='disabled' WHERE user_id='user_owner_a'`,
    );
    const readRows = () =>
      new PgAdminControlRepository(control, {} as never, "unused").readAgentMetrics({
        actorUserId: "user_admin",
        from: "2026-11-19T00:00:00.000Z",
        to: "2026-11-20T00:00:00.000Z",
      });
    const readNames = async () => (await readRows()).map((row) => row.tenantName);
    expect(await readNames()).toContain("lin@example.invalid的个人空间");
    await administrator.query(
      `BEGIN;
       SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".api_end_users(integration_tenant_id,created_by_api_key_id,created_by_integration_user_id,external_id,user_id,personal_tenant_id,created_at)
       VALUES('tenant_team','key_weather','user_admin','Weather:Lin','user_owner_b','tenant_b',now());
       INSERT INTO "${schema}".threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
       VALUES('tenant_team','thread_metrics_team','user_admin','行程','active',now(),now());
       INSERT INTO "${schema}".runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
       VALUES('tenant_team','run_metrics_team','thread_metrics_team','succeeded','2026-11-19T06:00:00Z','2026-11-19T06:00:00Z','normal');
       COMMIT`,
    );
    expect(await readNames()).toEqual(
      expect.arrayContaining(["Weather:Lin的个人空间", "团队空间"]),
    );
    expect(await readRows()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenantKind: "api_user", tenantOwner: "Weather:Lin" }),
        expect.objectContaining({ tenantKind: "team", tenantName: "团队空间" }),
      ]),
    );
    const viewerRows = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_viewer",
      from: "2026-11-19T00:00:00.000Z",
      to: "2026-11-20T00:00:00.000Z",
    });
    expect(viewerRows.length).toBeGreaterThan(0);
    expect(viewerRows.every((row) => row.tenantName === "个人空间")).toBe(true);
    expect(
      viewerRows.every((row) => row.tenantKind === "personal" && row.tenantOwner === undefined),
    ).toBe(true);
    await administrator.query(`DELETE FROM "${schema}".user_accounts WHERE user_id='user_owner_a'`);
    await administrator.query(
      `DELETE FROM "${schema}".api_end_users WHERE user_id='user_owner_b';
       DELETE FROM "${schema}".runs WHERE id='run_metrics_team';
       DELETE FROM "${schema}".threads WHERE id='thread_metrics_team'`,
    );
    const evaluationRows = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_admin",
      from: "2026-11-19T00:00:00.000Z",
      to: "2026-11-20T00:00:00.000Z",
      origin: "evaluation",
    });
    expect(evaluationRows.length).toBeGreaterThan(0);
    expect(evaluationRows.every((row) => row.origin === "evaluation")).toBe(true);
    expect(evaluationRows[0]).toMatchObject({ resultUnknownCount: 1, resultUnknownRate: 1 });
    const waitingRows = await new PgAdminControlRepository(
      control,
      {} as never,
      "unused",
    ).readAgentMetrics({
      actorUserId: "user_admin",
      from: "2026-11-19T05:00:00.000Z",
      to: "2026-11-19T06:00:00.000Z",
    });
    expect(waitingRows).toMatchObject([
      { runCount: 1, latencyP50Ms: null, latencyP90Ms: null, latencyP99Ms: null },
    ]);
    expect(JSON.stringify(rows)).not.toContain("SECRET");
    await expect(control.query("SELECT * FROM runs")).rejects.toMatchObject({ code: "42501" });
    await administrator.query(
      `DELETE FROM "${schema}".execution_attempts WHERE tenant_id='tenant_a' AND attempt_id='run_waiting_attempt'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".runs WHERE tenant_id='tenant_a' AND id='run_waiting_metrics'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".execution_attempts WHERE tenant_id='tenant_a' AND attempt_id='run_evaluation_attempt'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".runs WHERE tenant_id='tenant_a' AND id='run_evaluation_metrics'`,
    );
  });

  it("配置变更记录带操作人显示名，非管理员读不到别人的账号资料", async () => {
    await administrator.query(
      `BEGIN;
       SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".admin_control_audits(audit_id,actor_user_id,object_kind,object_key,revision,action,reason,outcome,created_at)
       VALUES('audit_name_admin','user_admin','model_provider','example',1,'probe','连接测试','succeeded','2026-11-19T02:00:00Z'),
             ('audit_name_unknown','user_owner_b','model_provider','example',1,'publish','启用配置','succeeded','2026-11-19T01:00:00Z');
       COMMIT`,
    );
    const repository = new PgAdminControlRepository(control, {} as never, "unused");
    try {
      const [own, other] = await repository.listAudits("user_admin", 2);
      expect(own).toMatchObject({ actorUserId: "user_admin", actorName: "平台管理员" });
      // 没有账号资料的操作人仍列出记录，只是没有姓名。
      expect(other?.actorUserId).toBe("user_owner_b");
      expect(other).not.toHaveProperty("actorName");
      const viewed = await repository.listAudits("user_viewer", 2);
      expect(viewed).toHaveLength(2);
      for (const event of viewed) expect(event).not.toHaveProperty("actorName");
    } finally {
      await administrator.query(
        `BEGIN;
         SET LOCAL session_replication_role=replica;
         DELETE FROM "${schema}".admin_control_audits WHERE audit_id LIKE 'audit_name_%';
         COMMIT`,
      );
    }
  });

  it("指标视图 EXPLAIN 将原始时间窗口下推到 Run 创建时间索引", async () => {
    const client = await administrator.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_seqscan=off");
      await client.query("SET LOCAL enable_bitmapscan=off");
      await client.query("SELECT set_config('app.user_id','user_admin',true)");
      await client.query(
        `SELECT set_config('app.agent_metrics_from','2026-11-19T00:00:00Z',true),
                set_config('app.agent_metrics_to','2026-11-20T00:00:00Z',true),
                set_config('app.agent_metrics_origin','',true)`,
      );
      const plan = await client.query<{ readonly "QUERY PLAN": unknown }>(
        `EXPLAIN (FORMAT JSON)
         SELECT window_start,agent_definition_id,agent_revision_id,tenant_id,origin,currency,
                run_count,succeeded_count,failed_count,result_unknown_count,
                success_rate,failure_rate,result_unknown_rate,tool_failure_rate,
                latency_p50_ms,latency_p90_ms,latency_p99_ms,average_model_rounds,
                tool_calls,failed_tool_calls,input_tokens,output_tokens,cache_read_tokens,cost
           FROM "${schema}".admin_agent_metrics_hourly
          ORDER BY window_start,agent_definition_id,agent_revision_id,tenant_id,currency
          LIMIT 10001`,
      );
      const planRoot = plan.rows[0]?.["QUERY PLAN"] as
        | readonly { readonly Plan?: Record<string, unknown> }[]
        | undefined;
      const scanNodes: Record<string, unknown>[] = [];
      const visit = (node: unknown) => {
        if (typeof node !== "object" || node === null) return;
        const record = node as Record<string, unknown>;
        if (record["Relation Name"] === "runs") scanNodes.push(record);
        for (const value of Object.values(record)) {
          if (Array.isArray(value)) value.forEach(visit);
          else if (typeof value === "object" && value !== null) visit(value);
        }
      };
      visit(planRoot?.[0]?.Plan);
      const runScan = scanNodes.find((node) => node["Index Name"] === "runs_metrics_created_idx");
      expect(runScan).toBeDefined();
      const indexCondition = String(runScan?.["Index Cond"]);
      expect(indexCondition).toContain("created_at >=");
      expect(indexCondition).toContain("created_at <");
      await client.query("ROLLBACK");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  it("指标查询并发达到上限时快速拒绝，而不排队占用连接", async () => {
    const client = await administrator.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(6711329,2403)");
      const repository = new PgAdminControlRepository(control, {} as never, "unused");
      await expect(
        repository.readAgentMetrics({
          actorUserId: "user_admin",
          from: "2026-11-19T00:00:00.000Z",
          to: "2026-11-20T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ code: "UNAVAILABLE" });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("Run 用量计价读取 Agent 固定 Provider Revision，而非平台活动 Revision", async () => {
    const providerConfig = (inputPrice: number) => ({
      providerKey: "pinned_provider",
      displayName: "Pinned Provider",
      protocol: "openai-compatible",
      baseUrl: "https://model.example.invalid/v1",
      secretRef: "deployment:model",
      defaultModelId: "pinned-model",
      models: [
        {
          id: "pinned-model",
          name: "Pinned Model",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 8_192,
          pricing: {
            currency: inputPrice === 7 ? "USD" : "EUR",
            inputPerMillion: inputPrice,
            outputPerMillion: 3,
            cacheReadPerMillion: 1,
          },
        },
      ],
    });
    await administrator.query(
      `BEGIN; SET LOCAL search_path TO "${schema}"; SET LOCAL session_replication_role=replica`,
    );
    for (const [revision, price] of [
      [1, 7],
      [2, 90],
    ] as const) {
      await administrator.query(
        `INSERT INTO admin_control_config_revisions(
           object_kind,object_key,revision,configuration,configuration_digest,created_by
         ) VALUES('model_provider','pinned_provider',$1,$2::jsonb,$3,'user_admin')`,
        [revision, JSON.stringify(providerConfig(price)), String(revision).repeat(64)],
      );
    }
    await administrator.query(
      `INSERT INTO admin_control_active_configs(
         object_kind,object_key,revision,generation,activated_by,reason
       ) VALUES('model_provider','pinned_provider',2,1,'user_admin','测试切换活动版本')`,
    );
    await administrator.query(
      `INSERT INTO run_agent_snapshots(
         tenant_id,run_id,thread_id,definition_id,revision_id,revision_digest,content
       ) VALUES('tenant_b','run_b1','thread_1','agent_pinned','revision_pinned',repeat('a',64),
         '{"model":{"mode":"pinned","providerKey":"pinned_provider","providerRevision":1,"modelId":"pinned-model"}}'::jsonb)`,
    );
    await administrator.query("COMMIT");
    const metrics = new PgThreadContinuityMetrics(runtime);
    await metrics.recordModelUsage({
      tenantId: "tenant_b" as never,
      threadId: "thread_1" as never,
      runId: "run_b1" as never,
      observationId: "integration:model-usage:pinned-revision",
      inputTokens: 100_000,
      outputTokens: 20_000,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 10_000,
      generationDurationMs: 500,
    });
    const written = await administrator.query(
      `SELECT value::text FROM "${schema}".thread_continuity_metric_observations
        WHERE tenant_id='tenant_b' AND observation_id='integration:model-usage:pinned-revision:cache-write'
          AND metric_name='model_cache_write_tokens'`,
    );
    expect(written.rows).toEqual([{ value: "10000" }]);
    const result = await administrator.query(
      `SELECT model_id,currency,input_per_million,output_per_million,cache_read_per_million
         FROM "${schema}".run_model_pricing_snapshots WHERE tenant_id='tenant_b' AND run_id='run_b1'`,
    );
    expect(result.rows[0]).toMatchObject({
      model_id: "pinned-model",
      currency: "USD",
      input_per_million: "7.000000",
      output_per_million: "3.000000",
      cache_read_per_million: "1.000000",
    });
    await administrator.query(
      `DELETE FROM "${schema}".thread_continuity_metric_observations
        WHERE tenant_id='tenant_b' AND observation_id LIKE 'integration:model-usage:pinned-revision:%'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".run_model_pricing_snapshots WHERE tenant_id='tenant_b' AND run_id='run_b1'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".run_agent_snapshots WHERE tenant_id='tenant_b' AND run_id='run_b1'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".admin_control_active_configs WHERE object_kind='model_provider' AND object_key='pinned_provider'`,
    );
    await administrator.query(
      `DELETE FROM "${schema}".admin_control_config_revisions WHERE object_kind='model_provider' AND object_key='pinned_provider'`,
    );
  });

  it("目录身份只通过受限目录视图枚举有轨迹的 Tenant", async () => {
    const client = await administrator.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query(
        `INSERT INTO run_trajectory_entries(
         tenant_id,thread_id,run_id,attempt_id,sequence,source,event_type,occurred_at,
         monotonic_offset_ms,sha256,size,persistence_status,blob_operation_id,expires_at
       ) VALUES('tenant_a','thread_1','run_a2','run_a2_attempt',1,'runtime','test',now(),
         0,repeat('a',64),1,'pending','trace-'||repeat('b',64),now()+interval '1 day')`,
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const directory = createPostgresPool({
      connectionString: roleUrl(roles.trajectoryDirectoryRole),
      schema,
    });
    try {
      await expect(listRunTrajectoryCleanupTenants(directory)).resolves.toEqual(["tenant_a"]);
      await expect(listRunTrajectoryCleanupTenants(runtime)).rejects.toMatchObject({
        code: "42501",
      });
      for (const sql of [
        "SELECT * FROM run_trajectory_entries",
        "SELECT * FROM tenants",
        "UPDATE worker_tenant_assignments SET generation=generation WHERE false",
      ]) {
        await expect(directory.query(sql)).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await directory.end();
    }
  });

  it("相同 Agent Thread 的 followUp Session 可各自保存相同 sequence", async () => {
    for (const [turn, digest] of [
      ["turn-first", "a".repeat(64)],
      ["turn-follow-up", "b".repeat(64)],
    ] as const) {
      await administrator.query(
        `INSERT INTO "${schema}".run_trajectory_entries(
           tenant_id,thread_id,run_id,attempt_id,agent_thread_id,agent_turn_id,sequence,
           source,event_type,occurred_at,monotonic_offset_ms,sha256,size,persistence_status,
           blob_operation_id,expires_at
         ) VALUES('tenant_a','thread_1','run_a2','run_a2_attempt','agent_child',$1,1,
           'runtime','session_event',now(),0,$2,1,'pending',$3,now()+interval '1 day')`,
        [turn, digest, `trace-${digest}`],
      );
    }
    const result = await administrator.query(
      `SELECT agent_thread_id,agent_turn_id,sequence FROM "${schema}".run_trajectory_entries
        WHERE tenant_id='tenant_a' AND attempt_id='run_a2_attempt' AND agent_thread_id='agent_child'
        ORDER BY agent_turn_id`,
    );
    expect(result.rows).toEqual([
      { agent_thread_id: "agent_child", agent_turn_id: "turn-first", sequence: "1" },
      { agent_thread_id: "agent_child", agent_turn_id: "turn-follow-up", sequence: "1" },
    ]);
  });

  it("stage_verified 后取消保留 pending 锚点，重启的清理器先删除 staging 再删除索引", async () => {
    const controller = new AbortController();
    const repository = new PgBlobLifecycleRepository(runtime);
    const cas = repository.compareAndSet.bind(repository);
    vi.spyOn(repository, "compareAndSet").mockImplementation(async (input) => {
      const applied = await cas(input);
      if (applied && input.next.status === "staged") controller.abort();
      return applied;
    });
    const staging = new Set<string>();
    const blobs = {
      async putStaging(input) {
        if (input.expectedSha256 === undefined) throw new Error("缺少 staging 摘要");
        staging.add(input.uploadId);
        return {
          kind: "staging",
          tenantId: input.scope.tenantId,
          purpose: input.purpose,
          uploadId: input.uploadId,
          size: input.body.byteLength,
          sha256: input.expectedSha256,
          mediaType: input.mediaType,
        };
      },
      async deleteStaging(_scope, ref) {
        staging.delete(ref.uploadId);
      },
    } satisfies Pick<BlobStore, "putStaging" | "deleteStaging">;
    const adapter = new DurableTraceBlobPersistenceAdapter(repository, blobs as BlobStore);
    const store = new PgRunTrajectoryStore(runtime, blobs as BlobStore, adapter);
    const context = {
      tenantId: "tenant_a",
      runId: "run_a2",
      attemptId: "run_a2_attempt",
      threadId: "thread_1",
    };
    const event = {
      schemaVersion: 1 as const,
      sequence: 21,
      occurredAt: new Date().toISOString(),
      monotonicOffsetMs: 1,
      source: "pi" as const,
      type: "message",
      event: { text: "x".repeat(65536) },
    };
    await expect(
      store.persist({ context, event }, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(controller.signal.aborted).toBe(true);
    expect(staging.size).toBe(1);
    const expired = await administrator.query(
      `UPDATE "${schema}".run_trajectory_entries SET expires_at=now() WHERE sequence=21 RETURNING persistence_status`,
    );
    expect(expired.rows).toEqual([{ persistence_status: "pending" }]);
    const recovery = new DurableTraceBlobPersistenceAdapter(
      new PgBlobLifecycleRepository(runtime),
      blobs as BlobStore,
    );
    const restarted = new PgRunTrajectoryStore(runtime, blobs as BlobStore, undefined, {
      retentionRecovery: recovery,
    });
    await expect(restarted.cleanupExpired("tenant_a", 1)).resolves.toBe(1);
    expect(staging.size).toBe(0);
    await expect(restarted.cleanupExpired("tenant_a", 1)).resolves.toBe(0);
  });

  it("已提交 Blob、索引仍 pending 时，在同一有界批次绑定、释放并回收", async () => {
    const lifecycle = randomUUID(),
      incarnation = randomUUID();
    const connection = await administrator.connect();
    try {
      await connection.query("BEGIN");
      await connection.query(`SET LOCAL search_path TO "${schema}"`);
      await connection.query(`INSERT INTO run_trajectory_entries(tenant_id,thread_id,run_id,attempt_id,sequence,source,event_type,occurred_at,monotonic_offset_ms,sha256,size,persistence_status,blob_operation_id,expires_at)
        VALUES('tenant_a','thread_1','run_a2','run_a2_attempt',22,'pi','test',now(),0,repeat('c',64),3,'pending','trace-'||repeat('d',64),now());
        INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot) VALUES ('tenant_a','trace-'||repeat('d',64),'completed',0,'{}')`);
      await connection.query(
        `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id,generation) VALUES('tenant_a',$1,'trace',repeat('c',64),3,'active',$2,1)`,
        [lifecycle, incarnation],
      );
      await connection.query(
        `INSERT INTO blob_incarnations(tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state) VALUES('tenant_a',$1,'trace',repeat('c',64),3,$2,'trace/stable','active')`,
        [lifecycle, incarnation],
      );
      await connection.query(
        `INSERT INTO blob_references(tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,staging_upload_id,lifecycle_id,incarnation_id,physical_object_key) VALUES('tenant_a','ref_trace','trace-'||repeat('d',64),'stable','trace',repeat('c',64),3,'text/plain','upload',$1,$2,'trace/stable')`,
        [lifecycle, incarnation],
      );
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
    const gc = vi.fn(async () => {
      const result = await administrator.query(
        `SELECT e.persistence_status,r.state FROM "${schema}".run_trajectory_entries e JOIN "${schema}".blob_references r USING(tenant_id) WHERE e.blob_reference_id=r.reference_id AND e.sequence=22`,
      );
      expect(result.rows).toEqual([{ persistence_status: "stored", state: "released" }]);
      return "deleted" as const;
    });
    const store = new PgRunTrajectoryStore(runtime, {} as BlobStore, undefined, {
      gc: { collectIfUnreachable: gc },
      retentionRecovery: { recoverForRetention: async () => "completed" },
    });
    await expect(store.cleanupExpired("tenant_a", 1)).resolves.toBe(1);
    expect(gc).toHaveBeenCalledTimes(1);
    await expect(store.cleanupExpired("tenant_a", 1)).resolves.toBe(0);
  });

  it("未终结的旧提交不会反复占满小批次", async () => {
    await administrator.query(`INSERT INTO "${schema}".run_trajectory_entries(
       tenant_id,thread_id,run_id,attempt_id,sequence,source,event_type,occurred_at,monotonic_offset_ms,sha256,size,persistence_status,blob_operation_id,expires_at,updated_at)
       SELECT 'tenant_b','thread_1','run_b1','run_b1_attempt',n,'pi','test',now(),0,repeat('e',64),1,'pending',
              'trace-'||lpad(n::text,64,'0'),now()-interval '1 day',now()-interval '2 days' FROM generate_series(23,24) n`);
    const tried: number[] = [];
    const store = new PgRunTrajectoryStore(runtime, {} as BlobStore, undefined, {
      retentionRecovery: {
        recoverForRetention: async ({ operationId }) => {
          const n = Number(operationId.slice(-2));
          tried.push(n);
          return n === 23 ? "deferred" : "abandoned";
        },
      },
    });
    await expect(store.cleanupExpired("tenant_b", 1)).resolves.toBe(0);
    await expect(store.cleanupExpired("tenant_b", 1)).resolves.toBe(1);
    expect(tried).toEqual([23, 24]);
  });

  it("管理员列表显示问题并支持关键词搜索，接入目录固定初始化管理员空间", async () => {
    const explorer = service();
    const allRuns = await explorer.listRuns("user_admin");
    expect(allRuns.items).toHaveLength(3);
    expect(allRuns.contentAccess).toBe(true);
    expect(allRuns.items[0]).toMatchObject({
      threadTitle: `${secret} 标题`,
      userInput: expect.stringContaining("故障并给出原因"),
    });
    expect(allRuns.items.some((run) => run.userInput?.includes("run_a1"))).toBe(true);
    const page = await explorer.listRuns("user_admin", { search: "run_a1" });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.userInput).toContain("run_a1");
    expect(page.items[0]?.threadTitle).toContain(`${secret} 标题`);

    const integrations = new PgIntegrationAdminRepository(control);
    const tenants = await integrations.listTenants("user_admin");
    await expect(integrations.listKeys("user_admin", "tenant_admin")).resolves.toEqual([]);
    expect(tenants.find((item) => item.isDefault)).toMatchObject({
      tenantId: "tenant_admin",
      displayName: "admin@example.invalid",
      kind: "personal",
    });
    expect(tenants.find((item) => item.tenantId === "tenant_team")).toMatchObject({
      displayName: "团队空间",
      kind: "team",
      isDefault: false,
    });

    // 搜索用的姓名、接入方用户标识；两者都没有时返回空名称，由界面生成叫法。
    expect(tenants.find((item) => item.isDefault)).toMatchObject({ ownerName: "平台管理员" });
    expect(tenants.find((item) => item.tenantId === "tenant_a")?.displayName).toBe("");
    await administrator.query(
      `BEGIN;
       SET LOCAL session_replication_role=replica;
       INSERT INTO "${schema}".api_end_users(integration_tenant_id,created_by_api_key_id,created_by_integration_user_id,external_id,user_id,personal_tenant_id,created_at)
       VALUES('tenant_team','key_directory','user_admin','Directory:B','user_owner_b','tenant_b',now());
       COMMIT`,
    );
    try {
      expect(
        (await integrations.listTenants("user_admin")).find((item) => item.tenantId === "tenant_b"),
      ).toMatchObject({ apiUserId: "Directory:B" });
      const endUserRun = { userDisplayName: "Directory:B", userSource: "api_mapping" };
      const listed = (await explorer.listRuns("user_admin")).items;
      expect(listed.find((run) => run.runId === "run_b1")).toMatchObject(endUserRun);
      expect(listed.find((run) => run.runId === "run_a1")).not.toHaveProperty("userSource");
      // 直接读存储层：服务层的详情会写正文审计，本套件后面要核对审计记录。
      expect(
        await new PgAdminRunExplorerRepository(control).getRun({
          actorUserId: "user_admin",
          tenantId: "tenant_b",
          runId: "run_b1",
        }),
      ).toMatchObject(endUserRun);
      // 终端用户资料只给管理员。
      for (const run of (await explorer.listRuns("user_viewer")).items) {
        expect(run).not.toHaveProperty("userDisplayName");
        expect(run).not.toHaveProperty("userSource");
      }
    } finally {
      await administrator.query(
        `DELETE FROM "${schema}".api_end_users WHERE external_id='Directory:B'`,
      );
    }
  });

  it("正式运行排除评测来源，已归档对话的运行按需隐藏并提示", async () => {
    const explorer = service();
    const before = await explorer.listRuns("user_admin");
    const screeningStatus =
      before.items.find((run) => run.runId === "run_b1")?.screening?.status ?? "not_screened";
    const original = await administrator.query<{ origin: string }>(
      `SELECT origin FROM "${schema}".runs WHERE tenant_id='tenant_a' AND id='run_a1'`,
    );
    const setOrigin = (origin: string | undefined) =>
      administrator.query(
        `UPDATE "${schema}".runs SET origin=$1 WHERE tenant_id='tenant_a' AND id='run_a1'`,
        [origin],
      );
    const setThread = (status: "active" | "archived") =>
      administrator.query(
        `UPDATE "${schema}".threads SET status=$1 WHERE tenant_id='tenant_b' AND id='thread_1'`,
        [status],
      );
    await setOrigin("evaluation");
    await setThread("archived");
    try {
      const ids = (page: Awaited<ReturnType<typeof explorer.listRuns>>) =>
        page.items.map((run) => run.runId);
      const hidden = await explorer.listRuns("user_admin", {
        origin: "formal",
        excludeArchived: true,
      });
      expect(ids(hidden)).toEqual(["run_a2"]);
      expect(hidden.archivedHidden).toBe(true);
      expect(ids(await explorer.listRuns("user_admin", { origin: "formal" }))).toEqual([
        "run_b1",
        "run_a2",
      ]);
      expect(ids(await explorer.listRuns("user_admin"))).toEqual(["run_b1", "run_a2", "run_a1"]);
      // 其他条件排除掉归档记录时不提示。
      expect(
        (await explorer.listRuns("user_admin", { tenantId: "tenant_a", excludeArchived: true }))
          .archivedHidden,
      ).toBeUndefined();
      // 按筛查条件查询时，存在性判断同样需要本次事务的审计范围。
      expect(
        (await explorer.listRuns("user_admin", { screeningStatus, excludeArchived: true }))
          .archivedHidden,
      ).toBe(true);
    } finally {
      await setOrigin(original.rows[0]?.origin);
      await setThread("active");
    }
  });

  it("Playground 来源受管理员个人空间约束，普通 Run 不能关联 Mock", async () => {
    const client = await runtime.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id','tenant_a',true)");
      await client.query("SELECT set_config('app.user_id','user_viewer',true)");
      await client.query("SELECT set_config('app.playground_acceptance','true',true)");
      await expect(
        client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
         VALUES('tenant_a','run_forged_playground','thread_1','queued',now(),now(),'playground')`,
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }

    await expect(
      administrator.query(
        `INSERT INTO "${schema}".run_playground_mocks(tenant_id,run_id,mock_results,idempotency_key,request_digest)
       VALUES('tenant_a','run_a1','{"lookup":{"ok":true}}'::jsonb,'test-mock-key',repeat('a',64))`,
      ),
    ).rejects.toMatchObject({ code: "23503" });

    for (const origin of ["api", "evaluation"] as const) {
      await expect(
        administrator.query(
          `INSERT INTO "${schema}".run_playground_mocks(tenant_id,run_id,origin,mock_results,idempotency_key,request_digest)
           VALUES('tenant_a','run_a1',$1,'{"lookup":{"ok":true}}'::jsonb,$2,repeat('b',64))`,
          [origin, `test-mock-${origin}`],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("持久化 Playground 来源同时阻止状态与 Artifact 业务 Webhook 入队", async () => {
    await administrator.query(
      `INSERT INTO "${schema}".tenant_webhooks(
         tenant_id,id,name,endpoint_url,event_types,secret_ciphertext,created_by_user_id,created_at
       ) VALUES('tenant_a','webhook_pg','测试订阅','https://hooks.invalid/receive',
         ARRAY['run.succeeded','artifact.published'],'{}'::jsonb,'user_owner_a',now())`,
    );
    await administrator.query(
      `UPDATE "${schema}".runs SET origin='playground' WHERE tenant_id='tenant_a' AND id='run_a1'`,
    );
    const client = await runtime.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id','tenant_a',true)");
      await enqueueRunStatusWebhook(client, {
        tenantId: "tenant_a",
        runId: "run_a1",
        status: "succeeded",
        runVersion: 2,
        occurredAt: "2026-11-21T00:00:00.000Z",
      });
      await enqueueWebhookEvent({
        client,
        tenantId: "tenant_a",
        payload: {
          id: "artifact-published-playground-fixture",
          type: "artifact.published",
          createdAt: "2026-11-21T00:00:00.000Z",
          data: { artifactId: "artifact_playground", runId: "run_a1" },
        },
      });
      const pending = await client.query<{ readonly count: string }>(
        `SELECT count(*)::text AS count FROM webhook_outbox WHERE tenant_id='tenant_a'`,
      );
      expect(pending.rows[0]?.count).toBe("0");
      await client.query("ROLLBACK");
    } finally {
      client.release();
      await administrator.query(
        `UPDATE "${schema}".runs SET origin='normal' WHERE tenant_id='tenant_a' AND id='run_a1'`,
      );
    }
  });

  it("跨 Tenant 列表按 Tenant、状态与时间筛选，并汇总耗时、调用与 Token", async () => {
    const explorer = service();
    const all = await explorer.listRuns("user_viewer");
    expect(all.items.map((item) => `${item.tenantId}/${item.runId}`)).toEqual([
      "tenant_b/run_b1",
      "tenant_a/run_a2",
      "tenant_a/run_a1",
    ]);
    expect(all.contentAccess).toBe(false);

    const tenantA = await explorer.listRuns("user_viewer", { tenantId: "tenant_a" });
    expect(tenantA.items.map((item) => item.runId)).toEqual(["run_a2", "run_a1"]);
    const failed = await explorer.listRuns("user_viewer", { status: "failed" });
    expect(failed.items).toHaveLength(1);
    expect(failed.items[0]).toMatchObject({
      tenantId: "tenant_a",
      runId: "run_a2",
      attemptCount: 1,
      durationMs: 20_000,
      modelCalls: 2,
      toolCalls: 1,
      failedToolCalls: 1,
      errorCount: 1,
      agentDefinitionId: null,
      origin: "normal",
      usage: {
        inputTokens: 200,
        outputTokens: 40,
        cacheReadTokens: 100,
        cacheWriteTokens: 0,
        generationDurationMs: 2000,
      },
    });
    const window = await explorer.listRuns("user_viewer", {
      createdFrom: "2026-11-19T00:30:00Z",
      createdTo: "2026-11-19T01:30:00Z",
    });
    expect(window.items.map((item) => item.runId)).toEqual(["run_a2"]);
    expect(
      (await explorer.listRuns("user_viewer", { agentDefinitionId: "agent_default" })).items,
    ).toEqual([]);

    const firstPage = await explorer.listRuns("user_viewer", { limit: 2 });
    expect(firstPage.nextCursor).toBeDefined();
    const secondPage = await explorer.listRuns("user_viewer", {
      limit: 2,
      ...(firstPage.nextCursor === undefined ? {} : { cursor: firstPage.nextCursor }),
    });
    expect(secondPage.items.map((item) => item.runId)).toEqual(["run_a1"]);
    expect(secondPage.nextCursor).toBeUndefined();
    expect(JSON.stringify([all, failed])).not.toContain("SECRET");
  });

  it("业务指标和用户目录不计 Playground，但诊断保留同一 Run 的耗时和 Token", async () => {
    const client = await administrator.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(`INSERT INTO user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,password_algorithm,password_salt,password_hash,created_at,updated_at)
        VALUES ('user_owner_b','tenant_b','example@test.invalid','example@test.invalid','测试用户','scrypt-v1',decode(repeat('00',16),'hex'),decode(repeat('00',32),'hex'),now(),now())`);
      await client.query(`INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at,is_playground)
        VALUES ('tenant_b','thread_test','user_owner_b','试运行','active',now(),now(),true)`);
      // 与另一租户的普通 Run 同 ID，排除指标必须使用完整的 Tenant/Run 身份。
      await client.query(`INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at,origin)
        VALUES ('tenant_b','run_a2','thread_test','running',now(),now(),'playground')`);
      await client.query(`INSERT INTO thread_continuity_metric_observations(tenant_id,observation_id,thread_id,run_id,metric_name,value,unit)
        VALUES ('tenant_b','model:turn_1','thread_test','run_a2','model_output_tokens',900,'tokens')`);
      await client.query(`SET LOCAL ROLE "${roles.adminControlRole}"`);
      await client.query("SELECT set_config('app.user_id','user_admin',true)");
      expect(
        (
          await client.query(
            "SELECT runs_total,runs_running,conversations_total,model_output_tokens_24h FROM admin_runtime_statistics",
          )
        ).rows,
      ).toEqual([
        {
          runs_total: "3",
          runs_running: "0",
          conversations_total: "2",
          model_output_tokens_24h: "40",
        },
      ]);
      expect(
        (
          await client.query(
            "SELECT conversation_count,run_count FROM admin_user_directory WHERE user_id='user_owner_b'",
          )
        ).rows,
      ).toEqual([{ conversation_count: "1", run_count: "1" }]);
      expect(
        (
          await client.query(
            "SELECT output_tokens FROM admin_run_directory WHERE tenant_id='tenant_b' AND run_id='run_a2' AND origin='playground'",
          )
        ).rows,
      ).toEqual([{ output_tokens: "900" }]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("结构视图在数据库内剥离正文，详情只返回结构时间线且不写审计", async () => {
    const outline = await control.connect();
    try {
      await outline.query("BEGIN READ ONLY");
      await outline.query("SELECT set_config('app.user_id','user_viewer',true)");
      const rows = await outline.query("SELECT * FROM admin_run_event_outline");
      expect(rows.rows).toHaveLength(9);
      expect(JSON.stringify(rows.rows)).not.toContain("SECRET");
      const directory = await outline.query("SELECT * FROM admin_run_directory");
      expect(JSON.stringify(directory.rows)).not.toContain("SECRET");
      await outline.query("COMMIT");
    } finally {
      outline.release();
    }

    const detail = await service().getRunDetail("user_viewer", "tenant_a", "run_a2");
    expect(JSON.stringify(detail)).not.toContain("SECRET");
    expect(detail.timeline.records.map((record) => [record.kind, record.summary])).toEqual([
      ["reasoning", "模型推理"],
      ["tool", "read"],
      ["assistant", "模型回复"],
      ["runtime", "队列：steering 1，follow-up 0"],
      ["runtime", "PROVIDER"],
      ["waiting", "等待用户回答"],
    ]);
    expect(detail.timeline.records[1]).toMatchObject({
      status: "failed",
      durationMs: 1000,
      detail: { failureCode: "NOT_FOUND", action: "read" },
    });
    expect(await auditRows()).toEqual([]);
  });

  it("模型调用失败原因按空间隔离、按角色裁剪，且不进入公开事件", async () => {
    const failures = new PgModelCallFailures(runtime);
    const target = { tenantId: "tenant_a", runId: "run_a2", attemptId: "run_a2_attempt" };
    const failure = {
      category: "quota_exhausted",
      retryable: false,
      httpStatus: 429,
      providerCode: "1113",
      providerMessage: "Insufficient balance",
    } as const;
    try {
      await failures.record({ ...target, failure });
      // 同一 Attempt 只保留第一行。
      await failures.record({
        ...target,
        failure: { category: "timeout", retryable: true, httpStatus: 504 },
      });
      // 指向别的空间的 Attempt 写不进去。
      await expect(
        failures.record({ ...target, tenantId: "tenant_b", failure }),
      ).rejects.toBeDefined();
      await expect(
        withTenantTransaction(runtime, { tenantId: "tenant_b" }, (client) =>
          client.query(
            `INSERT INTO run_model_call_failures(tenant_id,run_id,attempt_id,category)
             VALUES('tenant_a','run_a1','run_a1_attempt','timeout')`,
          ),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      // 可能回显请求内容的类别不能保存供应商说明。
      await expect(
        failures.record({
          tenantId: "tenant_a",
          runId: "run_a1",
          attemptId: "run_a1_attempt",
          failure: { category: "request_rejected", retryable: false, providerMessage: secret },
        }),
      ).rejects.toMatchObject({ code: "23514" });

      // 公开 API 使用 Runtime 角色：任何空间都读不到表和后台视图。
      for (const tenantId of ["tenant_a", "tenant_b"])
        for (const relation of ["run_model_call_failures", "admin_run_model_call_failures"])
          await expect(
            withTenantTransaction(runtime, { tenantId }, (client) =>
              client.query(`SELECT * FROM ${relation}`),
            ),
          ).rejects.toMatchObject({ code: "42501" });
      await expect(control.query("SELECT * FROM run_model_call_failures")).rejects.toMatchObject({
        code: "42501",
      });
      // 没有控制面身份时视图为空。
      expect((await control.query("SELECT * FROM admin_run_model_call_failures")).rows).toEqual([]);

      const modelFailure = async (actor: string, tenantId: string, runId: string) =>
        (await service().getRunDetail(actor, tenantId, runId)).run.attempts[0]?.modelFailure;
      expect(await modelFailure("user_admin", "tenant_a", "run_a2")).toEqual({
        category: "quota_exhausted",
        httpStatus: 429,
        providerCode: "1113",
        providerMessage: "Insufficient balance",
      });
      expect(await modelFailure("user_viewer", "tenant_a", "run_a2")).toEqual({
        category: "quota_exhausted",
        httpStatus: 429,
      });
      // 没有记录的运行不带该字段；别的空间查不到这个运行。
      expect(await modelFailure("user_admin", "tenant_b", "run_b1")).toBeUndefined();
      await expect(modelFailure("user_admin", "tenant_b", "run_a2")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });

      await administrator.query(
        `INSERT INTO "${schema}".memberships(tenant_id,id,user_id,role,status,created_at)
         VALUES('tenant_a','member_model_failure','user_owner_a','owner','active',now())
         ON CONFLICT DO NOTHING`,
      );
      const page = await new PgRunExperienceReadRepository(runtime).listEvents({
        scope: { tenantId: "tenant_a", userId: "user_owner_a" } as never,
        runId: "run_a2" as never,
        after: -1,
        limit: 100,
      });
      expect(page.outcome).toBe("found");
      expect(JSON.stringify(page)).not.toMatch(/modelFailure|quota_exhausted|Insufficient|1113/u);
    } finally {
      await administrator.query(
        `DELETE FROM "${schema}".admin_run_content_access_audits WHERE actor_user_id='user_admin'`,
      );
      await administrator.query(`DELETE FROM "${schema}".run_model_call_failures`);
      await administrator.query(
        // 种子 Thread 跳过外键写入，删除成员关系时同样跳过，恢复原状。
        `BEGIN;
         SET LOCAL session_replication_role=replica;
         DELETE FROM "${schema}".memberships WHERE id='member_model_failure';
         COMMIT`,
      );
    }
  });

  it("运营指标只给出 24 小时失败运行里次数最多的有记录原因，按最后一次 Attempt 计一次", async () => {
    const statistics = new PgAdminControlRepository(control, {} as never, "unused");
    // [运行, 状态, 距今, 来源, 各次 Attempt 记录的原因（null 为没有记录，按先后顺序）]
    const cases = [
      ["quota_1", "failed", "1 hour", "normal", ["timeout", "quota_exhausted"]],
      ["quota_2", "failed", "2 hours", "api", ["quota_exhausted"]],
      ["limited", "failed", "1 hour", "normal", ["rate_limited"]],
      // 更早的 Attempt 有记录、最后一次没有：不算任何一类。
      ["stale_1", "failed", "1 hour", "normal", ["timeout", null]],
      ["stale_2", "failed", "1 hour", "normal", ["timeout", null]],
      ["stale_3", "failed", "1 hour", "normal", ["timeout", null]],
      ["recovered", "succeeded", "1 hour", "normal", ["timeout", null]],
      ["expired", "failed", "25 hours", "normal", ["timeout"]],
      ["trial", "failed", "1 hour", "playground", ["timeout"]],
    ] as const;
    const client = await administrator.connect();
    try {
      expect((await statistics.read("user_viewer")).runs).not.toHaveProperty("topModelFailure24h");
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query("SET LOCAL session_replication_role = replica");
      for (const [name, status, age, origin, categories] of cases) {
        const runId = `top_failure_${name}`;
        await client.query(
          `INSERT INTO runs(tenant_id,id,thread_id,status,origin,created_at,updated_at)
           VALUES('tenant_a',$1,'thread_1',$2,$3,now()-$4::interval,now()-$4::interval)`,
          [runId, status, origin, age],
        );
        for (const [index, category] of categories.entries()) {
          const attemptId = `${runId}_${index}`;
          await client.query(
            `INSERT INTO execution_attempts(
               tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,
               created_at,updated_at,finished_at
             ) VALUES('tenant_a',$1,$2,'thread_1','workspace_1',$2,'failed','finished',
               now()-$3::interval+make_interval(secs => $4::integer),now(),now())`,
            [attemptId, runId, age, index],
          );
          if (category !== null)
            await client.query(
              `INSERT INTO run_model_call_failures(tenant_id,run_id,attempt_id,category)
               VALUES('tenant_a',$1,$2,$3)`,
              [runId, attemptId, category],
            );
        }
      }
      await client.query("COMMIT");

      // 只有类别和次数，各角色相同；没有记录的失败仍计入失败总数。
      for (const actor of ["user_viewer", "user_admin"]) {
        const { runs } = await statistics.read(actor);
        expect(runs.failed24h).toBe(6);
        expect(runs.topModelFailure24h).toEqual({ category: "quota_exhausted", count: 2 });
      }
    } finally {
      await client.query("ROLLBACK");
      for (const table of ["run_model_call_failures", "execution_attempts", "runs"])
        await client.query(
          `BEGIN;
           SET LOCAL session_replication_role=replica;
           DELETE FROM "${schema}".${table}
            WHERE ${table === "runs" ? "id" : "run_id"} LIKE 'top\\_failure\\_%';
           COMMIT`,
        );
      client.release();
    }
  });

  it("失败原因随 Attempt 一起删除", async () => {
    const client = await administrator.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      // 另建一个没有轨迹等引用的 Attempt；外键与级联在恢复 origin 后照常生效。
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        `INSERT INTO execution_attempts(
           tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,status,stage,finished_at
         ) VALUES('tenant_b','failure_cascade_attempt','run_b1','thread_1','workspace_1','run_b1',
           'failed','finished',now())`,
      );
      await client.query("SET LOCAL session_replication_role = origin");
      await client.query(
        `INSERT INTO run_model_call_failures(tenant_id,run_id,attempt_id,category)
         VALUES('tenant_b','run_b1','failure_cascade_attempt','timeout')`,
      );
      expect((await client.query("SELECT 1 FROM run_model_call_failures")).rows).toHaveLength(1);
      await client.query(
        "DELETE FROM execution_attempts WHERE tenant_id='tenant_b' AND attempt_id='failure_cascade_attempt'",
      );
      expect((await client.query("SELECT 1 FROM run_model_call_failures")).rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("没有正文权限时服务端拒绝，数据库也拒绝写审计并隐藏正文", async () => {
    await expect(
      service().readRunContent("user_viewer", "tenant_a", "run_a2"),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    // 绕过服务直接调用存储层时，RLS 拒绝非 admin 写审计，正文读取随事务失败。
    await expect(
      new PgAdminRunExplorerRepository(control).readContent({
        actorUserId: "user_viewer",
        tenantId: "tenant_a",
        runId: "run_a2",
        attemptId: "run_a2_attempt",
        auditId: `forged_audit_${unique}`,
      }),
    ).rejects.toBeDefined();
    const client = await control.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.user_id','user_admin',true)");
      // 有效 admin 未在本事务写审计时同样读不到正文。
      expect((await client.query("SELECT * FROM admin_run_event_content")).rows).toEqual([]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(await auditRows()).toEqual([]);
  });

  it("admin 每次读取正文都写入审计，审计号不能在后续事务复用", async () => {
    const auditIds: string[] = [];
    const explorer = service(auditIds);
    const content = await explorer.readRunContent("user_admin", "tenant_a", "run_a2");
    expect(JSON.stringify(content.timeline)).toContain(`${secret} 回复`);
    expect(content.auditId).toBe(auditIds[1]);
    await explorer.readRunContent("user_admin", "tenant_a", "run_a2", "run_a2_attempt");
    expect(await auditRows()).toEqual([
      {
        actor_user_id: "user_admin",
        tenant_id: "tenant_a",
        run_id: "run_a2",
        attempt_id: "run_a2_attempt",
      },
      {
        actor_user_id: "user_admin",
        tenant_id: "tenant_a",
        run_id: "run_a2",
        attempt_id: "run_a2_attempt",
      },
    ]);

    const client = await control.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.user_id','user_admin',true)");
      await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
        content.auditId,
      ]);
      expect((await client.query("SELECT * FROM admin_run_event_content")).rows).toEqual([]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });

  it("admin 列表读取用户输入时同事务记录筛选摘要和返回数，不保存正文", async () => {
    const auditIds: string[] = [];
    const explorer = service(auditIds);
    const page = await explorer.listRuns("user_admin", { search: "run_a1", limit: 10 });
    expect(page.items).toHaveLength(1);
    const result = await administrator.query(
      `SELECT query_summary,returned_run_count FROM "${schema}".admin_run_content_access_audits
       WHERE audit_id=$1`,
      [auditIds[0]],
    );
    expect(result.rows[0]).toMatchObject({
      query_summary: expect.objectContaining({ search: "run_a1", limit: 10 }),
      returned_run_count: 1,
    });
    expect(JSON.stringify(result.rows[0])).not.toContain(secret);
  });

  it("Admin Control 不取得 Run 底表权限，非控制面会话看不到任何视图行", async () => {
    for (const table of ["runs", "execution_attempts", "run_events", "threads"]) {
      await expect(control.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
        code: "42501",
      });
    }
    for (const view of ["admin_run_directory", "admin_run_event_outline"]) {
      expect((await control.query(`SELECT * FROM ${view}`)).rows).toEqual([]);
    }
    await migrator.query(
      "UPDATE platform_control_operators SET status='disabled' WHERE user_id='user_admin'",
    );
    try {
      await expect(service().listRuns("user_admin")).rejects.toMatchObject({
        code: "NOT_AUTHORIZED",
      });
      await expect(
        new PgAdminRunExplorerRepository(control).readContent({
          actorUserId: "user_admin",
          tenantId: "tenant_a",
          runId: "run_a2",
          attemptId: "run_a2_attempt",
          auditId: `disabled_audit_${unique}`,
        }),
      ).rejects.toBeDefined();
    } finally {
      await migrator.query(
        "UPDATE platform_control_operators SET status='active' WHERE user_id='user_admin'",
      );
    }
  });

  it("完整轨迹分页仅允许管理员，且每次读取先写独立审计", async () => {
    const store = new PgRunTrajectoryStore(control, {} as never, undefined);
    const auditId = `trajectory_audit_${unique}`;
    const auditCountBefore = (await auditRows()).length;
    await expect(
      store.readPage({
        actorUserId: "user_admin",
        auditId,
        tenantId: "tenant_a",
        runId: "run_a2",
        attemptId: "run_a2_attempt",
        limit: 50,
      }),
    ).resolves.toMatchObject({ records: [], bytes: 0, hasMore: false });
    expect(await auditRows()).toContainEqual({
      actor_user_id: "user_admin",
      tenant_id: "tenant_a",
      run_id: "run_a2",
      attempt_id: "run_a2_attempt",
    });

    await expect(
      store.readPage({
        actorUserId: "user_viewer",
        auditId: `trajectory_viewer_audit_${unique}`,
        tenantId: "tenant_a",
        runId: "run_a2",
        attemptId: "run_a2_attempt",
        limit: 50,
      }),
    ).rejects.toBeDefined();
    expect(await auditRows()).toHaveLength(auditCountBefore + 1);
  });

  it.each([
    "INSERT INTO run_trajectory_entries",
    "INSERT INTO run_trajectory_inline_bodies",
    "COMMIT",
  ])(
    "在 %s 后强杀写入进程，重启后原键重放不会留下半条或重复正文",
    async (killAfter) => {
      const key = randomBytes(32).toString("hex");
      const record = {
        context: {
          tenantId: "tenant_a",
          threadId: "thread_1",
          runId: "run_a2",
          attemptId: "run_a2_attempt",
        },
        event: {
          schemaVersion: 1 as const,
          sequence: 91,
          occurredAt: new Date().toISOString(),
          monotonicOffsetMs: 1,
          source: "runtime" as const,
          type: "session_created",
          event: { text: secret },
        },
      };
      const child = fork(new URL("./trajectory-crash-writer.mjs", import.meta.url), [], {
        execArgv: ["--import", "tsx"],
        env: {},
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        timeout: 10000,
      });
      const exited = once(child, "exit");
      child.send({ connectionString: roleUrl(roles.runtimeRole), schema, key, record, killAfter });
      expect(await exited).toEqual([null, "SIGKILL"]);
      const stored = async () =>
        (
          await administrator.query(
            `SELECT e.sequence::int AS entry,b.sequence::int AS body FROM "${schema}".run_trajectory_entries e
        FULL JOIN "${schema}".run_trajectory_inline_bodies b USING (tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence)
        WHERE attempt_id='run_a2_attempt' AND sequence=91`,
          )
        ).rows;
      const committed = [{ entry: 91, body: 91 }];
      expect(await stored()).toEqual(killAfter === "COMMIT" ? committed : []);
      const cipher = new RunTrajectoryCipher(key);
      const restarted = new PgRunTrajectoryStore(runtime, {} as never, undefined, { cipher });
      await Promise.all([restarted.persist(record), restarted.persist(record)]);
      await expect(
        restarted.persist({ ...record, event: { ...record.event, event: { text: "changed" } } }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await stored()).toEqual(committed);
      const reader = new PgRunTrajectoryStore(control, {} as never, undefined, { cipher });
      await expect(
        reader.readPage({
          ...record.context,
          actorUserId: "user_admin",
          auditId: randomUUID(),
          limit: 5,
        }),
      ).resolves.toMatchObject({ records: [record.event] });
      await administrator.query(
        `DELETE FROM "${schema}".run_trajectory_entries WHERE attempt_id='run_a2_attempt' AND sequence=91`,
      );
      expect(await stored()).toEqual([]);
    },
    15000,
  );

  it("并发提交同一轨迹引用时复用结果，异内容拒绝，跨租户同键独立", async () => {
    const repository = new PgBlobLifecycleRepository(runtime);
    const operationId = `trace-${randomBytes(32).toString("hex")}`;
    const scope = { tenantId: "tenant_a" };
    const staged = {
      ...scope,
      kind: "staging",
      purpose: "trace",
      sha256: "a".repeat(64),
      size: 100000,
      mediaType: "text/plain; charset=utf-8",
      uploadId: `trace-${operationId}`,
    } as const;
    const input = { scope, operationId, staged };
    const pending = {
      ...input,
      status: "reference_commit_pending",
      version: 2,
      expectedPurpose: "trace",
      expectedSha256: staged.sha256,
      expectedSize: staged.size,
    } as const;
    await repository.create(pending);
    const { writes } = await withTenantTransaction(migrator, scope, async (client) => {
      await client.query("LOCK TABLE blob_commits IN EXCLUSIVE MODE");
      const writes = Promise.allSettled([
        repository.commitStagedReference(input),
        repository.commitStagedReference(input),
      ]);
      await vi.waitFor(
        async () => {
          const blocked = await client.query(
            `SELECT pid FROM pg_locks WHERE relation='blob_commits'::regclass AND NOT granted
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
          );
          expect(blocked.rowCount).toBe(2);
        },
        { timeout: 5000 },
      );
      return { writes };
    });
    const results = await writes;
    const stored = await repository.resolveReferenceCommit(scope, operationId);
    if (stored.status !== "committed") throw new Error("缺少已提交的轨迹引用");
    const expected = { status: "fulfilled", value: { referenceId: stored.referenceId } };
    expect(results).toEqual([expected, expected]);
    await expect(
      repository.commitStagedReference({
        ...input,
        staged: { ...staged, sha256: "b".repeat(64) },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const conflictOperationId = `trace-${randomBytes(32).toString("hex")}`;
    const conflictStagedA = { ...staged, uploadId: `trace-${conflictOperationId}` };
    const conflictStagedB = { ...conflictStagedA, sha256: "b".repeat(64) };
    await repository.create({
      ...pending,
      operationId: conflictOperationId,
      staged: conflictStagedA,
    });
    const { conflictWrites } = await withTenantTransaction(migrator, scope, async (client) => {
      await client.query("LOCK TABLE blob_commits IN EXCLUSIVE MODE");
      const conflictWrites = Promise.allSettled([
        repository.commitStagedReference({
          scope,
          operationId: conflictOperationId,
          staged: conflictStagedA,
        }),
        repository.commitStagedReference({
          scope,
          operationId: conflictOperationId,
          staged: conflictStagedB,
        }),
      ]);
      await vi.waitFor(
        async () => {
          const blocked = await client.query(
            `SELECT pid FROM pg_locks WHERE relation='blob_commits'::regclass AND NOT granted
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`,
          );
          expect(blocked.rowCount).toBe(2);
        },
        { timeout: 5000 },
      );
      return { conflictWrites };
    });
    const conflictResults = await conflictWrites;
    const conflictStored = await repository.resolveReferenceCommit(scope, conflictOperationId);
    if (conflictStored.status !== "committed") throw new Error("缺少并发冲突用例已提交的轨迹引用");
    expect(conflictResults.filter((result) => result.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: { referenceId: conflictStored.referenceId } },
    ]);
    const rejected = conflictResults.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "CONFLICT" });
    const other = {
      operationId,
      scope: { tenantId: "tenant_b" },
      staged: { ...staged, tenantId: "tenant_b" },
    };
    await repository.create({ ...pending, ...other });
    expect((await repository.commitStagedReference(other)).referenceId).not.toBe(
      stored.referenceId,
    );
  });

  it("混合轨迹只允许同事务审计读取，跨存储分页及到期回收保持一致", async () => {
    const objects = new Map<string, S3PutObjectInput>();
    const storage: S3ObjectClient = {
      async put(input) {
        objects.set(input.key, input);
      },
      async head(key) {
        return objects.get(key)?.descriptor;
      },
      async get(key) {
        const object = objects.get(key);
        if (object === undefined) return undefined;
        return {
          contentLength: object.body.byteLength,
          body: (async function* () {
            yield object.body;
          })(),
        };
      },
      async copy({ sourceKey, destinationKey }) {
        const object = objects.get(sourceKey);
        if (object === undefined) throw new Error("缺少轨迹 staging 对象");
        objects.set(destinationKey, object);
      },
      async delete(key) {
        objects.delete(key);
      },
      async presignGet() {
        throw new Error("不允许为后台轨迹生成签名 URL");
      },
    };
    const repository = new PgBlobLifecycleRepository(runtime);
    const blobs = new S3BlobStore(storage, repository, {
      bucket: "test-trajectory",
      maxBlobSizeBytes: 1024 * 1024,
    });
    const cipher = new RunTrajectoryCipher(randomBytes(32).toString("hex"));
    const writer = new PgRunTrajectoryStore(
      runtime,
      blobs,
      new DurableTraceBlobPersistenceAdapter(repository, blobs),
      { cipher },
    );
    const reader = new PgRunTrajectoryStore(control, blobs, undefined, { cipher });
    const trajectories = await Promise.all(
      [
        { tenantId: "tenant_a", runId: "run_a1" },
        { tenantId: "tenant_b", runId: "run_b1" },
      ].map(async ({ tenantId, runId }) => {
        const context = { tenantId, runId, attemptId: `${runId}_attempt`, threadId: "thread_1" };
        const event = {
          schemaVersion: 1 as const,
          sequence: 1,
          occurredAt: new Date().toISOString(),
          monotonicOffsetMs: 2,
          source: "runtime" as const,
          type: "session_created",
          event: {
            model: `test-model-${tenantId}`,
            output: tenantId === "tenant_b" ? "命令输出".repeat(500) : "短正文",
          },
        };
        await writer.persist({ context, event });
        return { context, event };
      }),
    );
    await expect(
      migrateDown(migrator, {
        ...migrationOptions(),
        targetVersion: 117,
        allowDestructive: true,
        environment: "test",
      }),
    ).rejects.toMatchObject({ code: "CONSTRAINT_VIOLATION", cause: { code: "23514" } });
    expect(
      (
        await administrator.query(
          `SELECT tenant_id,get_byte(ciphertext,0) AS format FROM "${schema}".run_trajectory_inline_bodies ORDER BY tenant_id`,
        )
      ).rows,
    ).toEqual([
      { tenant_id: "tenant_a", format: 0 },
      { tenant_id: "tenant_b", format: 1 },
    ]);
    for (const { context, event } of trajectories) {
      const directoryWithoutAudit = await withTenantTransaction(
        control,
        { tenantId: context.tenantId, userId: "user_admin" },
        (client) => client.query("SELECT attempt_id FROM admin_run_trajectory_content"),
      );
      expect(directoryWithoutAudit.rows).toEqual([]);
      const scopedDirectory = await withTenantTransaction(
        control,
        { tenantId: context.tenantId, userId: "user_admin" },
        async (client) => {
          const auditId = `trajectory_view_${context.tenantId}_${unique}`;
          await client.query(
            `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
             VALUES ($1,'user_admin',$2,$3,$4,'{"type":"run_trajectory_page"}')`,
            [auditId, context.tenantId, context.runId, context.attemptId],
          );
          await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [auditId]);
          return client.query(
            "SELECT tenant_id,run_id,attempt_id FROM admin_run_trajectory_content",
          );
        },
      );
      expect(scopedDirectory.rows).toEqual([
        { tenant_id: context.tenantId, run_id: context.runId, attempt_id: context.attemptId },
      ]);
      const page = await reader.readPage({
        ...context,
        auditId: `trajectory_${context.tenantId}_${unique}`,
        actorUserId: "user_admin",
        limit: 2,
      });
      expect(page.records).toEqual([
        { ...event, agentThreadId: "", agentTurnId: "", storedAt: event.occurredAt },
      ]);
      expect(page.hasMore).toBe(false);
      const large = {
        ...event,
        sequence: 2,
        type: "message_end",
        event: { text: "文".repeat(22000) },
      };
      const last = { ...event, sequence: 3, type: "session_finished" };
      await writer.persist({ context, event: large });
      await writer.persist({ context, event: last });
      await writer.persist({ context, event: large });
      const read = (afterCursor?: Parameters<typeof reader.readPage>[0]["afterCursor"]) =>
        reader.readPage({
          ...context,
          actorUserId: "user_admin",
          auditId: randomUUID(),
          limit: 2,
          ...(afterCursor ? { afterCursor } : {}),
        });
      const first = await read();
      expect(first.records).toMatchObject([event, large]);
      expect(first.bytes).toBe(
        Buffer.byteLength(JSON.stringify(event)) + Buffer.byteLength(JSON.stringify(large)),
      );
      if (!first.nextCursor) throw new Error("缺少混合轨迹游标");
      const next = await read(JSON.parse(Buffer.from(first.nextCursor, "base64url").toString()));
      expect(next).toMatchObject({ records: [last], hasMore: false });
      const previousAudit = await withTenantTransaction(
        control,
        { tenantId: context.tenantId, userId: "user_admin" },
        async (client) => {
          await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [
            `trajectory_view_${context.tenantId}_${unique}`,
          ]);
          return client.query("SELECT * FROM admin_run_trajectory_content");
        },
      );
      expect(previousAudit.rows).toEqual([]);
      await expect(
        reader.readPage({
          ...context,
          actorUserId: "user_viewer",
          auditId: randomUUID(),
          limit: 3,
        }),
      ).rejects.toBeDefined();
      await administrator.query(
        `UPDATE "${schema}".run_trajectory_entries SET expires_at=now()-interval '1 minute'
        WHERE attempt_id=$1 AND sequence BETWEEN 1 AND 3 AND agent_thread_id=''`,
        [context.attemptId],
      );
      expect((await read()).records).toEqual([]);
      const gc = new S3StableBlobGarbageCollector(
        storage,
        repository,
        "agent-runtime",
        1024 * 1024,
      );
      const cleaner = new PgRunTrajectoryStore(runtime, blobs, undefined, { gc });
      expect(await cleaner.cleanupExpired(context.tenantId)).toBe(3);
      expect(
        (
          await administrator.query(
            `SELECT 1 FROM "${schema}".run_trajectory_inline_bodies WHERE attempt_id=$1`,
            [context.attemptId],
          )
        ).rows,
      ).toEqual([]);
    }
    expect(objects.size).toBe(0);
  });

  it("Agent 指标迁移可安全回退并重新应用", async () => {
    await administrator.query(
      `INSERT INTO "${schema}".thread_continuity_metric_observations(
         tenant_id,observation_id,thread_id,run_id,metric_name,value,unit
       ) VALUES('tenant_a','legacy-model-call:output','thread_1','run_a1','model_output_tokens',0,'tokens')`,
    );
    const migrations = await loadMigrations();
    const metricsMigration = migrations.find((migration) => migration.name === "agent_metrics");
    if (metricsMigration === undefined) throw new Error("Agent 指标迁移缺失");
    const previousVersion = metricsMigration.version - 1;
    await expect(
      migrateDown(migrator, {
        ...migrationOptions(),
        targetVersion: previousVersion,
        allowDestructive: true,
        environment: "test",
        runtimeRole: roles.runtimeRole,
      }),
    ).resolves.toHaveLength(previousVersion);
    expect(
      (await administrator.query(`SELECT to_regclass('"${schema}".run_feedback') AS table`)).rows[0]
        ?.table,
    ).toBeNull();
    expect(
      (
        await administrator.query(
          `SELECT to_regclass('"${schema}".admin_agent_metrics_hourly') AS view`,
        )
      ).rows[0]?.view,
    ).toBeNull();
    await expect(migrateUp(migrator, migrationOptions())).resolves.toHaveLength(
      (await loadMigrations(migrationOptions())).length,
    );
    const backfilled = await administrator.query(
      `SELECT value,unit FROM "${schema}".thread_continuity_metric_observations
        WHERE tenant_id='tenant_a' AND observation_id='legacy-model-call:count'`,
    );
    expect(backfilled.rows).toEqual([{ value: 1, unit: "count" }]);
  });
});
