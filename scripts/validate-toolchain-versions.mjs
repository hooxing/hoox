import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflowsDirectory = join(repositoryRoot, ".github", "workflows");
const scriptsDirectory = join(repositoryRoot, "scripts");
const exactVersionPattern = /^(\d+)\.(\d+)\.(\d+)$/u;
const packageManagerPattern = /^pnpm@(\d+\.\d+\.\d+)\+sha512\.[A-Za-z0-9+/=]+$/u;
const exactPostgresImageTagPattern =
  /^(\d+)\.(\d+)(?:-[A-Za-z0-9._-]+)?(?:@sha256:[a-f0-9]{64})?$/u;
const composeFilenamePattern = /^docker-compose(?:\.[^.]+)?\.ya?ml$/iu;
const yamlPostgresImagePattern = /^\s*image:\s*["']?postgres:([^\s"'#]+)["']?\s*(?:#.*)?$/gmu;
const scriptPostgresImagePattern = /(["'])postgres:([^\s"']+)\1/gu;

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

function collectComposeFiles(directory) {
  const results = [];
  if (!existsSync(directory)) return results;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectComposeFiles(fullPath));
    } else if (entry.isFile() && composeFilenamePattern.test(entry.name)) {
      results.push(
        Object.freeze({
          name: relative(repositoryRoot, fullPath).replaceAll("\\", "/"),
          content: readFileSync(fullPath, "utf8"),
        }),
      );
    }
  }
  return results;
}

export function readToolchainVersionInputs() {
  const rootComposeFiles = readdirSync(repositoryRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && composeFilenamePattern.test(entry.name))
    .map((entry) =>
      Object.freeze({
        name: entry.name,
        content: readFileSync(join(repositoryRoot, entry.name), "utf8"),
      }),
    );
  const deployComposeFiles = collectComposeFiles(join(repositoryRoot, "deploy"));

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
    composeFiles: Object.freeze(
      [...rootComposeFiles, ...deployComposeFiles].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
    ),
    scripts: Object.freeze(
      readdirSync(scriptsDirectory, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isFile() &&
            /\.(?:mjs|cjs|js|sh)$/iu.test(entry.name) &&
            entry.name !== "validate-toolchain-versions.mjs",
        )
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((entry) =>
          Object.freeze({
            name: `scripts/${entry.name}`,
            content: readFileSync(join(scriptsDirectory, entry.name), "utf8"),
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
    const setupNode = /^\s*(?:-\s*)?uses:\s*["']?actions\/setup-node@/mu;
    const ltsVersion = /^\s*node-version:\s*lts\/\*[ \t]*$/mu;
    const consumerLtsSteps =
      workflow.name === "npm-pack.yml"
        ? collectWorkflowStepBlocks(workflow.content).filter(
            (step) => setupNode.test(step) && ltsVersion.test(step),
          )
        : [];
    if (workflow.name === "npm-pack.yml" && consumerLtsSteps.length !== 1) {
      issues.push("npm-pack.yml 必须有且只有一个面向 npm 消费者的 Node.js LTS 步骤");
    }
    const pinnedContent =
      consumerLtsSteps.length === 1 ? workflow.content.replace(ltsVersion, "") : workflow.content;
    const setupNodeCount = [
      ...workflow.content.matchAll(/^\s*(?:-\s*)?uses:\s*["']?actions\/setup-node@/gmu),
    ].length;
    const nodeVersionFileCount = [
      ...workflow.content.matchAll(
        /^\s*node-version-file:\s*["']?\.node-version["']?\s*(?:#.*)?$/gmu,
      ),
    ].length;
    totalSetupNodeCount += setupNodeCount;
    if (nodeVersionFileCount + Number(consumerLtsSteps.length === 1) !== setupNodeCount) {
      issues.push(`${workflow.name} 中所有 setup-node 步骤都必须读取 .node-version`);
    }
    if (/^\s*node-version:\s*/mu.test(pinnedContent)) {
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

  const composeFiles = input.composeFiles ?? [];
  if (composeFiles.length === 0) {
    issues.push("未找到任何 Docker Compose 配置文件");
  }

  const postgresImages = [];
  for (const workflow of input.workflows) {
    for (const match of workflow.content.matchAll(yamlPostgresImagePattern)) {
      postgresImages.push({ source: `.github/workflows/${workflow.name}`, tag: match[1] });
    }
  }
  for (const composeFile of composeFiles) {
    for (const match of composeFile.content.matchAll(yamlPostgresImagePattern)) {
      postgresImages.push({ source: composeFile.name, tag: match[1] });
    }
  }
  for (const scriptFile of input.scripts ?? []) {
    for (const match of scriptFile.content.matchAll(scriptPostgresImagePattern)) {
      postgresImages.push({ source: scriptFile.name, tag: match[2] });
    }
  }

  if (postgresImages.length === 0) {
    issues.push("未找到任何 PostgreSQL 镜像版本声明");
  } else {
    for (const image of postgresImages) {
      if (!exactPostgresImageTagPattern.test(image.tag)) {
        issues.push(`${image.source} 的 PostgreSQL 镜像必须固定精确小版本：postgres:${image.tag}`);
      }
    }
    const uniquePostgresTags = [...new Set(postgresImages.map((image) => image.tag))];
    if (uniquePostgresTags.length > 1) {
      const detail = postgresImages
        .map((image) => `${image.source}=postgres:${image.tag}`)
        .join("，");
      issues.push(`PostgreSQL 镜像版本不一致：${detail}`);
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
  console.info("Node.js、pnpm 与 PostgreSQL 工具链版本契约验证通过");
}
