import { ALIYUN_SANDBOX_MIN_TTL_SECONDS, validateAliyunSandboxDomain } from "@hoox/domain/aliyun-sandbox";
import { E2BSandboxGateway, type E2BGatewayOptions, type E2BSdkFacade } from "./e2b-gateway.js";
import { SandboxRuntimeError } from "./errors.js";
import type { OperationControl, SandboxCreateInput } from "./types.js";

export interface AliyunGatewayOptions extends E2BGatewayOptions {
  readonly domain: string;
}

export class AliyunSandboxGateway extends E2BSandboxGateway {
  override readonly providerKey = "aliyun" as const;
  protected override readonly network = { allowPublicTraffic: false };
  private readonly apiUrl: string;

  constructor(options: AliyunGatewayOptions, sdk?: E2BSdkFacade) {
    validateAliyunSandboxDomain(options.domain);
    super(options, sdk);
    this.apiUrl = `https://api.${options.domain}`;
  }

  protected override connection(requestTimeoutMs: number, signal?: AbortSignal) {
    // SDK 会回退到进程级 E2B 设置。无法显式清空的两个选项必须在发送请求前拒绝。
    if (process.env.E2B_SANDBOX_URL || process.env.E2B_ACCESS_TOKEN)
      throw new SandboxRuntimeError("INVALID_ARGUMENT", "使用阿里云沙箱时请移除全局 E2B_SANDBOX_URL 和 E2B_ACCESS_TOKEN");
    return { ...super.connection(requestTimeoutMs, signal), apiUrl: this.apiUrl, debug: false };
  }

  override async create(input: SandboxCreateInput, control: OperationControl = {}) {
    if (input.volumeMounts?.length)
      throw new SandboxRuntimeError("INVALID_ARGUMENT", "阿里云沙箱不支持 Cube Volume");
    const ttl = input.ttlSeconds;
    if (ttl !== undefined && Number.isSafeInteger(ttl) && ttl > 0 && ttl < ALIYUN_SANDBOX_MIN_TTL_SECONDS) {
      if (input.lifecycle?.onTimeout === "pause" || input.lifecycle?.autoResume)
        throw new SandboxRuntimeError("INVALID_ARGUMENT", "阿里云对话沙箱存活时间至少为 300 秒");
      // 普通创建的短时探测按平台实际下限计时，操作超时仍由调用方控制。
      if (ttl < 60) return super.create({ ...input, ttlSeconds: 60 }, control);
    }
    return super.create(input, control);
  }
}
