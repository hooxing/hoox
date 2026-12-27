import type { SandboxProviderKey } from "./types.js";

/** 只解析严格环境校验后的部署选择；凭据和网关装配由进程入口负责。 */
export function parseSandboxProviderSelection(values: {
  readonly SANDBOX_DEFAULT_PROVIDER?: string | undefined;
  readonly SANDBOX_ENABLED_PROVIDERS?: string | undefined;
  readonly CUBESANDBOX_API_URL?: string | undefined;
}): {
  readonly defaultProviderKey: SandboxProviderKey;
  readonly enabledProviderKeys: readonly SandboxProviderKey[];
} {
  const defaultProviderKey = parseSandboxProviderKey(values.SANDBOX_DEFAULT_PROVIDER ?? "cube");
  const enabled = values.SANDBOX_ENABLED_PROVIDERS ?? (values.CUBESANDBOX_API_URL ? "cube" : "");
  const enabledProviderKeys =
    enabled === "" ? [] : enabled.split(",").map((item) => parseSandboxProviderKey(item.trim()));
  if (new Set(enabledProviderKeys).size !== enabledProviderKeys.length) {
    throw new TypeError("SANDBOX_ENABLED_PROVIDERS 必须是非空且不重复的 Provider 列表");
  }
  if (enabledProviderKeys.length > 0 && !enabledProviderKeys.includes(defaultProviderKey)) {
    throw new TypeError("SANDBOX_DEFAULT_PROVIDER 必须包含在 SANDBOX_ENABLED_PROVIDERS 中");
  }
  return { defaultProviderKey, enabledProviderKeys: Object.freeze(enabledProviderKeys) };
}

function parseSandboxProviderKey(value: string): SandboxProviderKey {
  if (value === "cube" || value === "e2b" || value === "tencent-ags" || value === "aliyun")
    return value;
  throw new TypeError("SANDBOX_DEFAULT_PROVIDER 只能是 cube、e2b、tencent-ags 或 aliyun");
}
