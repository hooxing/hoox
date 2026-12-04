import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { quickstartProjectName } from "./quickstart-project.mjs";

const root = process.cwd();
const compose = resolve(root, "docker-compose.quickstart.yml");
const envPath = resolve(root, ".env");
const project = quickstartProjectName(root);
const appPorts = [3001, 3003, 4173, 4174];
const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--" && arg !== "--no-browser")) {
  console.error("用法：pnpm quickstart [--no-browser]");
  process.exit(2);
}

async function portOccupied(port) {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once("error", () => resolvePort(true));
    server.listen(port, "127.0.0.1", () => server.close(() => resolvePort(false)));
  });
}
function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit", ...options });
  if (result.error || result.status !== 0)
    throw new Error(`${command} 命令失败${result.error ? `：${result.error.message}` : ""}`);
}
function dockerList(commandArgs) {
  const result = spawnSync("docker", commandArgs, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(result.stderr || "无法检查 Docker 资源；为保护数据已停止。");
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean);
}
function assertProjectEmpty() {
  const containers = dockerList([
    "ps",
    "-aq",
    "--filter",
    `label=com.docker.compose.project=${project}`,
  ]);
  const volumes = dockerList([
    "volume",
    "ls",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
  ]);
  if (containers.length || volumes.length)
    throw new Error(
      `Compose project ${project} 已有容器（${containers.length}）或卷（${volumes.length}）。为避免接管或删除既有数据，拒绝启动；请自行确认所有权后另选 project 名，勿直接清理。`,
    );
}
function secret() {
  return randomBytes(32).toString("base64url");
}
function dbUrl(role, password, port) {
  return `postgresql://${role}:${encodeURIComponent(password)}@127.0.0.1:${port}/agent_runtime_dev`;
}

try {
  try {
    await access(envPath, constants.F_OK);
    throw new Error("检测到已有 .env；为避免覆盖本地配置，请先自行备份并移走它。");
  } catch (error) {
    if (error.message.includes("已有 .env")) throw error;
  }
  const docker = spawnSync("docker", ["compose", "version"], { cwd: root, stdio: "ignore" });
  if (docker.status !== 0)
    throw new Error("Docker Compose v2 不可用；请先启动 Docker Desktop/Engine。");
  assertProjectEmpty();
  const ownerId = randomUUID();
  const ports = {
    POSTGRES_HOST_PORT: 55432,
    MINIO_HOST_PORT: 19110,
    MINIO_CONSOLE_HOST_PORT: 19111,
    ...Object.fromEntries(appPorts.map((port) => [`APP_${port}`, port])),
  };
  for (const [name, port] of Object.entries(ports)) {
    if (await portOccupied(port))
      throw new Error(
        `端口 ${port}（${name}）已被占用。停止占用它的服务或调整 quickstart 脚本端口后重试；不会终止进程或清理卷。`,
      );
  }
  const bootstrapPassword = secret();
  const roles = {
    agent_runtime_local: secret(),
    agent_runtime_migrator_local: secret(),
    agent_skill_publisher_local: secret(),
    agent_worker_coordinator_local: secret(),
    agent_team_coordinator_local: secret(),
    agent_trajectory_directory_local: secret(),
    agent_admin_control_local: secret(),
    hoox_webhook_dispatcher: secret(),
  };
  const env = {
    QUICKSTART_OWNER_ID: ownerId,
    QUICKSTART_COMPOSE_PROJECT_NAME: project,
    POSTGRES_HOST_PORT: String(ports.POSTGRES_HOST_PORT),
    POSTGRES_BOOTSTRAP_USER: "database_admin",
    POSTGRES_BOOTSTRAP_PASSWORD: bootstrapPassword,
    DATABASE_BOOTSTRAP_URL: dbUrl("database_admin", bootstrapPassword, ports.POSTGRES_HOST_PORT),
    DATABASE_URL: dbUrl("agent_runtime_local", roles.agent_runtime_local, ports.POSTGRES_HOST_PORT),
    MIGRATION_DATABASE_URL: dbUrl(
      "agent_runtime_migrator_local",
      roles.agent_runtime_migrator_local,
      ports.POSTGRES_HOST_PORT,
    ),
    SKILL_PUBLISHER_DATABASE_URL: dbUrl(
      "agent_skill_publisher_local",
      roles.agent_skill_publisher_local,
      ports.POSTGRES_HOST_PORT,
    ),
    ADMIN_CONTROL_DATABASE_URL: dbUrl(
      "agent_admin_control_local",
      roles.agent_admin_control_local,
      ports.POSTGRES_HOST_PORT,
    ),
    WEBHOOK_DISPATCHER_DATABASE_URL: dbUrl(
      "hoox_webhook_dispatcher",
      roles.hoox_webhook_dispatcher,
      ports.POSTGRES_HOST_PORT,
    ),
    DATABASE_RUNTIME_ROLE: "agent_runtime_local",
    DATABASE_MIGRATOR_ROLE: "agent_runtime_migrator_local",
    DATABASE_SKILL_PUBLISHER_ROLE: "agent_skill_publisher_local",
    DATABASE_WORKER_COORDINATOR_ROLE: "agent_worker_coordinator_local",
    DATABASE_TEAM_COORDINATOR_ROLE: "agent_team_coordinator_local",
    DATABASE_TRAJECTORY_DIRECTORY_ROLE: "agent_trajectory_directory_local",
    DATABASE_ADMIN_CONTROL_ROLE: "agent_admin_control_local",
    DATABASE_WEBHOOK_DISPATCHER_ROLE: "hoox_webhook_dispatcher",
    DATABASE_WORKER_COORDINATOR_URL: dbUrl(
      "agent_worker_coordinator_local",
      roles.agent_worker_coordinator_local,
      ports.POSTGRES_HOST_PORT,
    ),
    DATABASE_TEAM_COORDINATOR_URL: dbUrl(
      "agent_team_coordinator_local",
      roles.agent_team_coordinator_local,
      ports.POSTGRES_HOST_PORT,
    ),
    DATABASE_TRAJECTORY_DIRECTORY_URL: dbUrl(
      "agent_trajectory_directory_local",
      roles.agent_trajectory_directory_local,
      ports.POSTGRES_HOST_PORT,
    ),
    THREAD_CURSOR_ACTIVE_KID: "current",
    THREAD_CURSOR_SIGNING_KEYS: `current:${secret()}`,
    BETTER_AUTH_SECRET: secret(),
    RESOURCE_FILESYSTEM_SIGNING_KEY: secret(),
    RESOURCEFS_PROXY_ENABLED: "false",
    RESOURCEFS_PROXY_LISTEN_HOST: "",
    RESOURCEFS_PROXY_LISTEN_PORT: "",
    RESOURCEFS_PROXY_TLS_KEY_PATH: "",
    RESOURCEFS_PROXY_TLS_CERT_PATH: "",
    MINIO_ROOT_USER: `hoox${randomBytes(6).toString("hex")}`,
    // mc 将以连字符开头的位置参数当作选项；密钥保留完整随机熵并使用字母前缀。
    MINIO_ROOT_PASSWORD: `s3_${secret()}`,
    MINIO_HOST_PORT: String(ports.MINIO_HOST_PORT),
    MINIO_CONSOLE_HOST_PORT: String(ports.MINIO_CONSOLE_HOST_PORT),
    S3_ENDPOINT: `http://127.0.0.1:${ports.MINIO_HOST_PORT}`,
    S3_PUBLIC_ENDPOINT: `http://127.0.0.1:${ports.MINIO_HOST_PORT}`,
    S3_ACCESS_KEY_ID: `hooxapp${randomBytes(6).toString("hex")}`,
    S3_SECRET_ACCESS_KEY: `s3_${secret()}`,
    SKILL_PUBLISHER_S3_ENDPOINT: `http://127.0.0.1:${ports.MINIO_HOST_PORT}`,
    SKILL_PUBLISHER_S3_ACCESS_KEY_ID: `hooxskill${randomBytes(6).toString("hex")}`,
    SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY: `s3_${secret()}`,
    WEBHOOK_SECRET_ENCRYPTION_KEY: secret(),
    MODEL_CREDENTIAL_ENCRYPTION_KEY: secret(),
    EXTERNAL_TOOL_IDENTITY_ROOT_KEY: secret(),
  };
  const template = (await readFile(resolve(root, ".env.example"), "utf8")).split(/\r?\n/u);
  const replaced = new Set();
  const output = template
    .map((line) => {
      const match = line.match(/^([A-Z][A-Z0-9_]*)=/u);
      if (!match || !(match[1] in env)) return line;
      replaced.add(match[1]);
      return `${match[1]}=${env[match[1]]}`;
    })
    .join("\n");
  const missing = Object.keys(env).filter((key) => !replaced.has(key));
  if (missing.length)
    throw new Error(`quickstart 环境变量不在 .env.example 配置契约中：${missing.join(", ")}`);
  await writeFile(envPath, output, { mode: 0o600, flag: "wx" });
  console.log("已在本机创建权限受限的 .env；凭据不会输出。启动隔离的 PostgreSQL 与 MinIO。");
  run("docker", [
    "compose",
    "--project-name",
    project,
    "--env-file",
    envPath,
    "-f",
    compose,
    "up",
    "-d",
    "--wait",
    "postgres",
    "minio",
  ]);
  run("docker", [
    "compose",
    "--project-name",
    project,
    "--env-file",
    envPath,
    "-f",
    compose,
    "run",
    "--rm",
    "minio-init",
  ]);
  console.log(
    "收紧隔离数据库的 PUBLIC 权限，构建迁移依赖、准备数据库角色与专用 Schema，再运行迁移。",
  );
  run("docker", [
    "compose",
    "--project-name",
    project,
    "--env-file",
    envPath,
    "-f",
    compose,
    "exec",
    "-T",
    "postgres",
    "psql",
    "--username",
    "database_admin",
    "--dbname",
    "agent_runtime_dev",
    "--command",
    "REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE agent_runtime_dev FROM PUBLIC; REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC;",
  ]);
  run("corepack", ["pnpm", "--filter", "@hoox/persistence^...", "build"]);
  run("corepack", ["pnpm", "db:roles:bootstrap"]);
  run("docker", [
    "compose",
    "--project-name",
    project,
    "--env-file",
    envPath,
    "-f",
    compose,
    "exec",
    "-T",
    "postgres",
    "psql",
    "--username",
    "database_admin",
    "--dbname",
    "agent_runtime_dev",
    "--command",
    "CREATE SCHEMA agent_runtime AUTHORIZATION agent_runtime_migrator_local;",
  ]);
  run("corepack", ["pnpm", "db:migrate:up"]);
  console.log("构建并启动 API、Web、后台、Worker 与 Scheduler。");
  run("corepack", ["pnpm", "dev:up", "--no-browser"], {
    env: { ...process.env, HOOX_QUICKSTART_DIAGNOSTICS: "true" },
  });
  console.log(`快速开始环境已就绪： http://127.0.0.1:4174/admin/
先创建本机管理员；随后配置模型。示例 Agent：后台「Agent 配置」→「导入 YAML」，选择 examples/agents/general-work-assistant.yaml。
Compose project：${project}；安全清理命令见 README 常见问题。`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
