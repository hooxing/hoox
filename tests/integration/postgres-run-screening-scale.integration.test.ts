import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgRunScreeningRepository } from "../../runtime-ts/packages/persistence/src/pg-run-screening.js";
import {
  createPostgresPool,
  type Pool,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`筛查规模测试缺少 ${name}；不会输出配置值`);
  return value;
}

const bootstrapUrl = requiredEnvironment("DATABASE_BOOTSTRAP_URL");
const unique = `${process.pid}_${Date.now().toString(36)}`;
const schema = `it_screening_scale_${unique}`;
const roles = {
  runtimeRole: `it_sca_runtime_${unique}`,
  migratorRole: `it_sca_migrator_${unique}`,
  skillPublisherRole: `it_sca_publisher_${unique}`,
  trajectoryDirectoryRole: `it_sca_directory_${unique}`,
  workerCoordinatorRole: `it_sca_worker_${unique}`,
  teamCoordinatorRole: `it_sca_team_${unique}`,
  adminControlRole: `it_sca_control_${unique}`,
};
const passwords = new Map(
  Object.values(roles).map((role) => [role, randomBytes(24).toString("hex")]),
);
let administrator!: Pool;
let migrator!: Pool;
let control!: Pool;
let created = false;

function roleUrl(role: string): string {
  const url = new URL(bootstrapUrl);
  url.username = role;
  const password = passwords.get(role);
  if (password === undefined) throw new Error("测试数据库角色缺少凭据");
  url.password = password;
  return url.toString();
}

/** 规模取自实际部署的量级：55 个空间、29 个有运行、运行集中在少数空间。 */
const spaceCount = 55;
const runsPerSpace = [400, 250, 120, ...Array.from({ length: 26 }, (_, i) => (i < 16 ? 12 : 11))];
const totalRuns = runsPerSpace.reduce((sum, value) => sum + value, 0);
const eventsPerRun = 200;
/** 后台控制面连接超时为 5 秒；预览与发起都要明显低于它，并为较慢的 CI 机器留余量。 */
const budgetMs = 2_500;

async function seed(): Promise<void> {
  const client = await administrator.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query("SET LOCAL session_replication_role = replica");
    const spaces = Array.from({ length: spaceCount }, (_, index) => ({
      tenant: `tenant_${String(index).padStart(2, "0")}`,
      user: index === 0 ? "user_admin" : `user_${String(index).padStart(2, "0")}`,
      runs: runsPerSpace[index] ?? 0,
    }));
    for (const { tenant, user } of spaces) {
      await client.query("INSERT INTO app_users(id,created_at) VALUES($1,now())", [user]);
      await client.query(
        `INSERT INTO tenants(id,kind,owner_user_id,display_name,created_by_user_id,created_at)
         VALUES($1,'personal',$2,NULL,NULL,now())`,
        [tenant, user],
      );
      await client.query(
        `INSERT INTO user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,
           password_algorithm,password_salt,password_hash,created_at,updated_at)
         VALUES($1,$2,$1||'@example.invalid',$1||'@example.invalid',$1,'scrypt-v1',
           decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now())`,
        [user, tenant],
      );
    }
    await client.query(
      "UPDATE installation_state SET administrator_user_id='user_admin',initialized_at=now() WHERE singleton=true",
    );
    await client.query(
      "INSERT INTO platform_control_operators(user_id,role,status) VALUES('user_admin','admin','active')",
    );
    for (const { tenant, user, runs } of spaces) {
      if (!runs) continue;
      const params = [tenant, user, runs];
      await client.query(
        `INSERT INTO threads(tenant_id,id,created_by_user_id,title,status,created_at,updated_at)
         SELECT $1,'thread_'||n,$2,'会话 '||n,'active',now(),now() FROM generate_series(1,$3::int) n`,
        params,
      );
      await client.query(
        `INSERT INTO runs(tenant_id,id,thread_id,status,created_at,updated_at)
         SELECT $1,$1||'_run_'||n,'thread_'||n,CASE WHEN n%9=0 THEN 'failed' ELSE 'succeeded' END,
           '2026-11-01T00:00:00Z'::timestamptz+make_interval(mins=>n),
           '2026-11-01T00:00:30Z'::timestamptz+make_interval(mins=>n)
         FROM generate_series(1,$2::int) n`,
        [tenant, runs],
      );
      await client.query(
        `INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,
           input_text,initial_projection,initial_projection_digest)
         SELECT $1,$1||'_run_'||n,'thread_'||n,'workspace_1',$1||'_run_'||n,repeat('请分析故障原因。',20),
           '{}'::jsonb,repeat('a',64) FROM generate_series(1,$2::int) n`,
        [tenant, runs],
      );
      await client.query(
        `INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,
           status,stage,created_at,updated_at,finished_at)
         SELECT $1,$1||'_attempt_'||n,$1||'_run_'||n,'thread_'||n,'workspace_1',$1||'_run_'||n,
           CASE WHEN n%9=0 THEN 'failed' ELSE 'succeeded' END,'finished',now(),now(),now()
         FROM generate_series(1,$2::int) n`,
        [tenant, runs],
      );
      await client.query(
        `INSERT INTO run_events(tenant_id,attempt_id,sequence,schema_version,kind,payload,occurred_at)
         SELECT $1,$1||'_attempt_'||n,s,1,'agent_event',
           CASE WHEN s%40=0 THEN jsonb_build_object('type','tool.completed','callId','call_'||s,
                  'name','read','isError',n%13=0)
                WHEN s%40=1 THEN jsonb_build_object('type','tool.started','callId','call_'||s,'name','read')
                ELSE jsonb_build_object('type','message.delta','delta',repeat('回复内容',12)) END,
           now()
         FROM generate_series(1,$2::int) n, generate_series(1,$3::int) s`,
        [tenant, runs, eventsPerRun],
      );
      await client.query(
        `INSERT INTO thread_continuity_metric_observations(
           tenant_id,observation_id,thread_id,run_id,metric_name,value,unit)
         SELECT $1,n||':'||turn||':'||metric,'thread_'||n,$1||'_run_'||n,metric,100,
           CASE WHEN metric='model_generation_duration_ms' THEN 'milliseconds' ELSE 'tokens' END
         FROM generate_series(1,$2::int) n, generate_series(1,3) turn,
           unnest(ARRAY['model_input_tokens','model_output_tokens','model_cache_read_tokens',
             'model_generation_duration_ms']) metric`,
        [tenant, runs],
      );
      await client.query(
        `INSERT INTO run_skill_snapshots(tenant_id,run_id,user_id,schema_version,snapshot_digest)
         SELECT $1,$1||'_run_'||n,$2,1,repeat('b',64) FROM generate_series(1,$3::int) n`,
        params,
      );
      await client.query(
        `INSERT INTO run_agent_snapshots(tenant_id,run_id,thread_id,definition_id,revision_id,
           revision_digest,content)
         SELECT $1,$1||'_run_'||n,'thread_'||n,'agent_'||(n%3),'revision_1',repeat('c',64),
           jsonb_build_object('displayName','助手','systemPrompt',repeat('按要求处理。',600))
         FROM generate_series(1,$2::int) n`,
        [tenant, runs],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  // 部署上由 autovacuum 维护统计信息；夹具批量写入后显式收集。
  await administrator.query("ANALYZE");
}

beforeAll(async () => {
  administrator = createPostgresPool({
    connectionString: bootstrapUrl,
    statementTimeoutMs: 120_000,
  });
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
  await withTransaction(administrator, (client) =>
    bootstrapEvaluationRole(client, roles.runtimeRole),
  );
  await migrateUp(migrator, { ...roles, schema });
  await seed();
}, 90_000);

afterAll(async () => {
  await control?.end();
  await migrator?.end();
  if (created) {
    await administrator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await administrator.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
    for (const role of Object.values(roles)) {
      await administrator.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
    }
  }
  await administrator?.end();
}, 60_000);

/**
 * 一次操作读取的运行与事件行数，与机器快慢无关。单连接池保证强制刷新统计的就是执行操作的后端。
 */
async function measureReads(operation: (repository: PgRunScreeningRepository) => Promise<unknown>) {
  const pool = createPostgresPool({
    connectionString: roleUrl(roles.adminControlRole),
    schema,
    maxConnections: 1,
  });
  let candidateQueries = 0;
  const counting = {
    connect: async () => {
      const client = await pool.connect();
      return {
        query: (...args: Parameters<typeof client.query>) => {
          if (String(args[0]).startsWith("WITH eligible AS")) candidateQueries += 1;
          return client.query(...args);
        },
        release: (error?: Error) => client.release(error),
      };
    },
  } as unknown as Pool;
  const read = async () => {
    await pool.query("SELECT pg_stat_force_next_flush()");
    const result = await administrator.query<{ relname: string; rows: string }>(
      `SELECT relname,COALESCE(seq_tup_read,0)+COALESCE(idx_tup_fetch,0) AS rows
         FROM pg_stat_user_tables WHERE schemaname=$1 AND relname IN ('runs','run_events')`,
      [schema],
    );
    return Object.fromEntries(result.rows.map((row) => [row.relname, Number(row.rows)]));
  };
  try {
    const before = await read();
    await operation(screeningRepository(counting));
    const after = await read();
    return {
      candidateQueries,
      runs: (after.runs ?? 0) - (before.runs ?? 0),
      events: (after.run_events ?? 0) - (before.run_events ?? 0),
    };
  } finally {
    await pool.end();
  }
}

const screeningRepository = (pool: Pool) =>
  new PgRunScreeningRepository(
    pool,
    new ModelProviderCredentialCipher(Buffer.alloc(32, 19).toString("base64")),
  );

const timed = async <T>(label: string, operation: () => Promise<T>) => {
  const started = performance.now();
  const value = await operation();
  const elapsed = performance.now() - started;
  console.log(`[筛查规模] ${label}: ${elapsed.toFixed(0)} ms`);
  return { value, elapsed };
};

describe("运行筛查在实际部署规模下的耗时", () => {
  const window = {
    createdFrom: "2026-11-01T00:00:00.000Z",
    createdTo: "2026-12-01T00:00:00.000Z",
  };

  it("全部空间的预览与发起明显低于后台连接超时", async () => {
    const screening = screeningRepository(control);
    for (const selection of ["suspect", "all"] as const) {
      const preview = await timed(`预览 ${selection}`, () =>
        screening.previewGroup("user_admin", { ...window, selection }),
      );
      expect(preview.value.matchedRuns).toBe(totalRuns);
      expect(preview.value.spaces).toHaveLength(runsPerSpace.length);
      expect(preview.elapsed).toBeLessThan(budgetMs);
    }
    const scope = { ...window, selection: "suspect" as const, limit: 500 };
    const preview = await timed("预览 500 条", () => screening.previewGroup("user_admin", scope));
    const launched = await timed("发起 500 条", () =>
      screening.launchGroup(
        "user_admin",
        { ...scope, confirmation: preview.value.confirmation },
        "scale-launch",
      ),
    );
    expect(launched.value.total).toBe(500);
    expect(launched.elapsed).toBeLessThan(budgetMs);
    const listed = await timed("批次组列表", () => screening.listGroups("user_admin", {}));
    expect(listed.value.items).toHaveLength(1);
    expect(listed.elapsed).toBeLessThan(budgetMs);
    const agentDefinitionId = "agent_1";
    const matching = await timed("按 Agent 筛选批次组", () =>
      screening.listGroups("user_admin", { agentDefinitionId }),
    );
    expect(matching.value.items).toMatchObject([{ id: launched.value.id, total: 500 }]);
    expect(matching.elapsed).toBeLessThan(budgetMs);
    expect(
      await screening.listGroups("user_admin", { agentDefinitionId: "agent_missing" }),
    ).toEqual({
      items: [],
    });
    const batch = launched.value.spaces.find(({ tenantId }) => tenantId === "tenant_00");
    if (!batch) throw new Error("缺少种子空间的筛查批次");
    expect(
      await screening.listBatches("user_admin", batch.tenantId, { agentDefinitionId }),
    ).toMatchObject({
      items: [{ total: batch.total }],
    });
    expect(
      await screening.listBatches("user_admin", batch.tenantId, {
        agentDefinitionId: "agent_missing",
      }),
    ).toEqual({
      items: [],
    });
  });

  // 墙钟预算随机器快慢浮动；下面按读取行数与语句数判断规模关系，任何机器上结果一致。
  it("全部空间的预览只读取各空间自己的运行，没有运行的空间不做候选查询", async () => {
    const reads = await measureReads((repository) =>
      repository.previewGroup("user_admin", { ...window, selection: "suspect" }),
    );
    console.log(`[筛查规模] 读取行数: runs ${reads.runs}, run_events ${reads.events}`);
    expect(reads.candidateQueries).toBe(runsPerSpace.length);
    // 每条事件读一次。租户条件没能以常量限定时，每个空间都会读全部事件，行数放大约 30 倍。
    expect(reads.events).toBeGreaterThan(0);
    expect(reads.events).toBeLessThanOrEqual(totalRuns * eventsPerRun * 2);
    expect(reads.runs).toBeGreaterThan(0);
    expect(reads.runs).toBeLessThanOrEqual(totalRuns * 6);
  });
});
