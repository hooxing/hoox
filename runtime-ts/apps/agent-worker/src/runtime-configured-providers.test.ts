import type {
  RunCompactionSettings,
  RuntimeControlConfigurationSnapshot,
} from "@hoox/admin-control";
import type { Mem0PlatformMemoryProvider } from "@hoox/memory";
import type { AgentSessionFactoryPort } from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  resolveRuntimeModelProbeConfiguration,
  RuntimeConfiguredMemoryProvider,
  RuntimeConfiguredSessionFactory,
} from "./runtime-configured-providers.js";

import { fakeAgentSnapshot } from "./testing/agent-snapshot.js";

function snapshot(revision: number, maxTokens = 8192): RuntimeControlConfigurationSnapshot {
  return {
    generation: revision,
    modelApiKey: "managed-model-key",
    model: {
      revision,
      versionToken: 1,
      status: "active",
      probeStatus: "healthy",
      createdBy: "user_admin",
      createdAt: "2026-08-19T00:00:00.000Z",
      updatedAt: "2026-08-19T00:00:00.000Z",
      configuration: {
        providerKey: "main",
        displayName: "主模型",
        protocol: "openai-completions",
        baseUrl: "https://model.example.com/v1",
        credentialConfigured: true,
        defaultModelId: `model-${revision}`,
        models: [
          {
            id: `model-${revision}`,
            name: `Model ${revision}`,
            enabled: true,
            reasoning: false,
            input: ["text"],
            contextWindow: 128_000,
            maxTokens,
          },
        ],
      },
    },
  };
}

function toolModeSnapshot(toolCallingMode?: "native" | "ptc"): RuntimeControlConfigurationSnapshot {
  return {
    ...snapshot(2),
    runtimeSettings: {
      revision: 1,
      versionToken: 1,
      status: "active",
      probeStatus: "healthy",
      createdBy: "user_admin",
      createdAt: "2026-08-19T00:00:00.000Z",
      updatedAt: "2026-08-19T00:00:00.000Z",
      configuration: {
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 4096,
        compactionTimeoutMs: 60_000,
        ...(toolCallingMode === undefined ? {} : { toolCallingMode }),
      },
    },
  };
}

function memorySnapshot(enabled: boolean): RuntimeControlConfigurationSnapshot {
  return {
    ...snapshot(3),
    memory: {
      revision: 2,
      versionToken: 1,
      status: "active",
      probeStatus: "healthy",
      createdBy: "user_admin",
      createdAt: "2026-08-19T00:00:00.000Z",
      updatedAt: "2026-08-19T00:00:00.000Z",
      configuration: {
        providerKey: "memory",
        displayName: "长期记忆",
        providerKind: "mem0",
        baseUrl: "https://memory.example.com/",
        apiSecretRef: "deployment:memory-api",
        scopeSecretRef: "deployment:memory-scope",
        requestTimeoutMs: 5_000,
        enabled,
      },
    },
  };
}

function createInput(runId: string): Parameters<AgentSessionFactoryPort["create"]>[0] {
  return {
    agentSnapshot: fakeAgentSnapshot(),
    scope: { tenantId: "tenant-a", threadId: "thread-a", runId },
  } as Parameters<AgentSessionFactoryPort["create"]>[0];
}

describe("Run 固定运行配置", () => {
  const deploymentSettings: RunCompactionSettings = {
    softLimitPercent: 80,
    targetPercent: 55,
    recentUserTokens: 4096,
    maxOutputTokens: 4096,
    timeoutMs: 60_000,
  };

  it("部署模型也先固定压缩参数，同一模型和最终参数只装配一次", async () => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const configured = { create: vi.fn(async () => session) };
    const resolveForRun = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(snapshot(2))
      .mockResolvedValue(snapshot(2));
    const build = vi.fn(async () => configured);
    const resolveCompaction = vi.fn(async () => deploymentSettings);
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun },
      { resolveForRun: resolveCompaction },
      deploymentSettings,
      8192,
      build,
    );

    await factory.create(createInput("run-fallback"));
    await factory.create(createInput("run-a"));
    await factory.create(createInput("run-b"));

    expect(resolveCompaction).toHaveBeenCalledTimes(3);
    expect(resolveCompaction).toHaveBeenNthCalledWith(1, {
      tenantId: "tenant-a",
      runId: "run-fallback",
      deploymentSettings,
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenNthCalledWith(1, undefined, deploymentSettings, {
      toolCallingMode: "native",
    });
    expect(configured.create).toHaveBeenCalledTimes(3);
  });

  function pinnedInput(runId: string, modelId: string) {
    return {
      ...createInput(runId),
      agentSnapshot: fakeAgentSnapshot({
        model: { mode: "pinned", providerKey: "main", providerRevision: 2, modelId },
      }),
    };
  }

  it("同一 Provider Revision 的不同固定模型不会共用 Session 工厂", async () => {
    const original = snapshot(2).model;
    const modelA = original?.configuration.models[0];
    if (!original || !modelA) throw new Error("测试缺少模型配置");
    const configuration = {
      ...original.configuration,
      models: [modelA, { ...modelA, id: "other" }],
    };
    const forModel = (modelId: string) => ({
      ...snapshot(2),
      model: { ...original, configuration: { ...configuration, defaultModelId: modelId } },
    });
    const resolveForRun = vi
      .fn()
      .mockResolvedValueOnce(forModel(modelA.id))
      .mockResolvedValueOnce(forModel("other"))
      .mockResolvedValueOnce(forModel(modelA.id));
    const build = vi.fn(async () => ({
      create: vi.fn(async () => ({}) as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>),
    }));
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun },
      { resolveForRun: async () => deploymentSettings },
      deploymentSettings,
      8192,
      build,
    );
    await factory.create(pinnedInput("run-a", modelA.id));
    await factory.create(pinnedInput("run-b", "other"));
    await factory.create(pinnedInput("run-a", modelA.id));
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls).toMatchObject([
      [
        { model: { configuration: { defaultModelId: modelA.id } } },
        deploymentSettings,
        { toolCallingMode: "native" },
      ],
      [
        { model: { configuration: { defaultModelId: "other" } } },
        deploymentSettings,
        { toolCallingMode: "native" },
      ],
    ]);
  });

  it.each([
    { name: "部署模型", value: undefined },
    { name: "不同 Revision", value: snapshot(1) },
    { name: "相同 Revision 的其他模型", value: snapshot(2) },
    {
      name: "没有凭据",
      value: { ...snapshot(2), modelApiKey: "" },
    },
  ])("固定模型不回退到$name", async ({ value }) => {
    const build = vi.fn();
    const resolveCompaction = vi.fn();
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun: async () => value },
      { resolveForRun: resolveCompaction },
      deploymentSettings,
      8192,
      build,
    );
    const modelId = value?.modelApiKey === "" ? "model-2" : "requested";
    await expect(factory.create(pinnedInput("run-missing", modelId))).rejects.toThrow(
      "PINNED_MODEL_CONFIGURATION_UNAVAILABLE",
    );
    expect(resolveCompaction).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it("同一模型恢复不同压缩快照时不复用错误的 Session 工厂", async () => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const first = { ...deploymentSettings, maxOutputTokens: 2048 };
    const second = { ...deploymentSettings, targetPercent: 60 };
    const build = vi.fn(async () => ({ create: async () => session }));
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun: async () => snapshot(2) },
      {
        resolveForRun: vi
          .fn()
          .mockResolvedValueOnce(first)
          .mockResolvedValueOnce(second)
          .mockResolvedValueOnce(first),
      },
      deploymentSettings,
      8192,
      build,
    );
    await factory.create(createInput("run-first"));
    await factory.create(createInput("run-second"));
    await factory.create(createInput("run-first"));
    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenNthCalledWith(1, snapshot(2), first, { toolCallingMode: "native" });
    expect(build).toHaveBeenNthCalledWith(2, snapshot(2), second, { toolCallingMode: "native" });
  });

  it("相同模型与压缩参数在 native 和 PTC 模式分别缓存，回到原模式复用原工厂", async () => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const native = toolModeSnapshot("native");
    const ptc = toolModeSnapshot("ptc");
    const nativeFactory = { create: vi.fn(async () => session) };
    const ptcFactory = { create: vi.fn(async () => session) };
    const build = vi.fn(async (configuration: RuntimeControlConfigurationSnapshot | undefined) =>
      configuration?.runtimeSettings?.configuration.toolCallingMode === "ptc"
        ? ptcFactory
        : nativeFactory,
    );
    const factory = new RuntimeConfiguredSessionFactory(
      {
        resolveForRun: vi
          .fn()
          .mockResolvedValueOnce(native)
          .mockResolvedValueOnce(ptc)
          .mockResolvedValueOnce(native)
          .mockResolvedValueOnce(ptc),
      },
      { resolveForRun: async () => deploymentSettings },
      deploymentSettings,
      8192,
      build,
    );
    const inputs = ["run-native-a", "run-ptc-a", "run-native-b", "run-ptc-b"].map(createInput);
    for (const input of inputs) await factory.create(input);

    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenNthCalledWith(1, native, deploymentSettings, {
      toolCallingMode: "native",
    });
    expect(build).toHaveBeenNthCalledWith(2, ptc, deploymentSettings, { toolCallingMode: "ptc" });
    expect(nativeFactory.create.mock.calls).toEqual([[inputs[0]], [inputs[2]]]);
    expect(ptcFactory.create.mock.calls).toEqual([[inputs[1]], [inputs[3]]]);
  });

  it.each([
    { name: "旧快照没有运行设置", legacy: snapshot(2) },
    { name: "旧运行设置没有 toolCallingMode", legacy: toolModeSnapshot() },
  ])("$name 时与显式 native 共用缓存，不与 PTC 共用", async ({ legacy }) => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const native = toolModeSnapshot("native");
    const ptc = toolModeSnapshot("ptc");
    const build = vi.fn(async () => ({ create: async () => session }));
    const factory = new RuntimeConfiguredSessionFactory(
      {
        resolveForRun: vi
          .fn()
          .mockResolvedValueOnce(legacy)
          .mockResolvedValueOnce(native)
          .mockResolvedValueOnce(ptc)
          .mockResolvedValueOnce(legacy),
      },
      { resolveForRun: async () => deploymentSettings },
      deploymentSettings,
      8192,
      build,
    );
    for (const run of ["run-legacy", "run-native", "run-ptc", "run-legacy-resume"])
      await factory.create(createInput(run));

    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenNthCalledWith(1, legacy, deploymentSettings, {
      toolCallingMode: "native",
    });
    expect(build).toHaveBeenNthCalledWith(2, ptc, deploymentSettings, { toolCallingMode: "ptc" });
  });

  it("显式 Agent 内置工具名单取平台上限与实际工具目录的交集", async () => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const platform = toolModeSnapshot("native");
    if (platform.runtimeSettings === undefined) throw new Error("测试缺少平台运行设置");
    const build = vi.fn<ConstructorParameters<typeof RuntimeConfiguredSessionFactory>[4]>(
      async () => ({ create: async () => session }),
    );
    const store = {
      resolveForRun: async () =>
        ({
          ...platform,
          runtimeSettings: {
            ...platform.runtimeSettings,
            configuration: {
              ...platform.runtimeSettings?.configuration,
              enabledTools: ["read", "write"],
            },
          },
        }) as RuntimeControlConfigurationSnapshot,
    };
    const factory = new RuntimeConfiguredSessionFactory(
      store,
      { resolveForRun: async () => deploymentSettings },
      deploymentSettings,
      8192,
      build,
    );
    const configured = fakeAgentSnapshot({
      tools: {
        mode: "configured",
        toolCallingMode: "ptc",
        builtinTools: ["exec_command", "read", "not_a_runtime_tool"],
        externalTools: [],
        clientTools: [],
      },
    });
    await factory.create({ ...createInput("run-agent-configured"), agentSnapshot: configured });
    await factory.create(createInput("run-agent-platform-default"));
    expect(build.mock.calls.map(([, , tools]) => tools)).toEqual([
      { toolCallingMode: "ptc", enabledTools: ["read"] },
      { toolCallingMode: "native", enabledTools: ["read", "write"] },
    ]);
  });

  it("新 Run 按固定模型裁剪预算，恢复时保持仓储已保存的实际预算", async () => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    const modelSnapshot = snapshot(4);
    const build = vi.fn(async () => ({ create: async () => session }));
    const saved = { ...deploymentSettings, maxOutputTokens: 2048 };
    const resolveCompaction = vi.fn(async () => saved);
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun: async () => modelSnapshot },
      { resolveForRun: resolveCompaction },
      { ...deploymentSettings, maxOutputTokens: 16_384 },
      32_768,
      build,
    );
    await factory.create(createInput("run-resume"));
    expect(resolveCompaction).toHaveBeenCalledWith({
      tenantId: "tenant-a",
      runId: "run-resume",
      deploymentSettings: { ...deploymentSettings, maxOutputTokens: 8192 },
    });
    expect(build).toHaveBeenCalledWith(modelSnapshot, saved, { toolCallingMode: "native" });
  });

  it.each([
    { name: "重启后部署模型上限降低", restoredModel: undefined },
    { name: "部署回退 Run 接入较小托管模型", restoredModel: snapshot(5, 2048) },
  ])("$name 时仅裁剪执行预算，保留原快照和其余四项参数", async ({ restoredModel }) => {
    const session = { dispose() {} } as Awaited<ReturnType<AgentSessionFactoryPort["create"]>>;
    let saved: RunCompactionSettings | undefined;
    const store = {
      resolveForRun: async (input: { readonly deploymentSettings: RunCompactionSettings }) => {
        saved ??= Object.freeze({ ...input.deploymentSettings });
        return saved;
      },
    };
    const originalBuild = vi.fn(async () => ({ create: async () => session }));
    await new RuntimeConfiguredSessionFactory(
      { resolveForRun: async () => undefined },
      store,
      deploymentSettings,
      8192,
      originalBuild,
    ).create(createInput("run-fallback-resume"));
    expect(originalBuild).toHaveBeenCalledWith(undefined, deploymentSettings, {
      toolCallingMode: "native",
    });

    const restoredBuild = vi.fn(async () => ({ create: async () => session }));
    await new RuntimeConfiguredSessionFactory(
      { resolveForRun: async () => restoredModel },
      store,
      {
        softLimitPercent: 90,
        targetPercent: 60,
        recentUserTokens: 512,
        maxOutputTokens: 16_384,
        timeoutMs: 3000,
      },
      2048,
      restoredBuild,
    ).create(createInput("run-fallback-resume"));
    expect(saved).toEqual(deploymentSettings);
    expect(restoredBuild).toHaveBeenCalledWith(
      restoredModel,
      {
        ...deploymentSettings,
        maxOutputTokens: 2048,
      },
      { toolCallingMode: "native" },
    );
  });

  it("记忆按 Run 快照选择，显式关闭覆盖部署回退且同一 revision 复用实例", async () => {
    const fallback = {} as Mem0PlatformMemoryProvider;
    const resolveForRun = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(memorySnapshot(false))
      .mockResolvedValue(memorySnapshot(true));
    const provider = new RuntimeConfiguredMemoryProvider(
      { resolveForRun },
      { apiKey: "memory-secret", scopeHmacKey: "s".repeat(32) },
      fallback,
    );
    const source = {
      tenantId: "tenant-a",
      tenantKind: "personal" as const,
      userId: "user-a",
      threadId: "thread-a",
      runId: "run-a",
      messages: [{ role: "user" as const, content: "hello" }],
    };

    await expect(provider.resolve(source)).resolves.toBe(fallback);
    await expect(provider.resolve(source)).resolves.toBeUndefined();
    const active = await provider.resolve(source);
    expect(active).toBeDefined();
    await expect(provider.resolve(source)).resolves.toBe(active);
  });

  it.each([false, true])(
    "无托管模型和部署 API Key 时使用后台记忆密钥，沿用历史隔离密钥=%s",
    async (legacyScope) => {
      const memory = memorySnapshot(true).memory;
      if (memory === undefined) throw new Error("测试记忆缺失");
      const current = {
        generation: 1,
        memoryApiKey: "unit-managed-memory-key",
        memory: {
          ...memory,
          configuration: {
            ...memory.configuration,
            apiSecretRef: "managed:memory-api" as const,
            scopeSecretRef: "platform:memory-scope" as const,
          },
        },
      };
      const fetcher = vi.fn(
        async (_url: unknown, _init?: RequestInit) =>
          new Response(JSON.stringify({ results: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      );
      vi.stubGlobal("fetch", fetcher);
      try {
        const provider = new RuntimeConfiguredMemoryProvider(
          { resolveForRun: async () => current },
          legacyScope
            ? {
                apiKey: "unused-deployment-key",
                scopeHmacKey: "legacy-scope-key-at-least-32-bytes",
              }
            : undefined,
          undefined,
          "platform-scope-key-at-least-32-bytes",
        );
        const source = {
          tenantId: "tenant-a",
          tenantKind: "personal" as const,
          userId: "user-a",
          threadId: "thread-a",
          runId: "run-a",
          query: "长期偏好",
        };
        await expect(provider.retrieve(source)).resolves.toEqual([]);
        expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
          "Token unit-managed-memory-key",
        );
        const firstBody = fetcher.mock.calls[0]?.[1]?.body;
        const comparison = new RuntimeConfiguredMemoryProvider(
          { resolveForRun: async () => ({ ...current, memoryApiKey: "rotated-memory-key" }) },
          undefined,
          undefined,
          legacyScope
            ? "legacy-scope-key-at-least-32-bytes"
            : "platform-scope-key-at-least-32-bytes",
        );
        await comparison.retrieve(source);
        expect(fetcher.mock.calls[1]?.[1]?.body).toBe(firstBody);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});

function modelConfiguration(revision: number) {
  const configuration = snapshot(revision).model?.configuration;
  if (configuration === undefined) throw new Error("测试模型配置缺失");
  return configuration;
}

describe("Worker 模型启动探针配置", () => {
  const deployment = {
    baseUrl: "https://fallback.example.invalid/v1",
    apiKey: "expired-fallback-test-key",
    modelId: "fallback-model",
    supportsImages: false,
    contextWindow: 32_000,
    maxOutputTokens: 4096,
  };

  it("已托管模型优先于过期的部署回退模型，预算来自默认模型", async () => {
    const configuration = modelConfiguration(3);
    await expect(
      resolveRuntimeModelProbeConfiguration(deployment, {
        resolveActiveModelConfiguration: async () => ({ configuration, apiKey: "active-test-key" }),
      }),
    ).resolves.toEqual({
      providerKey: "main",
      protocol: "openai-completions",
      baseUrl: configuration.baseUrl,
      apiKey: "active-test-key",
      modelId: "model-3",
      supportsImages: false,
      contextWindow: 128_000,
      maxOutputTokens: 8192,
    });
  });

  it("没有已发布模型时保留部署探针，包括身份与预算", async () => {
    await expect(
      resolveRuntimeModelProbeConfiguration(deployment, {
        resolveActiveModelConfiguration: async () => undefined,
      }),
    ).resolves.toBe(deployment);
  });

  it("每次探针读取当前配置，不缓存切换前的模型", async () => {
    const configurations = {
      resolveActiveModelConfiguration: vi
        .fn()
        .mockResolvedValueOnce({
          configuration: modelConfiguration(1),
          apiKey: "test-1",
        })
        .mockResolvedValueOnce({
          configuration: modelConfiguration(2),
          apiKey: "test-2",
        }),
    };
    expect((await resolveRuntimeModelProbeConfiguration(deployment, configurations)).modelId).toBe(
      "model-1",
    );
    expect((await resolveRuntimeModelProbeConfiguration(deployment, configurations)).modelId).toBe(
      "model-2",
    );
  });

  it("已发布配置读取或解密失败时失败关闭，不探测旧凭据", async () => {
    await expect(
      resolveRuntimeModelProbeConfiguration(deployment, {
        resolveActiveModelConfiguration: async () => {
          throw new Error("MODEL_CREDENTIAL_UNAVAILABLE");
        },
      }),
    ).rejects.toThrow("MODEL_CREDENTIAL_UNAVAILABLE");
  });
});

describe("Run 工具选择工厂缓存", () => {
  const deploymentSettings: RunCompactionSettings = {
    softLimitPercent: 80,
    targetPercent: 55,
    recentUserTokens: 4096,
    maxOutputTokens: 4096,
    timeoutMs: 60_000,
  };
  it("同模型不同选择不共用工厂，输入顺序不影响缓存，恢复保持原选择", async () => {
    const base = toolModeSnapshot("ptc");
    const runtimeSettings = base.runtimeSettings;
    if (runtimeSettings === undefined) throw new Error("测试快照缺少运行设置");
    const select = (
      enabledTools?: readonly ("read" | "skill")[],
    ): RuntimeControlConfigurationSnapshot => ({
      ...base,
      runtimeSettings: {
        ...runtimeSettings,
        configuration: {
          ...runtimeSettings.configuration,
          ...(enabledTools === undefined ? {} : { enabledTools }),
        },
      },
    });
    const snapshots = [
      select(),
      select([]),
      select(["skill", "read"]),
      select(["read", "skill"]),
      select([]),
      select(),
    ];
    const build = vi.fn(
      async (
        _snapshot: RuntimeControlConfigurationSnapshot | undefined,
        _settings: RunCompactionSettings,
      ) => ({ create: vi.fn(async () => ({ dispose() {} }) as never) }),
    );
    const resolveForRun = vi.fn();
    for (const value of snapshots) resolveForRun.mockResolvedValueOnce(value);
    const factory = new RuntimeConfiguredSessionFactory(
      { resolveForRun },
      { resolveForRun: async () => deploymentSettings },
      deploymentSettings,
      8192,
      build,
    );
    for (let i = 0; i < snapshots.length; i++) await factory.create(createInput(`run-${i}`));
    expect(build).toHaveBeenCalledTimes(3);
    expect(
      build.mock.calls.map(([value]) => value?.runtimeSettings?.configuration.enabledTools),
    ).toEqual([undefined, [], ["skill", "read"]]);
  });
});
