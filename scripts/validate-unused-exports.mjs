import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 只检查这些目录中的生产定义；测试与冒烟文件只作为引用来源。 */
const definitionRoots = Object.freeze([join("runtime-ts", "packages"), join("runtime-ts", "apps")]);
/** 引用来源：仓内所有代码，包括测试、脚本与顶层集成测试。第三方、生成与依赖目录不计入。 */
const referenceRoots = Object.freeze(["runtime-ts", "scripts", "tests", "examples"]);
/**
 * 第二条规则（只被测试或不可达生产代码引用即失败）适用的生产定义范围。
 * 共享包（`runtime-ts/packages/`）内所有非排除子入口的定义均适用规则二，避免公开入口或包内死类靠测试保活。
 */
const testOnlyRuleRoots = Object.freeze(["runtime-ts/packages/"]);
/**
 * 所有 `@hoox/*` 公开入口（`package.json` exports 指向的 entrypoints）沿导出链解析出的定义适用规则二。
 * 公开入口即对外契约面，只被测试保活的导出同样是死代码。
 * 例外：`/testing` 与 `/smoke-env` 子入口仅供测试与冒烟脚本使用，整体排除在规则二之外。
 */
const testOnlyPublicEntrypointPrefix = "@hoox/";
const testOnlyPublicEntrypointExcludedSuffixes = Object.freeze(["/testing", "/smoke-env"]);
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
/** 解析相对导入时尝试的文件后缀，顺序与 TypeScript 的 NodeNext 解析一致（.js 写法映射到 .ts）。 */
const resolutionSuffixes = Object.freeze([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);
const skippedDirectories = new Set(["node_modules", "dist", "coverage", ".turbo", "vendor"]);

const unusedExportAllowlist = Object.freeze([
  Object.freeze({
    path: "runtime-ts/packages/domain/src/content.ts",
    name: "rehydrateWorkspaceRevision",
    reason:
      "测试接缝：postgres-core 集成夹具据此从快照恢复 WorkspaceRevision，以构造版本提交命令（替代已删除的 prepareWorkspaceRevision）。生产版本由持久层 SQL 写入，目前没有生产读取路径需要恢复该实体",
  }),
  Object.freeze({
    path: "runtime-ts/packages/domain/src/external-tool.ts",
    name: "EXTERNAL_TOOL_LIMITS",
    reason:
      "测试期望值：公开只读的外部工具上限视图，领域测试断言其数值；生产逻辑内部直接使用同一 LIMITS",
  }),
  Object.freeze({
    path: "runtime-ts/packages/protocol/src/admin-evaluation-redesign.ts",
    name: "EvaluationCaseFileCommitHeadersSchema",
    reason:
      "契约：评测用例文件 commit 请求头的完整形状（必须带幂等键）。生产 importCaseFile 在 onRequest 以 requireIdempotencyKey 守卫执行同一规则，本 Schema 由协议测试固定，仅测试引用",
  }),
  Object.freeze({
    path: "runtime-ts/packages/sdk/src/openapi.generated.ts",
    name: "ErrorEnvelope",
    reason: "公开 SDK 生成类型：sdk 入口以 `export type *` 对外转出该文件，供 SDK 使用方引用",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-evaluation-attachment-proxy.ts",
    name: "createInProcessEvaluationAttachmentProxy",
    reason:
      "测试接缝：把附件处理器以进程内方式注入评测导入集成测试，免去真实 HTTP 代理；生产组装不得引用",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-waiting-recovery.ts",
    name: "TestingWaitingRecoveryEffectAdapter",
    reason:
      "测试接缝：等待恢复的效果适配器注入接口，仅由 createTestingPgWaitingRecoveryStore 的集成测试实现",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-waiting-recovery.ts",
    name: "TestingWaitingRecoveryReceiptVerifier",
    reason:
      "测试接缝：等待恢复的回执校验器注入接口，仅由 createTestingPgWaitingRecoveryStore 的集成测试实现",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-waiting-recovery.ts",
    name: "PgWaitingRecoveryStore",
    reason:
      "createTestingPgWaitingRecoveryStore 返回值的类型别名，随测试工厂保留；文件注释要求生产组装不得引用",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-waiting-recovery.ts",
    name: "createTestingPgWaitingRecoveryStore",
    reason:
      "测试接缝：文件注释明确仅供真实 PostgreSQL 集成测试使用，生产 provider 工厂在真实适配完成前保持不可构造",
  }),
  Object.freeze({
    path: "runtime-ts/packages/sdk/src/verify.ts",
    name: "verifyWebhookSignature",
    reason:
      "对外 SDK 接收方验签公开 API（@hoox/sdk/verify），生产服务端不调用；与发送端算法的一致性由 tests/sdk-signature-contract.test.ts 固定",
  }),
  Object.freeze({
    path: "runtime-ts/packages/sdk/src/verify.ts",
    name: "WebhookSignatureInput",
    reason:
      "对外 SDK 接收方验签公开 API（@hoox/sdk/verify），生产服务端不调用；与发送端算法的一致性由 tests/sdk-signature-contract.test.ts 固定",
  }),
  Object.freeze({
    path: "runtime-ts/packages/sdk/src/verify.ts",
    name: "verifyHttpToolSignature",
    reason:
      "对外 SDK 接收方验签公开 API（@hoox/sdk/verify），生产服务端不调用；与发送端算法的一致性由 tests/sdk-signature-contract.test.ts 固定",
  }),
  Object.freeze({
    path: "runtime-ts/packages/sdk/src/verify.ts",
    name: "HttpToolSignatureInput",
    reason:
      "对外 SDK 接收方验签公开 API（@hoox/sdk/verify），生产服务端不调用；与发送端算法的一致性由 tests/sdk-signature-contract.test.ts 固定",
  }),
  Object.freeze({
    path: "runtime-ts/packages/admin-control/src/evaluation.ts",
    name: "EVALUATION_REVIEWER_PROMPT_VERSION",
    reason:
      "测试期望值：评测审阅提示词版本号，生产 evaluation.ts 内部使用；evaluation.test 固定其取值，防止无意漂移",
  }),
  Object.freeze({
    path: "runtime-ts/packages/prompt-builder/src/index.ts",
    name: "DEFAULT_AGENT_OPERATOR_INSTRUCTIONS",
    reason:
      "契约常量：默认 Agent 指令的权威文本，0004 迁移注释要求与之保持等价；pi-adapter 对外转出，测试与冒烟以其固定默认指令语义",
  }),
  Object.freeze({
    path: "runtime-ts/packages/run-contracts/src/ports.ts",
    name: "PersistedRuntimeEventV1",
    reason:
      "测试接缝：agent-worker 测试假体（testing/fakes.ts）据此声明持久化运行事件形状，生产不引用该类型",
  }),
  Object.freeze({
    path: "runtime-ts/packages/run-contracts/src/ports.ts",
    name: "PersistedRuntimeOutboxV1",
    reason:
      "测试接缝：agent-worker 测试假体（testing/fakes.ts）据此声明持久化 Outbox 形状，生产不引用该类型",
  }),
  Object.freeze({
    path: "runtime-ts/packages/tool-router/src/tools.ts",
    name: "SANDBOX_TOOL_NAMES",
    reason:
      "测试期望值：沙箱工具名称清单，pi-session 与 tool-router 观测测试固定其取值；生产工具集由 createSandboxTools 直接构造",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-resource-library.ts",
    name: "PgResourcePromotionRepository",
    reason:
      "待主人决定（第六轮 D-6.1）：D-1 同源遗留的显式资源提升仓储，生产零构造，仅集成测试使用；待主人裁定是否一并删除",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-resource-library.ts",
    name: "ResourcePromotionCommitPort",
    reason:
      "待主人决定（第六轮 D-6.1）：仅由 PgResourcePromotionRepository 实现的公开提升提交端口，随 D-6.1 裁定处置",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-resource-library.ts",
    name: "ResourcePromotionCommitResult",
    reason:
      "待主人决定（第六轮 D-6.1）：仅由 PgResourcePromotionRepository 与 ResourcePromotionCommitPort 引用的公开提升结果类型，随 D-6.1 裁定处置",
  }),
  Object.freeze({
    path: "runtime-ts/packages/resource/src/contracts.ts",
    name: "AuthorizedAgentResourceContext",
    reason:
      "待主人决定（第六轮 D-6.1）：仅由 PromotionCapabilityVerifier 与 PgResourcePromotionRepository 引用的公开资源授权上下文类型，随 D-6.1 裁定处置",
  }),
  Object.freeze({
    path: "runtime-ts/packages/resource/src/contracts.ts",
    name: "PromotionCapabilityVerifier",
    reason:
      "待主人决定（第六轮 D-6.1）：仅由 PgResourcePromotionRepository 引用的公开提升凭据校验接口，随 D-6.1 裁定处置",
  }),
  Object.freeze({
    path: "runtime-ts/packages/resource/src/path.ts",
    name: "normalizeWorkspaceRelativePath",
    reason:
      "待主人决定（第六轮 D-6.1）：仅由 PgResourcePromotionRepository 内部辅助函数调用的公开工作区相对路径规范化函数，随 D-6.1 裁定处置",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-run-worker-state.ts",
    name: "PgRunExecutionSetup",
    reason:
      "测试接缝：postgres-core 与 postgres-run-worker 集成测试夹具据此写入 run claim 所需的不可变初始输入；生产由 API 与调度路径直接落库",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/pg-run-worker-state.ts",
    name: "InitializeRunExecutionInput",
    reason: "测试接缝：PgRunExecutionSetup.initialize 的参数类型，随集成测试夹具保留",
  }),
  Object.freeze({
    path: "runtime-ts/packages/persistence/src/role-bootstrap.ts",
    name: "bootstrapRuntimeAccess",
    reason:
      "测试接缝：多组 PostgreSQL 集成测试直接调用此独立事务包装执行角色权限 bootstrap；生产迁移在已有事务内调用 bootstrapRuntimeAccessOnClient",
  }),
  Object.freeze({
    path: "runtime-ts/packages/pi-adapter/src/pi-session.ts",
    name: "bindTestingPiModelContextCapability",
    reason:
      "测试接缝：pi-session 与 rollout-recovery 单测据此注入自定义 tokenizer 构造极端预算；源码声明 @internal，未从包入口导出",
  }),
]);

/**
 * 判定规则（只读源码，不运行代码）：
 * - 定义：生产源码中以 `export` 声明的函数、类、常量、类型、接口、枚举，以及 `export { a as b }` 形式的本地导出。
 * - 引用：必须是真正导入该定义的文件（相对路径、包入口或 barrel 的 `export *` 转出后解析回定义模块），且导入绑定在该文件中被使用。
 *   同名标识符出现在其他模块中不算引用；`export … from` 与未使用的导入也不算。
 * - 顶层语句归属：每个标识符使用归属于包含它的顶层声明；非声明语句（如 `export default 表达式`）归属于模块根。
 * - 生产根：非测试文件的模块根（顶层非声明语句）。非导出顶层声明不自动作根，仅当被模块根或可达导出沿引用图触达时才活跃，防止死导出类的私有辅助函数反向保活公开导出。
 * - 命名空间导入按成员计引用；`import("…").Name` 类型只计具名导出；动态 `import()` 与整体持有命名空间的生产文件视为使用全部导出（保守）。
 * - 规则一：没有任何引用的定义失败（所有生产包与应用）。
 * - 规则二：全部 `runtime-ts/packages/` 内的定义，以及全部 `@hoox/*` 公开入口（排除 `/testing`、`/smoke-env`）导出链解析到的定义，若不可由生产根到达，且引用全部来自测试文件（`tests/`、`*.test.*`、`testing/`、冒烟文件）或不可达代码，则失败。
 *   仅经 `/testing` 或 `/smoke-env` 子入口导出的定义，以及应用内未经公开入口暴露的内部导出，只适用规则一。
 * - 声明文件（`.d.*`）不参与扫描，它们镜像实现文件的导出，不能作为使用来源。
 */

function isDeclarationFile(relativePath) {
  return /\.d\.[cm]?tsx?$/u.test(relativePath) || /\.d\.[cm]?js$/u.test(relativePath);
}

function isTestSource(relativePath) {
  return (
    /\.(test|spec)\.[cm]?[tj]sx?$/u.test(relativePath) ||
    relativePath.split(sep).some((segment) => segment === "testing" || segment === "__tests__") ||
    relativePath.split("/").some((segment) => segment === "tests") ||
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

function scriptKindOf(path) {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (path.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/u.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasModifier(node, kind) {
  return node.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

/** 标识符是否构成“使用”：排除声明名、属性名、导入/导出说明符与导出赋值。 */
function isUseIdentifier(node) {
  const parent = node.parent;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isNamespaceExport(parent) ||
    ts.isExportAssignment(parent)
  )
    return false;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isImportTypeNode(parent) && parent.qualifier === node) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if ("name" in parent && parent.name === node) return false;
  return true;
}

const ANONYMOUS_OWNER = "*";

/** 顶层语句声明的本地名（变量、函数、类、接口、类型别名、枚举）。 */
function declaredNamesOf(statement) {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations
      .filter((declaration) => ts.isIdentifier(declaration.name))
      .map((declaration) => declaration.name.text);
  }
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement)
  ) {
    return statement.name === undefined ? [] : [statement.name.text];
  }
  return [];
}

/**
 * 按顶层语句归属扫描标识符使用：每个使用归属于包含它的顶层声明名；
 * 非声明语句（如 `export default 表达式`、顶层副作用）归属于 "*"。同时记录命名空间成员访问与动态 import 目标。
 */
function scanModule(sourceFile, namespaceNames) {
  const usesByOwner = new Map(); // owner -> Set<标识符>
  const namespaceAccess = new Map(); // 命名空间本地名 -> { names: Set<string>, bare: number }
  const dynamicImports = []; // { specifier, name: 具名导出或 null（整模块） }
  for (const name of namespaceNames) namespaceAccess.set(name, { names: new Set(), bare: 0 });

  const scanStatement = (statement, owners) => {
    const uses = owners.map((owner) => {
      if (!usesByOwner.has(owner)) usesByOwner.set(owner, new Set());
      return usesByOwner.get(owner);
    });
    const visit = (node) => {
      if (ts.isIdentifier(node) && isUseIdentifier(node)) {
        for (const set of uses) set.add(node.text);
        const access = namespaceAccess.get(node.text);
        if (access !== undefined) {
          const parent = node.parent;
          if (ts.isPropertyAccessExpression(parent) && parent.expression === node)
            access.names.add(parent.name.text);
          else access.bare += 1;
        }
      }
      // 动态 import() 按整模块使用（保守）；类型 import("x").Name 只使用具名导出。
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length > 0 &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        dynamicImports.push({ specifier: node.arguments[0].text, name: null });
      }
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        let qualifier = node.qualifier;
        while (qualifier !== undefined && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
        dynamicImports.push({
          specifier: node.argument.literal.text,
          name: qualifier !== undefined && ts.isIdentifier(qualifier) ? qualifier.text : null,
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
  };

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    const declared = declaredNamesOf(statement);
    scanStatement(statement, declared.length === 0 ? [ANONYMOUS_OWNER] : declared);
  }
  return { usesByOwner, namespaceAccess, dynamicImports };
}

/** 解析单个模块的导入、导出与顶层声明结构（不做跨模块解析）。 */
function analyzeModule(file) {
  const sourceFile = ts.createSourceFile(
    file.path,
    file.source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(file.path),
  );
  const info = {
    path: file.path,
    sourceFile,
    definitions: new Map(), // 导出名 -> { localName, line }
    reexports: new Map(), // 导出名 -> { specifier, importedName }
    namespaceReexports: new Map(), // 导出名 -> specifier（export * as ns from）
    starReexports: [], // specifier（export * from）
    imports: [], // { specifier, bindings: [{ kind, imported?, local }] }
    importedLocals: new Map(), // 本地绑定 -> { specifier, kind, imported? }
    declared: new Set(), // 顶层声明的本地名
  };

  for (const statement of sourceFile.statements) {
    for (const name of declaredNamesOf(statement)) info.declared.add(name);
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier.text;
    const bindings = [];
    const clause = statement.importClause;
    if (clause?.name) bindings.push({ kind: "default", local: clause.name.text });
    const namedBindings = clause?.namedBindings;
    if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
      bindings.push({ kind: "namespace", local: namedBindings.name.text });
    } else if (namedBindings !== undefined) {
      for (const element of namedBindings.elements) {
        bindings.push({
          kind: "named",
          imported: (element.propertyName ?? element.name).text,
          local: element.name.text,
        });
      }
    }
    info.imports.push({ specifier, bindings });
    for (const binding of bindings) {
      info.importedLocals.set(binding.local, { specifier, ...binding });
    }
  }

  const namespaceNames = [...info.importedLocals.values()]
    .filter((binding) => binding.kind === "namespace")
    .map((binding) => binding.local);
  const scan = scanModule(sourceFile, namespaceNames);
  info.usesByOwner = scan.usesByOwner;
  info.namespaceAccess = scan.namespaceAccess;
  info.dynamicImports = scan.dynamicImports;

  const addLocalExport = (exported, localName, node) => {
    info.definitions.set(exported, { localName, line: lineOf(sourceFile, node) });
  };

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) continue;

    if (ts.isExportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier?.text;
      const clause = statement.exportClause;
      if (clause === undefined) {
        if (specifier !== undefined) info.starReexports.push(specifier);
        continue;
      }
      if (ts.isNamespaceExport(clause)) {
        if (specifier !== undefined) info.namespaceReexports.set(clause.name.text, specifier);
        continue;
      }
      for (const element of clause.elements) {
        const exported = element.name.text;
        const local = (element.propertyName ?? element.name).text;
        if (specifier !== undefined) {
          info.reexports.set(exported, { specifier, importedName: local });
          continue;
        }
        const imported = info.importedLocals.get(local);
        if (imported === undefined) {
          addLocalExport(exported, local, element);
        } else if (imported.kind === "namespace") {
          info.namespaceReexports.set(exported, imported.specifier);
        } else {
          info.reexports.set(exported, {
            specifier: imported.specifier,
            importedName: imported.kind === "default" ? "default" : imported.imported,
          });
        }
      }
      continue;
    }

    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      if (ts.isIdentifier(statement.expression)) {
        const local = statement.expression.text;
        const imported = info.importedLocals.get(local);
        if (imported === undefined) addLocalExport("default", local, statement);
        else
          info.reexports.set("default", {
            specifier: imported.specifier,
            importedName: imported.kind === "default" ? "default" : imported.imported,
          });
      }
      continue;
    }

    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
    const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          addLocalExport(declaration.name.text, declaration.name.text, declaration);
      }
    } else if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      if (statement.name === undefined) continue;
      const localName = statement.name.text;
      addLocalExport(isDefault ? "default" : localName, localName, statement);
    }
  }
  return info;
}

/**
 * 纯函数：给定文件源码与定义范围，返回违反导出门禁的问题描述（已排序）。
 *
 * 模型：为每个文件的顶层声明与模块顶层语句建立引用图（边 = 使用者 → 被使用的定义，跨文件经导入解析）。
 * 生产根 = 非测试文件的顶层非声明语句（模块根）。非导出顶层声明不自动作根，只在被活跃根或可达导出沿引用图触达时才活跃。
 * 定义不可达于生产根时才判违规：
 * - 无任何引用：规则一；
 * - 引用全部来自测试文件：全部 `runtime-ts/packages/` 内定义以及全部 `@hoox/*` 公开入口（排除仅经 `/testing`、`/smoke-env` 导出的定义）为规则二；其他应用内部导出不判；
 * - 有生产引用但它们自身不可达（死代码引用死代码）：规则二。
 *
 * @param {readonly { path: string; source: string; definitions: boolean }[]} files
 * @param {readonly { path: string; name: string; reason: string }[]} allowlist
 * @param {{ packageEntries?: ReadonlyMap<string, string> }} [options] 工作区包入口：裸包名（含子路径）到源码入口文件的映射。
 * @returns {string[]}
 */
export function findUnusedExports(files, allowlist = unusedExportAllowlist, options = {}) {
  const packageEntries = options.packageEntries ?? new Map();
  const sources = files.filter((file) => !isDeclarationFile(file.path));
  const filePaths = new Set(sources.map((file) => file.path));
  const modules = new Map(
    sources.map((file) => [
      file.path,
      { ...analyzeModule(file), isDefinitionSource: file.definitions },
    ]),
  );

  const resolveRelative = (fromPath, specifier) => {
    const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
    const stems = [base];
    const stripped = base.replace(/\.[cm]?[jt]sx?$/u, "");
    if (stripped !== base) stems.push(stripped);
    const candidates = [base];
    for (const stem of stems) {
      for (const suffix of resolutionSuffixes) candidates.push(`${stem}${suffix}`);
      for (const suffix of resolutionSuffixes) candidates.push(`${stem}/index${suffix}`);
    }
    return candidates.find((candidate) => filePaths.has(candidate)) ?? null;
  };
  const resolveSpecifier = (fromPath, specifier) => {
    if (specifier.startsWith(".")) return resolveRelative(fromPath, specifier);
    const entry = packageEntries.get(specifier);
    return entry !== undefined && filePaths.has(entry) ? entry : null;
  };

  /** 沿导出链解析到定义：{ file, localName }；命名空间重导出返回 { namespaceOf }；无法解析返回 null。 */
  const resolveExport = (modulePath, exportName, seen = new Set()) => {
    const guard = `${modulePath}\0${exportName}`;
    if (seen.has(guard)) return null;
    seen.add(guard);
    const info = modules.get(modulePath);
    if (info === undefined) return null;
    const definition = info.definitions.get(exportName);
    if (definition !== undefined) return { file: modulePath, localName: definition.localName };
    const reexport = info.reexports.get(exportName);
    if (reexport !== undefined) {
      const target = resolveSpecifier(modulePath, reexport.specifier);
      return target === null ? null : resolveExport(target, reexport.importedName, seen);
    }
    const namespace = info.namespaceReexports.get(exportName);
    if (namespace !== undefined) {
      const target = resolveSpecifier(modulePath, namespace);
      return target === null ? null : { namespaceOf: target };
    }
    if (exportName === "default") return null;
    for (const star of info.starReexports) {
      const target = resolveSpecifier(modulePath, star);
      if (target === null) continue;
      const resolved = resolveExport(target, exportName, seen);
      if (resolved !== null) return resolved;
    }
    return null;
  };

  const exportNamesOf = (modulePath, seen = new Set()) => {
    if (seen.has(modulePath)) return new Set();
    seen.add(modulePath);
    const info = modules.get(modulePath);
    const names = new Set();
    if (info === undefined) return names;
    for (const name of info.definitions.keys()) names.add(name);
    for (const name of info.reexports.keys()) names.add(name);
    for (const name of info.namespaceReexports.keys()) names.add(name);
    for (const star of info.starReexports) {
      const target = resolveSpecifier(modulePath, star);
      if (target === null) continue;
      for (const name of exportNamesOf(target, seen)) if (name !== "default") names.add(name);
    }
    return names;
  };

  const nodeKey = (file, name) => `${file}\0${name}`;
  const fileOf = (node) => node.slice(0, node.indexOf("\0"));
  /** 引用图：from 使用 to；reverse 为被引用方向的索引。 */
  const edges = new Map();
  const reverse = new Map();
  const addEdge = (from, to) => {
    if (from === to) return;
    if (!edges.has(from)) edges.set(from, new Set());
    edges.get(from).add(to);
    if (!reverse.has(to)) reverse.set(to, new Set());
    reverse.get(to).add(from);
  };
  const addNamespaceEdges = (from, targetPath) => {
    for (const name of exportNamesOf(targetPath)) {
      const resolved = resolveExport(targetPath, name);
      if (resolved !== null && resolved.namespaceOf === undefined)
        addEdge(from, nodeKey(resolved.file, resolved.localName));
    }
  };
  const addOriginEdge = (from, origin) => {
    if (origin.namespaceOf !== undefined) addNamespaceEdges(from, origin.namespaceOf);
    else addEdge(from, nodeKey(origin.file, origin.localName));
  };

  for (const info of modules.values()) {
    for (const [owner, uses] of info.usesByOwner) {
      const from = nodeKey(info.path, owner);
      for (const text of uses) {
        if (info.declared.has(text)) {
          addEdge(from, nodeKey(info.path, text));
          continue;
        }
        const binding = info.importedLocals.get(text);
        if (binding === undefined || binding.kind === "namespace") continue;
        const target = resolveSpecifier(info.path, binding.specifier);
        if (target === null) continue;
        const origin = resolveExport(
          target,
          binding.kind === "default" ? "default" : binding.imported,
        );
        if (origin !== null) addOriginEdge(from, origin);
      }
    }
    const moduleNode = nodeKey(info.path, ANONYMOUS_OWNER);
    for (const [local, access] of info.namespaceAccess) {
      const target = resolveSpecifier(info.path, info.importedLocals.get(local).specifier);
      if (target === null) continue;
      for (const name of access.names) {
        const origin = resolveExport(target, name);
        if (origin !== null) addOriginEdge(moduleNode, origin);
      }
      // 测试对命名空间整体的断言（如 not.toHaveProperty）不算逐个使用；生产文件整体持有命名空间则保守地视为使用全部导出。
      if (access.bare > 0 && !isTestSource(info.path)) addNamespaceEdges(moduleNode, target);
    }
    for (const { specifier, name } of info.dynamicImports) {
      const target = resolveSpecifier(info.path, specifier);
      if (target === null) continue;
      if (name === null) {
        addNamespaceEdges(moduleNode, target);
        continue;
      }
      const origin = resolveExport(target, name);
      if (origin !== null) addOriginEdge(moduleNode, origin);
    }
  }

  // 非导出顶层声明不自动作根；只有非测试文件的模块顶层可执行语句（*）作根，
  // 私有辅助声明须被活跃根或可达导出沿引用图触达才算活跃，避免死导出类的私有辅助反向保活公开导出。
  const roots = new Set();
  for (const info of modules.values()) {
    if (isTestSource(info.path)) continue;
    roots.add(nodeKey(info.path, ANONYMOUS_OWNER));
  }
  const live = new Set(roots);
  const queue = [...roots];
  while (queue.length > 0) {
    const node = queue.pop();
    for (const next of edges.get(node) ?? []) {
      if (live.has(next)) continue;
      live.add(next);
      queue.push(next);
    }
  }

  // 公开入口与排除子入口（/testing、/smoke-env）导出的源定义集合（规则二适用范围）。
  const publicOrigins = new Set();
  const excludedPublicOrigins = new Set();
  for (const [specifier, entry] of packageEntries) {
    if (!specifier.startsWith(testOnlyPublicEntrypointPrefix) || !modules.has(entry)) continue;
    const isExcluded = testOnlyPublicEntrypointExcludedSuffixes.some((suffix) =>
      specifier.endsWith(suffix),
    );
    const targetSet = isExcluded ? excludedPublicOrigins : publicOrigins;
    for (const name of exportNamesOf(entry)) {
      const origin = resolveExport(entry, name);
      if (origin !== null && origin.namespaceOf === undefined)
        targetSet.add(nodeKey(origin.file, origin.localName));
    }
  }

  const flagged = new Map(); // 导出键 -> { path, name, message }
  for (const info of modules.values()) {
    if (!info.isDefinitionSource || isTestSource(info.path)) continue;
    const inTestOnlyPackage = testOnlyRuleRoots.some((root) => info.path.startsWith(root));
    for (const [exportName, definition] of info.definitions) {
      const node = nodeKey(info.path, definition.localName);
      const testOnlyScope =
        publicOrigins.has(node) || (inTestOnlyPackage && !excludedPublicOrigins.has(node));
      const referrerFiles = [...new Set([...(reverse.get(node) ?? [])].map(fileOf))].sort();
      const key = `${info.path}\0${exportName}`;
      const location = `${info.path}:${definition.line} 导出 ${exportName}`;
      if (referrerFiles.length === 0) {
        flagged.set(key, {
          path: info.path,
          name: exportName,
          message: `${location} 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由`,
        });
        continue;
      }
      // 应用内部未暴露导出只要求存在引用；共享包与公开入口导出额外要求引用可由生产根到达，防止死代码链保活导出。
      if (!testOnlyScope || live.has(node)) continue;
      if (referrerFiles.every((file) => isTestSource(file))) {
        flagged.set(key, {
          path: info.path,
          name: exportName,
          message: `${location} 只被测试文件引用（${referrerFiles.join("、")}）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由`,
        });
      } else {
        const productionReferrers = referrerFiles.filter((file) => !isTestSource(file));
        flagged.set(key, {
          path: info.path,
          name: exportName,
          message: `${location} 只被不可达的生产代码引用（${productionReferrers.join("、")}）；请删除定义及其引用链，或在白名单中写明保留理由`,
        });
      }
    }
  }

  const issues = [];
  const allowed = new Set();
  for (const entry of allowlist) {
    const key = `${entry.path}\0${entry.name}`;
    allowed.add(key);
    if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
      issues.push(`白名单项缺少理由：${entry.path} 的 ${entry.name}`);
    }
    if (!flagged.has(key)) {
      issues.push(`白名单项已失效：${entry.path} 的 ${entry.name} 不再违反导出门禁，请移除该项`);
    }
  }
  for (const [key, entry] of flagged) {
    if (!allowed.has(key)) issues.push(entry.message);
  }
  return [...new Set(issues)].sort();
}

/**
 * 把声明入口映射到源码文件：`types` 指向 `dist/*.d.ts` 时回退到 `src/*` 的同名源码。
 * 找不到源码时返回 null，该包导入按外部模块处理（不计为引用）。
 */
function sourceEntryFor(root, declared) {
  // 先找源码：本地构建会生成 dist，不能让产物路径抢先命中。
  const candidates = [];
  if (declared.includes("/dist/")) {
    const stem = declared.replace("/dist/", "/src/").replace(/\.d\.[cm]?tsx?$|\.[cm]?jsx?$/u, "");
    for (const suffix of [".ts", ".tsx", ".mts", ".cts"]) candidates.push(`${stem}${suffix}`);
  }
  candidates.push(declared);
  return candidates.find((candidate) => existsSync(join(root, candidate))) ?? null;
}

/** 读取工作区包的源码入口：裸包名（含子路径导出）映射到 `types` 指向的源码文件。 */
export function readWorkspacePackageEntries(root = repositoryRoot) {
  const entries = new Map();
  const packageRelatives = [];
  for (const group of ["packages", "apps"]) {
    let directories = [];
    try {
      directories = readdirSync(join(root, "runtime-ts", group), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const directory of directories) {
      if (directory.isDirectory())
        packageRelatives.push(posix.join("runtime-ts", group, directory.name));
    }
  }
  for (const packageRelative of packageRelatives) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(root, packageRelative, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const exportsMap = manifest.exports;
    if (exportsMap !== undefined && typeof exportsMap === "object") {
      // 顶层只有条件键（如 types/default）时，等价于仅声明了 "." 入口。
      const subpaths = Object.keys(exportsMap).some((key) => key.startsWith("."))
        ? Object.entries(exportsMap)
        : [[".", exportsMap]];
      for (const [subpath, target] of subpaths) {
        if (!subpath.startsWith(".")) continue;
        const types =
          typeof target === "string"
            ? target
            : typeof target?.types === "string"
              ? target.types
              : null;
        if (types === null) continue;
        const source = sourceEntryFor(root, posix.normalize(posix.join(packageRelative, types)));
        if (source !== null) entries.set(manifest.name + subpath.slice(1), source);
      }
    } else if (typeof manifest.types === "string") {
      const source = sourceEntryFor(
        root,
        posix.normalize(posix.join(packageRelative, manifest.types)),
      );
      if (source !== null) entries.set(manifest.name, source);
    }
  }
  return entries;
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
  return findUnusedExports(readUnusedExportInputs(root), unusedExportAllowlist, {
    packageEntries: readWorkspacePackageEntries(root),
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = validateUnusedExportContract();
  if (issues.length > 0) throw new Error(issues.join("\n"));
  console.info("生产源码零引用导出检查通过");
}
