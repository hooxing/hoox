// 自托管首次启动：生成一次性秘密，并为每个服务渲染各自的 env 文件。
// 秘密只写入数据卷，不打印、不进镜像；重复执行沿用已有值，升级时为新增项补值。
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SCHEMA = "agent_runtime";
const DATABASE = "hoox";
const ADMIN_USER = "hoox_database_admin";

/** 数据库登录角色：env 中的键前缀与角色名。 */
const ROLES = {
  RUNTIME: "hoox_runtime",
  MIGRATOR: "hoox_migrator",
  SKILL_PUBLISHER: "hoox_skill_publisher",
  WORKER_COORDINATOR: "hoox_worker_coordinator",
  TRAJECTORY_DIRECTORY: "hoox_trajectory_directory",
  TEAM_COORDINATOR: "hoox_team_coordinator",
  WEBHOOK_DISPATCHER: "hoox_webhook_dispatcher",
  ADMIN_CONTROL: "hoox_admin_control",
};

const SECRET_NAMES = [
  "postgresAdminPassword",
  ...Object.keys(ROLES).map((key) => `password_${key}`),
  "threadCursorKey",
  "betterAuthSecret",
  "resourceFilesystemKey",
  "webhookEncryptionKey",
  "modelCredentialKey",
  "externalToolIdentityKey",
  "installationSetupToken",
  "s3AccessKey",
  "s3SecretKey",
  "skillS3AccessKey",
  "skillS3SecretKey",
];

export function completeSecrets(existing) {
  const secrets = { ...existing };
  for (const name of SECRET_NAMES) {
    // base64url 在连接串、env 文件和 shell 中都无需转义。
    secrets[name] ??= randomBytes(32).toString("base64url");
  }
  return secrets;
}

function publicUrl(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} 不是有效 URL`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/" || url.search)
    throw new Error(`${name} 必须是不带路径的 http(s) 地址`);
  return url.origin;
}

export function renderEnvironmentFiles(secrets, options = {}) {
  const appOrigin = publicUrl(options.publicUrl ?? "http://localhost:8080", "HOOX_PUBLIC_URL");
  const filesOrigin = publicUrl(options.filesUrl ?? "http://localhost:8081", "HOOX_FILES_URL");
  if (appOrigin === filesOrigin)
    throw new Error("HOOX_FILES_URL 必须与 HOOX_PUBLIC_URL 使用不同的 origin");
  const databaseHost = options.databaseHost ?? "postgres:5432";
  const s3Endpoint = options.s3Endpoint ?? "http://seaweedfs:8333";

  const databaseUrl = (key) =>
    `postgresql://${ROLES[key]}:${secrets[`password_${key}`]}@${databaseHost}/${DATABASE}`;
  const roles = (...keys) =>
    Object.fromEntries(keys.map((key) => [`DATABASE_${key}_ROLE`, ROLES[key]]));
  const common = {
    RUNTIME_ENV: "development",
    DATABASE_SCHEMA: SCHEMA,
    PROCESS_SHUTDOWN_TIMEOUT_MS: "15000",
  };
  const storage = {
    S3_ENDPOINT: s3Endpoint,
    S3_BUCKET: "hoox",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: secrets.s3AccessKey,
    S3_SECRET_ACCESS_KEY: secrets.s3SecretKey,
    S3_FORCE_PATH_STYLE: "true",
  };
  // 与 .env.example 的运行默认值一致，三个执行相关进程必须看到同一组开关。
  const runtime = {
    THREAD_CONTEXT_COMPACTION_ENABLED: "true",
    THREAD_CONTEXT_COMPACTION_PATH: "local",
    THREAD_SANDBOX_SESSION_REUSE_ENABLED: "true",
    THREAD_SANDBOX_RETENTION_SCHEDULER_ENABLED: "true",
    THREAD_SANDBOX_PAUSED_RETENTION_SECONDS: "86400",
    THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: "90000",
    SUBAGENTS_ENABLED: "true",
  };
  const adminWeb = new URL("/admin/", appOrigin);
  const adminWebAllowed =
    adminWeb.protocol === "https:" || ["localhost", "127.0.0.1"].includes(adminWeb.hostname);

  return {
    infra: {
      POSTGRES_DB: DATABASE,
      POSTGRES_USER: ADMIN_USER,
      POSTGRES_PASSWORD: secrets.postgresAdminPassword,
      DATABASE_SCHEMA: SCHEMA,
      ...roles(...Object.keys(ROLES)),
      ...Object.fromEntries(
        Object.keys(ROLES).map((key) => [`DATABASE_${key}_PASSWORD`, secrets[`password_${key}`]]),
      ),
    },
    migration: {
      ...common,
      ...roles(...Object.keys(ROLES)),
      MIGRATION_DATABASE_URL: databaseUrl("MIGRATOR"),
    },
    api: {
      ...common,
      ...roles("RUNTIME", "TEAM_COORDINATOR"),
      DATABASE_URL: databaseUrl("RUNTIME"),
      DATABASE_TEAM_COORDINATOR_URL: databaseUrl("TEAM_COORDINATOR"),
      API_LISTEN_HOST: "127.0.0.1",
      API_LISTEN_PORT: "3001",
      DEV_AUTH_ENABLED: "false",
      // 决定登录 Cookie 是否带 Secure，以及回调与邀请链接的地址。
      API_PUBLIC_ORIGIN: appOrigin,
      ...runtime,
      THREAD_CURSOR_ACTIVE_KID: "current",
      THREAD_CURSOR_SIGNING_KEYS: `current:${secrets.threadCursorKey}`,
      BETTER_AUTH_SECRET: secrets.betterAuthSecret,
      BETTER_AUTH_TRUSTED_ORIGINS: appOrigin,
      INSTALLATION_SETUP_TOKEN: secrets.installationSetupToken,
      RESOURCE_FILESYSTEM_SIGNING_KEY: secrets.resourceFilesystemKey,
      RESOURCEFS_PROXY_ENABLED: "false",
      HISTORY_FILESYSTEM_ENABLED: "true",
      MODEL_CREDENTIAL_ENCRYPTION_KEY: secrets.modelCredentialKey,
      WEBHOOK_SECRET_ENCRYPTION_KEY: secrets.webhookEncryptionKey,
      EXTERNAL_TOOL_IDENTITY_ROOT_KEY: secrets.externalToolIdentityKey,
      ...storage,
      S3_PUBLIC_ENDPOINT: filesOrigin,
    },
    worker: {
      ...common,
      ...roles("RUNTIME", "WORKER_COORDINATOR", "TRAJECTORY_DIRECTORY"),
      DATABASE_URL: databaseUrl("RUNTIME"),
      DATABASE_WORKER_COORDINATOR_URL: databaseUrl("WORKER_COORDINATOR"),
      DATABASE_TRAJECTORY_DIRECTORY_URL: databaseUrl("TRAJECTORY_DIRECTORY"),
      // 开发装配要求的兼容启动 Tenant；实际租户由数据库动态分配。
      AGENT_WORKER_TENANT_ID: "tenant_a",
      AGENT_WORKER_ID: "agent_worker_selfhost",
      AGENT_WORKER_POLL_INTERVAL_MS: "1000",
      AGENT_WORKER_DISPATCH_LEASE_MS: "300000",
      AGENT_WORKER_RUN_LEASE_MS: "30000",
      AGENT_WORKER_RUN_TIMEOUT_MS: "43200000",
      DEV_AUTH_ENABLED: "false",
      DEV_AUTH_USER_A_TENANT_ID: "tenant_a",
      MODEL_WIRE_TRACE_ENABLED: "false",
      MODEL_WIRE_TRACE_RETENTION_DAYS: "7",
      MODEL_WIRE_TRACE_MAX_BYTES: "1048576",
      ...runtime,
      HISTORY_FILESYSTEM_ENABLED: "true",
      MODEL_CREDENTIAL_ENCRYPTION_KEY: secrets.modelCredentialKey,
      EXTERNAL_TOOL_IDENTITY_ROOT_KEY: secrets.externalToolIdentityKey,
      ...storage,
    },
    scheduler: {
      ...common,
      ...roles("RUNTIME", "WEBHOOK_DISPATCHER", "TRAJECTORY_DIRECTORY"),
      DATABASE_URL: databaseUrl("RUNTIME"),
      WEBHOOK_DISPATCHER_DATABASE_URL: databaseUrl("WEBHOOK_DISPATCHER"),
      DATABASE_TRAJECTORY_DIRECTORY_URL: databaseUrl("TRAJECTORY_DIRECTORY"),
      SCHEDULER_WORKER_ID: "scheduler_selfhost",
      CLEANUP_POLL_INTERVAL_MS: "1000",
      CLEANUP_LEASE_MS: "210000",
      ...runtime,
      MODEL_CREDENTIAL_ENCRYPTION_KEY: secrets.modelCredentialKey,
      WEBHOOK_SECRET_ENCRYPTION_KEY: secrets.webhookEncryptionKey,
      ...storage,
    },
    admin: {
      ...common,
      ...roles("ADMIN_CONTROL", "SKILL_PUBLISHER"),
      ADMIN_CONTROL_DATABASE_URL: databaseUrl("ADMIN_CONTROL"),
      SKILL_PUBLISHER_DATABASE_URL: databaseUrl("SKILL_PUBLISHER"),
      ADMIN_CONTROL_LISTEN_HOST: "127.0.0.1",
      ADMIN_CONTROL_LISTEN_PORT: "3003",
      // 后台地址只接受 HTTPS 或回环 HTTP；其他情况由控制 API 使用自身同源地址。
      ...(adminWebAllowed ? { ADMIN_WEB_URL: adminWeb.href } : {}),
      BETTER_AUTH_SECRET: secrets.betterAuthSecret,
      MODEL_CREDENTIAL_ENCRYPTION_KEY: secrets.modelCredentialKey,
      WEBHOOK_SECRET_ENCRYPTION_KEY: secrets.webhookEncryptionKey,
      ...storage,
      SKILL_PUBLISHER_S3_ENDPOINT: s3Endpoint,
      SKILL_PUBLISHER_S3_BUCKET: storage.S3_BUCKET,
      SKILL_PUBLISHER_S3_REGION: storage.S3_REGION,
      SKILL_PUBLISHER_S3_ACCESS_KEY_ID: secrets.skillS3AccessKey,
      SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY: secrets.skillS3SecretKey,
      SKILL_PUBLISHER_S3_FORCE_PATH_STYLE: "true",
    },
  };
}

function s3Identities(secrets) {
  const identity = (name, accessKey, secretKey) => ({
    name,
    credentials: [{ accessKey, secretKey }],
    actions: ["Admin", "Read", "List", "Tagging", "Write"],
  });
  return {
    identities: [
      identity("runtime", secrets.s3AccessKey, secrets.s3SecretKey),
      identity("skill", secrets.skillS3AccessKey, secrets.skillS3SecretKey),
    ],
  };
}

async function writeAtomically(path, content, mode) {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, content, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

async function readSecrets(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    // 文件存在但读不出时必须停止：重新生成会让数据库里的密文和登录全部失效。
    if (error.code === "ENOENT") return {};
    throw new Error("无法读取已有秘密文件，已停止以免覆盖");
  }
}

async function render(root) {
  const masterPath = join(root, "master", "master.json");
  const secrets = completeSecrets(await readSecrets(masterPath));
  await writeAtomically(masterPath, `${JSON.stringify(secrets)}\n`, 0o600);
  const files = renderEnvironmentFiles(secrets, {
    publicUrl: process.env.HOOX_PUBLIC_URL || undefined,
    filesUrl: process.env.HOOX_FILES_URL || undefined,
  });
  for (const [service, values] of Object.entries(files)) {
    const body = Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    await writeAtomically(join(root, service, `${service}.env`), `${body}\n`, 0o600);
  }
  // 对象存储容器以自己的账号读取；该卷只挂给初始化与对象存储。
  await writeAtomically(
    join(root, "s3", "s3.json"),
    `${JSON.stringify(s3Identities(secrets))}\n`,
    0o644,
  );
  console.info("配置已就绪。首次安装令牌用 setup-token 子命令查看。");
}

/** 恢复前校验备份里的秘密文件；缺少加密根时数据库密文无法解开。 */
export function assertBackupSecrets(content) {
  let secrets;
  try {
    secrets = JSON.parse(content);
  } catch {
    // 解析错误会带出原文片段，不能外抛。
    throw new Error("备份的秘密文件不是合法 JSON");
  }
  for (const name of ["postgresAdminPassword", "modelCredentialKey", "betterAuthSecret"]) {
    if (typeof secrets?.[name] !== "string" || !secrets[name])
      throw new Error("备份的秘密文件不完整");
  }
}

async function createBucket(root) {
  const require = createRequire(
    new URL("../../runtime-ts/packages/persistence/package.json", import.meta.url),
  );
  const { S3Client, CreateBucketCommand } = require("@aws-sdk/client-s3");
  const secrets = await readSecrets(join(root, "master", "master.json"));
  const client = new S3Client({
    endpoint: "http://seaweedfs:8333",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: secrets.s3AccessKey, secretAccessKey: secrets.s3SecretKey },
  });
  for (let attempt = 1; ; attempt += 1) {
    try {
      await client.send(new CreateBucketCommand({ Bucket: "hoox" }));
      break;
    } catch (error) {
      if (["BucketAlreadyOwnedByYou", "BucketAlreadyExists"].includes(error.name)) break;
      if (attempt >= 60) throw new Error(`对象存储未就绪：${error.name}`);
      await delay(2_000);
    }
  }
  console.info("对象存储 bucket 已就绪。");
}

async function main() {
  const root = process.env.HOOX_SECRETS_DIR ?? "/run/hoox-secrets";
  const command = process.argv[2] ?? "render";
  if (command === "render") return render(root);
  if (command === "bucket") return createBucket(root);
  if (command === "check-secrets") return assertBackupSecrets(await text(process.stdin));
  if (command === "setup-token") {
    const secrets = await readSecrets(join(root, "master", "master.json"));
    if (!secrets.installationSetupToken) throw new Error("尚未初始化，请先启动服务");
    console.log(secrets.installationSetupToken);
    return;
  }
  throw new Error("用法：init.mjs [render|bucket|setup-token|check-secrets]");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
