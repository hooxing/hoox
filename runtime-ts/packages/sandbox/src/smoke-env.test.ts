import { describe, expect, it } from "vitest";
import {
  cubeSmokeConfigFromEnv,
  e2bConfigFromEnv,
  tencentAgsSmokeConfigFromEnv,
} from "./smoke-env.js";

describe("CubeSandbox 冒烟环境读取", () => {
  it("空白 API key 按匿名配置处理，不覆盖 SDK 的显式 null 边界", () => {
    expect(
      cubeSmokeConfigFromEnv({
        CUBESANDBOX_API_URL: "http://127.0.0.1:3000",
        CUBESANDBOX_TEMPLATE_ID: "template-test",
        CUBESANDBOX_API_KEY: "   ",
      }),
    ).toMatchObject({ apiKey: null });
  });

  it("只读取 CUBESANDBOX_* 键，旧 CUBE_* 键不再作为回退", () => {
    expect(() =>
      cubeSmokeConfigFromEnv({
        CUBE_API_URL: "http://127.0.0.1:3000",
        CUBE_TEMPLATE_ID: "template-test",
      }),
    ).toThrow("缺少 CubeSandbox API URL 或模板 ID");
    expect(
      cubeSmokeConfigFromEnv({
        CUBESANDBOX_API_URL: "http://127.0.0.1:3000",
        CUBESANDBOX_TEMPLATE_ID: "template-test",
        CUBE_API_KEY: "legacy-key",
        CUBE_PROXY_NODE_IP: "10.0.0.9",
        CUBE_PROXY_PORT_HTTP: "8443",
        CUBE_PROXY_SCHEME: "https",
      }),
    ).toEqual({
      apiUrl: "http://127.0.0.1:3000",
      templateId: "template-test",
      apiKey: null,
      proxyNodeIp: "127.0.0.1",
      proxyScheme: "http",
    });
  });

  it("显式 CUBESANDBOX_* Proxy 配置优先于推导，非法端口失败关闭", () => {
    expect(
      cubeSmokeConfigFromEnv({
        CUBESANDBOX_API_URL: "http://127.0.0.1:3000",
        CUBESANDBOX_TEMPLATE_ID: "template-test",
        CUBESANDBOX_PROXY_NODE_IP: "10.0.0.9",
        CUBESANDBOX_PROXY_PORT: "8443",
        CUBESANDBOX_PROXY_SCHEME: "https",
      }),
    ).toMatchObject({ proxyNodeIp: "10.0.0.9", proxyPort: 8443, proxyScheme: "https" });
    expect(() =>
      cubeSmokeConfigFromEnv({
        CUBESANDBOX_API_URL: "http://127.0.0.1:3000",
        CUBESANDBOX_TEMPLATE_ID: "template-test",
        CUBESANDBOX_PROXY_PORT: "70000",
      }),
    ).toThrow("CubeSandbox Proxy 端口非法");
  });

  it("未显式配置 Proxy 时从 API URL 推导同机数据面", () => {
    expect(
      cubeSmokeConfigFromEnv({
        CUBESANDBOX_API_URL: "http://127.0.0.1:3000",
        CUBESANDBOX_TEMPLATE_ID: "template-test",
      }),
    ).toMatchObject({ proxyNodeIp: "127.0.0.1", proxyScheme: "http" });
  });
});

describe("腾讯云 AGS 冒烟环境读取", () => {
  it("只使用 AGS 配置，不能回退到 E2B 凭据", () => {
    expect(() =>
      tencentAgsSmokeConfigFromEnv({
        E2B_API_KEY: "e2b-secret",
        E2B_DOMAIN: "e2b.example.invalid",
        E2B_TEMPLATE_ID: "base",
      }),
    ).toThrow("TENCENT_AGS_API_KEY");
    expect(
      tencentAgsSmokeConfigFromEnv({
        TENCENT_AGS_API_KEY: " test-ags ",
        TENCENT_AGS_DOMAIN: " ags.example.invalid ",
        TENCENT_AGS_TEMPLATE_ID: " hoox ",
      }),
    ).toEqual({ apiKey: "test-ags", domain: "ags.example.invalid", templateId: "hoox" });
  });
});

describe("E2B 环境配置", () => {
  it("读取并裁剪真实冒烟所需配置", () => {
    expect(
      e2bConfigFromEnv({
        E2B_API_KEY: "  test-key  ",
        E2B_TEMPLATE_ID: "  agent-template  ",
        E2B_DOMAIN: "  e2b.example.invalid  ",
      }),
    ).toEqual({ apiKey: "test-key", templateId: "agent-template", domain: "e2b.example.invalid" });
  });

  it("缺少凭据或 Template 时只返回稳定错误且不回显值", () => {
    expect(() => e2bConfigFromEnv({ E2B_TEMPLATE_ID: "agent-template" })).toThrow(
      "缺少 E2B API Key",
    );
    expect(() => e2bConfigFromEnv({ E2B_API_KEY: "secret-value" })).toThrow("缺少 E2B Template ID");
  });
});
