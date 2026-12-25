// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { AdminControlApi } from "./control-api.js";
import { InstallationProgress } from "./installation-progress.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

describe("首次运行配置进度", () => {
  it.each([
    ["", "/app"],
    ["https://app.example.invalid", "https://app.example.invalid/"],
  ])("区分配置与就绪，使用对应的工作台入口并保留沙箱步骤（%s）", async (origin, href) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    let configured = false;
    const api = {
      overview: vi.fn(async () => (configured ? { activeModel: {} } : {})),
      sandboxOverview: vi.fn(async () => (configured ? { routing: { targets: [{}] } } : {})),
    } as unknown as Pick<AdminControlApi, "overview" | "sandboxOverview">;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    const root = createRoot(container);
    const meta = document.createElement("meta");
    meta.name = "hoox-user-origin";
    meta.content = origin;
    document.head.append(meta);
    try {
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <MemoryRouter>
              <InstallationProgress api={api} />
            </MemoryRouter>
          </QueryClientProvider>,
        ),
      );
      await waitForAssertion(() => expect(container.textContent).toContain("模型待配置"));
      expect(container.textContent).toContain("沙箱待配置");
      // 全新安装默认不开放注册，首次设置的提示里要能直接找到开关。
      expect(container.querySelector('a[href="/identity?setup=1"]')?.textContent).toContain(
        "开放注册默认关闭",
      );
      expect(container.querySelector('a[href="/sandboxes?setup=1"]')).not.toBeNull();
      configured = true;
      act(() => container.querySelector("button")?.click());
      await waitForAssertion(() => expect(container.textContent).toContain("必需配置已保存"));
      expect(container.textContent).not.toContain("已就绪");
      expect(container.querySelector(`a[href="${href}"]`)).not.toBeNull();
      vi.mocked(api.overview).mockRejectedValueOnce(new Error("temporary"));
      act(() => container.querySelector("button")?.click());
      await waitForAssertion(() =>
        expect(container.querySelector('[role="alert"]')?.textContent).toContain(
          "暂时无法检查配置",
        ),
      );
    } finally {
      act(() => root.unmount());
      client.clear();
      meta.remove();
    }
  });
});
