import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluationRedesignRoutes } from "@hoox/protocol";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createAdminControlApiApp } from "./app.js";

// Fastify 按响应 Schema 序列化：结构不符时返回 500，多出的字段会被静默丢弃。
// 这里对每个已注册的管理路由，把处理函数返回数据的静态类型与它声明的成功响应 Schema 逐层比较。
// 路由从装配好的应用里枚举，新增路由自动纳入；新增可选依赖而这里漏给时会报“路由未注册”。
// 只比较结构与基本类型，不检查长度、格式、枚举等取值约束；端口声明的类型比实际返回宽时，在路由处收窄。

interface JsonSchema {
  readonly type?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly patternProperties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly items?: JsonSchema | readonly JsonSchema[];
  readonly anyOf?: readonly JsonSchema[];
  readonly allOf?: readonly JsonSchema[];
  readonly $id?: string;
  readonly $ref?: string;
}

interface Route {
  readonly name: string;
  readonly site: string;
  readonly schemas: readonly JsonSchema[];
}

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
// 调用栈和编译器给出的路径分隔符可能不同，统一后再比较。
const normalized = (file: string) => resolve(file).replaceAll("\\", "/");
// 后台 API 的路由分布在这两个应用里。
const routeDirectories = [sourceDirectory, join(sourceDirectory, "../../skill-admin-api/src")].map(
  normalized,
);
const isRouteSource = (file: string) =>
  routeDirectories.includes(normalized(dirname(file))) && !file.endsWith(".test.ts");
const verbs = new Set(["get", "post", "put", "patch", "delete"]);

async function registeredRoutes(): Promise<readonly Route[]> {
  // 只注册路由，不发请求；所有可选端口都要给出，否则对应路由不会注册。
  const port = new Proxy({}, { get: () => () => undefined }) as never;
  const routes: Route[] = [];
  const app = createAdminControlApiApp(
    {
      accessTokens: port,
      adminWebUrl: "http://localhost",
      agents: port,
      auth: port,
      branding: port,
      control: port,
      controlAccess: port,
      externalTools: port,
      httpTools: port,
      identity: port,
      independentEvaluations: port,
      integrations: port,
      modelCatalog: port,
      readiness: port,
      runScreening: port,
      runs: port,
      runtimeConfig: port,
      sandbox: port,
      skillNamespaces: port,
      skills: { publications: port },
      teamCreatorDirectory: port,
      userApp: port,
      userAppFeatures: port,
      webTools: { repository: port, client: port },
    },
    {
      onRoute: (route) => {
        const location = new Error().stack
          ?.split("\n")
          .map((line) => /((?:[A-Za-z]:)?[\\/][^():]+\.ts):(\d+):\d+\)?$/u.exec(line))
          .find((match) => match?.[1] && isRouteSource(match[1]));
        const responses = route.schema?.response as Record<string, JsonSchema> | undefined;
        const success = ["200", "201", "202"].flatMap((status) => responses?.[status] ?? []);
        for (const method of [route.method].flat()) {
          if (method === "HEAD") continue;
          routes.push({
            name: `${method} ${route.url}`,
            site: location?.[1] ? `${normalized(location[1])}:${location[2]}` : "",
            schemas: success,
          });
        }
      },
    },
  );
  await app.ready();
  await app.close();
  return routes;
}

function sourceProgram() {
  const root = join(sourceDirectory, "..");
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  if (!config) throw new Error("无法读取 tsconfig.json");
  return ts.createProgram(config.fileNames, config.options);
}

/**
 * 处理函数有两种写法：直接传给 `.get` 等方法（按注册语句所在行索引），
 * 或传给按契约名注册的 `route("name", action)`（按方法与路径索引）。
 */
function handlers(program: ts.Program) {
  const bySite = new Map<string, ts.Expression>();
  const byName = new Map<string, ts.Expression>();
  const contracts: Readonly<Record<string, { method: string; path: string }>> =
    evaluationRedesignRoutes;
  for (const source of program.getSourceFiles()) {
    if (!isRouteSource(source.fileName)) continue;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const handler = node.arguments.at(-1);
        const first = node.arguments[0];
        const isFunction =
          handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler));
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          verbs.has(node.expression.name.text) &&
          node.arguments.length > 1 &&
          isFunction
        ) {
          const { line } = source.getLineAndCharacterOfPosition(node.expression.name.getStart());
          bySite.set(`${normalized(source.fileName)}:${line + 1}`, handler);
        }
        if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "route" &&
          first &&
          ts.isStringLiteral(first) &&
          handler
        ) {
          const contract = contracts[first.text];
          if (contract) byName.set(`${contract.method} ${contract.path}`, handler);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { bySite, byName };
}

interface Returned {
  readonly node: ts.Node;
  readonly type: ts.Type;
}

/** 处理函数放进成功信封的数据；沿本地函数调用继续查找。 */
function envelopeData(checker: ts.TypeChecker, handler: ts.Node): Returned[] {
  const data: Returned[] = [];
  const seen = new Set<ts.Node>();
  const add = (node: ts.Expression) => {
    const type = checker.getTypeAtLocation(node);
    data.push({ node, type: checker.getAwaitedType(type) ?? type });
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name
        : node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : "";
      if (["success", "wrap", "createSuccessEnvelope"].includes(name)) {
        if (node.arguments[1]) add(node.arguments[1]);
      } else if (ts.isIdentifier(node.expression)) {
        const declaration = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
        if (
          declaration &&
          isRouteSource(declaration.getSourceFile().fileName) &&
          !seen.has(declaration)
        ) {
          seen.add(declaration);
          visit(declaration);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(handler);
  return data;
}

/** 契约路由的 action 直接返回数据。 */
function returnedData(checker: ts.TypeChecker, action: ts.Expression): Returned[] {
  return checker
    .getTypeAtLocation(action)
    .getCallSignatures()
    .map((signature) => {
      const type = signature.getReturnType();
      return { node: action, type: checker.getAwaitedType(type) ?? type };
    });
}

function mayBeAbsent(property: ts.Symbol, type: ts.Type) {
  const parts = type.isUnion() ? type.types : [type];
  return (
    (property.flags & ts.SymbolFlags.Optional) !== 0 ||
    parts.some((part) => (part.flags & ts.TypeFlags.Undefined) !== 0)
  );
}

function mismatches(
  checker: ts.TypeChecker,
  type: ts.Type,
  schema: JsonSchema,
  path: string,
  ancestors: readonly (readonly [ts.Type, JsonSchema])[] = [],
): string[] {
  if (schema.$ref !== undefined) {
    const target = ancestors.findLast(([, ancestor]) => ancestor.$id === schema.$ref)?.[1];
    return target ? mismatches(checker, type, target, path, ancestors) : [`${path}：无法检查 $ref`];
  }
  if (ancestors.some(([value, ancestor]) => value === type && ancestor === schema)) return [];
  const descend = (value: ts.Type, child: JsonSchema, at = path) =>
    mismatches(checker, value, child, at, [...ancestors, [type, schema]]);
  const has = (value: ts.Type, flags: ts.TypeFlags) => (value.flags & flags) !== 0;
  if (schema.allOf) return schema.allOf.flatMap((part) => descend(type, part));
  if (schema.type === undefined && !schema.anyOf && !schema.properties) return [];
  if (has(type, ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return [`${path}：类型不明，无法检查`];
  if (type.isUnion()) {
    return type.types
      .filter((member) => !has(member, ts.TypeFlags.Undefined))
      .flatMap((member) => descend(member, schema));
  }
  if (schema.anyOf) {
    const attempts = schema.anyOf.map((branch) => descend(type, branch));
    return attempts.sort((left, right) => left.length - right.length)[0] ?? [];
  }
  const wrong = [`${path}：返回 ${checker.typeToString(type)}，Schema 要求 ${schema.type}`];
  // 品牌类型是原始类型与标记对象的交叉，按其中的原始类型判断。
  const primitive = (flags: ts.TypeFlags) =>
    has(type, flags) || (type.isIntersection() && type.types.some((part) => has(part, flags)));
  switch (schema.type) {
    case "null":
      return has(type, ts.TypeFlags.Null) ? [] : wrong;
    case "string":
      return primitive(ts.TypeFlags.StringLike) ? [] : wrong;
    case "number":
    case "integer":
      return primitive(ts.TypeFlags.NumberLike) ? [] : wrong;
    case "boolean":
      return primitive(ts.TypeFlags.BooleanLike) ? [] : wrong;
    case "array": {
      if (!checker.isArrayType(type) && !checker.isTupleType(type)) return wrong;
      const elements = checker.getTypeArguments(type as ts.TypeReference);
      const { items } = schema;
      if (!items) return [];
      return elements.flatMap((element, index) => {
        const item = Array.isArray(items) ? items[index] : (items as JsonSchema);
        return item && !has(element, ts.TypeFlags.Never) ? descend(element, item, `${path}[]`) : [];
      });
    }
  }
  if (
    !has(type, ts.TypeFlags.Object | ts.TypeFlags.Intersection) ||
    checker.isArrayType(type) ||
    checker.isTupleType(type)
  )
    return wrong;
  const declared = schema.properties ?? {};
  const actual = new Map(checker.getPropertiesOfType(type).map((item) => [item.name, item]));
  const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
  const extra =
    typeof schema.additionalProperties === "object"
      ? schema.additionalProperties
      : Object.values(schema.patternProperties ?? {})[0];
  const problems: string[] = [];
  for (const name of schema.required ?? []) {
    const property = actual.get(name);
    if (!property) {
      if (!index) problems.push(`${path}.${name}：Schema 必填，返回类型里没有`);
    } else if (mayBeAbsent(property, checker.getTypeOfSymbol(property))) {
      problems.push(`${path}.${name}：Schema 必填，返回类型里可缺省`);
    }
  }
  for (const [name, property] of actual) {
    const expected = declared[name] ?? extra;
    const value = checker.getTypeOfSymbol(property);
    if (has(value, ts.TypeFlags.Undefined | ts.TypeFlags.Never)) continue;
    if (expected) problems.push(...descend(value, expected, `${path}.${name}`));
    else if (schema.additionalProperties === false)
      problems.push(`${path}.${name}：Schema 未声明，序列化时丢弃`);
  }
  if (index && extra) problems.push(...descend(index, extra, `${path}[键]`));
  return problems;
}

function dataSchema(schema: JsonSchema): JsonSchema[] {
  if (schema.properties?.data) return [schema.properties.data];
  return (schema.anyOf ?? []).flatMap(dataSchema);
}

describe("管理接口返回内容与响应 Schema 一致", () => {
  it("逐个路由比较处理函数的返回类型和成功响应 Schema", { timeout: 120_000 }, async () => {
    const routes = await registeredRoutes();
    const program = sourceProgram();
    const checker = program.getTypeChecker();
    const { bySite, byName } = handlers(program);
    // 同一处返回可能服务多条路由（循环注册、共用处理函数），它的每个类型分支匹配其中一个即可。
    const targets = new Map<
      ts.Node,
      { type: ts.Type; names: Set<string>; schemas: Map<string, JsonSchema> }
    >();
    const problems: string[] = [];
    for (const route of routes) {
      const schemas = route.schemas.flatMap(dataSchema);
      if (schemas.length === 0) continue;
      const action = byName.get(route.name);
      const handler = bySite.get(route.site);
      const returned = action
        ? returnedData(checker, action)
        : handler
          ? envelopeData(checker, handler)
          : [];
      if (returned.length === 0) problems.push(`${route.name}：找不到返回数据，无法检查`);
      for (const { node, type } of returned) {
        const target = targets.get(node) ?? { type, names: new Set(), schemas: new Map() };
        target.names.add(route.name);
        for (const schema of schemas) target.schemas.set(JSON.stringify(schema), schema);
        targets.set(node, target);
      }
    }
    for (const { type, names, schemas } of targets.values()) {
      const distinct = [...schemas.values()];
      const expected = distinct.length === 1 ? (distinct[0] as JsonSchema) : { anyOf: distinct };
      for (const problem of mismatches(checker, type, expected, "data"))
        problems.push(`${[...names].join(", ")} ${problem}`);
    }
    // 源码里写了路由但应用没有注册，说明上面缺少某个可选端口，这条路由没有被检查到。
    const reached = new Set(routes.map((route) => route.site));
    for (const site of bySite.keys())
      if (!reached.has(site)) problems.push(`${site}：路由未注册，无法检查`);
    expect([...new Set(problems)]).toEqual([]);
  });
});
