import * as sandbox from "@hoox/sandbox";
import { describe, expect, it, vi } from "vitest";

import {
  parseSchedulerProcessEnvironment,
  selectSchedulerProcessEnvironment,
  startSchedulerProcess,
} from "./process-entry.js";

function productionEnvironment(): Record<string, string> {
  return {
    RUNTIME_ENV: "production",
    DATABASE_URL: "postgresql://runtime:credential@database:5432/runtime?sslmode=verify-full",
    DATABASE_RUNTIME_ROLE: "runtime",
    DATABASE_TRAJECTORY_DIRECTORY_URL:
      "postgresql://trajectory_directory:credential@database:5432/runtime?sslmode=verify-full",
    DATABASE_TRAJECTORY_DIRECTORY_ROLE: "trajectory_directory",
    DATABASE_SCHEMA: "runtime",
    S3_ENDPOINT: "https://s3.invalid",
    S3_BUCKET: "runtime-test",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test-access-key",
    S3_SECRET_ACCESS_KEY: "test-secret-key",
    S3_FORCE_PATH_STYLE: "false",
    RUN_TRAJECTORY_RETENTION_DAYS: "30",
    WEBHOOK_SECRET_ENCRYPTION_KEY: "test-webhook-encryption-root-at-least-thirty-two-bytes",
    WEBHOOK_DISPATCHER_DATABASE_URL:
      "postgresql://webhook_dispatcher:credential@database:5432/runtime?sslmode=verify-full",
    DATABASE_WEBHOOK_DISPATCHER_ROLE: "webhook_dispatcher",
    CUBESANDBOX_API_URL: "https://cube-api.invalid",
    CUBESANDBOX_PROXY_SCHEME: "https",
    SCHEDULER_WORKER_ID: "scheduler-test",
    CLEANUP_POLL_INTERVAL_MS: "1000",
    CLEANUP_LEASE_MS: "210000",
    PROCESS_SHUTDOWN_TIMEOUT_MS: "15000",
  };
}

function developmentEnvironment(): Record<string, string> {
  return {
    RUNTIME_ENV: "development",
    DATABASE_URL: "postgresql://runtime:credential@127.0.0.1:5432/runtime",
    DATABASE_RUNTIME_ROLE: "runtime",
    DATABASE_TRAJECTORY_DIRECTORY_URL:
      "postgresql://trajectory_directory:credential@127.0.0.1:5432/runtime",
    DATABASE_TRAJECTORY_DIRECTORY_ROLE: "trajectory_directory",
    DATABASE_SCHEMA: "runtime",
    S3_ENDPOINT: "http://127.0.0.1:19000",
    S3_BUCKET: "runtime-test",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test-access-key",
    S3_SECRET_ACCESS_KEY: "test-secret-key",
    S3_FORCE_PATH_STYLE: "true",
    CUBESANDBOX_API_URL: "http://127.0.0.1:18080",
    SCHEDULER_WORKER_ID: "scheduler-development",
    CLEANUP_POLL_INTERVAL_MS: "1000",
    CLEANUP_LEASE_MS: "210000",
    PROCESS_SHUTDOWN_TIMEOUT_MS: "15000",
  };
}

describe("Scheduler 进程入口", () => {
  it("S3 必填键缺失或值无效时保留诊断，省略条件写入则不设置覆盖", () => {
    const env = productionEnvironment();
    expect(parseSchedulerProcessEnvironment(env).objectStorage).not.toHaveProperty(
      "conditionalWrite",
    );
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...env,
        S3_ACCESS_KEY_ID: "x".repeat(1_025),
        S3_BUCKET: undefined,
        S3_ENDPOINT: "ftp://objects.invalid",
        S3_FORCE_PATH_STYLE: "TRUE",
        S3_REGION: "x".repeat(129),
        S3_SECRET_ACCESS_KEY: "x".repeat(4_097),
      }),
    ).toThrow(
      /^环境配置无效：INVALID:S3_ACCESS_KEY_ID,MISSING:S3_BUCKET,INVALID:S3_ENDPOINT,INVALID:S3_FORCE_PATH_STYLE,INVALID:S3_REGION,INVALID:S3_SECRET_ACCESS_KEY$/u,
    );
  });
  it.each(["if-none-match", "oss-forbid-overwrite"])("传递可选 S3 条件写入方式：%s", (mode) => {
    expect(
      parseSchedulerProcessEnvironment({ ...productionEnvironment(), S3_CONDITIONAL_WRITE: mode })
        .objectStorage.conditionalWrite,
    ).toBe(mode);
  });
  it("拒绝无效 S3 条件写入覆盖", () => {
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        S3_CONDITIONAL_WRITE: "invalid-placeholder",
      }),
    ).toThrow("INVALID:S3_CONDITIONAL_WRITE");
  });
  it("无沙箱和模型供应商时仍能解析基础部署，显式启用的沙箱仍校验完整性", () => {
    const env = productionEnvironment();
    for (const key of Object.keys(env)) {
      if (
        key.startsWith("CUBESANDBOX_") ||
        (key.startsWith("MODEL_") && key !== "MODEL_CREDENTIAL_ENCRYPTION_KEY")
      )
        delete env[key];
    }
    expect(
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        SANDBOX_ENABLED_PROVIDERS: "",
      }).sandbox,
    ).toMatchObject({
      defaultProviderKey: "cube",
      enabledProviderKeys: ["cube"],
    });
    expect(parseSchedulerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "cube",
      enabledProviderKeys: [],
    });
    expect(() =>
      parseSchedulerProcessEnvironment({ ...env, SANDBOX_ENABLED_PROVIDERS: "cube" }),
    ).toThrow("CUBESANDBOX_API_URL");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...env,
        SANDBOX_ENABLED_PROVIDERS: "e2b",
        SANDBOX_DEFAULT_PROVIDER: "e2b",
      }),
    ).toThrow("E2B_API_KEY");
    const e2b = parseSchedulerProcessEnvironment({
      ...env,
      SANDBOX_ENABLED_PROVIDERS: "e2b",
      SANDBOX_DEFAULT_PROVIDER: "e2b",
      E2B_API_KEY: "placeholder-api-key",
    });
    expect(e2b.sandbox.enabledProviderKeys).toEqual(["e2b"]);
    expect(e2b.sandbox.apiUrl).toBeUndefined();
  });

  it("托管沙箱使用共享加密根且凭据字段不会被环境筛选丢弃", () => {
    const environment = {
      ...developmentEnvironment(),
      MODEL_CREDENTIAL_ENCRYPTION_KEY: "sandbox-placeholder-master-key-at-least-32",
    };
    const selected = selectSchedulerProcessEnvironment(environment);
    expect(parseSchedulerProcessEnvironment(selected).credentialEncryptionKey).toBe(
      environment.MODEL_CREDENTIAL_ENCRYPTION_KEY,
    );
  });
  it("阿里云按地域独立解析，不依赖其他供应商凭据", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "aliyun",
      SANDBOX_ENABLED_PROVIDERS: "aliyun,e2b",
      E2B_API_KEY: "test-e2b",
      ALIYUN_SANDBOX_API_KEY: "test-only",
      ALIYUN_SANDBOX_REGION: "cn-shanghai",
    };
    expect(parseSchedulerProcessEnvironment(env).sandbox.aliyun).toEqual({
      apiKey: "test-only",
      domain: "cn-shanghai.sandbox.aliyuncs.com",
    });
    const { ALIYUN_SANDBOX_API_KEY: _key, ...missing } = env;
    expect(() => parseSchedulerProcessEnvironment(missing)).toThrow("ALIYUN_SANDBOX_API_KEY");
    expect(() =>
      parseSchedulerProcessEnvironment({ ...env, ALIYUN_SANDBOX_REGION: "example.invalid" }),
    ).toThrow("地域");
  });

  it("腾讯云 AGS 与 E2B 使用独立配置，缺少 AGS 凭据时失败关闭", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "tencent-ags",
      SANDBOX_ENABLED_PROVIDERS: "e2b,tencent-ags",
      E2B_API_KEY: "test-e2b",
      TENCENT_AGS_API_KEY: "test-ags",
      TENCENT_AGS_DOMAIN: "ags.example.invalid",
    };
    expect(parseSchedulerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: ["e2b", "tencent-ags"],
      tencentAgs: { apiKey: "test-ags", domain: "ags.example.invalid" },
      e2b: { apiKey: "test-e2b" },
    });
    const { TENCENT_AGS_API_KEY: _key, ...missingKey } = env;
    expect(() => parseSchedulerProcessEnvironment(missingKey)).toThrow("TENCENT_AGS_API_KEY");
    const { TENCENT_AGS_DOMAIN: _domain, ...missingDomain } = env;
    expect(() => parseSchedulerProcessEnvironment(missingDomain)).toThrow("TENCENT_AGS_DOMAIN");
  });

  it("Scheduler 的 AGS 凭据与 CubeSandbox API key 与 Worker 使用同一字段定义，空白值失败关闭", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "tencent-ags",
      SANDBOX_ENABLED_PROVIDERS: "e2b,tencent-ags",
      E2B_API_KEY: "test-e2b",
      TENCENT_AGS_API_KEY: "test-ags",
      TENCENT_AGS_DOMAIN: "ags.example.invalid",
    };
    expect(() =>
      parseSchedulerProcessEnvironment({ ...env, TENCENT_AGS_API_KEY: "  test-ags" }),
    ).toThrow("TENCENT_AGS_API_KEY");
    expect(() =>
      parseSchedulerProcessEnvironment({ ...env, TENCENT_AGS_DOMAIN: "ags.example.invalid " }),
    ).toThrow("TENCENT_AGS_DOMAIN");
    expect(() => parseSchedulerProcessEnvironment({ ...env, CUBESANDBOX_API_KEY: "   " })).toThrow(
      "CUBESANDBOX_API_KEY",
    );
    // Scheduler 的 Cube key 上限保持 8192，与 Worker 的 4096 各自独立。
    expect(
      parseSchedulerProcessEnvironment({ ...env, CUBESANDBOX_API_KEY: "k".repeat(8_192) }).sandbox
        .apiKey,
    ).toHaveLength(8_192);
    expect(() =>
      parseSchedulerProcessEnvironment({ ...env, CUBESANDBOX_API_KEY: "k".repeat(8_193) }),
    ).toThrow("CUBESANDBOX_API_KEY");
  });

  it("development 允许使用受控装配启动常驻 Scheduler", async () => {
    const running = await startSchedulerProcess({
      environment: developmentEnvironment(),
      assembler: {
        async assemble() {
          return { stopAccepting: async () => undefined, resources: [], readiness: [] };
        },
      },
    });

    expect((await running.readiness()).status).toBe("ready");
    await running.close();
  });

  it("production 在解析最早边界拒绝继承的 Node TLS/代理覆盖", () => {
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      }),
    ).toThrow("PRODUCTION_INHERITED_ENVIRONMENT_FORBIDDEN");
  });

  it("配置可验证，传入 Fake assembler 不能冒充受审生产装配", async () => {
    const configuration = parseSchedulerProcessEnvironment(productionEnvironment());
    expect(configuration.threadSandbox).toEqual({
      retentionSchedulerEnabled: true,
      lifecycleTimeoutMs: 90_000,
      pausedRetentionSeconds: 86_400,
    });
    expect(configuration.sandbox).toMatchObject({
      apiUrl: "https://cube-api.invalid",
      proxyNodeIp: "cube-api.invalid",
      proxyScheme: "https",
    });
    await expect(
      startSchedulerProcess({
        environment: productionEnvironment(),
        assembler: {
          async assemble() {
            return { stopAccepting: async () => undefined, resources: [], readiness: [] };
          },
        },
      }),
    ).rejects.toThrow("PRODUCTION_ASSEMBLY_UNAVAILABLE:scheduler");
  });

  it("retention scheduler 与 lifecycle 参数显式配置，关闭 retention 不关闭 effect 对账装配", () => {
    expect(
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        THREAD_SANDBOX_RETENTION_SCHEDULER_ENABLED: "true",
        THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: "120000",
        THREAD_SANDBOX_PAUSED_RETENTION_SECONDS: "1800",
      }).threadSandbox,
    ).toEqual({
      retentionSchedulerEnabled: true,
      lifecycleTimeoutMs: 120_000,
      pausedRetentionSeconds: 1_800,
    });
  });
  it("低成本标题模型独立配置，并保证 claim lease 覆盖模型超时", () => {
    expect(
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        HISTORY_TITLE_GENERATION_ENABLED: "true",
        HISTORY_TITLE_MODEL_BASE_URL: "https://title-model.invalid/v1",
        HISTORY_TITLE_MODEL_API_KEY: "secret",
        HISTORY_TITLE_MODEL_ID: "cheap-title-model",
        HISTORY_TITLE_MODEL_TIMEOUT_MS: "20000",
        HISTORY_TITLE_INPUT_MAX_BYTES: "4096",
        HISTORY_TITLE_MAX_OUTPUT_TOKENS: "128",
        HISTORY_TITLE_MAX_ATTEMPTS: "3",
        HISTORY_TITLE_RETRY_BASE_MS: "5000",
        HISTORY_TITLE_POLL_INTERVAL_MS: "1000",
        HISTORY_TITLE_CLAIM_LEASE_MS: "60000",
      }).titleGeneration,
    ).toEqual({
      baseUrl: "https://title-model.invalid/v1",
      apiKey: "secret",
      modelId: "cheap-title-model",
      timeoutMs: 20_000,
      inputMaximumBytes: 4_096,
      maximumOutputTokens: 128,
      maximumAttempts: 3,
      retryBaseMs: 5_000,
      pollIntervalMs: 1_000,
      claimLeaseMs: 60_000,
    });
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...developmentEnvironment(),
        HISTORY_TITLE_GENERATION_ENABLED: "true",
        HISTORY_TITLE_MODEL_BASE_URL: "http://127.0.0.1:18081/v1",
        HISTORY_TITLE_MODEL_API_KEY: "secret",
        HISTORY_TITLE_MODEL_ID: "cheap-title-model",
        HISTORY_TITLE_MODEL_TIMEOUT_MS: "20000",
        HISTORY_TITLE_CLAIM_LEASE_MS: "24000",
      }),
    ).toThrow("HISTORY_TITLE_CLAIM_LEASE_MS");
  });

  it("Coordinator 凭据不能代替目录身份，也不进入 Scheduler 配置", () => {
    expect(() =>
      selectSchedulerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_WORKER_COORDINATOR_URL: "forbidden",
      }),
    ).toThrow("禁止注入");
    const selected = selectSchedulerProcessEnvironment({
      ...developmentEnvironment(),
      DATABASE_WORKER_COORDINATOR_URL: "forbidden",
      DATABASE_WORKER_COORDINATOR_ROLE: "worker_coordinator",
    });
    expect(selected).not.toHaveProperty("DATABASE_WORKER_COORDINATOR_URL");
    expect(selected).not.toHaveProperty("DATABASE_WORKER_COORDINATOR_ROLE");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...selected,
        DATABASE_TRAJECTORY_DIRECTORY_URL: undefined,
      }),
    ).toThrow("DATABASE_TRAJECTORY_DIRECTORY_URL");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...selected,
        DATABASE_TRAJECTORY_DIRECTORY_ROLE: "runtime",
      }),
    ).toThrow("角色必须与");
  });

  it("部署 Provider 选择由共享 Sandbox 边界决定", () => {
    using select = vi.spyOn(sandbox, "parseSandboxProviderSelection").mockReturnValueOnce({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: [],
    });
    const env = productionEnvironment();

    expect(parseSchedulerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: [],
    });
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ CUBESANDBOX_API_URL: env.CUBESANDBOX_API_URL }),
    );
  });

  it.each([
    [" ", "环境配置无效：INVALID:SANDBOX_ENABLED_PROVIDERS"],
    ["cube, cube", "SANDBOX_ENABLED_PROVIDERS 必须是非空且不重复的 Provider 列表"],
    ["e2b", "SANDBOX_DEFAULT_PROVIDER 必须包含在 SANDBOX_ENABLED_PROVIDERS 中"],
  ])("对非法部署 Provider 列表 %j 保留诊断", (enabled, message) => {
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        SANDBOX_ENABLED_PROVIDERS: enabled,
      }),
    ).toThrow(message);
  });

  it("Scheduler 显式启用 E2B 时构造 Provider 路由配置", () => {
    const configuration = parseSchedulerProcessEnvironment({
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "e2b",
      SANDBOX_ENABLED_PROVIDERS: "e2b, cube",
      E2B_API_KEY: "opaque-e2b-test-key",
    });
    expect(configuration.sandbox).toMatchObject({
      defaultProviderKey: "e2b",
      enabledProviderKeys: ["e2b", "cube"],
      e2b: { apiKey: "opaque-e2b-test-key" },
    });
    expect(Object.isFrozen(configuration.sandbox.enabledProviderKeys)).toBe(true);
  });

  it("Scheduler 支持部分显式 Proxy 配置，显式 scheme 优先于 443 默认", () => {
    expect(
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_PROXY_NODE_IP: "10.0.0.10",
        CUBESANDBOX_PROXY_PORT: "443",
      }).sandbox,
    ).toMatchObject({
      proxyNodeIp: "10.0.0.10",
      proxyPort: 443,
      proxyScheme: "https",
    });
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_PROXY_PORT: "443",
        CUBESANDBOX_PROXY_SCHEME: "http",
      }),
    ).toThrow("CUBESANDBOX_PROXY_SCHEME 在 production 必须为 https");
  });

  it("未知变量严格失败", () => {
    expect(() =>
      parseSchedulerProcessEnvironment({ ...productionEnvironment(), UNUSED_FLAG: "true" }),
    ).toThrow("UNKNOWN:UNUSED_FLAG");
  });

  it("Scheduler 显式接收轨迹保留所需的共享 S3 凭据", () => {
    const selected = selectSchedulerProcessEnvironment({
      ...productionEnvironment(),
      S3_ENDPOINT: "https://object-storage.invalid",
      S3_ACCESS_KEY_ID: "must-not-enter-scheduler",
      S3_SECRET_ACCESS_KEY: "must-not-enter-scheduler",
    });
    expect(selected).toMatchObject({
      S3_ENDPOINT: "https://object-storage.invalid",
      S3_ACCESS_KEY_ID: "must-not-enter-scheduler",
      S3_SECRET_ACCESS_KEY: "must-not-enter-scheduler",
    });
  });

  it("在启动前拒绝永久配置错误", () => {
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        SCHEDULER_WORKER_ID: "😀".repeat(51),
      }),
    ).toThrow("SCHEDULER_WORKER_ID UTF-8");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_PROXY_SCHEME: "ftp",
      }),
    ).toThrow("CUBESANDBOX_PROXY_SCHEME");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_RUNTIME_ROLE: "Runtime-Owner",
      }),
    ).toThrow("DATABASE_RUNTIME_ROLE 格式无效");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_URL: "postgresql://runtime:credential@database/runtime?sslmode=require",
      }),
    ).toThrow("PRODUCTION_DATABASE_TRANSPORT_INVALID");
    expect(() =>
      parseSchedulerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_API_URL: "http://cube-api.internal",
      }),
    ).toThrow("CUBESANDBOX_API_URL 在 production 必须为无凭据的 HTTPS URL");
  });
});
