import { SandboxRuntimeError } from "./errors.js";
import { validateBaseUrl } from "./validation.js";

/**
 * CubeAPI 是管理面，Sandbox command/filesystem 是经虚拟域名访问的 CubeProxy 数据面。
 * 当前自托管部署二者同机；未显式配置时必须从 API URL 推导直连节点，否则 Node 会尝试
 * 解析 `*.cube.app`，表现为 create 成功而所有工具 RPC 失败。
 */
export function resolveCubeProxyRouting(input: {
  readonly apiUrl: string;
  readonly proxyNodeIp?: string;
  readonly proxyPort?: number;
  readonly proxyScheme?: string;
}): {
  readonly proxyNodeIp: string;
  readonly proxyPort?: number;
  readonly proxyScheme: "http" | "https";
} {
  const normalizedApiUrl = validateBaseUrl(input.apiUrl);
  const proxyNodeIp = input.proxyNodeIp ?? new URL(normalizedApiUrl).hostname;
  // 与受控 SDK 的默认语义保持一致：显式 scheme 优先；否则 443 使用 https，其余端口使用 http。
  const proxyScheme = input.proxyScheme ?? (input.proxyPort === 443 ? "https" : "http");
  if (!proxyNodeIp.trim()) {
    throw new SandboxRuntimeError("INVALID_ARGUMENT", "CubeSandbox Proxy 节点地址不能为空");
  }
  if (
    input.proxyPort !== undefined &&
    (!Number.isInteger(input.proxyPort) || input.proxyPort < 1 || input.proxyPort > 65_535)
  ) {
    throw new SandboxRuntimeError("INVALID_ARGUMENT", "CubeSandbox Proxy 端口非法");
  }
  if (proxyScheme !== "http" && proxyScheme !== "https") {
    throw new SandboxRuntimeError(
      "INVALID_ARGUMENT",
      "CubeSandbox Proxy scheme 只能是 http 或 https",
    );
  }
  return {
    proxyNodeIp,
    ...(input.proxyPort === undefined ? {} : { proxyPort: input.proxyPort }),
    proxyScheme,
  };
}
