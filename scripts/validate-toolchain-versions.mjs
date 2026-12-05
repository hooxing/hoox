import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflowsDirectory = join(repositoryRoot, ".github", "workflows");
const exactVersionPattern = /^(\d+)\.(\d+)\.(\d+)$/u;
const packageManagerPattern = /^pnpm@(\d+\.\d+\.\d+)\+sha512\.[A-Za-z0-9+/=]+$/u;

function normalizedVersionFile(value) {
  return value.trim();
}

// 仅在 steps 块内按步骤缩进切片，避免其他 Action 的 version 输入误报 pnpm/action-setup。
function collectWorkflowStepBlocks(content) {
  const steps = [];
  let stepsIndent = null;
  let stepIndent = null;
  let current = [];

  const flush = () => {
    if (current.length > 0) {
      steps.push(current.join("\n"));
      current = [];
    }
  };

  for (const line of content.split(/\r?\n/u)) {
    const stepsHeader = /^([ \t]*)steps:\s*(?:#.*)?$/u.exec(line);
    if (stepsHeader !== null) {
      flush();
      stepsIndent = stepsHeader[1].length;
      stepIndent = null;
      continue;
    }
    if (stepsIndent === null) continue;
    if (/^\s*(?:#.*)?$/u.test(line)) continue;

    const indent = /^([ \t]*)/u.exec(line)?.[1].length ?? 0;
    if (indent <= stepsIndent) {
      flush();
      stepsIndent = null;
      stepIndent = null;
      continue;
    }
    const itemMatch = /^([ \t]*)-\s+/u.exec(line);
    if (itemMatch !== null && (stepIndent === null || indent === stepIndent)) {
      flush();
      stepIndent = indent;
      current = [line];
      continue;
    }
    if (stepIndent !== null) {
      current.push(line);
    }
  }
  flush();
  return steps;
}

function hasHardcodedPnpmActionVersion(content) {
  return collectWorkflowStepBlocks(content).some(
    (step) =>
      /^\s*(?:-\s*)?uses:\s*["']?pnpm\/action-setup@/mu.test(step) &&
      /^\s*version:\s*/mu.test(step),
  );
}

export function readToolchainVersionInputs() {
  return Object.freeze({
    packageJson: JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")),
    nodeVersionFile: readFileSync(join(repositoryRoot, ".node-version"), "utf8"),
    nvmrc: readFileSync(join(repositoryRoot, ".nvmrc"), "utf8"),
    workflows: Object.freeze(
      readdirSync(workflowsDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.ya?ml$/iu.test(entry.name))
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((entry) =>
          Object.freeze({
            name: entry.name,
            content: readFileSync(join(workflowsDirectory, entry.name), "utf8"),
          }),
        ),
    ),
    dockerfiles: Object.freeze(
      readdirSync(repositoryRoot, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.startsWith("Dockerfile"))
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((entry) =>
          Object.freeze({
            name: entry.name,
            content: readFileSync(join(repositoryRoot, entry.name), "utf8"),
          }),
        ),
    ),
  });
}

export function validateToolchainVersions(input) {
  const issues = [];
  const runtimeVersion = input.packageJson.engines?.node;
  const runtimeMatch =
    typeof runtimeVersion === "string" ? exactVersionPattern.exec(runtimeVersion) : null;
  if (runtimeMatch === null) {
    issues.push("package.json#engines.node 必须是精确版本");
    return issues;
  }

  for (const [file, value] of [
    [".node-version", input.nodeVersionFile],
    [".nvmrc", input.nvmrc],
  ]) {
    if (normalizedVersionFile(value) !== runtimeVersion) {
      issues.push(`${file} 与 package.json#engines.node 不一致`);
    }
  }

  const nodeTypesVersion = input.packageJson.devDependencies?.["@types/node"];
  const nodeTypesMatch =
    typeof nodeTypesVersion === "string" ? exactVersionPattern.exec(nodeTypesVersion) : null;
  if (nodeTypesMatch === null) {
    issues.push("@types/node 必须使用精确版本");
  } else if (nodeTypesMatch[1] !== runtimeMatch[1]) {
    issues.push("@types/node 必须与 Node.js 运行时保持相同主版本");
  }

  const packageManager = input.packageJson.packageManager;
  const packageManagerMatch =
    typeof packageManager === "string" ? packageManagerPattern.exec(packageManager) : null;
  if (packageManagerMatch === null) {
    issues.push("packageManager 必须固定 pnpm 精确版本与 registry integrity");
  }

  for (const [name, command] of Object.entries(input.packageJson.scripts ?? {})) {
    if (typeof command === "string" && /(?<!corepack )\bpnpm\s/u.test(command)) {
      issues.push(`package.json 脚本不得绕过 Corepack 调用 pnpm：${name}`);
    }
  }

  if (input.workflows.length === 0) {
    issues.push("未找到任何 GitHub Actions 工作流文件");
  }

  let totalSetupNodeCount = 0;
  for (const workflow of input.workflows) {
    const setupNodeCount = [
      ...workflow.content.matchAll(/^\s*(?:-\s*)?uses:\s*["']?actions\/setup-node@/gmu),
    ].length;
    const nodeVersionFileCount = [
      ...workflow.content.matchAll(
        /^\s*node-version-file:\s*["']?\.node-version["']?\s*(?:#.*)?$/gmu,
      ),
    ].length;
    totalSetupNodeCount += setupNodeCount;
    if (nodeVersionFileCount !== setupNodeCount) {
      issues.push(`${workflow.name} 中所有 setup-node 步骤都必须读取 .node-version`);
    }
    if (/^\s*node-version:\s*/mu.test(workflow.content)) {
      issues.push(`${workflow.name} 不得重复硬编码 Node.js 版本`);
    }
    if (hasHardcodedPnpmActionVersion(workflow.content)) {
      issues.push(`${workflow.name} 的 pnpm/action-setup 不得重复硬编码 pnpm 版本`);
    }
    if (packageManagerMatch !== null) {
      for (const match of workflow.content.matchAll(/\bpnpm@(\d+\.\d+\.\d+)\b/gu)) {
        if (match[1] !== packageManagerMatch[1]) {
          issues.push(`${workflow.name} 的 pnpm 版本不一致`);
        }
      }
    }
  }
  if (input.workflows.length > 0 && totalSetupNodeCount === 0) {
    issues.push("GitHub Actions 工作流中未找到任何 setup-node 步骤");
  }

  for (const dockerfile of input.dockerfiles) {
    for (const match of dockerfile.content.matchAll(
      /^FROM\s+node:([^\s@]+)(?:@[^\s]+)?(?:\s+AS\s+\S+)?\s*$/gimu,
    )) {
      const tag = match[1];
      if (tag !== runtimeVersion && !tag.startsWith(`${runtimeVersion}-`)) {
        issues.push(`${dockerfile.name} 的 Node.js 基础镜像版本不一致`);
      }
    }
    if (packageManagerMatch !== null) {
      for (const match of dockerfile.content.matchAll(/\bpnpm@(\d+\.\d+\.\d+)\b/gu)) {
        if (match[1] !== packageManagerMatch[1]) {
          issues.push(`${dockerfile.name} 的 pnpm 版本不一致`);
        }
      }
    }
  }

  return [...new Set(issues)].sort();
}

export function validateToolchainVersionContract() {
  return validateToolchainVersions(readToolchainVersionInputs());
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = validateToolchainVersionContract();
  if (issues.length > 0) throw new Error(issues.join("\n"));
  console.info("Node.js 与 pnpm 工具链版本契约验证通过");
}
