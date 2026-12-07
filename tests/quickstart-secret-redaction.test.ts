import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  collectSecretValues,
  createSecretRedactor,
  redactSecrets,
  runCommandWithRedactedOutput,
} from "../scripts/quickstart.mjs";

function memoryWriter() {
  let content = "";
  return {
    write(chunk: string) {
      content += chunk;
    },
    read() {
      return content;
    },
  };
}

describe("quickstart 子进程凭据脱敏", () => {
  const leadingDashSecret = "-minioFlag_A9+b/c=d@2026";
  const overlappingBase = "overlapSecretValue_987654";
  const prefixedMinioPassword = `s3_${overlappingBase}`;
  const dbPassword = "pg+pass/word=with%special@chars";
  const cursorSecret = "cursorSigningKey_boundary_1234";
  const fixtureEnv = {
    POSTGRES_HOST_PORT: "55432",
    MINIO_HOST_PORT: "19110",
    RESOURCEFS_PROXY_ENABLED: "false",
    POSTGRES_BOOTSTRAP_USER: "database_admin",
    POSTGRES_BOOTSTRAP_PASSWORD: dbPassword,
    DATABASE_BOOTSTRAP_URL: `postgresql://database_admin:${encodeURIComponent(dbPassword)}@127.0.0.1:55432/agent_runtime_dev`,
    THREAD_CURSOR_ACTIVE_KID: "current",
    THREAD_CURSOR_SIGNING_KEYS: `current:${cursorSecret}`,
    MINIO_ROOT_USER: "hooxdeadbeef1234",
    MINIO_ROOT_PASSWORD: prefixedMinioPassword,
    S3_ACCESS_KEY_ID: "hooxappcafe123456",
    S3_SECRET_ACCESS_KEY: leadingDashSecret,
    SKILL_PUBLISHER_S3_ACCESS_KEY_ID: "hooxskill99887766",
    SKILL_PUBLISHER_S3_SECRET_ACCESS_KEY: overlappingBase,
    BETTER_AUTH_SECRET: "betterAuthBoundarySecret_0001",
    RESOURCE_FILESYSTEM_SIGNING_KEY: "resourceFsBoundaryKey_0002",
    WEBHOOK_SECRET_ENCRYPTION_KEY: "webhookBoundaryKey_0003",
    MODEL_CREDENTIAL_ENCRYPTION_KEY: "modelBoundaryKey_0004",
    EXTERNAL_TOOL_IDENTITY_ROOT_KEY: "externalToolBoundaryKey_0005",
  };

  it("按长度降序脱敏已知密钥、前导连字符凭据、URL 编码形式与数据库密码，不误伤非敏感字段", () => {
    const secrets = collectSecretValues(fixtureEnv);
    const raw = [
      `mc: <ERROR> flag provided but not defined: ${leadingDashSecret}`,
      `encoded=${encodeURIComponent(leadingDashSecret)}`,
      `root=${fixtureEnv.MINIO_ROOT_USER}:${prefixedMinioPassword}`,
      `skill=${fixtureEnv.SKILL_PUBLISHER_S3_ACCESS_KEY_ID}:${overlappingBase}`,
      `db=${fixtureEnv.DATABASE_BOOTSTRAP_URL}`,
      `unlisted=postgres://app_role:inlineRawSecret_77@127.0.0.1:55432/agent_runtime_dev`,
      `cursor=${fixtureEnv.THREAD_CURSOR_SIGNING_KEYS} raw=${cursorSecret}`,
      "port=55432 proxy=false user=database_admin",
    ].join("\n");

    const sanitized = redactSecrets(raw, secrets);

    for (const forbidden of [
      leadingDashSecret,
      encodeURIComponent(leadingDashSecret),
      prefixedMinioPassword,
      overlappingBase,
      dbPassword,
      encodeURIComponent(dbPassword),
      "inlineRawSecret_77",
      fixtureEnv.MINIO_ROOT_USER,
      fixtureEnv.S3_ACCESS_KEY_ID,
      fixtureEnv.SKILL_PUBLISHER_S3_ACCESS_KEY_ID,
      cursorSecret,
    ]) {
      expect(sanitized).not.toContain(forbidden);
    }
    // s3_<overlappingBase> 必须整体替换为 ***，不能留下 s3_***。
    expect(sanitized).toContain("root=***:***");
    expect(sanitized).toContain("flag provided but not defined: ***");
    expect(sanitized).toContain(
      "postgresql://database_admin:***@127.0.0.1:55432/agent_runtime_dev",
    );
    expect(sanitized).toContain("postgres://app_role:***@127.0.0.1:55432/agent_runtime_dev");
    expect(sanitized).toContain("cursor=*** raw=***");
    expect(sanitized).toContain("port=55432 proxy=false user=database_admin");
  });

  it("流式脱敏器在任意字节/单行超长分片与多字节中文边界下均不泄漏凭据且不破坏 UTF-8", () => {
    const secrets = collectSecretValues(fixtureEnv);
    const redactor = createSecretRedactor(secrets);
    const padding = "x".repeat(9_000);
    const payload = Buffer.from(
      `初始化失败：${padding}${prefixedMinioPassword} 与 ${leadingDashSecret} 结束`,
      "utf8",
    );
    let output = "";
    // 故意按 3 字节切分，同时打断 UTF-8 中文字符与密钥边界。
    for (let offset = 0; offset < payload.length; offset += 3) {
      output += redactor.push(payload.subarray(offset, offset + 3));
    }
    output += redactor.flush();

    expect(output).not.toContain(prefixedMinioPassword);
    expect(output).not.toContain(overlappingBase);
    expect(output).not.toContain(leadingDashSecret);
    expect(output).not.toContain("s3_***");
    expect(output).not.toContain("\uFFFD");
    expect(output).toContain(`初始化失败：${padding}*** 与 *** 结束`);
  });

  it("minio-init 替身子进程失败时，stdout 与 stderr 中的临时 MinIO 凭据均被替换为 ***", async () => {
    const secrets = collectSecretValues(fixtureEnv);
    const stdout = memoryWriter();
    const stderr = memoryWriter();
    const fakeMinioInit = [
      `process.stdout.write("alias=" + ${JSON.stringify(fixtureEnv.MINIO_ROOT_USER)} + "\\n");`,
      // 模拟密钥跨两次 stderr.write 分片输出（不带换行符）后非零退出。
      `const secret = ${JSON.stringify(leadingDashSecret)};`,
      `process.stderr.write("mc: <ERROR> flag provided but not defined: " + secret.slice(0, 7));`,
      `setTimeout(() => {`,
      `  process.stderr.write(secret.slice(7) + " root=" + ${JSON.stringify(prefixedMinioPassword)});`,
      `  process.exit(1);`,
      `}, 10);`,
    ].join("\n");

    await expect(
      runCommandWithRedactedOutput(process.execPath, ["-e", fakeMinioInit], {
        secretValues: secrets,
        stdout,
        stderr,
        stdin: "ignore",
      }),
    ).rejects.toThrow(/命令失败/u);

    expect(stdout.read()).toBe("alias=***\n");
    expect(stderr.read()).toBe("mc: <ERROR> flag provided but not defined: *** root=***");
    expect(stdout.read() + stderr.read()).not.toContain(fixtureEnv.MINIO_ROOT_USER);
    expect(stdout.read() + stderr.read()).not.toContain(leadingDashSecret);
    expect(stdout.read() + stderr.read()).not.toContain(prefixedMinioPassword);
    expect(stdout.read() + stderr.read()).not.toContain(overlappingBase);
  });

  it("子进程无法启动时，错误消息中的凭据同样会被脱敏", async () => {
    const missingBinary = `hoox-nonexistent-${leadingDashSecret}`;
    const stdout = memoryWriter();
    const stderr = memoryWriter();
    await expect(
      runCommandWithRedactedOutput(missingBinary, [], {
        secretValues: [leadingDashSecret],
        stdout,
        stderr,
        stdin: "ignore",
      }),
    ).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return message.includes("命令失败") && !message.includes(leadingDashSecret);
    });
  });

  it("quickstart 主脚本不再对子进程使用 stdio: inherit，并合并为单次全工作区构建", () => {
    const script = readFileSync(new URL("../scripts/quickstart.mjs", import.meta.url), "utf8");
    expect(script).not.toContain('stdio: "inherit"');
    expect(script).toContain('await run("corepack", ["pnpm", "build"])');
    expect(script).toContain('["pnpm", "dev:up", "--skip-build", "--no-browser"]');
  });
});
