import { parseEnv } from "node:util";
import { parseProductionPostgresTransport } from "../runtime-ts/packages/process-runtime/src/production-postgres-transport.ts";
import {
  validateExternalToolsPrivateAddressesExample,
  validateOtelEnvironmentExample,
  validateS3EnvironmentExample,
} from "./env-contract.mjs";

export const expectedProductionEnvironmentKeys = Object.freeze([
  "RUNTIME_ENV",
  "DATABASE_URL",
  "DATABASE_RUNTIME_ROLE",
  "DATABASE_WORKER_COORDINATOR_URL",
  "DATABASE_TRAJECTORY_DIRECTORY_URL",
  "DATABASE_WORKER_COORDINATOR_ROLE",
  "DATABASE_TRAJECTORY_DIRECTORY_ROLE",
  "DATABASE_TEAM_COORDINATOR_URL",
  "DATABASE_TEAM_COORDINATOR_ROLE",
  "DATABASE_SKILL_PUBLISHER_ROLE",
  "DATABASE_ADMIN_CONTROL_ROLE",
  "DATABASE_WEBHOOK_DISPATCHER_ROLE",
  "WEBHOOK_DISPATCHER_DATABASE_URL",
  "DATABASE_SCHEMA",
  "PROCESS_SHUTDOWN_TIMEOUT_MS",
  "THREAD_CURSOR_ACTIVE_KID",
  "THREAD_CURSOR_SIGNING_KEYS",
  "THREAD_CONTEXT_INLINE_BODY_MAX_BYTES",
  "THREAD_CONTEXT_COMPACTION_ENABLED",
  "THREAD_CONTEXT_COMPACTION_PATH",
  "THREAD_SANDBOX_SESSION_REUSE_ENABLED",
  "SUBAGENTS_ENABLED",
  "THREAD_SANDBOX_RETENTION_SCHEDULER_ENABLED",
  "THREAD_SANDBOX_PAUSED_RETENTION_SECONDS",
  "THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS",
  "API_LISTEN_HOST",
  "API_LISTEN_PORT",
  "API_PUBLIC_ORIGIN",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_TRUSTED_ORIGINS",
  "API_TLS_MODE",
  "API_TRUSTED_PROXY_CIDRS",
  "API_JWT_ISSUER",
  "API_JWT_AUDIENCE",
  "API_JWT_SIGNING_KEYS",
  "API_JWT_CLOCK_SKEW_SECONDS",
  "API_JWT_MAX_LIFETIME_SECONDS",
  "S3_ENDPOINT",
  "S3_PUBLIC_ENDPOINT",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_FORCE_PATH_STYLE",
  "SKILL_PUBLISHER_DATABASE_URL",
  "ADMIN_CONTROL_DATABASE_URL",
  "SKILL_PUBLISHER_S3_ENDPOINT",
  "SKILL_PUBLISHER_S3_BUCKET",
  "SKILL_PUBLISHER_S3_REGION",
  "SKILL_PUBLISHER_S3_ACCESS_KEY_ID",
  "SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY",
  "SKILL_PUBLISHER_S3_FORCE_PATH_STYLE",
  "ADMIN_CONTROL_LISTEN_HOST",
  "ADMIN_CONTROL_LISTEN_PORT",
  "EVALUATION_POLL_MS",
  "EVALUATION_GLOBAL_CONCURRENCY",
  "ADMIN_CONTROL_TLS_MODE",
  "ADMIN_CONTROL_TLS_TRUSTED_PROXY_CIDRS",
  "ADMIN_CONTROL_JWT_ISSUER",
  "ADMIN_CONTROL_JWT_AUDIENCE",
  "ADMIN_CONTROL_JWT_SIGNING_KEYS",
  "ADMIN_CONTROL_JWT_CLOCK_SKEW_SECONDS",
  "ADMIN_CONTROL_JWT_MAX_LIFETIME_SECONDS",
  "RESOURCE_FILESYSTEM_SIGNING_KEY",
  "HISTORY_FILESYSTEM_ENABLED",
  "HISTORY_DIRECTORY_TIME_ZONE",
  "SCHEDULER_WORKER_ID",
  "CLEANUP_POLL_INTERVAL_MS",
  "CLEANUP_LEASE_MS",
  "AGENT_WORKER_TENANT_ID",
  "AGENT_WORKER_ID",
  "AGENT_WORKER_POLL_INTERVAL_MS",
  "AGENT_WORKER_DISPATCH_LEASE_MS",
  "AGENT_WORKER_RUN_LEASE_MS",
  "AGENT_WORKER_RUN_TIMEOUT_MS",
  "INSTALLATION_SETUP_TOKEN",
  "ADMIN_CONTROL_IDENTITY_API_URL",
  "ADMIN_WEB_URL",
  "MODEL_CREDENTIAL_ENCRYPTION_KEY",
  "EXTERNAL_TOOL_IDENTITY_ROOT_KEY",
  "WEBHOOK_SECRET_ENCRYPTION_KEY",
  "MODEL_WIRE_TRACE_ENABLED",
  "MODEL_WIRE_TRACE_RETENTION_DAYS",
  "MODEL_WIRE_TRACE_MAX_BYTES",
  "RUN_TRAJECTORY_RETENTION_DAYS",
]);

export const optionalProductionEnvironmentKeys = Object.freeze([
  "S3_CONDITIONAL_WRITE",
  "OTEL_EXPORT_ENABLED",
  "OTEL_EXPORT_ENDPOINT",
  "OTEL_EXPORT_HEADERS",
  "OTEL_EXPORT_SAMPLE_RATE",
  "OTEL_EXPORT_CONTENT_ENABLED",
  "THREAD_CONTEXT_COMPACTION_SOFT_LIMIT_PERCENT",
  "THREAD_CONTEXT_COMPACTION_TARGET_PERCENT",
  "THREAD_CONTEXT_COMPACTION_RECENT_USER_TOKENS",
  "THREAD_CONTEXT_COMPACTION_MAX_OUTPUT_TOKENS",
  "THREAD_CONTEXT_COMPACTION_TIMEOUT_MS",
  "CUBESANDBOX_SESSION_TTL_SECONDS",
  "SANDBOX_DEFAULT_PROVIDER",
  "SANDBOX_ENABLED_PROVIDERS",
  "E2B_API_KEY",
  "E2B_DOMAIN",
  "E2B_TEMPLATE_ID",
  "E2B_BROWSER_TEMPLATE_ID",
  "E2B_SESSION_TTL_SECONDS",
  "ALIYUN_SANDBOX_API_KEY",
  "ALIYUN_SANDBOX_TEMPLATE_ID",
  "ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID",
  "TENCENT_AGS_API_KEY",
  "ALIYUN_SANDBOX_REGION",
  "ALIYUN_SANDBOX_SESSION_TTL_SECONDS",
  "TENCENT_AGS_DOMAIN",
  "TENCENT_AGS_TEMPLATE_ID",
  "TENCENT_AGS_BROWSER_TEMPLATE_ID",
  "TENCENT_AGS_SESSION_TTL_SECONDS",
  "CUBESANDBOX_API_URL",
  "CUBESANDBOX_TEMPLATE_ID",
  "CUBESANDBOX_BROWSER_TEMPLATE_ID",
  "CUBESANDBOX_API_KEY",
  "CUBESANDBOX_PROXY_NODE_IP",
  "CUBESANDBOX_PROXY_PORT",
  "CUBESANDBOX_PROXY_SCHEME",
  "CUBESANDBOX_RESOURCE_VOLUME_DRIVER",
  "HISTORY_TITLE_GENERATION_ENABLED",
  "HISTORY_TITLE_MODEL_BASE_URL",
  "HISTORY_TITLE_MODEL_API_KEY",
  "HISTORY_TITLE_MODEL_ID",
  "HISTORY_TITLE_MODEL_TIMEOUT_MS",
  "HISTORY_TITLE_INPUT_MAX_BYTES",
  "HISTORY_TITLE_MAX_OUTPUT_TOKENS",
  "HISTORY_TITLE_MAX_ATTEMPTS",
  "HISTORY_TITLE_RETRY_BASE_MS",
  "HISTORY_TITLE_POLL_INTERVAL_MS",
  "HISTORY_TITLE_CLAIM_LEASE_MS",
  "AGENT_WORKER_MAX_CONCURRENT_RUNS",
  "AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT",
  "AGENT_WORKER_DISPATCH_CLAIM_BATCH_SIZE",
  "AGENT_WORKER_PER_TENANT_CLAIM_LIMIT",
  "AGENT_WORKER_TENANT_MAINTENANCE_CONCURRENCY",
  "AGENT_WORKER_STARTUP_CONCURRENCY",
  "AGENT_WORKER_TOOL_EXECUTION_CONCURRENCY",
  "AGENT_WORKER_SANDBOX_PREPARE_CONCURRENCY",
  "AGENT_WORKER_ADMISSION_MAX_RSS_MB",
  "AGENT_WORKER_ADMISSION_MAX_HEAP_MB",
  "AGENT_WORKER_ADMISSION_MAX_EVENT_LOOP_P99_MS",
  "AGENT_WORKER_ADMISSION_MAX_POOL_WAITERS",
  "AGENT_WORKER_HEARTBEAT_POOL_MAX_CONNECTIONS",
  "AGENT_WORKER_HEARTBEAT_BATCH_ENABLED",
  "AGENT_WORKER_HEARTBEAT_BATCH_MAX_SIZE",
  "AGENT_WORKER_CANCEL_FALLBACK_INTERVAL_MS",
  "MODEL_BASE_URL",
  "MODEL_API_KEY",
  "MEM0_API_KEY",
  "MEM0_SCOPE_HMAC_KEY",
  "MODEL_ID",
  "MODEL_SUPPORTS_IMAGES",
  "MODEL_CONTEXT_WINDOW",
  "MODEL_MAX_OUTPUT_TOKENS",
  "EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES",
]);

const databaseUrlKeys = new Set([
  "DATABASE_URL",
  "DATABASE_WORKER_COORDINATOR_URL",
  "DATABASE_TRAJECTORY_DIRECTORY_URL",
  "DATABASE_TEAM_COORDINATOR_URL",
  "WEBHOOK_DISPATCHER_DATABASE_URL",
  "SKILL_PUBLISHER_DATABASE_URL",
  "ADMIN_CONTROL_DATABASE_URL",
]);

const secretKeys = new Set([
  ...databaseUrlKeys,
  "INSTALLATION_SETUP_TOKEN",
  "THREAD_CURSOR_SIGNING_KEYS",
  "BETTER_AUTH_SECRET",
  "API_JWT_SIGNING_KEYS",
  "ADMIN_CONTROL_JWT_SIGNING_KEYS",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "SKILL_PUBLISHER_S3_ACCESS_KEY_ID",
  "SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY",
  "CUBESANDBOX_TEMPLATE_ID",
  "CUBESANDBOX_BROWSER_TEMPLATE_ID",
  "CUBESANDBOX_API_KEY",
  "ALIYUN_SANDBOX_API_KEY",
  "ALIYUN_SANDBOX_TEMPLATE_ID",
  "ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID",
  "TENCENT_AGS_API_KEY",
  "TENCENT_AGS_TEMPLATE_ID",
  "TENCENT_AGS_BROWSER_TEMPLATE_ID",
  "HISTORY_TITLE_MODEL_API_KEY",
  "HISTORY_TITLE_MODEL_ID",
  "MODEL_API_KEY",
  "MODEL_CREDENTIAL_ENCRYPTION_KEY",
  "EXTERNAL_TOOL_IDENTITY_ROOT_KEY",
  "WEBHOOK_SECRET_ENCRYPTION_KEY",
  "MEM0_API_KEY",
  "MEM0_SCOPE_HMAC_KEY",
  "MODEL_ID",
  "RESOURCE_FILESYSTEM_SIGNING_KEY",
]);

function parseLines(source) {
  const values = new Map(Object.entries(parseEnv(source)));
  const issues = [];
  const seen = new Set();
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)\s*=/u.exec(line);
    if (!match) {
      issues.push("存在无法解析的生产配置行");
      continue;
    }
    const [, key] = match;
    if (seen.has(key)) {
      issues.push(`环境变量重复：${key}`);
    }
    seen.add(key);
  }
  return { values, issues };
}

function obviousPlaceholder(key, value) {
  if (databaseUrlKeys.has(key)) {
    try {
      return new URL(value).password.startsWith("replace-");
    } catch {
      return false;
    }
  }
  return value.startsWith("replace-") || /^<[^>]+>$/u.test(value);
}

/** 仅校验可提交的部署样例；错误只暴露变量名，绝不回显值。 */
export function validateProductionEnvironmentExample(source) {
  const { values, issues } = parseLines(source);
  const expected = new Set([
    ...expectedProductionEnvironmentKeys,
    ...optionalProductionEnvironmentKeys,
  ]);
  for (const key of expectedProductionEnvironmentKeys) {
    if (!values.has(key)) issues.push(`缺少环境变量：${key}`);
  }
  for (const key of values.keys()) {
    if (!expected.has(key)) issues.push(`未登记的生产环境变量：${key}`);
    if (key.startsWith("DEV_AUTH_")) issues.push(`生产配置禁止开发身份变量：${key}`);
  }
  if (values.get("RUNTIME_ENV") !== "production") issues.push("RUNTIME_ENV 必须为 production");
  if (values.get("API_TLS_MODE") !== "proxy") {
    issues.push("生产样例 API_TLS_MODE 必须为 proxy");
  }
  if (values.get("MODEL_WIRE_TRACE_ENABLED") !== "false") {
    issues.push("生产样例 MODEL_WIRE_TRACE_ENABLED 必须为 false");
  }
  const trajectoryRetentionDays = Number(values.get("RUN_TRAJECTORY_RETENTION_DAYS"));
  if (
    !Number.isSafeInteger(trajectoryRetentionDays) ||
    trajectoryRetentionDays < 1 ||
    trajectoryRetentionDays > 365
  ) {
    issues.push("RUN_TRAJECTORY_RETENTION_DAYS 必须为 1–365 天的整数");
  }
  for (const key of [
    "THREAD_CONTEXT_COMPACTION_ENABLED",
    "THREAD_SANDBOX_SESSION_REUSE_ENABLED",
    "SUBAGENTS_ENABLED",
    "THREAD_SANDBOX_RETENTION_SCHEDULER_ENABLED",
  ]) {
    if (values.get(key) !== "true") issues.push(`生产样例 ${key} 必须为 true`);
  }
  issues.push(...validateOtelEnvironmentExample(values));
  issues.push(...validateS3EnvironmentExample(values));
  issues.push(...validateExternalToolsPrivateAddressesExample(values));
  for (const key of databaseUrlKeys) {
    const value = values.get(key);
    if (value === undefined) continue;
    try {
      parseProductionPostgresTransport(value);
    } catch {
      issues.push(`生产样例数据库 URL 不符合 TLS 契约：${key}`);
    }
  }
  for (const key of secretKeys) {
    const value = values.get(key);
    if (
      value !== undefined &&
      !(["MODEL_API_KEY", "MODEL_ID"].includes(key) && value === "") &&
      !obviousPlaceholder(key, value)
    ) {
      issues.push(`示例配置疑似包含真实凭据：${key}`);
    }
  }
  for (const key of [
    "API_JWT_ISSUER",
    "ADMIN_CONTROL_JWT_ISSUER",
    "API_PUBLIC_ORIGIN",
    "S3_ENDPOINT",
    "S3_PUBLIC_ENDPOINT",
    "SKILL_PUBLISHER_S3_ENDPOINT",
    "CUBESANDBOX_API_URL",
    "MODEL_BASE_URL",
    "HISTORY_TITLE_MODEL_BASE_URL",
  ]) {
    const value = values.get(key);
    if (optionalProductionEnvironmentKeys.includes(key) && (value === undefined || value === ""))
      continue;
    try {
      const url = value === undefined ? undefined : new URL(value);
      if (
        url === undefined ||
        url.protocol !== "https:" ||
        url.username !== "" ||
        url.password !== ""
      ) {
        issues.push(`生产样例必须使用无凭据 HTTPS：${key}`);
      }
    } catch {
      issues.push(`生产样例 URL 无效：${key}`);
    }
  }
  const trustedOrigins = values.get("BETTER_AUTH_TRUSTED_ORIGINS")?.split(",") ?? [];
  if (trustedOrigins.length === 0 || trustedOrigins.some((origin) => origin.trim() === "")) {
    issues.push("生产样例 BETTER_AUTH_TRUSTED_ORIGINS 必须至少包含一个 origin");
  } else {
    for (const origin of trustedOrigins) {
      try {
        const url = new URL(origin.trim());
        if (
          url.protocol !== "https:" ||
          url.username !== "" ||
          url.password !== "" ||
          url.pathname !== "/" ||
          url.search !== "" ||
          url.hash !== ""
        ) {
          issues.push("生产样例 BETTER_AUTH_TRUSTED_ORIGINS 必须全部为无凭据 HTTPS origin");
          break;
        }
      } catch {
        issues.push("生产样例 BETTER_AUTH_TRUSTED_ORIGINS 无效");
        break;
      }
    }
  }
  if (
    values.has("CUBESANDBOX_PROXY_SCHEME") &&
    values.get("CUBESANDBOX_PROXY_SCHEME") !== "https"
  ) {
    issues.push("CUBESANDBOX_PROXY_SCHEME 必须为 https");
  }
  try {
    const apiOrigin = new URL(values.get("API_PUBLIC_ORIGIN") ?? "");
    const objectOrigin = new URL(values.get("S3_PUBLIC_ENDPOINT") ?? "");
    if (
      apiOrigin.pathname !== "/" ||
      apiOrigin.search !== "" ||
      apiOrigin.hash !== "" ||
      objectOrigin.pathname !== "/" ||
      objectOrigin.search !== "" ||
      objectOrigin.hash !== ""
    ) {
      issues.push("API_PUBLIC_ORIGIN 与 S3_PUBLIC_ENDPOINT 必须为 origin");
    }
    if (apiOrigin.origin === objectOrigin.origin) {
      issues.push("S3_PUBLIC_ENDPOINT 必须使用独立对象 origin");
    }
  } catch {
    // 上面的 URL 校验已提供稳定变量名错误。
  }
  return issues;
}
