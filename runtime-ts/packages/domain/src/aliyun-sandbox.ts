/** 仅使用 Agent Sandbox 极速版开服地域。域名是托管配置版本的一部分。 */
export const ALIYUN_SANDBOX_REGIONS = Object.freeze([
  "cn-beijing",
  "cn-wulanchabu",
  "cn-zhongwei",
  "cn-shanghai",
  "cn-hangzhou",
  "cn-shenzhen",
  "cn-hongkong",
  "ap-southeast-1",
  "ap-southeast-8",
  "ap-northeast-1",
  "us-east-1",
  "us-west-1",
  "eu-central-1",
] as const);
export const ALIYUN_SANDBOX_MIN_TTL_SECONDS = 300;

/** 仅用于承载沙箱配置接口可安全返回给管理员的受控校验原因，避免透出内部或厂商异常。 */
export class SandboxConfigurationValidationError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "SandboxConfigurationValidationError";
  }
}

export function aliyunSandboxDomain(region: string): string {
  if (!ALIYUN_SANDBOX_REGIONS.some((supported) => supported === region))
    throw new SandboxConfigurationValidationError("请选择阿里云 Agent Sandbox 极速版支持的地域");
  return `${region}.sandbox.aliyuncs.com`;
}

export function validateAliyunSandboxDomain(endpoint: string): void {
  if (!ALIYUN_SANDBOX_REGIONS.some((region) => aliyunSandboxDomain(region) === endpoint))
    throw new SandboxConfigurationValidationError("阿里云 Agent Sandbox 域名与支持的地域不符");
}

export function validateAliyunSandboxTtl(ttlSeconds: number): void {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < ALIYUN_SANDBOX_MIN_TTL_SECONDS)
    throw new SandboxConfigurationValidationError("阿里云 Agent Sandbox 实例存活时间至少为 300 秒");
}
