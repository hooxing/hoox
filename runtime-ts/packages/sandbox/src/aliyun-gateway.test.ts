import { afterEach, describe, expect, it, vi } from "vitest";
import { AliyunSandboxGateway } from "./aliyun-gateway.js";
import { probeConfiguredSandbox } from "./configured-gateway.js";
import type { E2BSdkFacade, E2BSdkSandbox } from "./e2b-gateway.js";
import { aliyunSmokeConfigFromEnv } from "./smoke-env.js";

const options = { apiKey: "placeholder-key", domain: "cn-beijing.sandbox.aliyuncs.com" };
const templateId = "test-template";
const lifecycle = { onTimeout: "pause", autoResume: true } as const;
function setup() {
  const pause = vi.fn(async () => true);
  const sandbox = { sandboxId: "test-sandbox", pause } as unknown as E2BSdkSandbox;
  const sdk = {
    create: vi.fn<E2BSdkFacade["create"]>().mockResolvedValue(sandbox),
    connect: vi.fn<E2BSdkFacade["connect"]>().mockResolvedValue(sandbox),
    list: vi.fn<E2BSdkFacade["list"]>().mockResolvedValue([]),
    getInfo: vi.fn<E2BSdkFacade["getInfo"]>(),
  };
  const gateway = new AliyunSandboxGateway(options, sdk);
  return { gateway, sdk, pause };
}

describe("阿里云 Agent Sandbox", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("创建、重连和探测固定地域，关闭匿名入站并保留出网默认值、内存和自动恢复", async () => {
    vi.stubEnv("E2B_API_URL", "https://other.example.invalid");
    vi.stubEnv("E2B_DEBUG", "true");
    const { gateway, sdk, pause } = setup();
    expect(gateway.providerKey).toBe("aliyun");
    const handle = await gateway.create({ templateId, lifecycle, ttlSeconds: 300 });
    const connection = {
      ...options,
      apiUrl: "https://api.cn-beijing.sandbox.aliyuncs.com",
      debug: false,
    };
    const request = sdk.create.mock.calls[0]?.[1];
    expect(request).toMatchObject({
      ...connection,
      lifecycle,
      timeoutMs: 300000,
      network: { allowPublicTraffic: false },
    });
    expect(request).not.toHaveProperty("allowInternetAccess");
    expect(request).not.toHaveProperty("envs");
    await handle.pause();
    expect(pause).toHaveBeenCalledWith(expect.objectContaining({ keepMemory: true }));
    await gateway.connect(handle.id);
    expect(sdk.connect).toHaveBeenCalledWith(handle.id, expect.objectContaining(connection));
    await gateway.probe();
    expect(sdk.list).toHaveBeenCalledWith(expect.objectContaining(connection));
  });
  it("短时探测按普通创建下限处理，启用自动暂停时拒绝不足 300 秒", async () => {
    const { gateway, sdk } = setup();
    await gateway.create({ templateId, ttlSeconds: 30 }, { timeoutMs: 5000 });
    expect(sdk.create.mock.calls[0]?.[1]).toMatchObject({
      timeoutMs: 60000,
      requestTimeoutMs: 5000,
    });
    await expect(gateway.create({ templateId, lifecycle, ttlSeconds: 299 })).rejects.toThrow("300");
    const shortGateway = new AliyunSandboxGateway({ ...options, maxCreateTtlSeconds: 299 }, sdk);
    await expect(shortGateway.create({ templateId, lifecycle })).rejects.toThrow("300");
    await expect(
      gateway.create({ templateId, volumeMounts: [{ name: "test", path: "/resources" }] }),
    ).rejects.toThrow("Volume");
    expect(sdk.create).toHaveBeenCalledOnce();
    await expect(
      probeConfiguredSandbox({
        providerKey: "aliyun",
        endpoint: options.domain,
        apiKey: options.apiKey,
        templateId,
        idleAction: "kill",
        sessionTtlSeconds: 299,
        operationTimeoutMs: 60000,
        lifecycleTimeoutMs: 90000,
      }),
    ).rejects.toThrow("300");
  });
  it("创建响应丢失后的对账清理保留 aliyun 身份和固定地域地址", async () => {
    vi.stubEnv("E2B_API_URL", "https://other.example.invalid");
    const { sdk } = setup();
    const record = vi.fn();
    let capturedRequestId = "";
    sdk.create.mockImplementationOnce(async (_template, createOpts) => {
      capturedRequestId = String(createOpts.metadata?.agentRuntimeCreateRequestId ?? "");
      throw new Error("simulated create response loss");
    });
    sdk.list.mockImplementationOnce(async () => [
      {
        sandboxId: "aliyun-sbx-1",
        state: "running",
        metadata: { agentRuntimeCreateRequestId: capturedRequestId },
      } as never,
    ]);
    sdk.getInfo.mockImplementationOnce(
      async () =>
        ({
          sandboxId: "aliyun-sbx-1",
          state: "running",
          metadata: { agentRuntimeCreateRequestId: capturedRequestId },
        }) as never,
    );
    const kill = vi.fn(async () => true);
    const cleanupSdk = { ...sdk, kill };
    const gateway = new AliyunSandboxGateway(
      { ...options, onUncertainLifecycle: record },
      cleanupSdk,
    );
    await expect(gateway.create({ templateId, lifecycle, ttlSeconds: 300 })).rejects.toMatchObject({
      code: "UPSTREAM",
    });
    const pinned = {
      apiKey: options.apiKey,
      domain: options.domain,
      apiUrl: "https://api.cn-beijing.sandbox.aliyuncs.com",
      debug: false,
    };
    expect(sdk.list).toHaveBeenCalledWith(expect.objectContaining(pinned));
    expect(sdk.getInfo).toHaveBeenCalledWith("aliyun-sbx-1", expect.objectContaining(pinned));
    expect(kill).toHaveBeenCalledWith("aliyun-sbx-1", expect.objectContaining(pinned));
    expect(record).not.toHaveBeenCalled();
  });
  it.each(["E2B_SANDBOX_URL", "E2B_ACCESS_TOKEN"])("拒绝继承 %s", async (key) => {
    vi.stubEnv(key, "test-only");
    const { gateway, sdk } = setup();
    await expect(gateway.create({ templateId })).rejects.toThrow(key);
    expect(sdk.create).not.toHaveBeenCalled();
  });
  it("拒绝自定义域名、容器版专属地域和其他供应商的密钥", () => {
    expect(
      () =>
        new AliyunSandboxGateway({ ...options, domain: "cn-beijing.sandbox.aliyuncs.com.invalid" }),
    ).toThrow("地域");
    expect(
      () => new AliyunSandboxGateway({ ...options, domain: "cn-qingdao.sandbox.aliyuncs.com" }),
    ).toThrow("地域");
    expect(() => aliyunSmokeConfigFromEnv({ E2B_API_KEY: "test" })).toThrow(
      "ALIYUN_SANDBOX_API_KEY",
    );
    expect(
      aliyunSmokeConfigFromEnv({
        ALIYUN_SANDBOX_API_KEY: options.apiKey,
        ALIYUN_SANDBOX_REGION: "cn-beijing",
        ALIYUN_SANDBOX_TEMPLATE_ID: templateId,
      }),
    ).toEqual({ ...options, templateId });
  });
});
