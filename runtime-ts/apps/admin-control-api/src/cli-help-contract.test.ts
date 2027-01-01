import { readFile } from "node:fs/promises";
import { httpDraftVersion, parseEvaluationCaseFile } from "@hoox/admin-control";
import { validateAgentRevisionContent } from "@hoox/domain";
import {
  type AdminCreateAgentDefinition,
  type AdminCreateHttpDraft,
  type EvaluationRedesignRequest,
  EvaluationReviewerModelOptionSchema,
} from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import Fastify from "fastify";
import { expect, it } from "vitest";

type RunCli = (
  args: string[],
  dependencies: { env: { HOOX_LANG: string }; stdout: (text: string) => void },
) => Promise<number>;
const cli = new URL("../../../packages/cli/dist/cli.js", import.meta.url);
// 帮助按语言生成；两种语言的示例都要能照抄通过校验。
const languages = [
  {
    language: "zh",
    workflow: "管理工作流命令\n",
    query: "查询示例\n",
    versionNotes: "最长 2000 字",
  },
  {
    language: "en",
    workflow: "Workflow commands\n",
    query: "Example query\n",
    versionNotes: "up to 2000 characters",
  },
];
async function readHelp(args: string[], language: string) {
  const { runCli } = (await import(cli.href)) as { runCli: RunCli };
  let output = "";
  expect(
    await runCli([...args, "--help", "--json"], {
      env: { HOOX_LANG: language },
      stdout: (text) => {
        output += text;
      },
    }),
  ).toBe(0);
  return JSON.parse(output) as { help: string; operation?: string; guide?: string };
}

it.each(languages)(
  "各管理子命令的帮助示例通过最新请求和查询 Schema 校验（$language）",
  async ({ language, workflow, query: queryHeading, versionNotes }) => {
    const { paths, components } = JSON.parse(
      await readFile(
        new URL("../../../../docs/reference/openapi/admin-v1.json", import.meta.url),
        "utf8",
      ),
    ) as {
      paths: Record<
        string,
        Record<
          string,
          {
            operationId: string;
            requestBody?: { content: Record<string, { schema: object }> };
            parameters?: { name: string; in: string; required?: boolean; schema: object }[];
          }
        >
      >;
      components: { schemas: Record<string, object> };
    };
    const operations = Object.values(paths).flatMap((methods) => Object.values(methods));
    function inline(value: unknown): unknown {
      if (Array.isArray(value)) return value.map(inline);
      if (!value || typeof value !== "object") return value;
      if ("$ref" in value && typeof value.$ref === "string") {
        const key = value.$ref.split("/").at(-1) ?? "";
        return inline(components.schemas[key]);
      }
      return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, inline(value)]));
    }
    const app = Fastify({
      ajv: {
        customOptions: {
          strict: false,
          formats: { "hoox-iso-utc-timestamp-v1": true },
          removeAdditional: false,
        },
      },
    });
    try {
      const rootHelp = (await readHelp([], language)).help;
      const commands =
        rootHelp
          .split(workflow)[1]
          ?.split("\n")
          .filter((line) => line.startsWith("  hoox ")) ?? [];
      expect(commands.length).toBeGreaterThan(40);
      const requests: {
        line: string;
        url: string;
        method: "GET" | "POST";
        payload?: object;
        query?: Record<string, string>;
      }[] = [];
      for (const [index, line] of commands.entries()) {
        const args = line.trim().split(" ").slice(1, 3);
        const help = await readHelp(args, language);
        expect(help.help).toContain(`hoox ${args.join(" ")}`);
        if (line.includes(" -o ")) continue;
        if (args.join(" ") === "eval run") {
          expect(help.help).toContain("--agent");
          expect(help.help).toContain("--batch");
          for (const field of [
            "toolCalls[]",
            "toolTrace[]",
            "arguments",
            "files[]",
            "usage.",
            "duration.",
            "gaps[]",
          ]) {
            expect(help.help).toContain(field);
          }
          continue;
        }
        // 带 --input 的命令给 JSON；其余给一行可照抄的 --query 写法，没有可传参数时不给示例。
        const json = help.help.indexOf("\n{");
        const example = (
          json >= 0
            ? JSON.parse(help.help.slice(json))
            : Object.fromEntries(
                [...(help.help.split(queryHeading)[1] ?? "").matchAll(/--query (\w+)=(\S+)/gu)].map(
                  ([, key, value]) => [key, value],
                ),
              )
        ) as object;
        const operation = operations.find((o) => o.operationId === help.operation);
        if (!operation) throw new Error(`缺少操作 ${line}`);
        // 筛查示例须能直接用个人空间凭据提交，Schema 不表达这条上限。
        if (help.operation === "previewScreening" || help.operation === "launchScreening") {
          const { selection, limit } = example as { selection?: string; limit?: number };
          expect(selection, line).not.toBe("all");
          expect(limit, line).toBeLessThanOrEqual(50);
        }
        const body = operation.requestBody?.content["application/json"]?.schema;
        expect(line.includes("--input"), line).toBe(Boolean(body));
        const query = operation.parameters?.filter((parameter) => parameter.in === "query") ?? [];
        const url = `/example/${index}`;
        if (body) {
          app.post(url, { schema: { body: inline(body) } }, async () => ({ ok: true }));
          const payload =
            args[1] === "add-cases"
              ? {
                  expectedContentVersion: 1,
                  operations: [{ op: "add", value: { attachments: [], ...example } }],
                }
              : example;
          requests.push({ method: "POST", url, payload, line });
          continue;
        }
        app.get(
          url,
          {
            schema: {
              querystring: {
                type: "object",
                additionalProperties: false,
                required: query.filter(({ required }) => required).map(({ name }) => name),
                properties: Object.fromEntries(
                  query.map(({ name, schema }) => [name, inline(schema)]),
                ),
              },
            },
          },
          async () => ({ ok: true }),
        );
        requests.push({
          method: "GET",
          url,
          line,
          query: Object.fromEntries(
            Object.entries(example).map(([key, value]) => [key, String(value)]),
          ),
        });
      }
      // Schema 合法但照抄仍会落空的几处，单独约束。
      const input = async (command: string) => {
        const text = (await readHelp(command.split(" "), language)).help;
        return JSON.parse(text.slice(text.indexOf("\n{"))) as Record<string, unknown>;
      };
      expect(await input("user-runs list")).not.toHaveProperty("tenantId");
      expect(await input("skill publish")).toEqual({ expectedVersionToken: 0, recommended: true });
      for (const command of ["agent create", "agent save"]) {
        expect(await input(command)).toHaveProperty("versionNotes");
        expect((await readHelp(command.split(" "), language)).help).toContain(versionNotes);
      }
      const agent = (await input("agent create")) as AdminCreateAgentDefinition;
      const httpHelp = (await readHelp(["tool", "create", "--http"], language)).help;
      const http = JSON.parse(httpHelp.slice(httpHelp.indexOf("\n{"))) as AdminCreateHttpDraft;
      const tool = httpDraftVersion(http.draftId, http.expectedGeneration, http.settings);
      expect(tool.endpoint).toBe("https://example.com");
      expect(validateAgentRevisionContent(agent.content).tools).toMatchObject({
        mode: "configured",
        externalTools: [{ kind: "http", versionId: "tool_version_example" }],
      });
      const preview = await input("eval preview");
      const create = (await input(
        "eval create",
      )) as EvaluationRedesignRequest<"createSuite">["body"];
      const update = (await input(
        "eval update",
      )) as EvaluationRedesignRequest<"updateSuite">["body"];
      expect(create.reviewer?.rubric).toEqual(expect.any(String));
      // 评审模型示例必须符合目录返回的完整引用，写入请求的 Schema 允许省略摘要。
      expect([
        ...Value.Errors(EvaluationReviewerModelOptionSchema, create.reviewer?.model),
      ]).toEqual([]);
      expect([
        ...Value.Errors(EvaluationReviewerModelOptionSchema, update.changes.reviewer?.model),
      ]).toEqual([]);
      const addCase = await input("eval add-cases");
      const { cases, report } = parseEvaluationCaseFile(
        "jsonl",
        Buffer.from(JSON.stringify(addCase)),
      );
      expect(report.valid).toBe(true);
      expect(cases).toMatchObject([
        {
          goal: expect.any(String),
          maxTurns: 3,
          toolResponses: [{ toolName: tool.modelToolName, status: 200, body: '{"status":"open"}' }],
          assertions: [{ kind: "tool_called", toolName: tool.modelToolName }],
        },
      ]);
      expect((await readHelp(["guide", "eval"], language)).guide).toContain(
        JSON.stringify(addCase),
      );
      expect(preview).not.toHaveProperty("repeats");
      expect(preview).not.toHaveProperty("caseIds");
      expect(
        Date.parse(String((await input("screening preview")).createdTo)),
      ).toBeGreaterThanOrEqual(Date.now());
      for (const { line, ...request } of requests) {
        const response = await app.inject(request);
        expect(response.statusCode, `${line}\n${response.body}`).toBe(200);
      }
    } finally {
      await app.close();
    }
  },
  60_000,
);
