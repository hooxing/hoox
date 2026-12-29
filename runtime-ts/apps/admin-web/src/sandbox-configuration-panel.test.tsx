// @vitest-environment jsdom
import type { SandboxControlDto } from "@hoox/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminControlApi } from "./control-api.js";
import { SandboxConfigurationPanel } from "./sandbox-configuration-panel.js";

type ProbeResult = Awaited<ReturnType<AdminControlApi["probeSandboxProfile"]>>;

const policy = {
  templateId: "test-template",
  sessionTtlSeconds: 300,
  operationTimeoutMs: 30000,
  lifecycleTimeoutMs: 60000,
  pausedRetentionSeconds: 123,
  idleAction: "pause" as const,
};
function fixture() {
  const data: SandboxControlDto = {
    generation: 5,
    routing: {
      mode: "single",
      targets: [{ providerKey: "tencent-ags", profileRevision: 1, weight: 1 }],
    },
    profiles: [
      {
        revision: 1,
        createdAt: "2026-09-10T00:00:00.000Z",
        probeStatus: "healthy",
        configuration: {
          providerKey: "tencent-ags",
          displayName: "腾讯云",
          endpoint: "sandbox.example.test",
          credentialConfigured: true,
          policy,
        },
      },
      {
        revision: 1,
        createdAt: "2026-09-10T00:00:00.000Z",
        probeStatus: "healthy",
        configuration: {
          providerKey: "cube",
          displayName: "Cube",
          endpoint: "http://cube.example.test",
          credentialConfigured: false,
          policy,
        },
      },
    ],
  };
  return {
    data,
    api: {
      sandboxOverview: vi.fn(async () => data),
      saveSandboxProfile: vi.fn(),
      publishSandboxRouting: vi.fn(async () => data),
      probeSandboxProfile: vi.fn(
        async (): Promise<ProbeResult> => ({ healthy: true, durationMs: 1234 }),
      ),
    },
  };
}
async function mount(api: ReturnType<typeof fixture>["api"]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<SandboxConfigurationPanel api={api} />));
  return {
    container,
    close: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}
function element<T extends Element>(container: Element, selector: string): T {
  const found = container.querySelector<T>(selector);
  if (!found) throw new Error(`测试元素缺失：${selector}`);
  return found;
}
beforeEach(() => Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }));
describe("后台沙箱配置界面", () => {
  it("阿里云同地域留空沿用密钥，切换地域清空并要求重填，换回原地域恢复沿用，环境变量冲突提示清晰", async () => {
    const { data, api } = fixture();
    data.profiles.push({
      revision: 1,
      createdAt: "2026-09-10T00:00:00.000Z",
      probeStatus: "healthy",
      configuration: {
        providerKey: "aliyun",
        displayName: "阿里云",
        endpoint: "cn-beijing.sandbox.aliyuncs.com",
        credentialConfigured: true,
        policy,
      },
    });
    const { container, close } = await mount(api);
    const select = element<HTMLSelectElement>(container, 'select[aria-label="编辑供应商"]');
    act(() => {
      select.value = "aliyun";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const endpoint = element<HTMLSelectElement>(container, 'select[name="endpoint"]');
    const key = element<HTMLInputElement>(container, 'input[name="apiKey"]');
    expect(endpoint.options).toHaveLength(14);
    expect(endpoint.value).toBe("cn-beijing.sandbox.aliyuncs.com");
    // 同地域编辑：允许留空沿用上一版密钥。
    expect(key.required).toBe(false);
    expect(key.placeholder).toContain("已配置，留空保留");
    await act(async () => element<HTMLButtonElement>(container, 'button[type="submit"]').click());
    expect(api.saveSandboxProfile.mock.calls[0]?.[0]).toMatchObject({
      configuration: { providerKey: "aliyun", endpoint: "cn-beijing.sandbox.aliyuncs.com" },
      reuseCredentialFromRevision: 1,
    });
    expect(api.saveSandboxProfile.mock.calls[0]?.[0]).not.toHaveProperty("apiKey");

    // 换地域：清空输入框、变必填、不能沿用旧版本密钥。
    key.value = "test-only";
    act(() => {
      endpoint.value = "cn-shanghai.sandbox.aliyuncs.com";
      endpoint.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(key.value).toBe("");
    expect(key.required).toBe(true);
    expect(key.placeholder).toContain("更换地域或账号时，请重新填写 API Key");

    // 换过去再换回原地域：保持清空，且重新允许留空沿用。
    key.value = "shanghai-draft";
    act(() => {
      endpoint.value = "cn-beijing.sandbox.aliyuncs.com";
      endpoint.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(key.value).toBe("");
    expect(key.required).toBe(false);
    await act(async () => element<HTMLButtonElement>(container, 'button[type="submit"]').click());
    expect(api.saveSandboxProfile.mock.calls[1]?.[0]).toMatchObject({
      configuration: { providerKey: "aliyun", endpoint: "cn-beijing.sandbox.aliyuncs.com" },
      reuseCredentialFromRevision: 1,
    });

    // 再切到上海并填新密钥，同时校验客户端 300 秒下限提示。
    act(() => {
      endpoint.value = "cn-shanghai.sandbox.aliyuncs.com";
      endpoint.dispatchEvent(new Event("change", { bubbles: true }));
    });
    key.value = "new-placeholder";
    const ttl = element<HTMLInputElement>(container, 'input[name="sessionTtlSeconds"]');
    ttl.value = "299";
    expect(ttl.checkValidity()).toBe(false);
    await act(async () => {
      element<HTMLFormElement>(container, "form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(api.saveSandboxProfile).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("300");
    ttl.value = "300";
    await act(async () => element<HTMLButtonElement>(container, 'button[type="submit"]').click());
    expect(api.saveSandboxProfile.mock.calls[2]?.[0]).toMatchObject({
      configuration: { providerKey: "aliyun", endpoint: "cn-shanghai.sandbox.aliyuncs.com" },
      apiKey: "new-placeholder",
    });
    expect(api.saveSandboxProfile.mock.calls[2]?.[0]).not.toHaveProperty(
      "reuseCredentialFromRevision",
    );

    // 服务端全局 E2B 环境变量冲突时显示明确原因。
    api.probeSandboxProfile.mockResolvedValueOnce({
      healthy: false,
      durationMs: 10,
      failureCode: "ALIYUN_CONFLICTING_E2B_ENV",
    });
    const aliyunRow = Array.from(container.querySelectorAll("tbody tr")).find((row) =>
      row.textContent?.includes("阿里云 Agent Sandbox"),
    );
    const probeButton = aliyunRow?.querySelector("button");
    if (!probeButton) throw new Error("缺少阿里云验证连接按钮");
    await act(async () => probeButton.click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain("E2B_SANDBOX_URL");
    close();
  });
  it("多供应商模式提交所选供应商、版本和权重", async () => {
    const { api } = fixture();
    const { container, close } = await mount(api);
    const mode = element<HTMLSelectElement>(container, 'select[aria-label="分配方式"]');
    act(() => {
      mode.value = "weighted";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => element<HTMLInputElement>(container, 'input[aria-label="启用 CubeSandbox"]').click());
    const probe = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "验证连接",
    );
    if (!probe) throw new Error("测试按钮缺失");
    await act(async () => probe.click());
    expect(mode.value).toBe("weighted");
    expect(
      element<HTMLInputElement>(container, 'input[aria-label="启用 CubeSandbox"]').checked,
    ).toBe(true);
    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "应用分配",
    );
    if (!apply) throw new Error("应用按钮缺失");
    await act(async () => apply.click());
    expect(api.publishSandboxRouting).toHaveBeenCalledWith({
      expectedGeneration: 5,
      configuration: {
        mode: "weighted",
        targets: [
          { providerKey: "tencent-ags", profileRevision: 1, weight: 1 },
          { providerKey: "cube", profileRevision: 1, weight: 1 },
        ],
      },
    });
    close();
  });
  it("编辑运行策略复用已配置密钥，页面没有凭据回显", async () => {
    const { api } = fixture();
    const { container, close } = await mount(api);
    const key = element<HTMLInputElement>(container, 'input[name="apiKey"]');
    expect(key.value).toBe("");
    expect(key.type).toBe("password");
    const ttl = element<HTMLInputElement>(container, 'input[name="sessionTtlSeconds"]');
    ttl.value = "900";
    const form = element<HTMLFormElement>(container, "form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(api.saveSandboxProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedGeneration: 5,
        reuseCredentialFromRevision: 1,
        configuration: expect.objectContaining({
          policy: expect.objectContaining({ sessionTtlSeconds: 900 }),
        }),
      }),
    );
    expect(api.saveSandboxProfile.mock.calls[0]?.[0]).not.toHaveProperty("apiKey");
    close();
  });
  it("未测试配置不能发布，读取失败不显示假配置", async () => {
    const { api, data } = fixture();
    const first = data.profiles[0];
    if (!first) throw new Error("测试供应商缺失");
    first.probeStatus = "untested";
    const { container, close } = await mount(api);
    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "应用分配",
    );
    expect(apply?.disabled).toBe(true);
    close();
    api.sandboxOverview.mockRejectedValue(new Error("数据库不可用"));
    const failed = await mount(api);
    expect(failed.container.querySelector("form")).toBeNull();
    expect(failed.container.querySelector('[role="alert"]')).not.toBeNull();
    failed.close();
  });
  it("支持保存浏览器版模板 ID，并展示浏览器内存不足与就绪探活状态", async () => {
    const { api, data } = fixture();
    const first = data.profiles[0];
    if (!first) throw new Error("测试供应商缺失");
    first.configuration = {
      ...first.configuration,
      policy: { ...first.configuration.policy, browserTemplateId: "hoox-browser-2g" },
    };
    first.browserProbe = { ready: true, memoryMb: 2048 };
    const { container, close } = await mount(api);
    expect(container.textContent).toContain("浏览器就绪 · 2048 MiB");
    expect(container.textContent).toContain("仅文档版");

    const browserInput = element<HTMLInputElement>(container, 'input[name="browserTemplateId"]');
    expect(browserInput.value).toBe("hoox-browser-2g");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(browserInput, "hoox-office-base");
      browserInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("可能是文档版模板");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(browserInput, "hoox-office-browser");
      browserInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).not.toContain("可能是文档版模板");
    const form = element<HTMLFormElement>(container, "form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(api.saveSandboxProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        configuration: expect.objectContaining({
          policy: expect.objectContaining({ browserTemplateId: "hoox-office-browser" }),
        }),
      }),
    );

    api.probeSandboxProfile.mockResolvedValueOnce({
      healthy: false,
      durationMs: 2100,
      browserProbe: {
        ready: false,
        memoryMb: 512,
        failureCode: "BROWSER_MEMORY_INSUFFICIENT",
      },
    });
    const probe = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "验证连接",
    );
    if (!probe) throw new Error("测试按钮缺失");
    await act(async () => probe.click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain("512 MiB");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("2048 MiB");
    close();
  });
});
