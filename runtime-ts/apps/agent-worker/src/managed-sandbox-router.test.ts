import type { ResolvedSandboxProfile } from "@hoox/admin-control";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { SandboxHandle } from "@hoox/sandbox";
import { describe, expect, it, vi } from "vitest";
import { createManagedSandboxRegistry } from "./managed-sandbox-registry.js";
import {
  CubeSandboxSessionRegistry,
  SandboxSessionRegistryRouter,
} from "./production-worker-runtime.js";

const scope = {
  tenantId: "tenant-router",
  threadId: "thread-router",
  runId: "run-router",
  rootRunId: "run-router",
  workspaceId: "workspace-router",
} as ExecutionScope;
const profile: ResolvedSandboxProfile = {
  profileRevision: 1,
  routingRevision: 3,
  apiKey: "sandbox-placeholder-key",
  configuration: {
    providerKey: "tencent-ags",
    displayName: "腾讯云",
    endpoint: "sandbox.example.test",
    credentialConfigured: true,
    policy: {
      templateId: "managed-template",
      sessionTtlSeconds: 600,
      operationTimeoutMs: 45000,
      lifecycleTimeoutMs: 75000,
      pausedRetentionSeconds: 1800,
      idleAction: "pause",
    },
  },
};

function setup(profileOverride: ResolvedSandboxProfile = profile) {
  const profile = profileOverride;
  const fallback = new CubeSandboxSessionRegistry(
    { apiUrl: "http://cube.example.test:8080" },
    "legacy-template",
  );
  const registry = createManagedSandboxRegistry(profile);
  const handle: SandboxHandle = {
    id: "managed-remote",
    command: vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 })),
    runCode: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    pause: vi.fn(),
    kill: vi.fn(),
  };
  const create = vi.spyOn(registry.gateway, "create").mockResolvedValue(handle);
  const connect = vi.spyOn(registry.gateway, "connect").mockResolvedValue(handle);
  const resolver = {
    bind: vi.fn(async () => profile as ResolvedSandboxProfile | undefined),
    resolve: vi.fn(async () => profile as ResolvedSandboxProfile | undefined),
    activeProfiles: vi.fn(async () => [profile] as readonly ResolvedSandboxProfile[] | undefined),
  };
  const factory = vi.fn(() => registry);
  return {
    fallback,
    registry,
    handle,
    create,
    connect,
    resolver,
    factory,
    router: new SandboxSessionRegistryRouter("cube", [fallback], {
      resolver,
      createRegistry: factory,
    }),
  };
}

describe("托管沙箱 Worker 路由", () => {
  it.each([true, false])("Thread 固定绑定并在初始化期间补记 ID，写入成功=%s", async (saved) => {
    const { router, resolver, create, handle } = setup();
    const selected = await router.prepareCreate({ scope, registryId: "tracked" });
    const receipt = Promise.withResolvers<boolean>();
    const recordId = vi.fn(() => receipt.promise);
    const requestId = "fb3fc6b0-985e-4666-9405-33b2f12550e4";
    const finished = vi.fn();
    if (!selected.create) throw new Error("没有固定创建能力");
    const result = selected
      .create({
        scope,
        registryId: "tracked",
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
        tracking: { requestId, recordId },
      })
      .then(finished);
    await vi.waitFor(() => expect(handle.command).toHaveBeenCalled());
    expect(recordId).toHaveBeenCalledExactlyOnceWith(handle.id);
    expect(finished).not.toHaveBeenCalled();
    expect(resolver.bind).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ threadCreateRequestId: requestId }),
      expect.anything(),
    );
    receipt.resolve(saved);
    await result;
    expect(finished).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: saved ? "ready" : "unknown" }),
    );
  });
  it("阿里云托管 Run 与 Thread 均保留到期暂停和自动恢复", async () => {
    const aliyun: ResolvedSandboxProfile = {
      ...profile,
      configuration: {
        ...profile.configuration,
        providerKey: "aliyun",
        endpoint: "cn-shanghai.sandbox.aliyuncs.com",
      },
    };
    const { router, create, connect, resolver, factory } = setup(aliyun);
    const input = {
      scope,
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    };
    expect((await router.acquire(input)).outcome).toBe("ready");
    expect((await router.create({ ...input, registryId: "test" })).outcome).toBe("ready");
    expect(create.mock.calls.map(([request]) => request.lifecycle)).toEqual(
      Array(2).fill({ onTimeout: "pause", autoResume: true }),
    );
    resolver.activeProfiles.mockResolvedValue([profile]);
    await router.connect({
      ...input,
      registryId: "test",
      providerKey: "aliyun",
      providerSandboxId: "managed-remote",
    });
    expect(connect).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenLastCalledWith(aliyun);
  });
  it("空安装不领取任务，后台分配后同一个路由可用，读取失败不回退", async () => {
    const { resolver, registry, factory } = setup();
    resolver.activeProfiles.mockResolvedValue(undefined);
    const router = new SandboxSessionRegistryRouter("cube", [], {
      resolver,
      createRegistry: factory,
    });
    expect(await router.isConfigured()).toBe(false);
    await expect(router.probe()).rejects.toThrow("SANDBOX_CONFIGURATION_REQUIRED");
    await expect(router.prepareCreate({ scope, registryId: "empty" })).resolves.toMatchObject({
      providerKey: "tencent-ags",
    });
    resolver.activeProfiles.mockResolvedValue([profile]);
    const probe = vi.spyOn(registry, "probe").mockResolvedValue();
    expect(await router.isConfigured()).toBe(true);
    await router.probe();
    expect(probe).toHaveBeenCalledOnce();
    resolver.activeProfiles.mockRejectedValue(new Error("配置读取失败"));
    await expect(router.isConfigured()).rejects.toThrow("配置读取失败");
  });

  it("创建前选定实际供应商，执行配置模板、TTL、超时及 Workspace 能力", async () => {
    const { router, create, resolver, handle } = setup();
    expect(await router.prepareCreate({ scope, registryId: "managed-registry" })).toMatchObject({
      providerKey: "tencent-ags",
      createVersion: expect.stringMatching(/^\d+:[a-f0-9]{64}$/),
      lifecycleTimeoutMs: 75000,
    });
    const result = await router.create({
      scope,
      registryId: "managed-registry",
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
    });
    expect(resolver.bind).toHaveBeenCalledWith({
      tenantId: scope.tenantId,
      registryId: "managed-registry",
    });
    expect(create).toHaveBeenCalledWith(
      {
        templateId: "managed-template",
        ttlSeconds: 600,
        lifecycle: { onTimeout: "kill", autoResume: false },
      },
      expect.objectContaining({ timeoutMs: 75000 }),
    );
    if (result.outcome !== "ready") throw new Error("测试沙箱未就绪");
    const capability = router.workspaceCapability({ scope, session: result.session });
    expect(await capability.current()).toMatchObject({ sessionId: handle.id });
    await router.settle({
      scope,
      session: result.session,
      cleanupIntentId: "test-cleanup",
      disposition: "close",
    });
    expect(handle.kill).toHaveBeenCalled();
  });
  it("恢复使用绑定版本，不调用新建分配器；身份不一致时阻止调用", async () => {
    const { router, resolver, connect } = setup();
    const input = {
      scope,
      registryId: "managed-registry",
      providerKey: "tencent-ags" as const,
      providerSandboxId: "managed-remote",
      signal: new AbortController().signal,
    };
    const result = await router.connect(input);
    expect(result.outcome).toBe("ready");
    expect(resolver.bind).not.toHaveBeenCalled();
    expect(resolver.resolve).toHaveBeenCalledWith({
      tenantId: scope.tenantId,
      registryId: input.registryId,
    });
    expect(connect).toHaveBeenCalledTimes(1);
    await expect(router.connect({ ...input, providerKey: "cube" })).rejects.toThrow("绑定不一致");
    expect(connect).toHaveBeenCalledTimes(1);
  });
  it("托管配置读取失败时不能退回部署供应商", async () => {
    const { router, resolver, fallback, create } = setup();
    const fallbackCreate = vi.spyOn(fallback.gateway, "create");
    resolver.bind.mockRejectedValue(new Error("配置不可用"));
    await expect(router.prepareCreate({ scope, registryId: "managed-registry" })).rejects.toThrow(
      "配置不可用",
    );
    await expect(
      router.acquire({
        scope,
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
      }),
    ).rejects.toThrow("配置不可用");
    expect(create).not.toHaveBeenCalled();
    expect(fallbackCreate).not.toHaveBeenCalled();
  });
  it("预检读取活动供应商池，不再要求未参与分配的环境供应商可达", async () => {
    const { router, registry, fallback } = setup();
    const probe = vi.spyOn(registry, "probe").mockResolvedValue();
    const legacyProbe = vi.spyOn(fallback, "probe").mockRejectedValue(new Error("离线"));
    await router.probe();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(legacyProbe).not.toHaveBeenCalled();
  });

  it("启用浏览器时仅使用 browserTemplateId，未配置时拒绝回退文档模板", async () => {
    const withoutBrowser = setup();
    await expect(
      withoutBrowser.router.create({
        scope,
        registryId: "browser-missing",
        signal: new AbortController().signal,
        requiresResourceFilesystem: false,
        requiresBrowser: true,
      }),
    ).resolves.toEqual({ outcome: "failed", code: "SANDBOX_BROWSER_TEMPLATE_REQUIRED" });
    expect(withoutBrowser.create).not.toHaveBeenCalled();

    const browserProfile: ResolvedSandboxProfile = {
      ...profile,
      configuration: {
        ...profile.configuration,
        policy: { ...profile.configuration.policy, browserTemplateId: "hoox-browser-2g" },
      },
    };
    const browserRegistry = createManagedSandboxRegistry(browserProfile);
    const browserHandle: SandboxHandle = {
      id: "managed-browser-remote",
      command: vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 })),
      runCode: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      pause: vi.fn(),
      kill: vi.fn(),
    };
    const browserCreate = vi
      .spyOn(browserRegistry.gateway, "create")
      .mockResolvedValue(browserHandle);
    const browserRouter = new SandboxSessionRegistryRouter("cube", [withoutBrowser.fallback], {
      resolver: {
        bind: vi.fn(async () => browserProfile),
        resolve: vi.fn(async () => browserProfile),
        activeProfiles: vi.fn(async () => [browserProfile]),
      },
      createRegistry: vi.fn(() => browserRegistry),
    });

    const ready = await browserRouter.create({
      scope,
      registryId: "browser-ready",
      signal: new AbortController().signal,
      requiresResourceFilesystem: false,
      requiresBrowser: true,
    });
    expect(ready.outcome).toBe("ready");
    expect(browserCreate).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "hoox-browser-2g" }),
      expect.any(Object),
    );
  });
});
