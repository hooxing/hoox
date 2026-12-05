import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { validateEnvironmentExample } from "./env-contract.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function isCiEnvironment(env = process.env) {
  const ci = env.CI?.trim().toLowerCase();
  return ci === "true" || ci === "1" || env.GITHUB_ACTIONS?.trim().toLowerCase() === "true";
}

export function validateComposeConfig(options = {}) {
  const { spawn = spawnSync, env = process.env, cwd = repositoryRoot } = options;
  const inCi = isCiEnvironment(env);

  const probe = spawn("docker", ["compose", "version"], {
    cwd,
    env,
    stdio: "ignore",
  });
  if (probe.error?.code === "ENOENT") {
    if (inCi) {
      return {
        status: "failed",
        message: "CI 环境缺少 docker 命令，无法执行 Docker Compose 配置展开校验",
      };
    }
    return {
      status: "skipped",
      message:
        "跳过 Docker Compose 配置展开校验：本机未找到 docker 命令（CI 环境中该项为必选门禁）",
    };
  }
  if (probe.error || probe.status !== 0) {
    if (inCi) {
      return {
        status: "failed",
        message: "CI 环境未启用 docker compose v2，无法执行 Docker Compose 配置展开校验",
      };
    }
    return {
      status: "skipped",
      message:
        "跳过 Docker Compose 配置展开校验：本机未启用 docker compose v2（CI 环境中该项为必选门禁）",
    };
  }

  // 只使用可提交的 .env.example 校验 Compose 展开，不透传标准输出/错误流以避免意外泄露宿主环境变量值。
  const check = spawn(
    "docker",
    ["compose", "--env-file", ".env.example", "-f", "docker-compose.dev.yml", "config", "--quiet"],
    {
      cwd,
      env,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  if (check.error || check.status !== 0) {
    return {
      status: "failed",
      message: `Docker Compose 配置展开校验失败（退出码 ${check.status ?? "未知"}）`,
    };
  }
  return {
    status: "passed",
    message: "Docker Compose 配置展开校验通过",
  };
}

export function validateComposePostgresBootstrap(source) {
  const values = Object.fromEntries(
    source.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/u);
      return match ? [[match[1], match[2]]] : [];
    }),
  );
  try {
    const bootstrap = new URL(values.DATABASE_BOOTSTRAP_URL);
    if (
      bootstrap.username !== values.POSTGRES_BOOTSTRAP_USER ||
      decodeURIComponent(bootstrap.password) !== values.POSTGRES_BOOTSTRAP_PASSWORD
    ) {
      return ["DATABASE_BOOTSTRAP_URL 与 Compose PostgreSQL bootstrap 用户配置不一致"];
    }
  } catch {
    // 通用变量契约会报告缺失或格式问题；此处避免输出连接串内容。
  }
  return [];
}

export function validateExampleSource(source) {
  return [...validateEnvironmentExample(source), ...validateComposePostgresBootstrap(source)];
}

async function main() {
  // 该命令只读取可提交的示例文件，禁止读取真实 .env。
  const source = await readFile(new URL("../.env.example", import.meta.url), "utf8");
  const issues = validateExampleSource(source);

  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
    return;
  }
  console.log("环境变量示例契约校验通过（未读取真实 .env）");

  const compose = validateComposeConfig();
  if (compose.status === "failed") {
    console.error(compose.message);
    process.exitCode = 1;
  } else if (compose.status === "skipped") {
    console.warn(compose.message);
  } else {
    console.log(compose.message);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error("环境变量示例校验失败");
    process.exitCode = 1;
  });
}
