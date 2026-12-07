import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { quickstartProjectName } from "./quickstart-project.mjs";

const REDACTION_MASK = "***";
const MIN_SECRET_LENGTH = 4;
const MAX_BUFFERED_LINE_LENGTH = 8_192;
const DATABASE_URL_PASSWORD_PATTERN = /(\bpostgres(?:ql)?:\/\/[^:\s'"<>@]+:)[^@\s'"<>]+@/giu;

const SECRET_ENV_KEYS = Object.freeze([
  "POSTGRES_BOOTSTRAP_PASSWORD",
  "THREAD_CURSOR_SIGNING_KEYS",
  "BETTER_AUTH_SECRET",
  "RESOURCE_FILESYSTEM_SIGNING_KEY",
  "MINIO_ROOT_USER",
  "MINIO_ROOT_PASSWORD",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "SKILL_PUBLISHER_S3_ACCESS_KEY_ID",
  "SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY",
  "WEBHOOK_SECRET_ENCRYPTION_KEY",
  "MODEL_CREDENTIAL_ENCRYPTION_KEY",
  "EXTERNAL_TOOL_IDENTITY_ROOT_KEY",
]);

function expandSecretVariants(raw, target) {
  if (typeof raw !== "string" || raw.length < MIN_SECRET_LENGTH) return;
  target.add(raw);
  const encoded = encodeURIComponent(raw);
  if (encoded.length >= MIN_SECRET_LENGTH) target.add(encoded);
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded.length >= MIN_SECRET_LENGTH) target.add(decoded);
  } catch {
    // 含非法百分号转义的原始密钥保持原值与编码值脱敏即可。
  }
}

function normalizeSecretValues(secretValues) {
  const unique = new Set();
  for (const value of secretValues) expandSecretVariants(value, unique);
  // 按长度降序替换，防止短子串先被替换而残留前后缀片段（例如 s3_<secret> 残留 s3_）。
  return [...unique].sort((a, b) => b.length - a.length);
}

/**
 * 从 quickstart 生成的环境变量映射中提取所有应脱敏的凭据与密钥变体（含 URL 编码形式）。
 * 非敏感字段（端口、布尔开关、角色名、本地 URL 主机部分）不会被纳入。
 */
export function collectSecretValues(envMap, extraSecrets = []) {
  const unique = new Set();
  for (const key of SECRET_ENV_KEYS) {
    const value = envMap[key];
    expandSecretVariants(value, unique);
    if (key === "THREAD_CURSOR_SIGNING_KEYS" && typeof value === "string") {
      for (const entry of value.split(",")) {
        const separator = entry.indexOf(":");
        if (separator >= 0) expandSecretVariants(entry.slice(separator + 1), unique);
      }
    }
  }
  for (const [key, value] of Object.entries(envMap)) {
    if (typeof value !== "string") continue;
    if (key !== "DATABASE_URL" && !key.endsWith("_DATABASE_URL") && !key.endsWith("_URL")) continue;
    if (!/^postgres(?:ql)?:\/\//iu.test(value)) continue;
    try {
      const parsed = new URL(value);
      expandSecretVariants(parsed.password, unique);
    } catch {
      // 无法解析为标准 URL 时交由内联正则兜底脱敏。
    }
  }
  for (const value of extraSecrets) expandSecretVariants(value, unique);
  return [...unique].sort((a, b) => b.length - a.length);
}

/** 将文本中的已知密钥值与内联 PostgreSQL URL 密码替换为 `***`。 */
export function redactSecrets(text, secretValues) {
  if (!text) return text;
  const secrets = normalizeSecretValues(secretValues);
  let output = text;
  for (const secret of secrets) {
    output = output.replaceAll(secret, REDACTION_MASK);
  }
  return output.replace(DATABASE_URL_PASSWORD_PATTERN, `$1${REDACTION_MASK}@`);
}

/**
 * 创建流式脱敏器：按 UTF-8 解码，并在 chunk 边界保留滑动尾窗，
 * 避免已知密钥或内联数据库 URL 密码跨 pipe 分片切分后漏脱敏。
 */
export function createSecretRedactor(secretValues) {
  const secrets = normalizeSecretValues(secretValues);
  const decoder = new StringDecoder("utf8");
  const maxSecretLength = secrets[0]?.length ?? 0;
  const hasMultilineSecret = secrets.some(
    (secret) => secret.includes("\n") || secret.includes("\r"),
  );
  const holdback = maxSecretLength > 1 ? maxSecretLength - 1 : 0;
  let pending = "";

  const apply = (value) => {
    let output = value;
    for (const secret of secrets) output = output.replaceAll(secret, REDACTION_MASK);
    return output.replace(DATABASE_URL_PASSWORD_PATTERN, `$1${REDACTION_MASK}@`);
  };

  return {
    push(chunk) {
      pending += typeof chunk === "string" ? chunk : decoder.write(chunk);
      if (pending.length === 0) return "";
      if (!hasMultilineSecret) {
        const lastNewline = pending.lastIndexOf("\n");
        if (lastNewline >= 0) {
          const complete = pending.slice(0, lastNewline + 1);
          pending = pending.slice(lastNewline + 1);
          return apply(complete);
        }
      }
      const lineLimit = Math.max(MAX_BUFFERED_LINE_LENGTH, holdback * 2);
      if (pending.length <= lineLimit) return "";
      // 单行超长输出：先对完整缓冲脱敏，再保留足够尾窗覆盖尚未到达的跨分片密钥前缀。
      const redacted = apply(pending);
      const keep = Math.max(holdback, 256);
      if (redacted.length <= keep) {
        pending = redacted;
        return "";
      }
      const emit = redacted.slice(0, redacted.length - keep);
      pending = redacted.slice(redacted.length - keep);
      return emit;
    },
    flush() {
      pending += decoder.end();
      if (pending.length === 0) return "";
      const emit = apply(pending);
      pending = "";
      return emit;
    },
  };
}

/**
 * 执行子进程并对 stdout、stderr 与错误消息做实时凭据脱敏。
 * 管道捕获子进程输出，防止 minio-init 等子进程失败时将临时凭据直接回显到终端或 CI 日志。
 */
export async function runCommandWithRedactedOutput(command, commandArgs, options = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    secretValues = [],
    stdout = process.stdout,
    stderr = process.stderr,
    stdin = "inherit",
    shell = false,
  } = options;
  const secrets = normalizeSecretValues(secretValues);
  const stdoutRedactor = createSecretRedactor(secrets);
  const stderrRedactor = createSecretRedactor(secrets);

  await new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env,
      shell,
      stdio: [stdin, "pipe", "pipe"],
    });
    let spawnError;

    const flushStreams = () => {
      const remainingOut = stdoutRedactor.flush();
      if (remainingOut) stdout.write(remainingOut);
      const remainingErr = stderrRedactor.flush();
      if (remainingErr) stderr.write(remainingErr);
    };

    child.stdout?.on("data", (chunk) => {
      const text = stdoutRedactor.push(chunk);
      if (text) stdout.write(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = stderrRedactor.push(chunk);
      if (text) stderr.write(text);
    });
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => {
      flushStreams();
      if (spawnError) {
        rejectRun(new Error(redactSecrets(`${command} 命令失败：${spawnError.message}`, secrets)));
        return;
      }
      if (code !== 0) {
        const suffix = signal ? `（收到信号 ${signal}）` : "";
        rejectRun(new Error(redactSecrets(`${command} 命令失败${suffix}`, secrets)));
        return;
      }
      resolveRun();
    });
  });
}

async function portOccupied(port) {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once("error", () => resolvePort(true));
    server.listen(port, "127.0.0.1", () => server.close(() => resolvePort(false)));
  });
}

function dockerList(commandArgs) {
  const result = spawnSync("docker", commandArgs, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(result.stderr || "无法检查 Docker 资源；为保护数据已停止。");
  return result.stdout.trim().split(/\r?\n/u).filter(Boolean);
}

function assertProjectEmpty(project) {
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

async function main() {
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

  let activeSecrets = [];
  const run = (command, commandArgs, options = {}) =>
    runCommandWithRedactedOutput(command, commandArgs, {
      cwd: root,
      secretValues: activeSecrets,
      ...options,
    });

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
    assertProjectEmpty(project);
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
      DATABASE_URL: dbUrl(
        "agent_runtime_local",
        roles.agent_runtime_local,
        ports.POSTGRES_HOST_PORT,
      ),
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
    activeSecrets = collectSecretValues(env, [bootstrapPassword, ...Object.values(roles)]);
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
    await run("docker", [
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
    await run("docker", [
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
      "收紧隔离数据库的 PUBLIC 权限，一次性构建工作区，准备数据库角色与专用 Schema，再运行迁移。",
    );
    await run("docker", [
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
    // 一次性完成全工作区构建，后续角色预置、迁移与 dev:up --skip-build 直接复用本次产物，避免重复编译。
    await run("corepack", ["pnpm", "build"]);
    const databaseCommandOptions = { env: { ...process.env, ...parseEnv(output) } };
    await run(
      process.execPath,
      ["runtime-ts/packages/persistence/dist/database-role-bootstrap-cli.js"],
      databaseCommandOptions,
    );
    await run("docker", [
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
    await run(
      process.execPath,
      ["runtime-ts/packages/persistence/dist/cli.js", "up"],
      databaseCommandOptions,
    );
    console.log("启动 API、Web、后台、Worker 与 Scheduler。");
    await run("corepack", ["pnpm", "dev:up", "--skip-build", "--no-browser"], {
      env: { ...process.env, HOOX_QUICKSTART_DIAGNOSTICS: "true" },
    });
    console.log(`快速开始环境已就绪： http://127.0.0.1:4174/admin/
先创建本机管理员；随后配置模型。示例 Agent：后台「Agent 配置」→「导入 YAML」，选择 examples/agents/general-work-assistant.yaml。
Compose project：${project}；安全清理命令见 README 常见问题。`);
  } catch (error) {
    console.error(
      redactSecrets(error instanceof Error ? error.message : String(error), activeSecrets),
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
