import { stringEnvironmentField } from "./environment.js";

export const aliyunSandboxCredentialEnvironmentFields = Object.freeze({
  ALIYUN_SANDBOX_API_KEY: stringEnvironmentField({
    secret: true,
    maxLength: 8_192,
    requiredIn: [],
  }),
  ALIYUN_SANDBOX_REGION: stringEnvironmentField({ maxLength: 64, requiredIn: [] }),
});

/**
 * 腾讯云 AGS 凭据字段，Worker 与 Scheduler 共用同一定义。必填性、模板与 TTL 等仍由各进程
 * 按自身 Provider 装配决定，此处只保证同一键的类型、秘密标记与长度上限不分叉。
 */
export const tencentAgsCredentialEnvironmentFields = Object.freeze({
  TENCENT_AGS_API_KEY: stringEnvironmentField({ secret: true, maxLength: 8_192, requiredIn: [] }),
  TENCENT_AGS_DOMAIN: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
});

/**
 * CubeSandbox API key 字段。两个进程的长度上限历史上不同（Worker 4096、Scheduler 8192），
 * 本函数不统一上限，由调用方显式传入以保持各自的接收边界不变。
 */
export function cubeSandboxApiKeyEnvironmentField(maxLength: number) {
  return stringEnvironmentField({ secret: true, maxLength, requiredIn: [] });
}
