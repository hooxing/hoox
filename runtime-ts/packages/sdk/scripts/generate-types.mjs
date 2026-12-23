import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../../../../", import.meta.url);
const admin = process.argv.includes("--admin");
const target = new URL(
  admin ? "../src/admin-openapi.generated.ts" : "../src/openapi.generated.ts",
  import.meta.url,
);
const document = JSON.parse(
  await readFile(
    new URL(`docs/reference/openapi/${admin ? "admin" : "public"}-v1.json`, root),
    "utf8",
  ),
);
const name = (value) => value.replace(/^v1\./u, "");
const schemaReferences = new Set();
function typeOf(schema) {
  if (schema === undefined || schema === true) return "unknown";
  if (schema === false) return "never";
  if (schema.not && Object.keys(schema.not).length === 0) return "never";
  if (schema.$ref) {
    const reference = schema.$ref.split("/").at(-1);
    schemaReferences.add(reference);
    return name(reference);
  }
  if ("const" in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (schema.anyOf || schema.oneOf)
    return `(${(schema.anyOf ?? schema.oneOf).map(typeOf).join(" | ")})`;
  if (schema.allOf) return `(${schema.allOf.map(typeOf).join(" & ")})`;
  switch (schema.type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return Array.isArray(schema.prefixItems)
        ? `[${schema.prefixItems.map(typeOf).join(", ")}]`
        : `Array<${typeOf(schema.items)}>`;
    case "object": {
      const properties = Object.entries(schema.properties ?? {}).map(
        ([key, value]) =>
          `${JSON.stringify(key)}${schema.required?.includes(key) ? "" : "?"}: ${typeOf(value)};`,
      );
      if (schema.additionalProperties !== false) {
        const types = Object.values(schema.patternProperties ?? {}).map(typeOf);
        types.push(typeOf(schema.additionalProperties));
        properties.push(`[key: string]: ${[...new Set(types)].join(" | ")};`);
      }
      if (properties.length === 0) return "Record<string, never>";
      return `{ ${properties.join(" ")} }`;
    }
    default:
      if (Object.keys(schema).length === 0) return "unknown";
      throw new Error(`SDK 生成器遇到尚未支持的 OpenAPI Schema ${JSON.stringify(schema)}`);
  }
}

const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({
    path,
    method: method.toUpperCase(),
    ...operation,
  })),
);
const types = operations.map((operation) => {
  const parameterType = (location) => {
    const parameters = operation.parameters?.filter((parameter) => parameter.in === location) ?? [];
    return typeOf({
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries(
        parameters.map((parameter) => [parameter.name, parameter.schema]),
      ),
      required: parameters
        .filter((parameter) => parameter.required)
        .map((parameter) => parameter.name),
    });
  };
  const body = operation.requestBody?.content["application/json"]?.schema;
  const response = operation.responses[200]?.content["application/json"]?.schema;
  const responseType = admin
    ? [
        ...new Set(
          Object.entries(operation.responses)
            .filter(([status]) => status.startsWith("2"))
            .map(([, entry]) =>
              entry.content["application/octet-stream"]
                ? "Response"
                : typeOf(Object.values(entry.content)[0].schema),
            ),
        ),
      ].join(" | ")
    : response
      ? typeOf(response)
      : "never";
  const extra = admin ? `path: ${parameterType("path")}; headers: ${parameterType("header")};` : "";
  return `${operation.operationId}: { ${extra} body: ${body ? typeOf(body) : "never"}; query: ${parameterType("query")}; response: ${responseType}; };`;
});
const schemas = admin
  ? [
      ...(function* () {
        for (const key of schemaReferences) {
          if (!(key in document.components.schemas)) throw new Error(`未找到 Schema ${key}`);
          yield `type ${name(key)} = ${typeOf(document.components.schemas[key])};`;
        }
      })(),
    ]
  : Object.entries(document.components.schemas).map(
      ([key, schema]) => `export type ${name(key)} = ${typeOf(schema)};`,
    );
const routes = Object.fromEntries(
  operations.map((operation) => [
    operation.operationId,
    {
      method: operation.method,
      path: operation.path,
      ...(admin
        ? {
            accept: Object.keys(
              Object.entries(operation.responses).find(([status]) => status.startsWith("2"))[1]
                .content,
            )[0],
            owner: operation["x-hoox-route-owner"],
            queryFields: (operation.parameters ?? [])
              .filter((parameter) => parameter.in === "query")
              .map((parameter) => parameter.name),
            ...(!operation.security?.length && operation.security ? { anonymous: true } : {}),
          }
        : {}),
    },
  ]),
);
const instruction = admin
  ? "此文件由管理 OpenAPI 生成。请运行 pnpm admin:openapi:generate。"
  : "此文件由 OpenAPI 生成；请运行 @hoox/sdk 的 types:generate，不要手工修改。";
const source = `// ${instruction}\n${schemas.join("\n")}\nexport interface Operations { ${types.join("\n")} }\nexport const routes = ${JSON.stringify(routes)} as const;\n`;
const output = execFileSync(
  "corepack",
  ["pnpm", "exec", "biome", "format", "--stdin-file-path", fileURLToPath(target)],
  { cwd: root, input: source, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
if (process.argv.includes("--check")) {
  if ((await readFile(target, "utf8")) !== output) {
    throw new Error(
      admin
        ? "管理 SDK 与 OpenAPI 不一致。请运行 pnpm admin:openapi:generate。"
        : "SDK 类型与 OpenAPI 不一致；请运行 corepack pnpm --filter @hoox/sdk types:generate",
    );
  }
} else {
  await writeFile(target, output);
}
