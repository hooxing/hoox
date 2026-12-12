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
    "  --json                      标准输出只写模板结果 JSON，错误写入标准错误",
    "  私有仓库读取凭据由 E2B_REGISTRY_USERNAME 和 E2B_REGISTRY_PASSWORD 成对提供。",
  ].join("\n");
}

function describeBuildFailure(error, phase) {
  const message = error instanceof Error ? error.message : "";
  if (error?.name === "AuthenticationError") {
    if (message.startsWith("Invalid API key format")) {
      return "E2B_API_KEY_FORMAT：请使用 E2B API Keys 页面生成的 Key，格式为 e2b_ 加十六进制字符。";
    }
    return "E2B_API_UNAUTHORIZED（HTTP 401）：请检查 Key 是否有效并属于目标 E2B 团队。";
  }
  if (error?.name === "RateLimitError") {
    return "E2B_API_RATE_LIMITED（HTTP 429）：请求过多，请稍后重试。";
  }
  // 锁定版 SDK 将其他 HTTP 状态码放在 BuildError 消息开头。只取数字，不输出响应正文。
  const status = error?.name === "BuildError" ? /^([45]\d{2}): /u.exec(message)?.[1] : undefined;
  if (status === "403") {
    return "E2B_API_FORBIDDEN（HTTP 403）：请检查目标团队与模板构建权限。";
  }
  if (status !== undefined)
    return `E2B_API_ERROR（HTTP ${status}）：请检查 E2B API 请求或团队配额。`;
  if (
    error?.name === "TimeoutError" ||
    error?.name === "AbortError" ||
    message === "fetch failed"
  ) {
    return "E2B_API_CONNECTION_FAILED：请检查 E2B API 连通性及超时。";
  }
  if (error?.name === "BuildError" && phase === "远端构建") {
    if (/\b(?:pull|pulling|manifest unknown|failed to resolve image)\b/iu.test(message)) {
      return "E2B_IMAGE_PULL_FAILED：请核对镜像 digest、GHCR 可见性或只读拉取凭据。";
    }
    return "E2B_REMOTE_BUILD_FAILED：请在 E2B 控制台查看模板构建记录。";
  }
  return "E2B_BUILD_FAILED：请在 E2B 控制台核对是否已创建构建。";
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
  const apiKey = process.env.E2B_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("E2B_API_KEY_MISSING：请提供目标团队的 E2B API Key。");
  }

  let e2bModule;
  try {
    e2bModule = requireSandboxDependency("e2b");
  } catch {
    throw new Error(
      "未找到 @hoox/sandbox 声明的 e2b SDK。请先在仓库根目录执行 corepack pnpm install --frozen-lockfile。",
    );
  }

  const { Template } = e2bModule;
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
  let phase = "申请构建";
  let buildInfo;
  try {
    buildInfo = await Template.build(template, alias, {
      apiKey,
      cpuCount,
      memoryMB,
      onBuildLogs({ message }) {
        // SDK 先申请构建，再提交镜像定义，最后轮询状态。仅识别 SDK 固定的进度标记。
        if (phase === "申请构建" && message.startsWith("Template created with ID:")) {
          phase = "提交镜像定义";
        } else if (phase === "提交镜像定义" && message === "Waiting for logs...") {
          phase = "远端构建";
        } else {
          return;
        }
        if (!args.json) console.error(`E2B ${args.variant} · ${phase}`);
      },
    });
  } catch (error) {
    throw new Error(
      `E2B ${args.variant} 模板注册失败（${phase}）。${describeBuildFailure(error, phase)}`,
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
