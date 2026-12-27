import { AliyunSandboxGateway, E2BSandboxGateway, TencentAgsSandboxGateway } from "./index.js";
import {
  aliyunSmokeConfigFromEnv,
  e2bConfigFromEnv,
  tencentAgsSmokeConfigFromEnv,
} from "./smoke-env.js";

const ags = process.argv.includes("--tencent-ags");
const aliyun = process.argv.includes("--aliyun");
const configuration = aliyun
  ? aliyunSmokeConfigFromEnv(process.env)
  : ags
    ? tencentAgsSmokeConfigFromEnv(process.env)
    : e2bConfigFromEnv(process.env);
const options = {
  apiKey: configuration.apiKey,
  ...(configuration.domain === undefined ? {} : { domain: configuration.domain }),
  defaultOperationTimeoutMs: 90_000,
};
const gateway = aliyun
  ? new AliyunSandboxGateway({
      ...options,
      domain: configuration.domain as string,
      maxCreateTtlSeconds: 300,
    })
  : ags
    ? new TencentAgsSandboxGateway({ ...options, domain: configuration.domain as string })
    : new E2BSandboxGateway(options);

const sandbox = await gateway.create({
  templateId: configuration.templateId,
  ttlSeconds: 300,
  ...(aliyun ? { lifecycle: { onTimeout: "pause" as const, autoResume: true } } : {}),
});
try {
  const command = await sandbox.command("printf 'e2b-command-ok'");
  if (command.exitCode !== 0 || command.stdout !== "e2b-command-ok") {
    throw new Error("E2B command 冒烟失败");
  }
  for (const [language, code] of [
    ["python", "print('code-ok')"],
    ["javascript", "console.log('code-ok')"],
  ] as const) {
    const output = await sandbox.runCode(code, { language });
    if (output.error || output.stdout.join("").trim() !== "code-ok") {
      throw new Error(`Sandbox ${language} 代码执行冒烟失败`);
    }
  }
  await sandbox.writeFile("/tmp/e2b-runtime-smoke.txt", "e2b-files-ok");
  if ((await sandbox.readFile("/tmp/e2b-runtime-smoke.txt")) !== "e2b-files-ok") {
    throw new Error("E2B files 冒烟失败");
  }
  if ((await gateway.inspect(sandbox.id)) !== "running") {
    throw new Error("E2B inspect 冒烟失败");
  }
  await sandbox.pause();
  if ((await gateway.inspect(sandbox.id)) !== "paused") {
    throw new Error("E2B pause 冒烟失败");
  }
  const resumed = await gateway.connect(sandbox.id);
  if ((await resumed.readFile("/tmp/e2b-runtime-smoke.txt")) !== "e2b-files-ok") {
    throw new Error("Sandbox 恢复后的文件保留冒烟失败");
  }
  const resumedCommand = await resumed.command("printf 'e2b-connect-ok'");
  if (resumedCommand.exitCode !== 0 || resumedCommand.stdout !== "e2b-connect-ok") {
    throw new Error("E2B connect 冒烟失败");
  }
} finally {
  await sandbox.kill({ ignoreNotFound: true, timeoutMs: 90_000 });
}
if ((await gateway.inspect(sandbox.id)) !== "not_found") {
  throw new Error("Sandbox 销毁后仍可查询，冒烟失败");
}
process.stdout.write(
  `${gateway.providerKey} create/command/code/files/inspect/pause/connect/kill 冒烟通过\n`,
);
