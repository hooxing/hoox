import { readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspaceGroups = Object.freeze([
  Object.freeze({ kind: "app", directory: join("runtime-ts", "apps") }),
  Object.freeze({ kind: "package", directory: join("runtime-ts", "packages") }),
]);
// JS 源码也纳入扫描，否则构建期 .mjs 脚本会绕过依赖与宿主进程边界检查。
const sourceExtensions = Object.freeze([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const skippedDirectories = new Set(["node_modules", "dist", "coverage", ".turbo"]);
const builtinSpecifiers = new Set(builtinModules);

/**
 * 依赖方向规则。这里只列出已经确定的架构边界：违反任意一条都意味着契约层反向依赖实现、
 * 或共享代码借用应用入口。新增例外必须同步更新 docs/architecture/repository-map.md。
 */
export const workspaceDependencyRules = Object.freeze({
  /** 应用之间默认禁止依赖；仅允许被统一进程装配的路由模块。 */
  allowedAppDependencies: Object.freeze({
    "@hoox/admin-control-api": Object.freeze(["@hoox/skill-admin-api"]),
  }),
  /**
   * 运行时依赖（dependencies、optionalDependencies）的禁止边：契约与纯领域包不得依赖模型内核、Sandbox Provider
   * 或持久化实现；模型内核适配器只经 Tool Router 获得工具，不直接持有 Sandbox Provider。
   * devDependencies 只服务测试装配，不计入运行时方向。
   */
  forbiddenDependencies: Object.freeze({
    "@hoox/domain": Object.freeze(["*"]),
    "@hoox/protocol": Object.freeze(["*"]),
    "@hoox/run-contracts": Object.freeze([
      "@hoox/pi-adapter",
      "@hoox/sandbox",
      "@hoox/persistence",
      "@hoox/tool-router",
    ]),
    "@hoox/tool-router": Object.freeze(["@hoox/pi-adapter", "@hoox/persistence"]),
    "@hoox/pi-adapter": Object.freeze(["@hoox/sandbox", "@hoox/persistence"]),
    "@hoox/persistence": Object.freeze(["@hoox/pi-adapter", "@hoox/sandbox", "@hoox/tool-router"]),
    "@hoox/sandbox": Object.freeze(["@hoox/pi-adapter", "@hoox/tool-router", "@hoox/persistence"]),
  }),
  /**
   * 宿主进程边界：应用与共享包的非测试源码不得直接导入 child_process，宿主机命令与工作目录访问只能经
   * Tool Router。白名单逐项写明理由；只豁免构建期脚本和 Tool Router 本身，运行时代码不得新增条目。
   */
  hostProcessModules: Object.freeze({
    forbidden: Object.freeze(["child_process"]),
    allowed: Object.freeze([
      Object.freeze({
        path: "runtime-ts/packages/tool-router",
        reason: "Tool Router 是宿主机命令执行与工作目录访问的唯一受控入口",
      }),
      Object.freeze({
        path: "runtime-ts/apps/admin-web/build-info.ts",
        reason: "仅由 vite.config.ts 在构建期调用，读取 git 提交与版本信息，不进入运行时产物",
      }),
      Object.freeze({
        path: "runtime-ts/packages/sdk/scripts/generate-types.mjs",
        reason: "构建期从 OpenAPI 生成 SDK 类型，不进入运行时产物",
      }),
    ]),
  }),
});

/** 归一 node: 前缀后判断是否为禁止模块或其子路径，例如 node:child_process/promises。 */
function isForbiddenHostProcessModule(specifier, forbidden) {
  const bare = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
  return forbidden.some((module) => bare === module || bare.startsWith(`${module}/`));
}

/** 仓库相对路径（统一为 / 分隔）命中白名单的文件或其目录前缀。 */
function isAllowedHostProcessPath(repositoryPath, allowed) {
  return allowed.some(
    (entry) => repositoryPath === entry.path || repositoryPath.startsWith(`${entry.path}/`),
  );
}

function isTestSource(relativePath) {
  return (
    /\.(test|spec)\.[cm]?tsx?$/u.test(relativePath) ||
    relativePath.split(sep).some((segment) => segment === "testing" || segment === "__tests__") ||
    /(^|[/\\])(real-)?[\w-]*smoke\.[cm]?tsx?$/u.test(relativePath)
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
    if (
      entry.isFile() &&
      sourceExtensions.some((extension) => entry.name.endsWith(extension)) &&
      !entry.name.endsWith(".d.ts")
    ) {
      files.push(join(directory, entry.name));
    }
  }
  return files;
}

/** 只识别静态 import/export 与字符串字面量动态 import；不做完整语法分析。 */
export function extractImportSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/gu,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[1]);
  }
  return [...specifiers];
}

/** 把裸模块说明符归一为包名；相对路径、内建模块和 URL 返回 undefined。 */
export function packageNameOf(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.includes(":")) {
    return undefined;
  }
  if (builtinSpecifiers.has(specifier) || builtinSpecifiers.has(specifier.split("/")[0])) {
    return undefined;
  }
  const segments = specifier.split("/");
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
}

export function readWorkspaceDependencyInputs() {
  const rootManifest = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
  const workspaces = [];
  for (const group of workspaceGroups) {
    const groupDirectory = join(repositoryRoot, group.directory);
    for (const name of readdirSync(groupDirectory).sort()) {
      const directory = join(groupDirectory, name);
      const manifestPath = join(directory, "package.json");
      try {
        if (!statSync(manifestPath).isFile()) continue;
      } catch {
        continue;
      }
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const sources = ["src", "scripts"].flatMap((child) =>
        listSourceFiles(join(directory, child)),
      );
      workspaces.push(
        Object.freeze({
          name: manifest.name,
          kind: group.kind,
          directory: relative(repositoryRoot, directory),
          manifest,
          files: Object.freeze(
            sources.map((file) =>
              Object.freeze({
                path: relative(directory, file),
                specifiers: Object.freeze(extractImportSpecifiers(readFileSync(file, "utf8"))),
              }),
            ),
          ),
        }),
      );
    }
  }
  return Object.freeze({ rootManifest, workspaces: Object.freeze(workspaces) });
}

function declaredNames(manifest, fields) {
  return new Set(fields.flatMap((field) => Object.keys(manifest[field] ?? {})));
}

function findRuntimeDependencyCycles(graph) {
  const issues = [];
  const visited = new Set();
  const active = new Map();
  const path = [];

  function visit(name) {
    const position = active.get(name);
    if (position !== undefined) {
      const cycle = [...path.slice(position), name];
      issues.push(`Workspace 运行依赖形成循环：${cycle.join(" → ")}`);
      return;
    }
    if (visited.has(name)) return;
    visited.add(name);
    active.set(name, path.length);
    path.push(name);
    for (const dependency of graph.get(name)) visit(dependency);
    path.pop();
    active.delete(name);
  }

  for (const name of [...graph.keys()].sort()) visit(name);
  return issues;
}

export function validateWorkspaceDependencies(input, rules = workspaceDependencyRules) {
  const issues = [];
  const workspaceKinds = new Map(
    input.workspaces.map((workspace) => [workspace.name, workspace.kind]),
  );
  const runtimeGraph = new Map();
  const rootDevelopmentNames = declaredNames(input.rootManifest, [
    "dependencies",
    "devDependencies",
  ]);

  for (const workspace of input.workspaces) {
    const runtimeDependencyNames = declaredNames(workspace.manifest, [
      "dependencies",
      "optionalDependencies",
    ]);
    const runtimeNames = new Set([
      ...runtimeDependencyNames,
      ...declaredNames(workspace.manifest, ["peerDependencies"]),
    ]);
    const developmentNames = declaredNames(workspace.manifest, ["devDependencies"]);

    // 0. 宿主进程边界：非测试源码直接导入 child_process 必须落在白名单内。
    const hostProcess = rules.hostProcessModules;
    for (const file of workspace.files) {
      if (isTestSource(file.path)) continue;
      const repositoryPath = `${workspace.directory}/${file.path}`.split(sep).join("/");
      for (const specifier of file.specifiers) {
        if (!isForbiddenHostProcessModule(specifier, hostProcess.forbidden)) continue;
        if (isAllowedHostProcessPath(repositoryPath, hostProcess.allowed)) continue;
        issues.push(
          `${repositoryPath} 直接导入宿主进程模块 ${specifier}；宿主机命令只能经 tool-router 执行，新增白名单须写明理由`,
        );
      }
    }

    // 1. 未声明依赖：生产源码只能使用本包运行依赖；测试源码额外允许 devDependencies 与根工具链。
    for (const file of workspace.files) {
      const testSource = isTestSource(file.path);
      for (const specifier of file.specifiers) {
        const name = packageNameOf(specifier);
        if (name === undefined || name === workspace.name) continue;
        if (runtimeNames.has(name)) continue;
        // 纯类型包（如 mdast）只发布在 @types 下，类型擦除后不进入运行时闭包。
        const typesName = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;
        if (runtimeNames.has(typesName) || developmentNames.has(typesName)) continue;
        if (testSource && (developmentNames.has(name) || rootDevelopmentNames.has(name))) continue;
        issues.push(`${workspace.directory}/${file.path} 导入了未声明的依赖 ${name}`);
      }
    }

    runtimeGraph.set(
      workspace.name,
      [...runtimeDependencyNames].filter((name) => workspaceKinds.has(name)).sort(),
    );
    // 2. 依赖方向：以 package.json 声明为准，避免只靠导入扫描漏掉“声明但暂未使用”的反向边。
    const internalDependencies = [...new Set([...runtimeDependencyNames, ...developmentNames])]
      .filter((name) => workspaceKinds.has(name))
      .sort();
    for (const dependency of internalDependencies) {
      const dependencyKind = workspaceKinds.get(dependency);
      if (dependencyKind === "app") {
        const allowed = rules.allowedAppDependencies[workspace.name] ?? [];
        if (workspace.kind === "package") {
          issues.push(`共享包 ${workspace.name} 不得依赖应用 ${dependency}`);
        } else if (!allowed.includes(dependency)) {
          issues.push(`应用 ${workspace.name} 不得依赖应用 ${dependency}`);
        }
      }
      const forbidden = rules.forbiddenDependencies[workspace.name] ?? [];
      if (
        runtimeDependencyNames.has(dependency) &&
        (forbidden.includes("*") || forbidden.includes(dependency))
      ) {
        issues.push(`${workspace.name} 不得依赖 ${dependency}`);
      }
    }
  }

  issues.push(...findRuntimeDependencyCycles(runtimeGraph));
  return [...new Set(issues)].sort();
}

export function validateWorkspaceDependencyContract() {
  return validateWorkspaceDependencies(readWorkspaceDependencyInputs());
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = validateWorkspaceDependencyContract();
  if (issues.length > 0) throw new Error(issues.join("\n"));
  console.info("Workspace 依赖声明、依赖方向与运行依赖无环验证通过");
}
