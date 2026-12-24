import { describe, expect, it } from "vitest";
import {
  assertBackupSecrets,
  completeSecrets,
  renderEnvironmentFiles,
} from "../deploy/selfhost/init.mjs";

const secrets = completeSecrets({});

/** 返回出现某个秘密值的服务 env 文件名。 */
function holders(secret: string | undefined, files: ReturnType<typeof renderEnvironmentFiles>) {
  if (!secret) throw new Error("秘密缺失");
  return Object.entries(files)
    .filter(([, values]) => Object.values(values).some((value) => value.includes(secret)))
    .map(([service]) => service)
    .sort();
}

describe("自托管首次启动配置", () => {
  it("沿用已有秘密，只为新增项补值", () => {
    const completed = completeSecrets({ modelCredentialKey: "kept-value" });

    expect(completed.modelCredentialKey).toBe("kept-value");
    expect(completeSecrets(completed)).toEqual(completed);
    for (const value of Object.values(secrets)) expect(value).toMatch(/^[\w-]+$/u);
  });

  it("恢复前拒绝损坏或不完整的秘密文件，且不带出原文", () => {
    expect(() => assertBackupSecrets(JSON.stringify(secrets))).not.toThrow();
    for (const content of ["", "{}", "null", '{"modelCredentialKey":"leak-me'])
      expect(() => assertBackupSecrets(content)).toThrow(/^备份的秘密文件(不是合法 JSON|不完整)$/u);
  });

  it("每个秘密只进入需要它的服务", () => {
    const files = renderEnvironmentFiles(secrets);

    expect(holders(secrets.postgresAdminPassword, files)).toEqual(["infra"]);
    expect(holders(secrets.password_MIGRATOR, files)).toEqual(["infra", "migration"]);
    expect(holders(secrets.installationSetupToken, files)).toEqual(["api"]);
    expect(holders(secrets.betterAuthSecret, files)).toEqual(["admin", "api"]);
    expect(holders(secrets.modelCredentialKey, files)).toEqual([
      "admin",
      "api",
      "scheduler",
      "worker",
    ]);
    expect(holders(secrets.skillS3SecretKey, files)).toEqual(["admin"]);
  });

  it("对象下载与应用必须是不同 origin", () => {
    expect(() =>
      renderEnvironmentFiles(secrets, {
        publicUrl: "https://hoox.example.invalid",
        filesUrl: "https://hoox.example.invalid",
      }),
    ).toThrow("不同的 origin");
    expect(() =>
      renderEnvironmentFiles(secrets, { publicUrl: "https://hoox.example.invalid/app" }),
    ).toThrow("HOOX_PUBLIC_URL");
  });

  it("公网地址写入应用与对象下载配置，非回环 HTTP 不作为后台授权地址", () => {
    const secure = renderEnvironmentFiles(secrets, {
      publicUrl: "https://hoox.example.invalid",
      filesUrl: "https://files.example.invalid",
    });
    expect(secure.api.API_PUBLIC_ORIGIN).toBe("https://hoox.example.invalid");
    expect(secure.api.BETTER_AUTH_TRUSTED_ORIGINS).toBe("https://hoox.example.invalid");
    expect(secure.api.S3_PUBLIC_ENDPOINT).toBe("https://files.example.invalid");
    expect(secure.admin.ADMIN_WEB_URL).toBe("https://hoox.example.invalid/admin/");

    const plain = renderEnvironmentFiles(secrets, {
      publicUrl: "http://hoox.example.invalid",
      filesUrl: "http://files.example.invalid",
    });
    expect(plain.admin).not.toHaveProperty("ADMIN_WEB_URL");
  });
});
