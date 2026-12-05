import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 只检查这些目录中的生产定义；测试与冒烟文件只作为引用来源。 */
const definitionRoots = Object.freeze([join("runtime-ts", "packages"), join("runtime-ts", "apps")]);
/** 引用来源：仓内所有代码，包括测试、脚本与顶层集成测试。第三方、生成与依赖目录不计入。 */
const referenceRoots = Object.freeze(["runtime-ts", "scripts", "tests"]);
const sourceExtensions = Object.freeze([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".js",
  ".jsx",
]);
const skippedDirectories = new Set(["node_modules", "dist", "coverage", ".turbo", "vendor"]);

/**
 * 零引用导出白名单。只放确有理由保留的公共或生成项；每项必须写明理由。
 * 失效项（定义已删除或已有引用）会使检查失败，避免白名单积累噪音。
 */
export const unusedExportAllowlist = Object.freeze([]);

/**
 * 判定规则（保守，宁可漏报不误报）：
 * - 定义：生产源码中以 `export` 声明的函数、类、常量、类型、接口与枚举。
 * - 引用：同一标识符出现在任一其他文件中（含测试、脚本），或在定义文件中除声明外仍出现。
 * - `export ... from` 形式的重导出不计为引用，因此公共 barrel 只转发、不使用时仍视为零引用。
 * - 声明文件（`.d.*`）不参与扫描，它们镜像实现文件的导出，不能作为使用来源。
 */
const reExportStatementPattern =
  /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+["'][^"']+["'];?/gu;
const declarationPattern =
  /^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|function\*?|enum|const|let|var|class|interface|type)\s+([A-Za-z_$][\w$]*)/gmu;
const identifierPattern = /[A-Za-z_$][\w$]*/gu;

function isDeclarationFile(relativePath) {
  return /\.d\.[cm]?tsx?$/u.test(relativePath) || /\.d\.[cm]?js$/u.test(relativePath);
}

function isTestSource(relativePath) {
  return (
    /\.(test|spec)\.[cm]?[tj]sx?$/u.test(relativePath) ||
    relativePath.split(sep).some((segment) => segment === "testing" || segment === "__tests__") ||
    /(^|[/\\])(real-)?[\w-]*smoke\.[cm]?[tj]sx?$/u.test(relativePath)
  );
}

function listSourceFiles(directory) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!skippedDirectories.has(entry.name))
        files.push(...listSourceFiles(join(directory, entry.name)));
      continue;
    }
    if (entry.isFile() && sourceExtensions.some((extension) => entry.name.endsWith(extension))) {
      files.push(join(directory, entry.name));
    }
  }
  return files;
}

function countIdentifiers(source) {
  const counts = new Map();
  for (const match of source.matchAll(identifierPattern)) {
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
  }
  return counts;
}

/**
 * 纯函数：给定文件源码与定义范围，返回零引用导出。
 * @param {readonly { path: string; source: string; definitions: boolean }[]} files
 * @param {readonly { path: string; name: string; reason: string }[]} allowlist
 * @returns {string[]} 排序后的问题描述
 */
export function findUnusedExports(files, allowlist = unusedExportAllowlist) {
  const indexed = files
    .filter((file) => !isDeclarationFile(file.path))
    .map((file) => {
      const referenceSource = file.source.replace(reExportStatementPattern, " ");
      return Object.freeze({
        path: file.path,
        definitions: file.definitions,
        source: file.source,
        counts: countIdentifiers(referenceSource),
      });
    });

  const unused = new Map();
  for (const file of indexed) {
    if (!file.definitions) continue;
    for (const match of file.source.matchAll(declarationPattern)) {
      const name = match[1];
      const ownCount = file.counts.get(name) ?? 0;
      const usedElsewhere = indexed.some(
        (other) => other.path !== file.path && other.counts.has(name),
      );
      if (ownCount <= 1 && !usedElsewhere) {
        const line = file.source.slice(0, match.index).split("\n").length;
        unused.set(`${file.path}\u0000${name}`, { path: file.path, name, line });
      }
    }
  }

  const allowed = new Set(allowlist.map((entry) => `${entry.path}\u0000${entry.name}`));
  const issues = [];
  for (const [key, entry] of unused) {
    if (allowed.has(key)) continue;
    issues.push(
      `${entry.path}:${entry.line} 导出 ${entry.name} 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由`,
    );
  }
  for (const entry of allowlist) {
    if (!unused.has(`${entry.path}\u0000${entry.name}`)) {
      issues.push(`白名单项已失效：${entry.path} 的 ${entry.name} 不再是零引用导出，请移除该项`);
    }
  }
  return [...new Set(issues)].sort();
}

export function readUnusedExportInputs(root = repositoryRoot) {
  const files = new Map();
  const add = (absolutePath, definitions) => {
    const path = relative(root, absolutePath).split(sep).join("/");
    const existing = files.get(path);
    if (existing !== undefined) {
      files.set(path, { ...existing, definitions: existing.definitions || definitions });
      return;
    }
    if (isDeclarationFile(path)) return;
    files.set(path, {
      path,
      definitions: definitions && !isTestSource(path),
      source: readFileSync(absolutePath, "utf8"),
    });
  };
  for (const directory of definitionRoots) {
    for (const file of listSourceFiles(join(root, directory))) add(file, true);
  }
  for (const directory of referenceRoots) {
    for (const file of listSourceFiles(join(root, directory))) add(file, false);
  }
  return [...files.values()];
}

export function validateUnusedExportContract(root = repositoryRoot) {
  return findUnusedExports(readUnusedExportInputs(root));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = validateUnusedExportContract();
  if (issues.length > 0) throw new Error(issues.join("\n"));
  console.info("生产源码零引用导出检查通过");
}
