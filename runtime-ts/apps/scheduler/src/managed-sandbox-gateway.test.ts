import type { PgSandboxConfigurationResolver } from "@hoox/persistence/admin";
import { describe, expect, it, vi } from "vitest";
import { ManagedSandboxGatewayResolver } from "./managed-sandbox-gateway.js";

const policy = {
  templateId: "template-test",
  sessionTtlSeconds: 300,
  operationTimeoutMs: 30_000,
  lifecycleTimeoutMs: 45_000,
  pausedRetentionSeconds: 600,
  idleAction: "pause" as const,
};

describe("ManagedSandboxGatewayResolver 阿里云版本与地域隔离", () => {
  it("按实例持久绑定解析对应地域与版本，供应商不一致时拒绝执行", async () => {
    const beijing = {
      profileRevision: 1,
      routingRevision: 1,
      apiKey: "beijing-key-placeholder",
      configuration: {
        providerKey: "aliyun" as const,
        displayName: "阿里云北京",
        endpoint: "cn-beijing.sandbox.aliyuncs.com",
        credentialConfigured: true,
        policy,
      },
    };
    const shanghai = {
      profileRevision: 2,
      routingRevision: 2,
      apiKey: "shanghai-key-placeholder",
      configuration: {
        providerKey: "aliyun" as const,
        displayName: "阿里云上海",
        endpoint: "cn-shanghai.sandbox.aliyuncs.com",
        credentialConfigured: true,
        policy: { ...policy, lifecycleTimeoutMs: 60_000 },
      },
    };
    const configurations = {
      resolve: vi.fn(async ({ registryId }: { tenantId: string; registryId: string }) =>
        registryId === "reg-bj" ? beijing : shanghai,
      ),
      resolveSession: vi.fn(async ({ sessionId }: { tenantId: string; sessionId: string }) =>
        sessionId === "sess-bj" ? beijing : shanghai,
      ),
      activeProfiles: vi.fn(async () => [shanghai]),
    } as unknown as PgSandboxConfigurationResolver;
    const fallback = {
      require: vi.fn(() => {
        throw new Error("不应回退到部署配置");
      }),
      keys: vi.fn(() => []),
      probe: vi.fn(async () => undefined),
    };
    const resolver = new ManagedSandboxGatewayResolver(configurations, fallback as never, 90_000);

    const bj = await resolver.registry({
      tenantId: "tenant-a",
      registryId: "reg-bj",
      providerKey: "aliyun",
    });
    expect(bj.gateway.providerKey).toBe("aliyun");
    expect(bj.timeoutMs).toBe(45_000);
    const original = {
      tenantId: "tenant-a",
      registryId: "reg-bj",
      providerKey: "aliyun" as const,
      version: bj.gateway.createVersion?.(1) ?? "",
    };
    await expect(resolver.registry(original)).resolves.toMatchObject({ timeoutMs: 45_000 });
    await expect(resolver.registry({ ...original, registryId: "reg-sh" })).rejects.toThrow(
      "版本不一致",
    );
    vi.mocked(configurations.resolve).mockResolvedValueOnce({ ...beijing, profileRevision: 2 });
    await expect(resolver.registry(original)).rejects.toThrow("版本不一致");
    vi.mocked(configurations.resolve).mockResolvedValueOnce(undefined);
    await expect(resolver.registry(original)).rejects.toThrow("绑定缺失");

    const sh = await resolver.session({
      tenantId: "tenant-a",
      sessionId: "sess-sh",
      providerKey: "aliyun",
    });
    expect(sh.gateway.providerKey).toBe("aliyun");
    expect(sh.timeoutMs).toBe(60_000);

    await expect(
      resolver.registry({
        tenantId: "tenant-a",
        registryId: "reg-bj",
        providerKey: "e2b",
      }),
    ).rejects.toThrow("持久沙箱供应商绑定不一致");
    expect(fallback.require).not.toHaveBeenCalled();
  });
});
