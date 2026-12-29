import { describe, expect, it } from "vitest";
import { normalizeExternalToolSchema, validateExternalToolVersion } from "./external-tool.js";
import {
  type HttpToolSpec,
  bindHttpToolRequest,
  httpToolModelSchema,
  MAX_EXTERNAL_TOOL_SCHEMA_DEPTH,
  parseHttpToolAddress,
} from "./http-tool-spec.js";

const endpoint = "https://tools.example.invalid:8443";
const spec: HttpToolSpec = {
  format: 1,
  method: "PATCH",
  description: "更新条目",
  pathTemplate: "/items/{id}",
  parameters: [
    { source: "model", location: "path", type: "string", name: "id", required: true },
    { source: "fixed", location: "query", type: "string", name: "scope", value: "fixed-scope" },
    {
      source: "model",
      location: "body",
      type: "integer",
      name: "count",
      required: false,
      description: "数量",
    },
    { source: "fixed", location: "body", type: "boolean", name: "active", value: true },
  ],
  auth: { kind: "header", name: "X-API-Key" },
  resultPaths: ["items[].name", "items[0].price"],
};

describe("HTTP 工具版本绑定", () => {
  it("从原始模板识别完整路径段与非秘密查询并保留端口", () => {
    const parsed = parseHttpToolAddress(endpoint + "/items/{id}?scope=a%2Bb");
    expect(parsed).toEqual({
      endpoint,
      pathTemplate: spec.pathTemplate,
      pathNames: new Set(["id"]),
      query: new Map([["scope", "a+b"]]),
    });
  });
  it.each([
    "https://{host}/items",
    "https://host:{port}/items",
    "https://user@host/items",
    "http://host/",
    "https://host/#",
    ...[
      "/items/a{id}",
      "/items/{id}/{id}",
      "/a/../b",
      "/a/%2e/b",
      "//other",
      "/items/{id}?id=1",
      "/?q=1&q=2",
      "/?api%5fkey=placeholder",
      "/?access_token=placeholder",
    ].map((path) => endpoint + path),
  ])("拒绝无效模板 %s", (address) => expect(() => parseHttpToolAddress(address)).toThrow());
  it.each(["API_KEY", "access-token", "X-API-Key"])(
    "地址和查询绑定拒绝鉴权项 %s 并指明填写位置",
    (name) => {
      expect(() => parseHttpToolAddress(`${endpoint}/?${name}=placeholder`)).toThrow("鉴权");
      expect(() =>
        httpToolModelSchema(endpoint, {
          ...spec,
          parameters: [
            ...spec.parameters,
            { source: "fixed", location: "query", type: "string", name, value: "placeholder" },
          ],
        }),
      ).toThrow("鉴权");
    },
  );
  it("普通分页、排序参数可由模型填写或作为固定查询项", () => {
    const address = parseHttpToolAddress(`${endpoint}/?sort_key=created`);
    expect(address.query.get("sort_key")).toBe("created");
    const querySpec: HttpToolSpec = {
      ...spec,
      method: "GET",
      pathTemplate: "/",
      parameters: [
        { source: "model", location: "query", type: "string", name: "page_token", required: false },
        { source: "fixed", location: "query", type: "string", name: "sort_key", value: "created" },
      ],
    };
    expect(Object.keys(httpToolModelSchema(endpoint, querySpec).properties)).toEqual([
      "page_token",
    ]);
    expect(bindHttpToolRequest(endpoint, querySpec, { page_token: "next" }).path).toBe(
      "/?page_token=next&sort_key=created",
    );
  });
  it("固定值不进入模型输入，字段重排不改变 Schema 字节或摘要", () => {
    const schema = normalizeExternalToolSchema(httpToolModelSchema(endpoint, spec));
    const reversed = normalizeExternalToolSchema(
      httpToolModelSchema(endpoint, { ...spec, parameters: [...spec.parameters].reverse() }),
    );
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(schema));
    expect(Object.keys(schema.schema.properties as object)).toEqual(["count", "id"]);
    expect(schema.schema.required).toEqual(["id"]);
    expect(JSON.stringify(schema)).not.toContain("fixed-scope");
    expect(bindHttpToolRequest(endpoint, spec, { id: "中 文?#" })).toEqual({
      path: "/items/%E4%B8%AD%20%E6%96%87%3F%23?scope=fixed-scope",
      body: '{"active":true}',
    });
  });
  it.each(["", ".", "..", "a/b", "a\\b", "\n", "%2F", "%252e", "%41"])(
    "拒绝危险路径值 %s",
    (id) => {
      expect(() => bindHttpToolRequest(endpoint, spec, { id })).toThrow();
    },
  );
  it.each([
    { id: "x", active: false },
    { id: "x", scope: "other" },
    { id: "x", count: 1.5 },
    { id: "x", count: {} },
    {},
  ])("拒绝模型覆盖固定值、类型不符或漏填路径参数 %j", (args) => {
    expect(() => bindHttpToolRequest(endpoint, spec, args)).toThrow();
  });
  it("正文嵌套沿用模型 Schema 的深度限制，路径和查询只接收标量", () => {
    type BodyArray = Extract<HttpToolSpec["parameters"][number], { type: "array" }>;
    let items: BodyArray["items"] = { type: "integer" };
    for (let depth = 2; depth < MAX_EXTERNAL_TOOL_SCHEMA_DEPTH; depth++)
      items = { type: "array", items };
    const body: BodyArray = {
      name: "records",
      location: "body",
      source: "model",
      type: "array",
      required: true,
      items,
    };
    const nested = { ...spec, parameters: [...spec.parameters, body] };
    expect(() => normalizeExternalToolSchema(httpToolModelSchema(endpoint, nested))).not.toThrow();
    for (const changes of [
      { parameters: [...spec.parameters, { ...body, items: { type: "array", items } }] },
      { parameters: [...spec.parameters, { ...body, location: "query" }] },
      { parameters: [{ ...body, name: "id", location: "path" }] },
    ])
      expect(() =>
        httpToolModelSchema(endpoint, { ...spec, ...changes } as HttpToolSpec),
      ).toThrow();
  });
  it.each([
    "Host",
    "Authorization",
    "Cookie",
    "X-Hoox-run",
    "Transfer-Encoding",
    "Connection",
    "Content-Length",
    "Idempotency-Key",
    "X-Forwarded-Host",
    "X-Key\nOther",
    "X-Key: value",
  ])("拒绝保留头与控制字符 %s", (name) => {
    expect(() =>
      httpToolModelSchema(endpoint, { ...spec, auth: { kind: "header", name } }),
    ).toThrow();
  });
  it("拒绝未知来源、额外字段、重复行、无效路径和失配版本", () => {
    for (const changes of [
      { auth: { kind: "bearer", credential: "placeholder" } },
      {
        parameters: [
          ...spec.parameters,
          { name: "unknown", type: "string", source: "other", location: "body" },
        ],
      },
      { parameters: [...spec.parameters, spec.parameters[0]] },
      { parameters: [] },
      { resultPaths: ["items[0:2]"] },
      { resultPaths: ["items..name"] },
      { method: "DELETE" },
      { format: 2 },
    ])
      expect(() =>
        httpToolModelSchema(endpoint, { ...spec, ...changes } as HttpToolSpec),
      ).toThrow();
    const normalized = normalizeExternalToolSchema(httpToolModelSchema(endpoint, spec));
    const version = validateExternalToolVersion({
      toolVersionId: "v1",
      modelToolName: "http__items",
      source: "http",
      httpSpec: spec,
      httpMethod: "PATCH",
      description: spec.description,
      endpoint,
      resultPolicy: "content",
      credentialRef: "ref",
      timeoutMs: 10000,
      maxResponseBytes: 65536,
      idempotent: false,
      sideEffect: "write",
      inputSchema: normalized.schema,
      inputSchemaDigest: normalized.digest,
    });
    expect(Object.isFrozen(version.httpSpec?.parameters)).toBe(true);
    for (const changes of [
      { httpMethod: "POST" },
      { sideEffect: "read_only" },
      { resultPolicy: "legacy" },
      { credentialRef: null },
      { httpSpec: { ...spec, parameters: spec.parameters.filter((p) => p.name !== "count") } },
    ] as const)
      expect(() => validateExternalToolVersion({ ...version, ...changes })).toThrow();
  });
});
