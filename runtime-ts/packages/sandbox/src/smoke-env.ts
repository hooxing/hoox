import { aliyunSandboxDomain } from "@hoox/domain/aliyun-sandbox";
import { resolveCubeProxyRouting } from "./config.js";
import type { CubeGatewayOptions } from "./cube-gateway.js";
import type { E2BGatewayOptions } from "./e2b-gateway.js";
import { SandboxRuntimeError } from "./errors.js";
import { validateBaseUrl, validateTemplateId } from "./validation.js";

/**
 * 仅供真实冒烟脚本读取供应商环境变量。生产 Worker 与 Scheduler 的同名键由各自入口
 * 的环境契约解析（默认值、秘密标记与诊断以入口为准）；本模块不被生产代码导入，
 * 因为冒烟位于包内、不能依赖应用入口。
 */
export function cubeSmokeConfigFromEnv(
  env: NodeJS.ProcessEnv,
): CubeGatewayOptions & { templateId: string; browserTemplateId?: string } {
  const apiUrl = env.CUBESANDBOX_API_URL;
  const templateId = env.CUBESANDBOX_TEMPLATE_ID;
  if (!apiUrl || !templateId) {
    throw new SandboxRuntimeError("INVALID_ARGUMENT", "缺少 CubeSandbox API URL 或模板 ID");
  }
  const normalizedApiUrl = validateBaseUrl(apiUrl);
  validateTemplateId(templateId);
  const browserTemplateId = normalizedOptionalText(env.CUBESANDBOX_BROWSER_TEMPLATE_ID);
  if (browserTemplateId !== undefined) validateTemplateId(browserTemplateId);
  const proxyNodeIp = env.CUBESANDBOX_PROXY_NODE_IP;
  const proxyPort = parseOptionalInt(env.CUBESANDBOX_PROXY_PORT);
  const proxyScheme = env.CUBESANDBOX_PROXY_SCHEME;
  const proxyRouting = resolveCubeProxyRouting({
    apiUrl: normalizedApiUrl,
    ...(proxyNodeIp === undefined ? {} : { proxyNodeIp }),
    ...(proxyPort === undefined ? {} : { proxyPort }),
    ...(proxyScheme === undefined ? {} : { proxyScheme }),
  });
  return {
    apiUrl: normalizedApiUrl,
    templateId,
    ...(browserTemplateId === undefined ? {} : { browserTemplateId }),
    apiKey: normalizedOptionalText(env.CUBESANDBOX_API_KEY) ?? null,
    ...proxyRouting,
  };
}

export function aliyunSmokeConfigFromEnv(env: NodeJS.ProcessEnv) {
  const apiKey = normalizedRequiredText(env.ALIYUN_SANDBOX_API_KEY, "缺少 ALIYUN_SANDBOX_API_KEY");
  const region = normalizedRequiredText(env.ALIYUN_SANDBOX_REGION, "缺少 ALIYUN_SANDBOX_REGION");
  const templateId = normalizedRequiredText(
    env.ALIYUN_SANDBOX_TEMPLATE_ID,
    "缺少 ALIYUN_SANDBOX_TEMPLATE_ID",
  );
  const browserTemplateId = normalizedOptionalText(env.ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID);
  validateTemplateId(templateId);
  if (browserTemplateId) validateTemplateId(browserTemplateId);
  return {
    apiKey,
    domain: aliyunSandboxDomain(region),
    templateId,
    ...(browserTemplateId ? { browserTemplateId } : {}),
  };
}

export function tencentAgsSmokeConfigFromEnv(env: NodeJS.ProcessEnv): {
  readonly apiKey: string;
  readonly domain: string;
  readonly templateId: string;
  readonly browserTemplateId?: string;
} {
  for (const key of ["TENCENT_AGS_API_KEY", "TENCENT_AGS_DOMAIN", "TENCENT_AGS_TEMPLATE_ID"]) {
    if (!env[key]?.trim()) throw new SandboxRuntimeError("INVALID_ARGUMENT", `缺少 ${key}`);
  }
  const config = e2bConfigFromEnv({
    E2B_API_KEY: env.TENCENT_AGS_API_KEY,
    E2B_DOMAIN: env.TENCENT_AGS_DOMAIN,
    E2B_TEMPLATE_ID: env.TENCENT_AGS_TEMPLATE_ID,
    ...(env.TENCENT_AGS_BROWSER_TEMPLATE_ID === undefined
      ? {}
      : { E2B_BROWSER_TEMPLATE_ID: env.TENCENT_AGS_BROWSER_TEMPLATE_ID }),
  });
  return {
    apiKey: config.apiKey,
    domain: config.domain as string,
    templateId: config.templateId,
    ...(config.browserTemplateId === undefined
      ? {}
      : { browserTemplateId: config.browserTemplateId }),
  };
}

/**
 * 读取 E2B 兼容供应商（含腾讯 AGS 冒烟复用）的环境变量。仅冒烟使用：错误信息只给出变量语义，不回显值。
 */
export function e2bConfigFromEnv(
  env: NodeJS.ProcessEnv,
): E2BGatewayOptions & { readonly templateId: string; readonly browserTemplateId?: string } {
  const apiKey = normalizedRequiredText(env.E2B_API_KEY, "缺少 E2B API Key");
  const templateId = normalizedRequiredText(env.E2B_TEMPLATE_ID, "缺少 E2B Template ID");
  validateTemplateId(templateId);
  const browserTemplateId = normalizedOptionalText(env.E2B_BROWSER_TEMPLATE_ID);
  if (browserTemplateId !== undefined) validateTemplateId(browserTemplateId);
  const domain = normalizedOptionalText(env.E2B_DOMAIN);
  return {
    apiKey,
    templateId,
    ...(browserTemplateId === undefined ? {} : { browserTemplateId }),
    ...(domain === undefined ? {} : { domain }),
  };
}

function normalizedOptionalText(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function normalizedRequiredText(value: string | undefined, message: string): string {
  const normalized = normalizedOptionalText(value);
  if (normalized === undefined) throw new SandboxRuntimeError("INVALID_ARGUMENT", message);
  return normalized;
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new SandboxRuntimeError("INVALID_ARGUMENT", "CubeSandbox Proxy 端口非法");
  }
  return parsed;
}
