#!/usr/bin/env node
/**
 * E2B Build System 2.0 极薄模板构建入口：从已推送的 hoox-office-base 或 hoox-office-browser
 * OCI 镜像创建 E2B 模板（E2B 自动注入其 envd）。
 *
 * 用法：
 *   E2B_API_KEY=... node deploy/sandbox/providers/e2b/build.mjs \
 *     --variant office \
 *     --image ghcr.io/<org>/hoox-office-base:latest \
 *     --alias hoox-office-base
 *
 *   E2B_API_KEY=... node deploy/sandbox/providers/e2b/build.mjs \
 *     --variant browser \
 *     --image ghcr.io/<org>/hoox-office-browser:latest \
 *     --alias hoox-office-browser
 */
import { createRequire } from "node:module";
import process from "node:process";

const requireSandboxDependency = createRequire(
  new URL("../../../../runtime-ts/packages/sandbox/package.json", import.meta.url),
);

const VARIANT_DEFAULTS = Object.freeze({
  office: Object.freeze({
    alias: "hoox-office-base",
    cpuCount: 2,
    memoryMB: 1024,
    minMemoryMB: 1024,
  }),
  browser: Object.freeze({
    alias: "hoox-office-browser",
    cpuCount: 2,
    memoryMB: 2048,
    // 无界面 Chromium 在 <2 GiB RAM 下极易触发 OOM。
    minMemoryMB: 2048,
  }),
});

function parseArgs(argv) {
  const options = { variant: "office" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (
      (arg === "--variant" ||
        arg === "--image" ||
        arg === "--alias" ||
        arg === "--cpu" ||
        arg === "--memory") &&
      next !== undefined
    ) {
      options[arg.slice(2)] = next;
      index += 1;
      continue;
    }
    throw new Error(`未知或缺少参数值的选项：${arg}`);
  }
  return options;
}

function usage() {
  return [
    "用法：E2B_API_KEY=... node deploy/sandbox/providers/e2b/build.mjs [选项]",
    "",
    "选项：",
    "  --variant <office|browser>  镜像变体（默认 office；browser 强制内存 ≥ 2048 MiB）",
    "  --image <oci-image>         已推送到可访问镜像仓库的统一镜像地址（必填）",
    "  --alias <template-name>     E2B 模板名称（默认 hoox-office-base / hoox-office-browser）",
    "  --cpu <count>               vCPU 核数（默认 2）",
    "  --memory <mb>               内存 MiB（偶数；office 默认 1024，browser 默认且最低 2048）",
    "  --json                      只输出模板结果 JSON，省略供应商构建日志",
    "  私有仓库读取凭据由 E2B_REGISTRY_USERNAME 和 E2B_REGISTRY_PASSWORD 成对提供。",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }

  const preset = VARIANT_DEFAULTS[args.variant];
  if (!preset) {
    throw new Error(`--variant 只能是 office 或 browser，当前为：${args.variant}`);
  }
  if (!args.image) {
    throw new Error(
      "必须通过 --image 指定已推送的 OCI 镜像地址（如 ghcr.io/<org>/hoox-office-base:latest）",
    );
  }

  const alias = args.alias ?? preset.alias;
  const cpuCount = args.cpu ? Number.parseInt(args.cpu, 10) : preset.cpuCount;
  const memoryMB = args.memory ? Number.parseInt(args.memory, 10) : preset.memoryMB;

  if (!Number.isInteger(cpuCount) || cpuCount < 1) {
    throw new Error(`--cpu 必须为正整数，当前为：${args.cpu}`);
  }
  if (!Number.isInteger(memoryMB) || memoryMB < preset.minMemoryMB || memoryMB % 2 !== 0) {
    throw new Error(
      `--memory 必须为偶数且不低于 ${preset.minMemoryMB} MiB（variant=${args.variant}），当前为：${memoryMB}`,
    );
  }

  const username = process.env.E2B_REGISTRY_USERNAME;
  const password = process.env.E2B_REGISTRY_PASSWORD;
  if (Boolean(username) !== Boolean(password)) {
    throw new Error("E2B_REGISTRY_USERNAME 和 E2B_REGISTRY_PASSWORD 必须成对提供。");
  }
  const credentials = username && password ? { username, password } : undefined;

  let e2bModule;
  try {
    e2bModule = requireSandboxDependency("e2b");
  } catch {
    throw new Error(
      "未找到 @hoox/sandbox 声明的 e2b SDK。请先在仓库根目录执行 corepack pnpm install --frozen-lockfile。",
    );
  }

  const { Template, defaultBuildLogger } = e2bModule;
  if (typeof Template !== "function" || typeof Template.build !== "function") {
    throw new Error(
      "当前 e2b SDK 版本不支持 Build System 2.0（缺少 Template.build），请升级到 e2b v2+。",
    );
  }

  let template = Template()
    .fromImage(args.image, credentials)
    .setWorkdir("/workspace")
    .setUser("user");
  if (args.variant === "browser") {
    // E2B envd 的命令执行不会自动继承全部 OCI ENV，显式写入模板元数据确保运行期可见。
    template = template.setEnvs({
      AGENT_BROWSER_EXECUTABLE_PATH: "/usr/bin/chromium",
      AGENT_BROWSER_ARGS: "--no-sandbox,--disable-dev-shm-usage",
    });
  }
  const logBuild = !args.json && !credentials && typeof defaultBuildLogger === "function";
  let buildInfo;
  try {
    buildInfo = await Template.build(template, alias, {
      cpuCount,
      memoryMB,
      ...(logBuild ? { onBuildLogs: defaultBuildLogger() } : {}),
    });
  } catch (error) {
    if (logBuild) throw error;
    throw new Error(
      `E2B ${args.variant} 模板注册失败。请在 E2B 控制台检查构建记录与镜像拉取权限。`,
    );
  }

  console.log(
    JSON.stringify({
      variant: args.variant,
      image: args.image,
      alias,
      cpuCount,
      memoryMB,
      templateId: buildInfo.templateId,
    }),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
