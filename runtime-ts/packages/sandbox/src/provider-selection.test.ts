import { describe, expect, it } from "vitest";
import { parseSandboxProviderSelection } from "./provider-selection.js";

describe("部署 Sandbox Provider 选择", () => {
  it("未显式启用时，有 Cube API 才默认启用 Cube；空注册表仍可配置默认 key", () => {
    expect(
      parseSandboxProviderSelection({ CUBESANDBOX_API_URL: "https://cube.example.invalid" }),
    ).toEqual({
      defaultProviderKey: "cube",
      enabledProviderKeys: ["cube"],
    });
    const empty = parseSandboxProviderSelection({ SANDBOX_DEFAULT_PROVIDER: "e2b" });
    expect(empty).toEqual({ defaultProviderKey: "e2b", enabledProviderKeys: [] });
    expect(Object.isFrozen(empty.enabledProviderKeys)).toBe(true);
  });

  it("显式列表覆盖 Cube 推导，去掉条目空白并按声明顺序冻结", () => {
    const selection = parseSandboxProviderSelection({
      CUBESANDBOX_API_URL: "https://cube.example.invalid",
      SANDBOX_DEFAULT_PROVIDER: "tencent-ags",
      SANDBOX_ENABLED_PROVIDERS: "e2b, tencent-ags",
    });
    expect(selection).toEqual({
      defaultProviderKey: "tencent-ags",
      enabledProviderKeys: ["e2b", "tencent-ags"],
    });
    expect(Object.isFrozen(selection.enabledProviderKeys)).toBe(true);
  });

  it.each([
    ["cube", "cube, cube", "SANDBOX_ENABLED_PROVIDERS 必须是非空且不重复的 Provider 列表"],
    ["cube", "cube,unknown", "SANDBOX_DEFAULT_PROVIDER 只能是 cube、e2b、tencent-ags 或 aliyun"],
    ["unknown", "cube,cube", "SANDBOX_DEFAULT_PROVIDER 只能是 cube、e2b、tencent-ags 或 aliyun"],
    ["cube", "e2b", "SANDBOX_DEFAULT_PROVIDER 必须包含在 SANDBOX_ENABLED_PROVIDERS 中"],
  ])("拒绝默认 Provider %s、启用列表 %j", (defaultProvider, enabled, message) => {
    expect(() =>
      parseSandboxProviderSelection({
        SANDBOX_DEFAULT_PROVIDER: defaultProvider,
        SANDBOX_ENABLED_PROVIDERS: enabled,
      }),
    ).toThrow(new TypeError(message));
  });
});
