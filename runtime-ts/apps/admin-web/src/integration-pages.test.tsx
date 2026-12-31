// @vitest-environment jsdom

import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import { IntegrationApi } from "./integration-api.js";
import { IntegrationApiKeysPage } from "./integration-api-keys.js";
import { IntegrationWebhooksPage } from "./integration-webhooks.js";
import { button, enter, field, render, settle } from "./testing/admin-component.js";

const key = {
  id: "key_test",
  prefix: "hoox_sk_abcd",
  name: "业务系统",
  scopes: ["threads:read"],
  createdAt: "2026-11-21T00:00:00.000Z",
};
const webhook = {
  id: "wh_test",
  name: "业务回调",
  endpointUrl: "https://events.example.invalid/hooks",
  eventTypes: ["run.succeeded"],
  createdAt: "2026-11-21T00:00:00.000Z",
};
const ok = (data: unknown) => Response.json({ data });
async function click(root: ParentNode, name: string) {
  act(() => button(root, name).click());
  await settle();
}
async function rowAction(root: ParentNode, label: string) {
  await click(root, "⋯");
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === label,
  );
  if (!item) throw new Error(`未找到行操作：${label}`);
  act(() => item.click());
  await settle();
}
function activeDialog() {
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter(
    (dialog) =>
      dialog.closest(".ant-modal-wrap")?.getAttribute("style")?.includes("display: none") !== true,
  );
  const dialog = dialogs.at(-1);
  if (!dialog) throw new Error("未找到确认对话框");
  return dialog;
}
async function confirmDialog(label: string) {
  const dialog = activeDialog();
  act(() => button(dialog, label).click());
  await settle();
}
const tenantItems = [
  { tenantId: "tenant_b", displayName: "团队空间", kind: "team", isDefault: false },
  { tenantId: "tenant_a", displayName: "admin@example.invalid", kind: "personal", isDefault: true },
  { tenantId: "tenant_first", displayName: "第一空间", kind: "team", isDefault: false },
  { tenantId: "tenant_second", displayName: "第二空间", kind: "team", isDefault: false },
];
async function tenant(root: ParentNode, id: string) {
  const name = tenantItems.find((item) => item.tenantId === id)?.displayName ?? id;
  await settle();
  const combo = root.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!combo) throw new Error("缺少空间选择器");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(combo, name);
    combo.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find(
    (item) => item.textContent?.includes(name),
  );
  if (!option) throw new Error(`未找到空间：${name}`);
  expect(option.textContent).not.toContain(id);
  act(() => option.click());
  await settle();
  const createButton = root.querySelector<HTMLButtonElement>(".admin-page-head button");
  if (createButton?.getAttribute("aria-expanded") === "false") {
    act(() => createButton.click());
    await settle();
  }
}

describe("后台接入页面", () => {
  it.each([
    ["/integration-api-keys", "API Key"],
    ["/integration-webhooks", "Webhook"],
  ])("路由 %s 提供接入分组和 Tenant 选择", async (path, name) => {
    const root = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        initialPath={path}
      />,
    );
    await settle();
    expect(root.textContent).toContain("接入");
    expect(root.textContent).toContain(name);
    expect(root.querySelector('[aria-label="选择空间"]')).toBeDefined();
  });

  it.each([
    [IntegrationApiKeysPage, "api-keys", "API 参考", "public-api.md"],
    [IntegrationWebhooksPage, "webhooks", "Webhook 参考", "webhooks.md"],
  ] as const)(
    "直接加载标记的个人空间，提供对应参考链接：%s",
    async (Page, list, label, filename) => {
      const fetcher = vi.fn<typeof fetch>(async (url) =>
        String(url).endsWith("/integrations/tenants")
          ? ok({ items: tenantItems })
          : ok({ items: [] }),
      );
      const root = render(<Page api={new IntegrationApi(fetcher)} />);
      await settle();
      expect(root.textContent).toContain("当前空间：admin@example.invalid");
      expect(root.textContent).not.toContain("tenant_a");
      expect(root.querySelector('[aria-label="空间 admin@example.invalid"]')).not.toBeNull();
      expect(root.textContent).not.toContain("未标记默认接入空间");
      expect(fetcher.mock.calls.map(([url]) => String(url))).toContain(
        `/v1/admin/control/integrations/tenant_a/${list}`,
      );
      const reference = [...root.querySelectorAll("a")].find((link) => link.textContent === label);
      expect(reference?.getAttribute("href")).toMatch(
        new RegExp(`/docs/reference/${filename}$`, "u"),
      );
    },
  );

  it("API Key 列表按有效、已过期、已吊销排序", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/integrations/tenants")
        ? ok({ items: tenantItems })
        : ok({
            items: [
              { ...key, id: "k_revoked", name: "旧门户", revokedAt: "2026-12-27T00:00:00.000Z" },
              { ...key, id: "k_expired", name: "临时门户", expiresAt: "2026-12-01T00:00:00.000Z" },
              { ...key, id: "k_active", name: "新门户" },
            ],
          }),
    );
    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await settle();
    const names = [...root.querySelectorAll("tbody tr td:first-child strong")].map(
      (el) => el.textContent,
    );
    expect(names).toEqual(["新门户", "临时门户", "旧门户"]);
  });

  it("未标记默认空间时不把唯一的个人空间当作初始化管理员空间", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      ok({ items: tenantItems.map((item) => ({ ...item, isDefault: false })) }),
    );
    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await settle();
    expect(root.textContent).toContain("此实例未标记默认接入空间");
    expect(root.textContent).not.toContain("当前空间：");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("按 Tenant 创建、轮换、吊销 Key，关闭明文后刷新不再展示", async () => {
    const token = "hoox_sk_test-once-placeholder";
    const rotated = "hoox_sk_test-rotated-placeholder";
    let items: object[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/integrations/tenants")) return ok({ items: tenantItems });
      if (init?.method === "GET") return ok({ items });
      if (init?.method === "DELETE") {
        items = [{ ...key, revokedAt: "2026-11-21T01:00:00.000Z" }];
        return ok(items[0]);
      }
      items = [key];
      return ok({ key, token: path.endsWith("/rotate") ? rotated : token });
    });
    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await tenant(root, "tenant_a");
    enter(field<HTMLInputElement>(root, "名称"), key.name);
    enter(field<HTMLInputElement>(root, "备注"), "业务服务");
    enter(field<HTMLInputElement>(root, "到期时间"), "2099-01-01T00:00");
    const scope = field<HTMLInputElement>(root, "runs:create");
    expect(scope.closest(".ant-checkbox-wrapper")?.textContent).toBe("runs:create");
    act(() => scope.click());
    await click(root, "创建 API Key");
    expect(root.textContent?.includes(token)).toBe(true);
    const payload = JSON.parse(
      String(fetcher.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body),
    );
    expect(payload).toMatchObject({
      name: key.name,
      note: "业务服务",
      scopes: ["threads:read", "runs:read", "runs:create"],
    });
    expect(Date.parse(payload.expiresAt)).toBeGreaterThan(Date.now());
    await click(root, "已保存，关闭");
    await click(root, "刷新");
    expect(root.textContent?.includes(token)).toBe(false);
    await rowAction(root, "轮换");
    expect(root.textContent?.includes(rotated)).toBe(false);
    await confirmDialog("确认轮换");
    expect(root.textContent?.includes(rotated)).toBe(true);
    await rowAction(root, "吊销");
    expect(root.textContent).not.toContain("已吊销");
    await confirmDialog("确认吊销");
    expect(root.textContent).toContain("已吊销");
    expect(root.textContent?.includes(rotated)).toBe(false);
    expect(
      fetcher.mock.calls.every(
        ([url]) =>
          String(url).endsWith("/integrations/tenants") ||
          String(url).startsWith("/v1/admin/control/integrations/tenant_a/api-keys"),
      ),
    ).toBe(true);
    expect(fetcher.mock.calls.every(([, init]) => init?.cache === "no-store")).toBe(true);
  });

  it("注册事件订阅、轮换密钥并显示自动停用原因", async () => {
    const secret = "webhook-once-placeholder";
    let items: object[] = [
      { ...webhook, disabledAt: webhook.createdAt, disabledReason: "delivery_attempts_exhausted" },
    ];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/integrations/tenants")) return ok({ items: tenantItems });
      if (init?.method === "GET") return ok({ items });
      if (init?.method === "DELETE") {
        items = [];
        return ok({ deleted: true });
      }
      if (String(url).endsWith("/rotate-secret"))
        return ok({ secret: "webhook-rotated-placeholder" });
      if (String(url).endsWith("/disable")) {
        items = [
          { ...webhook, disabledAt: webhook.createdAt, disabledReason: "disabled_by_owner" },
        ];
        return ok({ webhook: items[0] });
      }
      items = [webhook];
      return ok({ webhook, secret });
    });
    const root = render(<IntegrationWebhooksPage api={new IntegrationApi(fetcher)} />);
    await tenant(root, "tenant_b");
    expect(root.textContent).toContain("delivery_attempts_exhausted");
    enter(field<HTMLInputElement>(root, "名称"), webhook.name);
    enter(field<HTMLInputElement>(root, "公网 HTTPS 地址"), webhook.endpointUrl);
    await click(root, "注册 Webhook");
    expect(root.textContent?.includes(secret)).toBe(true);
    const payload = JSON.parse(
      String(fetcher.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body),
    );
    expect(payload).toMatchObject({
      name: webhook.name,
      endpointUrl: webhook.endpointUrl,
      eventTypes: ["run.succeeded", "run.failed"],
    });
    await click(root, "已保存，关闭");
    await click(root, "刷新");
    expect(root.textContent?.includes(secret)).toBe(false);
    await rowAction(root, "轮换密钥");
    expect(root.textContent).not.toContain("webhook-rotated-placeholder");
    await confirmDialog("确认轮换");
    expect(root.textContent).toContain("webhook-rotated-placeholder");
    await rowAction(root, "停用");
    expect(root.textContent).not.toContain("disabled_by_owner");
    await confirmDialog("确认停用");
    expect(root.textContent).toContain("disabled_by_owner");
    await rowAction(root, "删除");
    expect(root.textContent).not.toContain("暂无 Webhook");
    await confirmDialog("确认删除");
    expect(root.textContent).toContain("暂无 Webhook");
    expect(
      fetcher.mock.calls.every(
        ([url]) =>
          String(url).includes("/integrations/tenants") ||
          /^\/v1\/admin\/control\/integrations\/tenant_[ab]\/webhooks/.test(String(url)),
      ),
    ).toBe(true);
  });

  it.each(["api-key", "webhook"])(
    "切换 Tenant 后迟到的 %s 创建响应不能展示旧秘密",
    async (kind) => {
      let finish!: (response: Response) => void;
      const fetcher = vi.fn<typeof fetch>(async (url, init) =>
        String(url).endsWith("/integrations/tenants")
          ? ok({ items: tenantItems })
          : init?.method === "GET"
            ? ok({ items: [] })
            : new Promise((resolve) => {
                finish = resolve;
              }),
      );
      const api = new IntegrationApi(fetcher);
      const root = render(
        kind === "api-key" ? (
          <IntegrationApiKeysPage api={api} />
        ) : (
          <IntegrationWebhooksPage api={api} />
        ),
      );
      await tenant(root, "tenant_first");
      enter(field<HTMLInputElement>(root, "名称"), "异步创建");
      if (kind === "webhook")
        enter(field<HTMLInputElement>(root, "公网 HTTPS 地址"), webhook.endpointUrl);
      await click(root, kind === "api-key" ? "创建 API Key" : "注册 Webhook");
      await tenant(root, "tenant_second");
      await act(async () => {
        finish(
          ok(
            kind === "api-key"
              ? { key, token: "old-secret-placeholder" }
              : { webhook, secret: "old-secret-placeholder" },
          ),
        );
      });
      await settle();
      expect(root.textContent).toContain("当前空间：第二空间");
      expect(root.textContent).not.toContain("tenant_second");
      expect(root.textContent).not.toContain("old-secret-placeholder");
      expect(root.textContent).not.toContain("一次性凭据");
    },
  );

  it("服务端拒绝非管理员时不回显响应中的秘密或重试写入", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) =>
      String(url).endsWith("/integrations/tenants")
        ? ok({ items: tenantItems })
        : init?.method === "GET"
          ? ok({ items: [] })
          : Response.json({ error: { message: "must-not-display-secret" } }, { status: 401 }),
    );
    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await tenant(root, "tenant_a");
    enter(field<HTMLInputElement>(root, "名称"), "拒绝");
    await click(root, "创建 API Key");
    expect(root.textContent).toContain("仅平台管理员");
    expect(root.textContent).not.toContain("must-not-display-secret");
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("API Key 页展示当前部署带 /api 前缀的示例 curl 与全部作用域中文说明", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/integrations/tenants")
        ? ok({ items: tenantItems })
        : ok({ items: [] }),
    );
    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await settle();

    const expectedOrigin = `${window.location.origin}/api`;
    const expectedCurl = `curl -H 'Authorization: Bearer $HOOX_API_KEY' ${expectedOrigin}/v1/agents`;
    expect(root.textContent).toContain(expectedCurl);
    expect(root.textContent).not.toContain("your-hoox.example");

    await click(root, "复制示例");
    expect(writeText).toHaveBeenCalledWith(expectedCurl);
    expect(root.textContent).toContain("已复制");

    for (const explanation of [
      "查看已发布 Agent 列表与对话",
      "创建新对话",
      "读取运行状态、流式事件与交付物",
      "发起或取消运行、上传附件与提交反馈",
      "允许通过 Hoox-End-User 代表终端用户调用",
      "提交客户端工具调用结果",
    ]) {
      expect(root.textContent).toContain(explanation);
    }
  });

  it("API Key 轮换与吊销先弹确认框：默认焦点在取消、提交防连点、失败可重试且支持中英文", async () => {
    let items: object[] = [key];
    let rotateCalls = 0;
    let revokeCalls = 0;
    let finishRotate: ((response: Response) => void) | undefined;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/integrations/tenants")) return ok({ items: tenantItems });
      if (init?.method === "GET") return ok({ items });
      if (path.endsWith("/rotate")) {
        rotateCalls += 1;
        if (rotateCalls === 1) {
          return new Promise<Response>((resolve) => {
            finishRotate = resolve;
          });
        }
        return ok({ key, token: "hoox_sk_retried-placeholder" });
      }
      if (init?.method === "DELETE") {
        revokeCalls += 1;
        items = [{ ...key, revokedAt: "2026-11-21T02:00:00.000Z" }];
        return ok(items[0]);
      }
      throw new Error(`未预期请求：${path}`);
    });

    const root = render(<IntegrationApiKeysPage api={new IntegrationApi(fetcher)} />);
    await settle();

    // 1. 轮换确认框：展示名称和后果、默认焦点在取消、点击取消不发请求
    await rowAction(root, "轮换");
    let dialog = activeDialog();
    expect(dialog.textContent).toContain("轮换 API Key「业务系统」？");
    expect(dialog.textContent).toContain("轮换后旧密钥立即失效");
    const cancelBtn = button(dialog, "取消");
    expect(document.activeElement).toBe(cancelBtn);
    act(() => cancelBtn.click());
    await settle();
    expect(rotateCalls).toBe(0);

    // 2. 再次打开并提交：提交中禁用按钮并忽略重复点击；失败后留在弹窗内提示并支持重试
    await rowAction(root, "轮换");
    dialog = activeDialog();
    const confirmRotateBtn = button(dialog, "确认轮换");
    act(() => {
      confirmRotateBtn.click();
      confirmRotateBtn.click();
    });
    expect(rotateCalls).toBe(1);
    expect(confirmRotateBtn.disabled).toBe(true);
    expect(button(dialog, "取消").disabled).toBe(true);

    await act(async () => {
      finishRotate?.(
        Response.json({ error: { message: "secret-should-not-leak" } }, { status: 500 }),
      );
    });
    await settle();
    dialog = activeDialog();
    expect(dialog.textContent).toContain("无法确认操作结果");
    expect(dialog.textContent).not.toContain("secret-should-not-leak");
    expect(button(dialog, "确认轮换").disabled).toBe(false);
    expect(button(dialog, "取消").disabled).toBe(false);

    // 3. 重试成功：关闭弹窗并展示新一次性凭据
    await confirmDialog("确认轮换");
    expect(rotateCalls).toBe(2);
    expect(root.textContent).toContain("hoox_sk_retried-placeholder");

    // 4. 吊销确认框：展示名称和后果，按 Esc 关闭不发请求，确认后生效
    await rowAction(root, "吊销");
    dialog = activeDialog();
    expect(dialog.textContent).toContain("吊销 API Key「业务系统」？");
    expect(dialog.textContent).toContain("吊销后立即失效、撤销空间成员资格，且不可恢复");
    expect(document.activeElement).toBe(button(dialog, "取消"));
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();
    expect(revokeCalls).toBe(0);

    await rowAction(root, "吊销");
    await confirmDialog("确认吊销");
    expect(revokeCalls).toBe(1);
    expect(root.textContent).toContain("已吊销");

    // 5. 英文确认框文案与默认焦点
    const enRoot = render(
      <UiLocaleProvider initialLocale="en">
        <IntegrationApiKeysPage
          api={
            new IntegrationApi(async (url, init) =>
              String(url).endsWith("/integrations/tenants")
                ? ok({ items: tenantItems })
                : init?.method === "GET"
                  ? ok({ items: [key] })
                  : ok({ key }),
            )
          }
        />
      </UiLocaleProvider>,
    );
    await settle();
    await rowAction(enRoot, "Revoke");
    const enDialog = activeDialog();
    expect(enDialog.textContent).toContain("Revoke API key “业务系统”?");
    expect(enDialog.textContent).toContain("removes workspace membership");
    expect(enDialog.textContent).toContain("cannot be undone");
    expect(document.activeElement).toBe(button(enDialog, "Cancel"));
  });

  it("Webhook 轮换密钥、停用与删除均先弹确认框，取消不发请求，失败留在弹窗可重试", async () => {
    let rotateCalls = 0;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const path = String(url);
      if (path.endsWith("/integrations/tenants")) return ok({ items: tenantItems });
      if (init?.method === "GET") return ok({ items: [webhook] });
      if (path.endsWith("/rotate-secret")) {
        rotateCalls += 1;
        if (rotateCalls === 1) return Response.json({}, { status: 503 });
        return ok({ secret: "whsec_retried-placeholder" });
      }
      throw new Error(`未预期请求：${path}`);
    });
    const root = render(<IntegrationWebhooksPage api={new IntegrationApi(fetcher)} />);
    await settle();

    // 取消删除不发请求
    await rowAction(root, "删除");
    let dialog = activeDialog();
    expect(dialog.textContent).toContain("删除 Webhook「业务回调」？");
    expect(dialog.textContent).toContain("不可恢复");
    expect(document.activeElement).toBe(button(dialog, "取消"));
    act(() => button(dialog, "取消").click());
    await settle();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);

    // 轮换密钥失败后重试成功
    await rowAction(root, "轮换密钥");
    dialog = activeDialog();
    expect(dialog.textContent).toContain("轮换 Webhook「业务回调」密钥？");
    expect(dialog.textContent).toContain("旧密钥立即失效");
    await confirmDialog("确认轮换");
    expect(rotateCalls).toBe(1);
    expect(activeDialog().textContent).toContain("无法确认操作结果");

    await confirmDialog("确认轮换");
    expect(rotateCalls).toBe(2);
    expect(root.textContent).toContain("whsec_retried-placeholder");
  });
});
