import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createAdminControlApiApp } from "../runtime-ts/apps/admin-control-api/dist/app.js";
import { createApiApp } from "../runtime-ts/apps/api/dist/app.js";
import { digestCanonical } from "../runtime-ts/packages/domain/dist/index.js";
import { adminOperations } from "../runtime-ts/packages/protocol/dist/index.js";
import { IDEMPOTENCY_KEY_PATTERN_SOURCE } from "../runtime-ts/packages/process-runtime/dist/http-headers.js";

const root = new URL("../", import.meta.url);
const specs = new Map();
const used = new Set();
const componentSchemas = {};

function observe(owner) {
  return ({ method, url, schema }) => {
    for (const verb of Array.isArray(method) ? method : [method]) {
      const key = `${owner} ${verb} ${url}`;
      if (specs.has(key)) throw new Error(`管理路由重复注册 ${key}`);
      specs.set(key, schema);
    }
  };
}

// 只注册路由，不注入请求。若装配在启动时使用了真实仓储，生成应失败而非连接数据库。
const unusedPort = new Proxy(
  {},
  {
    get(_target, name) {
      throw new Error(`生成管理契约时访问了未装配的端口 ${String(name)}`);
    },
  },
);
const admin = createAdminControlApiApp(
  {
    accessTokens: unusedPort,
    agents: unusedPort,
    auth: unusedPort,
    control: {},
    externalTools: unusedPort,
    httpTools: unusedPort,
    identity: unusedPort,
    independentEvaluations: unusedPort,
    integrations: unusedPort,
    modelCatalog: unusedPort,
    readiness: unusedPort,
    runs: unusedPort,
    runScreening: unusedPort,
    userApp: unusedPort,
    userAppFeatures: unusedPort,
    skills: { publications: unusedPort },
  },
  { onRoute: observe("admin") },
);
const runtime = createApiApp(
  { playground: unusedPort },
  { logger: false, onRoute: observe("runtime") },
);
try {
  await Promise.all([admin.ready(), runtime.ready()]);
} finally {
  await Promise.all([admin.close(), runtime.close()]);
}

function jsonSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const { $id, ...result } = schema;
  if (typeof result.$ref === "string" && /^[A-Za-z][A-Za-z0-9_]*$/u.test(result.$ref))
    result.$ref = `#/components/schemas/${result.$ref}`;
  for (const key of ["properties", "patternProperties", "$defs"]) {
    if (result[key])
      result[key] = Object.fromEntries(
        Object.entries(result[key]).map(([name, value]) => [name, jsonSchema(value)]),
      );
  }
  for (const key of ["anyOf", "allOf", "oneOf", "prefixItems"]) {
    if (result[key]) result[key] = result[key].map(jsonSchema);
  }
  for (const key of ["items", "additionalProperties", "not"]) {
    if (!(key in result)) continue;
    // TypeBox 的 tuple 使用旧版 JSON Schema 语法，OpenAPI 3.1 使用 prefixItems。
    if (key === "items" && Array.isArray(result.items)) {
      result.prefixItems = result.items.map(jsonSchema);
      result.items = jsonSchema(result.additionalItems ?? true);
      delete result.additionalItems;
    } else {
      result[key] = jsonSchema(result[key]);
    }
  }
  const serialized = JSON.stringify(result);
  const compact = result.type === "object" || result.anyOf?.length > 4;
  if (!$id && (!compact || serialized.length < 320)) return result;
  const name = $id ?? `Schema_${digestCanonical(result).slice(0, 16)}`;
  if (!componentSchemas[name]) componentSchemas[name] = result;
  if (JSON.stringify(componentSchemas[name]) !== serialized) return result;
  return { $ref: `#/components/schemas/${name}` };
}

function parameters(schema, location) {
  return Object.entries(schema?.properties ?? {}).map(([name, property]) => ({
    name,
    in: location,
    required: location === "path" || Boolean(schema.required?.includes(name)),
    schema: jsonSchema(property),
  }));
}

const paths = {};
for (const [operationId, operation] of Object.entries(adminOperations)) {
  const key = `${operation.owner ?? "admin"} ${operation.method} ${operation.path}`;
  const schema = specs.get(key);
  if (!schema) throw new Error(`${operationId} 缺少注册的路由或 Schema：${key}`);
  if (used.has(key)) throw new Error(`${operationId} 重复引用了管理路由：${key}`);
  used.add(key);
  const baseParameters = [
    ...parameters(schema.params, "path"),
    ...parameters(schema.querystring, "query"),
    ...parameters(schema.headers, "header"),
  ];
  const path = operation.path.replace(/:([a-z][a-z0-9]*)/giu, "{$1}");
  const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort();
  const declared = baseParameters
    .filter((parameter) => parameter.in === "path")
    .map(({ name }) => name)
    .sort();
  if (JSON.stringify(placeholders) !== JSON.stringify(declared))
    throw new Error(`${operationId} 路径参数与路由 Schema 不一致`);
  if (
    operation.idempotency &&
    !baseParameters.some(
      ({ name, in: location }) => location === "header" && name === "idempotency-key",
    )
  ) {
    baseParameters.push({
      name: "idempotency-key",
      in: "header",
      description:
        operation.idempotency === "exceptDryRun" ? "提交写入时必填，预检可省略。" : "幂等请求键。",
      required: operation.idempotency === "required",
      schema: { type: "string", pattern: IDEMPOTENCY_KEY_PATTERN_SOURCE },
    });
  }
  const responses = {};
  for (const status of operation.success ?? [200]) {
    const response = schema.response?.[status];
    if (!response && !operation.responseType)
      throw new Error(`${operationId} 缺少 HTTP ${status} 响应 Schema`);
    responses[status] = {
      description: "操作成功。",
      ...(operation.responseType === "application/octet-stream"
        ? {
            headers: {
              "Content-Length": { required: true, schema: { type: "integer", minimum: 0 } },
              "Content-Digest": { required: true, schema: { type: "string" } },
            },
          }
        : {}),
      content: {
        [operation.responseType ?? "application/json"]: {
          schema: response
            ? jsonSchema(response)
            : {
                type: "string",
                ...(operation.responseType === "application/octet-stream"
                  ? { format: "binary" }
                  : {}),
              },
        },
      },
    };
  }
  for (const [status, response] of Object.entries(schema.response ?? {})) {
    if (!/^[45](?:\d\d|xx)$/u.test(status)) continue;
    responses[status.toUpperCase()] = {
      description: "请求失败。",
      content: { "application/json": { schema: jsonSchema(response) } },
    };
  }
  paths[path] ??= {};
  paths[path][operation.method.toLowerCase()] = {
    operationId,
    ...(operation.anonymous ? { security: [] } : { "x-hoox-permission": operation.permission }),
    "x-hoox-route-owner": operation.owner ?? "admin",
    ...(operation.owner === "runtime" ? { servers: [{ url: "/api" }] } : {}),
    ...(baseParameters.length > 0 ? { parameters: baseParameters } : {}),
    ...(schema.body
      ? {
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(schema.body) } },
          },
        }
      : {}),
    responses,
  };
}

const pathToOutput = "docs/reference/openapi/admin-v1.json";
const target = new URL(pathToOutput, root);
const document = {
  openapi: "3.1.0",
  info: {
    title: "Hoox Admin API",
    version: "1.0.0",
    description:
      "Agent 管理工作流使用的 API。认证凭据须满足服务端当前授权。x-hoox-permission 描述委托所需的操作权限。",
  },
  security: [{ adminBearer: [] }],
  paths,
  components: {
    securitySchemes: { adminBearer: { type: "http", scheme: "bearer" } },
    schemas: componentSchemas,
  },
};
const output = execFileSync(
  "corepack",
  ["pnpm", "exec", "biome", "format", "--stdin-file-path", fileURLToPath(target)],
  {
    cwd: root,
    input: `${JSON.stringify(document, null, 2)}\n`,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  },
);
if (process.argv.includes("--check")) {
  if ((await readFile(target, "utf8")) !== output)
    throw new Error("管理 OpenAPI 与实际注册的路由不一致。运行 pnpm admin:openapi:generate 更新。");
} else {
  await writeFile(target, output);
}
