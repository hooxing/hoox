import { Pool } from "pg";
import { bootstrapEvaluationRole } from "../src/role-bootstrap.js";
import { migrateUp } from "../src/migrations.js";
import { createPostgresPool } from "../src/postgres.js";

// 首次安装集成测试使用的一次性数据库：迁移到空状态后，由测试自己完成首个管理员初始化。
// 应用角色被约定为只属于一个数据库，因此这里创建独立的 setup_ci_* 角色，不复用 m4_ci_* 角色。
const databaseName = "hoox_setup_ci";
const schema = "setup_ci_schema";
const roles = {
  runtime: "setup_ci_runtime",
  migrator: "setup_ci_migrator",
  skillPublisher: "setup_ci_skill_publisher",
  workerCoordinator: "setup_ci_worker_coordinator",
  teamCoordinator: "setup_ci_team_coordinator",
  adminControl: "setup_ci_admin_control",
} as const;

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error(`缺少 ${name}`);
  return value;
}

if (process.env.SETUP_CI_ALLOW_EPHEMERAL_DATABASE_PREPARE !== "true") {
  throw new Error("只允许为显式声明的一次性安装 CI 数据库执行准备");
}

const bootstrapUrl = new URL(required("DATABASE_BOOTSTRAP_URL"));
if (bootstrapUrl.pathname !== "/agent_runtime_ci") {
  throw new Error("安装 CI 准备脚本只允许从 agent_runtime_ci 管理连接创建数据库");
}
const password = required("SETUP_CI_DATABASE_PASSWORD");
const setupUrl = new URL(bootstrapUrl);
setupUrl.pathname = `/${databaseName}`;
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const admin = new Pool({ connectionString: bootstrapUrl.toString(), max: 1 });
try {
  const client = await admin.connect();
  try {
    const authority = await client.query<{ readonly rolsuper: boolean }>(
      "SELECT rolsuper FROM pg_roles WHERE rolname=current_user",
    );
    if (authority.rows[0]?.rolsuper !== true) {
      throw new Error("安装 CI 管理连接必须是仅用于准备的一次性超级用户");
    }
    const existing = await client.query<{ readonly present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ANY($1::text[]))
           OR EXISTS (SELECT 1 FROM pg_database WHERE datname=$2) AS present`,
      [Object.values(roles), databaseName],
    );
    if (existing.rows[0]?.present !== false) {
      throw new Error("安装 CI 目标角色或数据库已存在，拒绝复用未知状态");
    }
    const roleOptions =
      "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS";
    for (const role of Object.values(roles)) {
      await client.query(`CREATE ROLE "${role}" ${roleOptions} PASSWORD ${literal(password)}`);
    }
    await client.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    client.release();
  }
} finally {
  await admin.end();
}

const setupAdmin = new Pool({ connectionString: setupUrl.toString(), max: 1 });
try {
  const client = await setupAdmin.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `REVOKE CONNECT, TEMPORARY ON DATABASE "${databaseName}" FROM PUBLIC;
       REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC;
       GRANT CONNECT ON DATABASE "${databaseName}"
         TO "${roles.runtime}", "${roles.migrator}", "${roles.skillPublisher}", "${roles.workerCoordinator}", "${roles.teamCoordinator}", "${roles.adminControl}";
       CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migrator}"`,
    );
    await bootstrapEvaluationRole(client, roles.runtime);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
} finally {
  await setupAdmin.end();
}

const migratorUrl = new URL(setupUrl);
migratorUrl.username = roles.migrator;
migratorUrl.password = password;
const migrator = createPostgresPool({
  connectionString: migratorUrl.toString(),
  schema,
  maxConnections: 1,
});
try {
  await migrateUp(migrator, {
    runtimeRole: roles.runtime,
    migratorRole: roles.migrator,
    skillPublisherRole: roles.skillPublisher,
    workerCoordinatorRole: roles.workerCoordinator,
    teamCoordinatorRole: roles.teamCoordinator,
    adminControlRole: roles.adminControl,
    schema,
  });
} finally {
  await migrator.end();
}

console.log("安装 CI 空数据库与迁移准备完成");
