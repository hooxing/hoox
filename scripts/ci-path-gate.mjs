import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SHARED_INFRA_FILES = new Set([
  ".github/workflows/ci-tested-revision.yml",
  "scripts/ci-pr-proof.mjs",
  ".github/workflows/ci.yml",
  ".node-version",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/ci-path-gate.mjs",
  "tsconfig.base.json",
  "tsconfig.json",
]);

export const BROWSER_WORKSPACE_DIRS = Object.freeze([
  "runtime-ts/apps/admin-web",
  "runtime-ts/apps/web",
  "runtime-ts/packages/chat-ui",
  "runtime-ts/packages/context-policy",
  "runtime-ts/packages/domain",
  "runtime-ts/packages/landing-demo",
  "runtime-ts/packages/process-runtime",
  "runtime-ts/packages/protocol",
  "runtime-ts/packages/run-contracts",
  "runtime-ts/packages/sdk",
  "runtime-ts/packages/skill",
  "runtime-ts/packages/trajectory",
  "runtime-ts/packages/ui-theme",
  "runtime-ts/packages/workspace",
  "runtime-ts/vendor/deepseek-markdown",
  "runtime-ts/vendor/fluent-emoji-animals",
]);

export const QUICKSTART_WORKSPACE_DIRS = Object.freeze([
  "runtime-ts/apps/admin-control-api",
  "runtime-ts/apps/admin-web",
  "runtime-ts/apps/agent-worker",
  "runtime-ts/apps/api",
  "runtime-ts/apps/scheduler",
  "runtime-ts/apps/skill-admin-api",
  "runtime-ts/apps/web",
  "runtime-ts/packages/admin-control",
  "runtime-ts/packages/artifact",
  "runtime-ts/packages/automation",
  "runtime-ts/packages/chat-ui",
  "runtime-ts/packages/context-policy",
  "runtime-ts/packages/domain",
  "runtime-ts/packages/identity",
  "runtime-ts/packages/landing-demo",
  "runtime-ts/packages/memory",
  "runtime-ts/packages/persistence",
  "runtime-ts/packages/pi-adapter",
  "runtime-ts/packages/process-runtime",
  "runtime-ts/packages/prompt-builder",
  "runtime-ts/packages/protocol",
  "runtime-ts/packages/protocol-mapper",
  "runtime-ts/packages/resource",
  "runtime-ts/packages/run-contracts",
  "runtime-ts/packages/sandbox",
  "runtime-ts/packages/sdk",
  "runtime-ts/packages/skill",
  "runtime-ts/packages/thread-title",
  "runtime-ts/packages/tool-router",
  "runtime-ts/packages/trajectory",
  "runtime-ts/packages/ui-theme",
  "runtime-ts/packages/workspace",
  "runtime-ts/vendor/cubesandbox-sdk",
  "runtime-ts/vendor/deepseek-markdown",
  "runtime-ts/vendor/deepseek-v4-tokenizer",
  "runtime-ts/vendor/fluent-emoji-animals",
]);

const QUICKSTART_EXTRA_FILES = new Set([
  ".env.example",
  "README.md",
  "docker-compose.dev.yml",
  "docker-compose.quickstart.yml",
  "scripts/assert-quickstart-isolated.mjs",
  "scripts/cleanup-quickstart-ci.mjs",
  "scripts/cleanup-quickstart.mjs",
  "scripts/development-resourcefs-proxy.mjs",
  "scripts/env-contract.mjs",
  "scripts/quickstart-ci-diagnostics.mjs",
  "scripts/quickstart-project.mjs",
  "scripts/quickstart.mjs",
  "scripts/start-development.mjs",
  "scripts/start-development.ps1",
  "scripts/validate-env-example.mjs",
  "scripts/verify-quickstart-ci.mjs",
]);

const BROWSER_EXTRA_FILES = new Set([
  ".github/workflows/ci-browser-shard.yml",
  "playwright.admin-web.config.ts",
  "playwright.file-preview.config.ts",
]);

const MACOS_PROCESS_EXTRA_FILES = new Set([
  ".github/workflows/process-portability-macos.yml",
  "scripts/remove-workspace-dist.mjs",
  "scripts/start-development.mjs",
  "scripts/start-development.ps1",
  "vitest.config.ts",
]);

const BENCHMARK_EXTRA_FILES = new Set([".env.example", ".github/scripts/start-ci-seaweedfs.sh"]);
const allGates = { quickstart: true, macosProcess: true, browser: true, benchmarkSmoke: true };

function normalizePath(raw) {
  return raw.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

function underAnyDir(filePath, dirs) {
  return dirs.some((dir) => filePath === dir || filePath.startsWith(`${dir}/`));
}

function isVitestUnitTest(filePath) {
  return /(?:^|\/)[^/]+\.test\.tsx?$/u.test(filePath);
}

function isBrowserTestPath(filePath) {
  return /^runtime-ts\/apps\/(?:web|admin-web)\/browser-tests\//u.test(filePath);
}

function isTestingSupportPath(filePath) {
  return /^runtime-ts\/apps\/(?:web|admin-web)\/src\/testing\//u.test(filePath);
}

function matchesQuickstart(filePath) {
  if (QUICKSTART_EXTRA_FILES.has(filePath)) return true;
  if (
    filePath.startsWith("examples/") ||
    filePath.startsWith("runtime-ts/public/") ||
    filePath.startsWith("runtime-ts/managed-skills/")
  ) {
    return true;
  }
  if (!underAnyDir(filePath, QUICKSTART_WORKSPACE_DIRS)) return false;
  return (
    !isVitestUnitTest(filePath) && !isBrowserTestPath(filePath) && !isTestingSupportPath(filePath)
  );
}

function matchesBrowser(filePath) {
  if (BROWSER_EXTRA_FILES.has(filePath) || filePath.startsWith("runtime-ts/public/")) return true;
  if (isBrowserTestPath(filePath)) return true;
  if (!underAnyDir(filePath, BROWSER_WORKSPACE_DIRS)) return false;
  return !isVitestUnitTest(filePath) && !isTestingSupportPath(filePath);
}

function matchesMacosProcess(filePath) {
  if (MACOS_PROCESS_EXTRA_FILES.has(filePath)) return true;
  if (filePath.startsWith("runtime-ts/packages/process-runtime/")) return true;
  if (
    /^runtime-ts\/apps\/(?:api|agent-worker|scheduler|admin-control-api)\/src\/process-entry/u.test(
      filePath,
    )
  ) {
    return true;
  }
  // 任一工作区 manifest 变更都可能改变 process-runtime 专项 clean 构建拓扑。
  return /^runtime-ts\/(?:apps|packages|vendor)\/[^/]+\/package\.json$/u.test(filePath);
}

/**
 * 依据 PR 变更文件路径判定可选/路径门禁 Job 是否需要运行。
 * 任一共享构建与工具链文件变更、或变更列表为空时均失败关闭（全量开启）。
 */
export function classifyChangedPaths(rawPaths) {
  const paths = rawPaths.map(normalizePath).filter(Boolean);
  if (paths.length === 0) return { ...allGates };
  let quickstart = false;
  let macosProcess = false;
  let browser = false;
  let benchmarkSmoke = false;
  for (const filePath of paths) {
    if (SHARED_INFRA_FILES.has(filePath)) return { ...allGates };
    if (!quickstart && matchesQuickstart(filePath)) quickstart = true;
    if (!macosProcess && matchesMacosProcess(filePath)) macosProcess = true;
    if (!browser && matchesBrowser(filePath)) browser = true;
    if (BENCHMARK_EXTRA_FILES.has(filePath) || underAnyDir(filePath, ["runtime-ts", "benchmark"]))
      benchmarkSmoke = true;
    if (quickstart && macosProcess && browser && benchmarkSmoke) break;
  }
  return { quickstart, macosProcess, browser, benchmarkSmoke };
}

function readPullRequestChangedPaths(cwd) {
  // GitHub Actions pull_request 默认检出合成 merge 提交：HEAD^1 为 base，HEAD^2 为 PR head。
  const hasSecondParent = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD^2"], {
    cwd,
    encoding: "utf8",
  });
  if (hasSecondParent.status !== 0) return undefined;
  const diff = spawnSync("git", ["diff", "--name-only", "-z", "HEAD^1", "HEAD"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (diff.status !== 0) return undefined;
  return diff.stdout.split("\0").filter(Boolean);
}

export function evaluatePathGates(options = {}) {
  const eventName = options.eventName ?? process.env.GITHUB_EVENT_NAME ?? "";
  if (eventName !== "pull_request") {
    return {
      ...allGates,
      reason: `非 pull_request 事件（${eventName || "unknown"}），运行完整门禁`,
    };
  }
  const changed = options.changedPaths ?? readPullRequestChangedPaths(options.cwd ?? process.cwd());
  if (changed === undefined || changed.length === 0) {
    return {
      ...allGates,
      reason: "无法可靠解析 PR 变更列表，按失败关闭策略运行完整门禁",
    };
  }
  return {
    ...classifyChangedPaths(changed),
    reason: `已分类 ${changed.length} 个变更文件`,
  };
}

function main() {
  const result = evaluatePathGates();
  console.log(
    `[path-gates] ${result.reason}: quickstart=${result.quickstart}, macos_process=${result.macosProcess}, browser=${result.browser}, benchmark_smoke=${result.benchmarkSmoke}`,
  );
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    appendFileSync(
      outputPath,
      `quickstart=${result.quickstart}\nmacos_process=${result.macosProcess}\nbrowser=${result.browser}\nbenchmark_smoke=${result.benchmarkSmoke}\n`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
