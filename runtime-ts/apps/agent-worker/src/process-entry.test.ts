import { readFileSync } from "node:fs";
import * as blobPersistence from "@hoox/persistence/blob";
import { PgSchedulerRetentionHealth } from "@hoox/persistence/maintenance";
import * as postgres from "@hoox/persistence/postgres";
import { externalToolPlatformHosts } from "@hoox/process-runtime";
import {
  PgWorkerDispatchWakeListener,
  PgWorkerTenantAssignments,
} from "@hoox/persistence/run-execution";
import * as sandbox from "@hoox/sandbox";
import { validateExternalHttpsTarget } from "@hoox/tool-router";
import { InternalTrajectoryAttemptRecorder } from "@hoox/trajectory";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as modelWireTrace from "./model-wire-trace.js";
import {
  assembleModelWireTraceIfEnabled,
  createInternalTrajectoryDiagnosticsPort,
  createRuntimeModel,
  createRuntimeModelContextCapability,
  createRuntimeModelProvider,
  parseWorkerProcessEnvironment,
  probeRuntimeModel,
  selectWorkerProcessEnvironment,
  startWorkerLoopAfterDependencyProbes,
  startWorkerProcess,
} from "./process-entry.js";
import { AgentWorkerPollingLoop } from "./production-worker-runtime.js";
import { resolveRuntimeModelProbeConfiguration } from "./runtime-configured-providers.js";

function productionEnvironment(): Record<string, string> {
  return {
    RUNTIME_ENV: "production",
    DATABASE_URL: "postgresql://runtime:credential@database:5432/runtime?sslmode=verify-full",
    DATABASE_RUNTIME_ROLE: "runtime",
    DATABASE_WORKER_COORDINATOR_URL:
      "postgresql://worker_coordinator:credential@database:5432/runtime?sslmode=verify-full",
    DATABASE_WORKER_COORDINATOR_ROLE: "worker_coordinator",
    DATABASE_SCHEMA: "runtime",
    S3_ENDPOINT: "https://object-storage.example.invalid:9000",
    S3_BUCKET: "runtime-artifacts",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "local-access-key",
    S3_SECRET_ACCESS_KEY: "opaque-test-value",
    S3_FORCE_PATH_STYLE: "true",
    CUBESANDBOX_API_URL: "https://sandbox.example.invalid:3000",
    CUBESANDBOX_PROXY_SCHEME: "https",
    CUBESANDBOX_TEMPLATE_ID: "tpl-test",
    CUBESANDBOX_RESOURCE_VOLUME_DRIVER: "runtime-resourcefs",
    MODEL_BASE_URL: "https://model.invalid/v1",
    MODEL_API_KEY: "opaque-model-value",
    MODEL_CREDENTIAL_ENCRYPTION_KEY: "production-model-credential-root-at-least-32-bytes",
    EXTERNAL_TOOL_IDENTITY_ROOT_KEY: "production-external-tool-identity-root-at-least-32-bytes",
    MODEL_ID: "test-model",
    MODEL_SUPPORTS_IMAGES: "false",
    MODEL_CONTEXT_WINDOW: "128000",
    MODEL_MAX_OUTPUT_TOKENS: "16384",
    MODEL_WIRE_TRACE_ENABLED: "false",
    MODEL_WIRE_TRACE_RETENTION_DAYS: "7",
    MODEL_WIRE_TRACE_MAX_BYTES: "1048576",
    AGENT_WORKER_TENANT_ID: "tenant-test-worker",
    AGENT_WORKER_ID: "worker-test",
    AGENT_WORKER_POLL_INTERVAL_MS: "100",
    AGENT_WORKER_DISPATCH_LEASE_MS: "30000",
    AGENT_WORKER_RUN_LEASE_MS: "30000",
    AGENT_WORKER_RUN_TIMEOUT_MS: "43200000",
    PROCESS_SHUTDOWN_TIMEOUT_MS: "15000",
  };
}

describe("Agent Worker 进程入口", () => {
  it("Worker 拒绝管理端主机和别名，保留自身平台主机", async () => {
    const source = {
      ...productionEnvironment(),
      ADMIN_CONTROL_IDENTITY_API_URL: "https://identity.invalid",
      ADMIN_WEB_URL: "https://admin.invalid",
      ADMIN_CONTROL_DATABASE_URL: "postgresql://control:placeholder@control.invalid/runtime",
      SKILL_PUBLISHER_DATABASE_URL: "postgresql://control:placeholder@publisher.invalid/runtime",
      SKILL_PUBLISHER_S3_ENDPOINT: "https://skills.invalid",
    };
    const config = parseWorkerProcessEnvironment(
      selectWorkerProcessEnvironment(source),
      externalToolPlatformHosts(source),
    );
    expect(JSON.stringify(config.externalToolPlatformHosts)).not.toContain("control:placeholder");
    expect(config.externalToolPlatformHosts).toContain("model.invalid");
    for (const host of [
      "identity.invalid",
      "admin.invalid",
      "control.invalid",
      "publisher.invalid",
      "skills.invalid",
    ]) {
      const policy = {
        allowPrivate: true,
        platformHosts: config.externalToolPlatformHosts,
        resolve: async (name: string) => [
          name === host || name === "alias.invalid" ? "10.1.2.3" : "10.1.2.4",
        ],
      };
      for (const target of [host, "alias.invalid"])
        await expect(validateExternalHttpsTarget(`https://${target}`, policy)).rejects.toThrow(
          "EXTERNAL_TARGET_REJECTED",
        );
    }
  });
  it("Cube API 和代理分离时拒绝独立代理节点及其 DNS 别名", async () => {
    const configuration = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      CUBESANDBOX_PROXY_NODE_IP: "10.0.0.9",
      EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES: "true",
    });
    const options = {
      allowPrivate: configuration.externalToolsAllowPrivateAddresses,
      platformHosts: configuration.externalToolPlatformHosts,
      resolve: async (host: string) => (host === "alias.invalid" ? ["10.0.0.9"] : ["10.0.0.8"]),
    };
    for (const host of ["10.0.0.9", "alias.invalid"])
      await expect(validateExternalHttpsTarget(`https://${host}`, options)).rejects.toThrow(
        "EXTERNAL_TARGET_REJECTED",
      );
    await expect(validateExternalHttpsTarget("https://10.0.0.7", options)).resolves.toHaveProperty(
      "address",
      "10.0.0.7",
    );
  });
  it("S3 必填键缺失或值无效时保留诊断，省略条件写入则不设置覆盖", () => {
    const env = productionEnvironment();
    expect(parseWorkerProcessEnvironment(env).objectStorage).not.toHaveProperty("conditionalWrite");
    expect(() =>
      parseWorkerProcessEnvironment({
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
      parseWorkerProcessEnvironment({ ...productionEnvironment(), S3_CONDITIONAL_WRITE: mode })
        .objectStorage.conditionalWrite,
    ).toBe(mode);
  });
  it("拒绝无效 S3 条件写入覆盖", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        S3_CONDITIONAL_WRITE: "invalid-placeholder",
      }),
    ).toThrow("INVALID:S3_CONDITIONAL_WRITE");
  });
  it("Worker OTLP 配置独立启用，凭据配置错误只输出变量名", () => {
    const env = productionEnvironment();
    expect(parseWorkerProcessEnvironment(env).telemetry).toBeUndefined();
    const enabled = {
      ...env,
      OTEL_EXPORT_ENABLED: "true",
      OTEL_EXPORT_ENDPOINT: "https://collector.example.invalid/otlp/",
      OTEL_EXPORT_HEADERS: '{"Authorization":"Bearer replace-me"}',
      OTEL_EXPORT_SAMPLE_RATE: "0.25",
    };
    expect(
      parseWorkerProcessEnvironment(selectWorkerProcessEnvironment(enabled)).telemetry,
    ).toEqual({
      endpoint: "https://collector.example.invalid/otlp",
      headers: { authorization: "Bearer replace-me" },
      sampleRate: 0.25,
      contentEnabled: false,
    });
    for (const [key, value] of [
      ["OTEL_EXPORT_ENDPOINT", "https://collector.example.invalid/?key=secret-placeholder"],
      ["OTEL_EXPORT_HEADERS", '{"Authorization":"secret-placeholder\\n"}'],
      ["OTEL_EXPORT_SAMPLE_RATE", "1.1"],
    ] as const) {
      expect(() => parseWorkerProcessEnvironment({ ...enabled, [key]: value })).toThrow(
        new RegExp(`^环境配置无效：INVALID:${key}$`, "u"),
      );
    }
    expect(() => parseWorkerProcessEnvironment({ ...enabled, OTEL_EXPORT_ENDPOINT: "" })).toThrow(
      "MISSING:OTEL_EXPORT_ENDPOINT",
    );
    expect(
      parseWorkerProcessEnvironment({ ...enabled, OTEL_EXPORT_CONTENT_ENABLED: "true" }).telemetry
        ?.contentEnabled,
    ).toBe(true);
  });

  it("外部工具身份根以 UTF-8 字节计数，不截断也不回显", () => {
    const env = productionEnvironment();
    const root = `${"测".repeat(10)}ab`;
    expect(
      parseWorkerProcessEnvironment({ ...env, EXTERNAL_TOOL_IDENTITY_ROOT_KEY: root })
        .externalToolIdentityRootKey,
    ).toBe(root);
    expect(() =>
      parseWorkerProcessEnvironment({ ...env, EXTERNAL_TOOL_IDENTITY_ROOT_KEY: root.slice(0, -1) }),
    ).toThrow(/^环境配置无效：INVALID:EXTERNAL_TOOL_IDENTITY_ROOT_KEY$/u);
  });

  it("外部工具身份根生产必填，开发可省略且不回退到其他密钥", () => {
    const env = productionEnvironment();
    delete env.EXTERNAL_TOOL_IDENTITY_ROOT_KEY;
    expect(() => parseWorkerProcessEnvironment(env)).toThrow(
      /^环境配置无效：MISSING:EXTERNAL_TOOL_IDENTITY_ROOT_KEY$/u,
    );
    expect(
      parseWorkerProcessEnvironment({
        ...env,
        RUNTIME_ENV: "development",
        DEV_AUTH_ENABLED: "true",
        DEV_AUTH_USER_A_TENANT_ID: env.AGENT_WORKER_TENANT_ID,
      }).externalToolIdentityRootKey,
    ).toBeUndefined();
  });

  it("身份根拒绝示例占位值及与模型凭据或加密根相同的值，只报告变量名", () => {
    const env = productionEnvironment();
    env.MODEL_API_KEY = "test-only-provider-key-with-at-least-32-bytes";
    for (const root of [
      "replace-with-test-only-external-tool-identity-root",
      "<test-only-external-tool-identity-root>",
      env.MODEL_API_KEY,
      env.MODEL_CREDENTIAL_ENCRYPTION_KEY,
    ]) {
      expect(() =>
        parseWorkerProcessEnvironment({ ...env, EXTERNAL_TOOL_IDENTITY_ROOT_KEY: root }),
      ).toThrow(/^环境配置无效：INVALID:EXTERNAL_TOOL_IDENTITY_ROOT_KEY$/u);
    }
  });

  it.each(["../../../../.env.example", "../../../../deploy/production.env.example"])(
    "生产 Worker 拒绝原样复制 %s 中的公开身份根",
    (examplePath) => {
      const source = readFileSync(new URL(examplePath, import.meta.url), "utf8");
      const identityRootKey = /^EXTERNAL_TOOL_IDENTITY_ROOT_KEY=(.+)$/mu.exec(source)?.[1];
      expect(Buffer.byteLength(identityRootKey ?? "", "utf8") >= 32).toBe(true);
      expect(() =>
        parseWorkerProcessEnvironment({
          ...productionEnvironment(),
          EXTERNAL_TOOL_IDENTITY_ROOT_KEY: identityRootKey,
        }),
      ).toThrow(/^环境配置无效：INVALID:EXTERNAL_TOOL_IDENTITY_ROOT_KEY$/u);
    },
  );

  it("私有出站目标默认关闭且只能通过显式布尔配置放行", () => {
    const env = productionEnvironment();
    expect(parseWorkerProcessEnvironment(env).externalToolsAllowPrivateAddresses).toBe(false);
    expect(
      parseWorkerProcessEnvironment({ ...env, EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES: "true" })
        .externalToolsAllowPrivateAddresses,
    ).toBe(true);
    expect(() =>
      parseWorkerProcessEnvironment({ ...env, EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES: "yes" }),
    ).toThrow();
  });

  it("无沙箱和模型供应商时仍能解析基础部署，显式启用的沙箱仍校验完整性", () => {
    const env = productionEnvironment();
    for (const key of Object.keys(env)) {
      if (
        key.startsWith("CUBESANDBOX_") ||
        (key.startsWith("MODEL_") &&
          key !== "MODEL_CREDENTIAL_ENCRYPTION_KEY" &&
          !key.startsWith("MODEL_WIRE_TRACE_"))
      )
        delete env[key];
    }
    expect(
      parseWorkerProcessEnvironment({ ...productionEnvironment(), SANDBOX_ENABLED_PROVIDERS: "" })
        .sandbox,
    ).toMatchObject({
      defaultProviderKey: "cube",
      enabledProviderKeys: ["cube"],
    });
    expect(parseWorkerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "cube",
      enabledProviderKeys: [],
    });
    expect(() =>
      parseWorkerProcessEnvironment({ ...env, SANDBOX_ENABLED_PROVIDERS: "cube" }),
    ).toThrow("CUBESANDBOX_API_URL");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...env,
        SANDBOX_ENABLED_PROVIDERS: "e2b",
        SANDBOX_DEFAULT_PROVIDER: "e2b",
      }),
    ).toThrow("E2B_API_KEY");
    const e2b = parseWorkerProcessEnvironment({
      ...env,
      SANDBOX_ENABLED_PROVIDERS: "e2b",
      SANDBOX_DEFAULT_PROVIDER: "e2b",
      E2B_API_KEY: "placeholder-api-key",
      E2B_TEMPLATE_ID: "placeholder-template",
    });
    expect(e2b.sandbox.enabledProviderKeys).toEqual(["e2b"]);
    expect(e2b.sandbox.apiUrl).toBeUndefined();
  });

  it("没有部署回退模型时允许启动装配，并保留稳定加密根", () => {
    const env = productionEnvironment();
    for (const key of [
      "MODEL_BASE_URL",
      "MODEL_API_KEY",
      "MODEL_ID",
      "MODEL_CONTEXT_WINDOW",
      "MODEL_MAX_OUTPUT_TOKENS",
      "MODEL_SUPPORTS_IMAGES",
    ])
      delete env[key];
    const configuration = parseWorkerProcessEnvironment(env);
    expect(configuration.model.apiKey).toBe("");
    expect(configuration.model.credentialEncryptionKey).toBe(env.MODEL_CREDENTIAL_ENCRYPTION_KEY);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("阿里云按地域独立解析，不依赖其他供应商凭据", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "aliyun",
      SANDBOX_ENABLED_PROVIDERS: "aliyun,e2b",
      E2B_API_KEY: "test-e2b",
      ALIYUN_SANDBOX_API_KEY: "test-only",
      ALIYUN_SANDBOX_REGION: "cn-shanghai",
      E2B_TEMPLATE_ID: "base",
      ALIYUN_SANDBOX_TEMPLATE_ID: "example",
      ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID: "browser",
    };
    expect(parseWorkerProcessEnvironment(env).sandbox.aliyun).toEqual({
      apiKey: "test-only",
      domain: "cn-shanghai.sandbox.aliyuncs.com",
      templateId: "example",
      browserTemplateId: "browser",
      sessionTtlSeconds: 3600,
    });
    const { ALIYUN_SANDBOX_API_KEY: _key, ...missing } = env;
    expect(() => parseWorkerProcessEnvironment(missing)).toThrow("ALIYUN_SANDBOX_API_KEY");
    expect(() =>
      parseWorkerProcessEnvironment({ ...env, ALIYUN_SANDBOX_REGION: "example.invalid" }),
    ).toThrow("地域");
    expect(() =>
      parseWorkerProcessEnvironment({ ...env, ALIYUN_SANDBOX_SESSION_TTL_SECONDS: "299" }),
    ).toThrow("ALIYUN_SANDBOX_SESSION_TTL_SECONDS");
  });

  it("腾讯云 AGS 与 E2B 使用独立配置，缺少 AGS 凭据时失败关闭", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "tencent-ags",
      SANDBOX_ENABLED_PROVIDERS: "e2b,tencent-ags",
      E2B_API_KEY: "test-e2b",
      E2B_TEMPLATE_ID: "base",
      TENCENT_AGS_API_KEY: "test-ags",
      TENCENT_AGS_DOMAIN: "ags.example.invalid",
      TENCENT_AGS_TEMPLATE_ID: "hoox",
    };
    expect(parseWorkerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: ["e2b", "tencent-ags"],
      tencentAgs: { apiKey: "test-ags", domain: "ags.example.invalid" },
      e2b: { apiKey: "test-e2b" },
    });
    const { TENCENT_AGS_API_KEY: _key, ...missingKey } = env;
    expect(() => parseWorkerProcessEnvironment(missingKey)).toThrow("TENCENT_AGS_API_KEY");
    const { TENCENT_AGS_DOMAIN: _domain, ...missingDomain } = env;
    expect(() => parseWorkerProcessEnvironment(missingDomain)).toThrow("TENCENT_AGS_DOMAIN");
  });

  it("腾讯云 AGS 会话 TTL 缺省为 3600 秒，显式值覆盖默认值", () => {
    const env = {
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "tencent-ags",
      SANDBOX_ENABLED_PROVIDERS: "e2b,tencent-ags",
      E2B_API_KEY: "test-e2b",
      E2B_TEMPLATE_ID: "base",
      TENCENT_AGS_API_KEY: "test-ags",
      TENCENT_AGS_DOMAIN: "ags.example.invalid",
      TENCENT_AGS_TEMPLATE_ID: "hoox",
    };
    expect(parseWorkerProcessEnvironment(env).sandbox.tencentAgs?.sessionTtlSeconds).toBe(3600);
    expect(
      parseWorkerProcessEnvironment({ ...env, TENCENT_AGS_SESSION_TTL_SECONDS: "120" }).sandbox
        .tencentAgs?.sessionTtlSeconds,
    ).toBe(120);
  });

  it("Worker 的 CubeSandbox API key 上限保持 4096，超出即失败关闭", () => {
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_API_KEY: "k".repeat(4_096),
      }).sandbox.apiKey,
    ).toHaveLength(4_096);
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_API_KEY: "k".repeat(4_097),
      }),
    ).toThrow("CUBESANDBOX_API_KEY");
  });

  it("CubeSandbox API key 空白值失败关闭，不按匿名配置处理", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_API_KEY: "   ",
      }),
    ).toThrow("CUBESANDBOX_API_KEY");
  });

  it("production 在解析最早边界拒绝继承的 Node TLS/代理覆盖", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      }),
    ).toThrow("PRODUCTION_INHERITED_ENVIRONMENT_FORBIDDEN");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBE_API_KEY: "ambient-attacker-key",
      }),
    ).toThrow("PRODUCTION_INHERITED_ENVIRONMENT_FORBIDDEN");
  });

  it("Worker 投影模型报文配置但不继承其他服务秘密", () => {
    const projected = selectWorkerProcessEnvironment({
      ...productionEnvironment(),
      API_JWT_SIGNING_KEYS: "api-only-secret-canary",
    });
    expect(projected).toMatchObject({
      DATABASE_WORKER_COORDINATOR_URL:
        "postgresql://worker_coordinator:credential@database:5432/runtime?sslmode=verify-full",
      DATABASE_WORKER_COORDINATOR_ROLE: "worker_coordinator",
      MODEL_WIRE_TRACE_ENABLED: "false",
      MODEL_WIRE_TRACE_RETENTION_DAYS: "7",
      MODEL_WIRE_TRACE_MAX_BYTES: "1048576",
    });
    expect(projected.API_JWT_SIGNING_KEYS).toBeUndefined();
    expect(JSON.stringify(projected)).not.toContain("api-only-secret-canary");
  });

  it("部署 Provider 选择由共享 Sandbox 边界决定", () => {
    using select = vi.spyOn(sandbox, "parseSandboxProviderSelection").mockReturnValueOnce({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: [],
    });
    const env = productionEnvironment();

    expect(parseWorkerProcessEnvironment(env).sandbox).toMatchObject({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: [],
    });
    expect(select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ CUBESANDBOX_API_URL: env.CUBESANDBOX_API_URL }),
    );
  });

  it.each([
    [" ", "环境配置无效：INVALID:SANDBOX_ENABLED_PROVIDERS"],
    ["e2b", "SANDBOX_DEFAULT_PROVIDER 必须包含在 SANDBOX_ENABLED_PROVIDERS 中"],
  ])("对非法部署 Provider 列表 %j 保留诊断", (enabled, message) => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        SANDBOX_ENABLED_PROVIDERS: enabled,
      }),
    ).toThrow(message);
  });

  it("显式启用 E2B 时校验默认 Provider、API Key 与模板", () => {
    const configuration = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      SANDBOX_DEFAULT_PROVIDER: "e2b",
      SANDBOX_ENABLED_PROVIDERS: "e2b, cube",
      E2B_API_KEY: "opaque-e2b-test-key",
      E2B_TEMPLATE_ID: "base",
    });
    expect(configuration.sandbox).toMatchObject({
      defaultProviderKey: "e2b",
      enabledProviderKeys: ["e2b", "cube"],
      e2b: {
        apiKey: "opaque-e2b-test-key",
        templateId: "base",
        sessionTtlSeconds: 3_600,
      },
    });
    expect(Object.isFrozen(configuration.sandbox.enabledProviderKeys)).toBe(true);
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        SANDBOX_DEFAULT_PROVIDER: "e2b",
        SANDBOX_ENABLED_PROVIDERS: "cube,e2b",
        E2B_TEMPLATE_ID: "base",
      }),
    ).toThrow("E2B_API_KEY");
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        SANDBOX_DEFAULT_PROVIDER: "e2b",
        SANDBOX_ENABLED_PROVIDERS: "e2b",
        E2B_API_KEY: "opaque-e2b-test-key",
        E2B_TEMPLATE_ID: "base",
        E2B_SESSION_TTL_SECONDS: "1800",
      }).sandbox.e2b,
    ).toMatchObject({ sessionTtlSeconds: 1_800 });
  });

  it("Worker 入口在装配前拒绝 99ms，接受 100ms 轮询间隔", async () => {
    const environment = { ...productionEnvironment(), AGENT_WORKER_POLL_INTERVAL_MS: "99" };
    await expect(startWorkerProcess({ environment })).rejects.toMatchObject({
      name: "EnvironmentConfigurationError",
      issues: [{ code: "INVALID", key: "AGENT_WORKER_POLL_INTERVAL_MS" }],
    });
    expect(
      parseWorkerProcessEnvironment({ ...environment, AGENT_WORKER_POLL_INTERVAL_MS: "100" }).worker
        .pollIntervalMs,
    ).toBe(100);
  });

  it("并发上限从部署配置解析并提供稳定默认值", () => {
    expect(parseWorkerProcessEnvironment(productionEnvironment()).worker).toMatchObject({
      maxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      dispatchClaimBatchSize: 25,
      tenantMaintenanceConcurrency: 4,
      startupConcurrency: 16,
      toolExecutionConcurrency: 16,
      sandboxPrepareConcurrency: 8,
      admission: {
        maxEventLoopDelayP99Ms: 250,
        maxPoolWaitingCount: 32,
      },
    });
    const source = {
      ...productionEnvironment(),
      AGENT_WORKER_MAX_CONCURRENT_RUNS: "200",
      AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT: "3",
      AGENT_WORKER_DISPATCH_CLAIM_BATCH_SIZE: "30",
      AGENT_WORKER_TENANT_MAINTENANCE_CONCURRENCY: "6",
      AGENT_WORKER_STARTUP_CONCURRENCY: "24",
      AGENT_WORKER_TOOL_EXECUTION_CONCURRENCY: "12",
      AGENT_WORKER_SANDBOX_PREPARE_CONCURRENCY: "6",
      AGENT_WORKER_ADMISSION_MAX_RSS_MB: "1024",
      AGENT_WORKER_ADMISSION_MAX_HEAP_MB: "512",
      AGENT_WORKER_ADMISSION_MAX_EVENT_LOOP_P99_MS: "300",
      AGENT_WORKER_ADMISSION_MAX_POOL_WAITERS: "6",
    };
    expect(
      parseWorkerProcessEnvironment(selectWorkerProcessEnvironment(source)).worker,
    ).toMatchObject({
      maxConcurrentRuns: 200,
      userMaxConcurrentRunsPerTenant: 3,
      dispatchClaimBatchSize: 30,
      tenantMaintenanceConcurrency: 6,
      startupConcurrency: 24,
      toolExecutionConcurrency: 12,
      sandboxPrepareConcurrency: 6,
      admission: {
        maxRssBytes: 1024 * 1024 * 1024,
        maxHeapBytes: 512 * 1024 * 1024,
        maxEventLoopDelayP99Ms: 300,
        maxPoolWaitingCount: 6,
      },
    });
  });

  it.each(["0", "201", "1.5", "NaN"])("拒绝非法 Worker 并发上限 %s", (value) => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        AGENT_WORKER_MAX_CONCURRENT_RUNS: value,
      }),
    ).toThrow("AGENT_WORKER_MAX_CONCURRENT_RUNS");
  });

  it.each(["0", "101", "1.5", "NaN"])("拒绝非法单用户并发上限 %s", (value) => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT: value,
      }),
    ).toThrow("AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT");
  });

  it("Thread Context 保留正文和 Compaction 配置", () => {
    expect(parseWorkerProcessEnvironment(productionEnvironment()).threadContext).toEqual({
      inlineBodyMaxBytes: 16 * 1024,
      compaction: {
        enabled: true,
        path: "local",
        softLimitPercent: 80,
        targetPercent: 55,
        recentUserTokens: 4096,
        maxOutputTokens: 16384,
        timeoutMs: 60000,
      },
    });
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        THREAD_CONTEXT_INLINE_BODY_MAX_BYTES: "32768",
        THREAD_CONTEXT_COMPACTION_ENABLED: "true",
        THREAD_CONTEXT_COMPACTION_SOFT_LIMIT_PERCENT: "75",
        THREAD_CONTEXT_COMPACTION_TARGET_PERCENT: "50",
      }).threadContext,
    ).toMatchObject({
      inlineBodyMaxBytes: 32768,
      compaction: expect.objectContaining({
        enabled: true,
        path: "local",
        softLimitPercent: 75,
        targetPercent: 50,
      }),
    });
  });

  it("已退役的 Thread V2 环境键在 Worker 进程选择时被拒绝", () => {
    expect(() =>
      selectWorkerProcessEnvironment({
        ...productionEnvironment(),
        THREAD_CONTEXT_V2_READ_ENABLED: "false",
      }),
    ).toThrow("RETIRED_ENVIRONMENT:THREAD_CONTEXT_V2_READ_ENABLED");
  });

  it("Thread Sandbox reuse 默认开启且策略参数可配置", () => {
    expect(parseWorkerProcessEnvironment(productionEnvironment()).threadSandbox).toEqual({
      reuseEnabled: true,
      sessionTtlSeconds: 43_800,
      pausedRetentionSeconds: 86_400,
      lifecycleTimeoutMs: 90_000,
    });
    expect(parseWorkerProcessEnvironment(productionEnvironment()).worker.runTimeoutMs).toBe(
      43_200_000,
    );
    expect(parseWorkerProcessEnvironment(productionEnvironment()).subagents).toEqual({
      enabled: true,
    });
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        SUBAGENTS_ENABLED: "false",
      }).subagents,
    ).toEqual({ enabled: false });
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_SESSION_TTL_SECONDS: "120",
      }),
    ).toThrow("必须覆盖 AGENT_WORKER_RUN_TIMEOUT_MS 与 Sandbox 收敛窗口");
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        THREAD_SANDBOX_SESSION_REUSE_ENABLED: "true",
        CUBESANDBOX_SESSION_TTL_SECONDS: "86400",
        THREAD_SANDBOX_PAUSED_RETENTION_SECONDS: "1800",
        THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: "120000",
      }).threadSandbox,
    ).toEqual({
      reuseEnabled: true,
      sessionTtlSeconds: 86_400,
      pausedRetentionSeconds: 1_800,
      lifecycleTimeoutMs: 120_000,
    });
  });

  it("Mem0 默认关闭，只允许 development 使用完整独立配置", () => {
    expect(parseWorkerProcessEnvironment(productionEnvironment()).memory).toEqual({
      enabled: false,
    });
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        MEM0_MEMORY_ENABLED: "true",
        MEM0_API_BASE_URL: "https://api.mem0.ai/",
        MEM0_API_KEY: "test-api-key",
        MEM0_SCOPE_HMAC_KEY: "memory-scope-key-at-least-32-bytes",
        MEM0_REQUEST_TIMEOUT_MS: "5000",
      }),
    ).toThrow("只允许 development 启用");
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        RUNTIME_ENV: "development",
        DEV_AUTH_ENABLED: "true",
        DEV_AUTH_USER_A_TENANT_ID: "tenant-test-worker",
        MEM0_MEMORY_ENABLED: "true",
        MEM0_API_BASE_URL: "https://api.mem0.ai/",
        MEM0_API_KEY: "test-api-key",
        MEM0_SCOPE_HMAC_KEY: "memory-scope-key-at-least-32-bytes",
        MEM0_REQUEST_TIMEOUT_MS: "5000",
      }).memory,
    ).toEqual({
      enabled: true,
      baseUrl: "https://api.mem0.ai/",
      apiKey: "test-api-key",
      scopeHmacKey: "memory-scope-key-at-least-32-bytes",
      timeoutMs: 5000,
    });
  });

  it("production 的 PG 角色证明失败时不触达 S3、Cube、模型或消费循环", async () => {
    const databaseFailure = new Error("POSTGRES_RUNTIME_ROLE_UNSAFE");
    const probes = {
      postgres: vi.fn(async () => Promise.reject(databaseFailure)),
      workerCoordinatorPostgres: vi.fn(async () => undefined),
      objectStorage: vi.fn(async () => undefined),
      sandbox: vi.fn(async () => undefined),
      model: vi.fn(async () => undefined),
    };
    const startLoop = vi.fn();
    await expect(
      startWorkerLoopAfterDependencyProbes("production", probes, startLoop),
    ).rejects.toBe(databaseFailure);
    expect(probes.objectStorage).not.toHaveBeenCalled();
    expect(probes.sandbox).not.toHaveBeenCalled();
    expect(probes.model).not.toHaveBeenCalled();
    expect(startLoop).not.toHaveBeenCalled();
  });

  it("Worker Coordinator 必须使用独立角色和独立连接配置", () => {
    const parsed = parseWorkerProcessEnvironment(productionEnvironment());
    expect(parsed.databaseWorkerCoordinatorRole).toBe("worker_coordinator");
    expect(parsed.databaseWorkerCoordinatorUrl).toContain("worker_coordinator");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_WORKER_COORDINATOR_ROLE: "runtime",
      }),
    ).toThrow("必须与 DATABASE_RUNTIME_ROLE 不同");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_WORKER_COORDINATOR_ROLE: "Worker-Coordinator",
      }),
    ).toThrow("DATABASE_WORKER_COORDINATOR_ROLE 格式无效");
  });

  it("生产入口固定使用内建真实装配器，拒绝调用方注入 Fake", async () => {
    const configuration = parseWorkerProcessEnvironment(productionEnvironment());
    expect(configuration.sandbox.templateId).toBe("tpl-test");
    expect(configuration.sandbox).toMatchObject({
      apiUrl: "https://sandbox.example.invalid:3000",
      proxyNodeIp: "sandbox.example.invalid",
      proxyScheme: "https",
    });
    await expect(
      startWorkerProcess({
        environment: productionEnvironment(),
        assembler: {
          assemble: async () => ({
            stopAccepting: async () => undefined,
            resources: [],
            readiness: [],
          }),
        },
      }),
    ).rejects.toThrow("PRODUCTION_ASSEMBLY_UNAVAILABLE:agent-worker");
  });

  it.each([240_000, 0])(
    "production 以 100ms 轮询、开启请求诊断、心跳剩余 %d ms 时均可装配并启动消费",
    async (freshForMs) => {
      using heartbeat = vi
        .spyOn(PgSchedulerRetentionHealth.prototype, "freshForMs")
        .mockResolvedValue(freshForMs);
      using pg = vi.spyOn(postgres, "probePostgres").mockResolvedValue(undefined);
      using storage = vi.spyOn(blobPersistence, "probeS3BlobStore").mockResolvedValue(undefined);
      using wake = vi
        .spyOn(PgWorkerTenantAssignments.prototype, "wake")
        .mockResolvedValue(undefined);
      using listen = vi
        .spyOn(PgWorkerDispatchWakeListener.prototype, "start")
        .mockImplementation(() => undefined);
      using consume = vi
        .spyOn(AgentWorkerPollingLoop.prototype, "start")
        .mockImplementation(() => undefined);
      using capture = vi
        .spyOn(modelWireTrace, "installModelWireFetchInstrumentation")
        .mockImplementation(() => undefined);
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      if (platform === undefined) throw new Error("无法设置生产启动测试平台");
      Object.defineProperty(process, "platform", { ...platform, value: "linux" });
      let service: Awaited<ReturnType<typeof startWorkerProcess>> | undefined;
      try {
        service = await startWorkerProcess({
          environment: { ...productionEnvironment(), MODEL_WIRE_TRACE_ENABLED: "true" },
        });
        expect(heartbeat).toHaveBeenCalledOnce();
        expect(capture).toHaveBeenCalledOnce();
        expect(pg).toHaveBeenCalledTimes(2);
        expect(storage).toHaveBeenCalledOnce();
        expect(wake).toHaveBeenCalledOnce();
        expect(listen).toHaveBeenCalledOnce();
        expect(consume).toHaveBeenCalledOnce();
      } finally {
        Object.defineProperty(process, "platform", platform);
        await service?.close();
      }
    },
  );

  it("development 严格解析并按开关原子装配模型报文诊断", () => {
    const enabled = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      RUNTIME_ENV: "development",
      AGENT_WORKER_TENANT_ID: "tenant-dev-user-a",
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_USER_A_TENANT_ID: "tenant-dev-user-a",
      MODEL_SUPPORTS_IMAGES: "true",
      MODEL_WIRE_TRACE_ENABLED: "true",
      MODEL_WIRE_TRACE_RETENTION_DAYS: "13",
      MODEL_WIRE_TRACE_MAX_BYTES: "4096",
    });
    expect(enabled.model).toMatchObject({
      wireTraceEnabled: true,
      wireTraceRetentionDays: 13,
      wireTraceMaxBytes: 4096,
    });

    const enabledCalls: string[] = [];
    const session = Object.freeze({ kind: "model-wire-session" });
    expect(
      assembleModelWireTraceIfEnabled(enabled.model.wireTraceEnabled, {
        installFetchInstrumentation: () => enabledCalls.push("install"),
        createSession: () => {
          enabledCalls.push("create");
          return session;
        },
      }),
    ).toBe(session);
    expect(enabledCalls).toEqual(["install", "create"]);

    const disabled = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      RUNTIME_ENV: "development",
      AGENT_WORKER_TENANT_ID: "tenant-dev-user-a",
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_USER_A_TENANT_ID: "tenant-dev-user-a",
      MODEL_WIRE_TRACE_ENABLED: "false",
    });
    const installDisabled = vi.fn();
    const createDisabled = vi.fn();
    expect(
      assembleModelWireTraceIfEnabled(disabled.model.wireTraceEnabled, {
        installFetchInstrumentation: installDisabled,
        createSession: createDisabled,
      }),
    ).toBeUndefined();
    expect(installDisabled).not.toHaveBeenCalled();
    expect(createDisabled).not.toHaveBeenCalled();
  });

  it("Worker 数据面默认与 CubeAPI 同机，显式 Proxy 配置仍优先", () => {
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_PROXY_NODE_IP: "10.0.0.8",
        CUBESANDBOX_PROXY_PORT: "8443",
        CUBESANDBOX_PROXY_SCHEME: "https",
      }).sandbox,
    ).toMatchObject({
      proxyNodeIp: "10.0.0.8",
      proxyPort: 8443,
      proxyScheme: "https",
    });
  });

  it("Worker 只显式配置 Proxy 端口时保留节点推导并按 443 选择 https", () => {
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        CUBESANDBOX_PROXY_PORT: "443",
      }).sandbox,
    ).toMatchObject({
      proxyNodeIp: "sandbox.example.invalid",
      proxyPort: 443,
      proxyScheme: "https",
    });
  });

  it("production 按键报告全部已提供的开发身份配置，包括空字符串", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DEV_AUTH_USER_B_TENANT_ID: "example-tenant",
        DEV_AUTH_USER_A_ID: "",
        DEV_AUTH_ENABLED: "false",
      }),
    ).toThrow(
      "环境配置无效：FORBIDDEN_IN_PRODUCTION:DEV_AUTH_ENABLED,FORBIDDEN_IN_PRODUCTION:DEV_AUTH_USER_A_ID,FORBIDDEN_IN_PRODUCTION:DEV_AUTH_USER_B_TENANT_ID",
    );
  });

  it("production 拒绝任何 development 身份变量，即使值为 false 或并未被 Worker 使用", () => {
    expect(() =>
      parseWorkerProcessEnvironment({ ...productionEnvironment(), DEV_AUTH_ENABLED: "false" }),
    ).toThrow("FORBIDDEN_IN_PRODUCTION:DEV_AUTH_ENABLED");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DEV_AUTH_USER_B_ID: "copied-development-fixture",
      }),
    ).toThrow("FORBIDDEN_IN_PRODUCTION:DEV_AUTH_USER_B_ID");
  });

  it("production 在连接外部凭据端点前拒绝明文传输", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        MODEL_BASE_URL: "http://model.internal/v1",
      }),
    ).toThrow("MODEL_BASE_URL 在 production 必须为无凭据的 HTTPS URL");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        S3_ENDPOINT: "http://object-storage.internal:9000",
      }),
    ).toThrow("S3_ENDPOINT 在 production 必须为无凭据的 HTTPS URL");
    const keylessPlaintextCube: Record<string, string> = {
      ...productionEnvironment(),
      CUBESANDBOX_API_URL: "http://sandbox.internal",
    };
    expect(() => parseWorkerProcessEnvironment(keylessPlaintextCube)).toThrow(
      "CUBESANDBOX_API_URL 在 production 必须为无凭据的 HTTPS URL",
    );
    const missingProxyTls = productionEnvironment();
    delete missingProxyTls.CUBESANDBOX_PROXY_SCHEME;
    expect(() => parseWorkerProcessEnvironment(missingProxyTls)).toThrow(
      "CUBESANDBOX_PROXY_SCHEME 在 production 必须为 https",
    );
  });

  it("部署 Worker tenant 与数据库运行角色在解析期均受严格格式限制", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        AGENT_WORKER_TENANT_ID: "not a tenant",
      }),
    ).toThrow("ID 格式无效");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_RUNTIME_ROLE: "Runtime-Owner",
      }),
    ).toThrow("DATABASE_RUNTIME_ROLE 格式无效");
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        DATABASE_URL: "postgresql://runtime:credential@database/runtime?sslmode=disable",
      }),
    ).toThrow("PRODUCTION_DATABASE_TRANSPORT_INVALID");
  });

  it("缺少模型依赖时在装配前失败且不泄漏其他秘密", () => {
    const source = productionEnvironment();
    const secret = source.S3_SECRET_ACCESS_KEY;
    delete source.MODEL_API_KEY;
    try {
      parseWorkerProcessEnvironment(source);
      expect.fail("应当拒绝缺失的模型密钥");
    } catch (error) {
      expect(String(error)).toContain("MISSING:MODEL_API_KEY");
      expect(String(error)).not.toContain(secret);
    }
  });

  it("模型预算元数据是严格必填配置", () => {
    const source = productionEnvironment();
    delete source.MODEL_CONTEXT_WINDOW;
    expect(() => parseWorkerProcessEnvironment(source)).toThrow("MISSING:MODEL_CONTEXT_WINDOW");
  });

  it("模型最大输出预算不能超过上下文窗口", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        MODEL_CONTEXT_WINDOW: "4096",
        MODEL_MAX_OUTPUT_TOKENS: "4097",
      }),
    ).toThrow("MODEL_MAX_OUTPUT_TOKENS 不能大于 MODEL_CONTEXT_WINDOW");
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        MODEL_CONTEXT_WINDOW: "4096",
        MODEL_MAX_OUTPUT_TOKENS: "4096",
      }).model,
    ).toMatchObject({ contextWindow: 4096, maxOutputTokens: 4096 });
  });

  it("开发 Worker 强制消费 dev-user-a 的同一租户", () => {
    const source = {
      ...productionEnvironment(),
      RUNTIME_ENV: "development",
      AGENT_WORKER_TENANT_ID: "tenant-dev-user-a",
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_USER_A_TENANT_ID: "tenant-dev-user-a",
    };
    expect(parseWorkerProcessEnvironment(source).development?.userATenantId).toBe(
      "tenant-dev-user-a",
    );
    expect(() =>
      parseWorkerProcessEnvironment({ ...source, AGENT_WORKER_TENANT_ID: "other-tenant" }),
    ).toThrow("AGENT_WORKER_TENANT_ID 必须与 DEV_AUTH_USER_A_TENANT_ID 一致");
  });

  it("开发模型装配固定使用 Chat Completions 且保留显式预算", async () => {
    const configuration = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      RUNTIME_ENV: "development",
      AGENT_WORKER_TENANT_ID: "tenant-dev-user-a",
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_USER_A_TENANT_ID: "tenant-dev-user-a",
      MODEL_SUPPORTS_IMAGES: "true",
    });

    const { model } = await createRuntimeModel(configuration.model);

    expect(model).toMatchObject({
      api: "openai-completions",
      id: configuration.model.modelId,
      contextWindow: configuration.model.contextWindow,
      maxTokens: configuration.model.maxOutputTokens,
      input: ["text", "image"],
    });
    expect(JSON.stringify(model)).not.toContain(configuration.model.apiKey);
  });

  it("Pi Provider 只注册启用模型并选择显式默认模型", async () => {
    const { modelRuntime, model } = await createRuntimeModelProvider({
      displayName: "主模型供应商",
      protocol: "openai-completions",
      baseUrl: "https://model.example.com/v1",
      apiKey: "deployment-secret",
      defaultModelId: "model-b",
      models: [
        {
          id: "model-a",
          name: "Model A",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 64_000,
          maxTokens: 4_096,
        },
        {
          id: "model-b",
          name: "Model B",
          enabled: true,
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
        {
          id: "model-disabled",
          name: "Disabled",
          enabled: false,
          reasoning: false,
          input: ["text"],
          contextWindow: 32_000,
          maxTokens: 2_048,
        },
      ],
    });

    expect(model.id).toBe("model-b");
    expect(model.reasoning).toBe(true);
    expect(modelRuntime.getProvider("runtime-model-provider")?.name).toBe("主模型供应商");
    expect(modelRuntime.getProviders().map((provider) => provider.id)).toEqual([
      "runtime-model-provider",
    ]);
    expect(modelRuntime.getModels().map((candidate) => candidate.id)).toEqual([
      "model-a",
      "model-b",
    ]);
    expect((await modelRuntime.getAuth(model))?.auth.apiKey === "deployment-secret").toBe(true);
    expect(JSON.stringify(model).includes("deployment-secret")).toBe(false);
    expect(
      modelRuntime.getModels("runtime-model-provider").map((candidate) => candidate.id),
    ).toEqual(["model-a", "model-b"]);
  });

  it("未知模型自动绑定 new-api 估算器，不阻断 Worker 模型上下文装配", async () => {
    const { modelRuntime, model } = await createRuntimeModelProvider({
      displayName: "自定义模型供应商",
      protocol: "openai-completions",
      baseUrl: "https://model.example.com/v1",
      apiKey: "deployment-secret",
      defaultModelId: "vendor-custom-chat",
      models: [
        {
          id: "vendor-custom-chat",
          name: "Vendor Custom Chat",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 64_000,
          maxTokens: 4_096,
        },
      ],
    });

    await expect(createRuntimeModelContextCapability(modelRuntime, model)).resolves.toMatchObject({
      descriptor: { modelId: "vendor-custom-chat" },
      tokenizer: {
        strategy: "estimated",
        modelFamily: "openai",
        identity: "new-api-token-estimator:openai-v1",
      },
    });
  });

  it("DeepSeek V4 当前目录值可组装，并只为 exact Flash 注入 Pi 兼容配置", async () => {
    const { modelRuntime, model } = await createRuntimeModelProvider({
      providerKey: "deepseek",
      displayName: "DeepSeek",
      protocol: "openai-completions",
      baseUrl: "https://model.example.com/v1",
      apiKey: "deployment-secret",
      defaultModelId: "deepseek-v4-flash-vision-exp",
      models: [
        {
          id: "deepseek-v4-flash",
          name: "DeepSeek V4 Flash",
          enabled: true,
          reasoning: true,
          input: ["text"],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
        },
        {
          id: "deepseek-v4-flash-vision-exp",
          name: "DeepSeek V4 Flash Vision Exp",
          enabled: true,
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
        },
      ],
    });

    expect(model.id).toBe("deepseek-v4-flash-vision-exp");
    expect(modelRuntime.getModel("deepseek", "deepseek-v4-flash")).toMatchObject({
      id: "deepseek-v4-flash",
      reasoning: true,
      input: ["text"],
      contextWindow: 1_000_000,
      maxTokens: 384_000,
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: "deepseek",
      },
    });
  });

  it.each([200, 401])("启动只探测 active 模型，HTTP %i 时不使用过期 fallback", async (status) => {
    const deployment = parseWorkerProcessEnvironment(productionEnvironment()).model;
    const activeBaseUrl = "https://active.example.invalid/v1";
    const fetchSpy = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const startLoop = vi.fn();
    const modelProbe = async () =>
      probeRuntimeModel(
        await resolveRuntimeModelProbeConfiguration(deployment, {
          resolveActiveModelConfiguration: async () => ({
            apiKey: "active-test-key",
            configuration: {
              providerKey: "active",
              displayName: "当前模型",
              protocol: "openai-completions",
              baseUrl: activeBaseUrl,
              credentialConfigured: true,
              defaultModelId: "active-model",
              models: [
                {
                  id: "active-model",
                  name: "当前模型",
                  enabled: true,
                  reasoning: false,
                  input: ["text"],
                  contextWindow: 128_000,
                  maxTokens: 8192,
                },
              ],
            },
          }),
        }),
        "development",
      );
    const startup = startWorkerLoopAfterDependencyProbes(
      "development",
      {
        postgres: async () => undefined,
        workerCoordinatorPostgres: async () => undefined,
        objectStorage: async () => undefined,
        sandbox: async () => undefined,
        model: modelProbe,
      },
      startLoop,
    );
    if (status === 200) {
      await expect(startup).resolves.toBeUndefined();
      expect(startLoop).toHaveBeenCalledOnce();
    } else {
      await expect(startup).rejects.toThrow("模型连接测试失败：HTTP 401");
      expect(startLoop).not.toHaveBeenCalled();
    }
    expect(fetchSpy).toHaveBeenCalledOnce();
    const requestUrl = fetchSpy.mock.calls[0]?.[0];
    expect(String(requestUrl)).toBe(`${activeBaseUrl}/chat/completions`);
  });

  it("开发预检使用实际模型生成接口", async () => {
    const model = parseWorkerProcessEnvironment({
      ...productionEnvironment(),
      RUNTIME_ENV: "development",
      AGENT_WORKER_TENANT_ID: "tenant-dev-user-a",
      DEV_AUTH_ENABLED: "true",
      DEV_AUTH_USER_A_TENANT_ID: "tenant-dev-user-a",
    }).model;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] })),
        ),
    );
    await expect(probeRuntimeModel(model, "development")).resolves.toBeUndefined();
  });

  it("生产预检不要求供应商提供非标准模型元数据", async () => {
    const model = parseWorkerProcessEnvironment(productionEnvironment()).model;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] })),
        ),
    );
    await expect(probeRuntimeModel(model, "production")).resolves.toBeUndefined();
  });
});
describe("个人历史目录配置", () => {
  it("默认关闭挂载并使用上海时区，显式配置会进入 Worker", () => {
    expect(parseWorkerProcessEnvironment(productionEnvironment())).toMatchObject({
      historyFilesystemEnabled: false,
      historyDirectoryTimeZone: "Asia/Shanghai",
    });
    expect(
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        HISTORY_FILESYSTEM_ENABLED: "true",
        HISTORY_DIRECTORY_TIME_ZONE: "America/Los_Angeles",
      }),
    ).toMatchObject({
      historyFilesystemEnabled: true,
      historyDirectoryTimeZone: "America/Los_Angeles",
    });
  });

  it("拒绝无效历史目录时区", () => {
    expect(() =>
      parseWorkerProcessEnvironment({
        ...productionEnvironment(),
        HISTORY_DIRECTORY_TIME_ZONE: "Mars/Base",
      }),
    ).toThrow("HISTORY_DIRECTORY_TIME_ZONE 无效");
  });
});

describe("运行轨迹持久化端口装配", () => {
  const trajectoryContext = {
    tenantId: "tenant_a",
    threadId: "thread_a",
    runId: "run_a",
    attemptId: "attempt_a",
  } as const;

  it("开发本地镜像遇到只读文件系统（EROFS）时不污染权威轨迹写入，且仅告警一次后跳过后续镜像", async () => {
    const authoritativePersist = vi.fn(async () => undefined);
    const localMirrorPersist = vi.fn(async () => {
      throw Object.assign(new Error("EROFS: read-only file system"), { code: "EROFS" });
    });
    const logError = vi.fn();
    const logWarn = vi.fn();

    const port = createInternalTrajectoryDiagnosticsPort({
      authoritative: { persist: authoritativePersist },
      localMirror: { persist: localMirrorPersist },
      initialSecrets: ["initial-secret", ""],
      logError,
      logWarn,
    });
    port.addKnownSecrets(["dynamic-secret", ""]);
    expect(port.knownSecrets).toEqual(["initial-secret", "dynamic-secret"]);

    const recorder = new InternalTrajectoryAttemptRecorder(trajectoryContext, port);
    recorder.record("runtime", "session_created", { type: "session_created" });
    recorder.record("pi", "turn_start", { type: "turn_start" });
    await recorder.drain();

    expect(authoritativePersist).toHaveBeenCalledTimes(2);
    expect(localMirrorPersist).toHaveBeenCalledTimes(1);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logError).not.toHaveBeenCalled();
  });

  it("本地镜像出现瞬时错误时保持 best-effort 且不永久关闭本地镜像", async () => {
    const authoritativePersist = vi.fn(async () => undefined);
    const localMirrorPersist = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("temporary mirror error"))
      .mockResolvedValue(undefined);
    const logError = vi.fn();
    const logWarn = vi.fn();

    const port = createInternalTrajectoryDiagnosticsPort({
      authoritative: { persist: authoritativePersist },
      localMirror: { persist: localMirrorPersist },
      logError,
      logWarn,
    });
    const recorder = new InternalTrajectoryAttemptRecorder(trajectoryContext, port);
    recorder.record("pi", "turn_start", { type: "turn_start" });
    recorder.record("pi", "turn_end", { type: "turn_end" });
    await recorder.drain();

    expect(authoritativePersist).toHaveBeenCalledTimes(2);
    expect(localMirrorPersist).toHaveBeenCalledTimes(2);
    expect(logWarn).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it("权威存储失败时记录固定脱敏原因类别，不泄露原始错误消息或凭据", async () => {
    const authoritativePersist = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new postgres.PersistenceError("UNAVAILABLE", "pg-secret-canary-must-not-leak"),
      )
      .mockRejectedValueOnce(
        new blobPersistence.BlobStoreError("BLOB_PROVIDER_ERROR", "s3-secret-canary-must-not-leak"),
      )
      .mockRejectedValueOnce(new Error("unexpected-secret-canary-must-not-leak"))
      .mockResolvedValue(undefined);
    const logError = vi.fn();

    const port = createInternalTrajectoryDiagnosticsPort({
      authoritative: { persist: authoritativePersist },
      logError,
    });
    const recorder = new InternalTrajectoryAttemptRecorder(trajectoryContext, port);
    recorder.record("pi", "event_1", {});
    recorder.record("pi", "event_2", {});
    recorder.record("pi", "event_3", {});
    await recorder.drain();
    expect(logError).not.toHaveBeenCalled();
    await port.drain();

    expect(logError).toHaveBeenCalledExactlyOnceWith("运行轨迹事件写入失败", {
      attemptId: "attempt_a",
      count: 3,
      firstSequence: 1,
      lastSequence: 3,
      reasons: {
        "persistence:UNAVAILABLE": 1,
        "blob:BLOB_PROVIDER_ERROR": 1,
        unexpected_error: 1,
      },
    });
    expect(JSON.stringify(logError.mock.calls)).not.toContain("secret-canary");
  });

  it("能区分写入超时（deadline_exceeded）与队列溢出（queue_overflow）失败原因", async () => {
    const logError = vi.fn();
    const port = createInternalTrajectoryDiagnosticsPort({
      authoritative: {
        persist: vi.fn(
          () =>
            new Promise<void>(() => {
              // 故意不结束，触发写入截止时间取消与后续事件队列溢出。
            }),
        ),
      },
      logError,
      failureLogWindowMs: 100,
    });
    const recorder = new InternalTrajectoryAttemptRecorder(trajectoryContext, port, undefined, {
      queueLimit: 1,
      writeDeadlineMs: 15,
    });
    recorder.record("pi", "turn_start", {});
    recorder.record("pi", "turn_end", {});
    await recorder.drain();

    await vi.waitFor(() => expect(logError).toHaveBeenCalled());
    expect(logError.mock.calls[0]?.[1]).toMatchObject({
      attemptId: "attempt_a",
      firstSequence: 1,
      reasons: { queue_overflow: 1, deadline_exceeded: expect.any(Number) },
    });
  });
});
