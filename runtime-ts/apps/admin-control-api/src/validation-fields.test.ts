import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { invalidRequestFields } from "./validation-fields.js";

const strict = { additionalProperties: false } as const;
const object = { type: "object", ...strict } as const;

async function fields(url: string, payload: object) {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  app.setErrorHandler(async (error, request, reply) =>
    reply.status(400).send(invalidRequestFields(error, request.routeOptions.schema)),
  );
  app.post(
    "/runs",
    {
      schema: {
        querystring: { ...object, properties: { limit: { type: "string" } } },
        body: {
          ...object,
          properties: {
            agentDefinitionId: { type: "string" },
            targets: {
              type: "array",
              items: { ...object, properties: { revisionId: { type: "string" } } },
            },
          },
        },
      },
    },
    async () => ({}),
  );
  const response = await app.inject({ method: "POST", url, payload });
  await app.close();
  return response.json();
}

describe("未声明字段", () => {
  it.each([
    ["/runs", { definitionId: "a" }, "/definitionId", "agentDefinitionId"],
    ["/runs", { targets: [{ revision: "a" }] }, "/targets/0/revision", "revisionId"],
    ["/runs?limt=1", {}, "/limt", "limit"],
  ])("%s %j 指出字段路径和相近名称", async (url, payload, path, expected) => {
    expect(await fields(url, payload)).toEqual([
      { path, code: "INVALID_VALUE", message: `包含未声明的字段，是否想用 ${expected}` },
    ]);
  });

  it("无法猜测时列出可用字段；名称不安全时不回显", async () => {
    expect(await fields("/runs", { zzz: 1 })).toEqual([
      {
        path: "/zzz",
        code: "INVALID_VALUE",
        message: "包含未声明的字段，可用字段：agentDefinitionId、targets",
      },
    ]);
    expect(await fields("/runs", { "<x>": 1 })).toEqual([
      { path: "", code: "INVALID_VALUE", message: "包含未声明的字段" },
    ]);
  });
});
