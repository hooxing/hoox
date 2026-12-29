import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { adminCommandHelp, parseAdminCommand } from "../src/admin-commands.js";
import { runCli } from "../src/cli.js";

// 按后台响应 Schema 逐条命令核对：新增命令或新增字段没有归类、没有隐藏邮箱时这里失败。

type Schema = {
  readonly $ref?: string;
  readonly type?: string;
  readonly properties?: Record<string, Schema>;
  readonly items?: Schema;
  readonly anyOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
  readonly additionalProperties?: Schema | boolean;
  readonly patternProperties?: Record<string, Schema>;
};
type OpenApi = {
  readonly paths: Record<
    string,
    Record<
      string,
      {
        readonly operationId: string;
        readonly responses: Record<
          string,
          { readonly content?: Record<string, { readonly schema: Schema }> }
        >;
      }
    >
  >;
  readonly components: { readonly schemas: Record<string, Schema> };
};

/** 字段名像人员身份的字符串字段都必须归类。 */
const suspicious = /email|name|user|owner|creator|actor|author|member|operator|by$/iu;
/** 值是人的邮箱或可能是邮箱的姓名。 */
const personKeys =
  /email|^(?:userDisplayName|conversationCreatorDisplayName|createdByDisplayName|ownerName|apiUserId)$/iu;
/** 内部标识、对话正文和对象名称，不是人的姓名。 */
const otherKeys = new Set([
  "userInput",
  "userId",
  // 发起人来源的枚举值。
  "userSource",
  "createdBy",
  "reviewedBy",
  "creatorUserIds",
  "importedByUserId",
  "operatorInstructions",
  "toolName",
  "modelToolName",
  "remoteToolName",
  "serverName",
  "batchName",
  "agentName",
  "agentDisplayName",
  "userText",
  "attachmentNames",
]);
/** `name`、`displayName` 是否指人因接口而异，按完整路径归类。 */
const objectNames: Readonly<Record<string, readonly string[]>> = {
  listModelProviders: ["items[].configuration.displayName", "items[].configuration.models[].name"],
  listExternalTools: ["batches[].displayName", "drafts[].displayName", "httpDrafts[].displayName"],
  createMcpToolDraft: ["displayName"],
  updateMcpToolDraft: ["displayName"],
  publishMcpToolDraft: ["displayName"],
  createCliModelDraft: ["configuration.displayName", "configuration.models[].name"],
  probeModelProvider: ["configuration.displayName", "configuration.models[].name"],
  getUserAppSettings: ["agent.displayName"],
  previewUserAppBinding: ["agent.displayName"],
  listSkillSubmissions: ["items[].displayName"],
  createSkillSubmission: ["displayName"],
  publishSkillSubmission: ["displayName"],
  listAgentDefinitions: ["items[].revision.displayName", "skillOptions[].displayName"],
  createAgent: ["revision.content.displayName", "revision.content.tools.clientTools[].name"],
  listAgentRevisions: ["items[].displayName"],
  getAgentRevision: ["content.displayName", "content.tools.clientTools[].name"],
  saveAgentRevision: ["content.displayName", "content.tools.clientTools[].name"],
  listEvaluationSuites: ["items[].name"],
  getEvaluationSuite: ["name"],
  createEvaluationSuite: ["name"],
  updateEvaluationSuite: ["name"],
  listEvaluationCases: [
    "items[].content.assertions[].name",
    "items[].content.attachments[].name",
    "items[].name",
  ],
  draftEvaluationImportCases: [
    "items[].name",
    "items[].attachments[].name",
    "items[].assertions[].name",
  ],
  getEvaluationMatrix: ["rows[].name"],
  getEvaluationBatchCase: [
    "content.actualArtifacts[].name",
    "content.assertions[].name",
    "content.attachments[].name",
    "name",
  ],
  listRunArtifacts: ["items[].name"],
};
const personNames: Readonly<Record<string, readonly string[]>> = {
  listWorkspaces: ["items[].displayName"],
};

const sentinel = "someone@example.invalid";

async function loadOpenApi() {
  return JSON.parse(
    await readFile(
      new URL("../../../../docs/reference/openapi/admin-v1.json", import.meta.url),
      "utf8",
    ),
  ) as OpenApi;
}

function stringFields(spec: OpenApi, operationId: string) {
  const operation = Object.values(spec.paths)
    .flatMap((methods) => Object.values(methods))
    .find((item) => item.operationId === operationId);
  if (!operation) throw new Error(`OpenAPI 缺少操作 ${operationId}`);
  const found = new Set<string>();
  const walk = (schema: Schema, path: string, depth: number) => {
    if (depth > 16) return;
    if (schema.$ref) {
      const target = spec.components.schemas[schema.$ref.split("/").at(-1) ?? ""];
      if (target) walk(target, path, depth + 1);
      return;
    }
    for (const branch of [
      ...(schema.anyOf ?? []),
      ...(schema.oneOf ?? []),
      ...(schema.allOf ?? []),
    ])
      walk(branch, path, depth + 1);
    if (schema.type === "string") found.add(path);
    for (const [key, value] of Object.entries(schema.properties ?? {}))
      walk(value, path ? `${path}.${key}` : key, depth + 1);
    if (schema.items) walk(schema.items, `${path}[]`, depth + 1);
    if (typeof schema.additionalProperties === "object")
      walk(schema.additionalProperties, `${path}{}`, depth + 1);
    for (const value of Object.values(schema.patternProperties ?? {}))
      walk(value, `${path}{}`, depth + 1);
  };
  for (const [status, response] of Object.entries(operation.responses))
    if (status.startsWith("2"))
      for (const content of Object.values(response.content ?? {})) walk(content.schema, "", 0);
  // 只看信封里的 data。
  return [...found].flatMap((path) => (path.startsWith("data.") ? [path.slice(5)] : []));
}

function classify(operationId: string, path: string) {
  const key =
    path
      .split(".")
      .at(-1)
      ?.replace(/\[\]|\{\}/gu, "") ?? "";
  if (!suspicious.test(key)) return "other";
  if (personKeys.test(key) || personNames[operationId]?.includes(path)) return "person";
  if (otherKeys.has(key) || objectNames[operationId]?.includes(path)) return "other";
  return "unknown";
}

/** 只含给定字段的最小响应，每个字段填一个邮箱。 */
function responseWith(paths: readonly string[]) {
  // agent revisions 读取当前版本时要有 definition。
  const data: Record<string, unknown> = { definition: {} };
  for (const path of paths) {
    let node = data;
    const parts = path.split(".");
    for (const [index, part] of parts.entries()) {
      const key = part.replace("[]", "");
      if (index === parts.length - 1) node[key] = part.endsWith("[]") ? [sentinel] : sentinel;
      else if (part.endsWith("[]")) {
        // 筛查结果的提示要读每条的 screening。
        node[key] ??= [{ screening: {} }];
        node = (node[key] as Record<string, unknown>[])[0] as Record<string, unknown>;
      } else {
        node[key] ??= {};
        node = node[key] as Record<string, unknown>;
      }
    }
  }
  return data;
}

/** 从总帮助里取出每条命令及其最小可解析参数。 */
function commandArguments() {
  return adminCommandHelp()
    .split("\n")
    .filter((line) => line.startsWith("  hoox "))
    .map((line) => {
      const [, group = "", action = ""] = line.trim().split(" ");
      if (group === "eval" && action === "run")
        return [group, action, "suite_example", "--batch", "batch_example", "--", "grader"];
      return [
        group,
        action,
        ...[...line.matchAll(/(?<!(?:--input|-o) )<[A-Za-z]+>/gu)].map(() => "example"),
        ...(line.includes("--input ") ? ["--input", "input.json"] : []),
        ...(line.includes(" -o ") ? ["-o", "output.json"] : []),
      ];
    });
}

async function output(args: string[], data: unknown) {
  let text = "";
  const collect = (chunk: string) => {
    text += chunk;
  };
  const code = await runCli([...args, "--json"], {
    env: { HOOX_LANG: "zh", HOOX_URL: "https://admin.example.invalid", HOOX_TOKEN: "placeholder" },
    fetcher: async () => Response.json({ version: "v1", requestId: "req_example", data }),
    readFile: async () => "{}",
    stdout: collect,
    stderr: collect,
  });
  expect(code, `${args.join(" ")}\n${text}`).toBe(0);
  return text;
}

describe("命令行默认不输出邮箱", () => {
  it("每条命令的响应字段都已归类，含人员身份的命令默认隐藏", async () => {
    const spec = await loadOpenApi();
    const commands = commandArguments();
    expect(commands.length).toBeGreaterThan(60);
    const checked: string[] = [];
    for (const args of commands) {
      const name = args.slice(0, 2).join(" ");
      const parsed = parseAdminCommand(args);
      if (!parsed || parsed.help) throw new Error(`无法解析 ${name}`);
      const operation = String(parsed.command.operation);
      const fields = stringFields(spec, operation);
      expect(
        fields.filter((path) => classify(operation, path) === "unknown"),
        `${name}：请把这些字段归为人员身份或对象名称`,
      ).toEqual([]);
      const people = fields.filter((path) => classify(operation, path) === "person");
      if (!people.length) continue;
      expect(parsed.command.identity, `${name} 返回人员身份但没有声明 identity`).toBeDefined();
      // 导出命令要组合多次读取，隐藏结果由各自的用例覆盖。
      if (parsed.command.trace) continue;
      checked.push(name);
      const data = responseWith(people);
      expect(await output(args, structuredClone(data)), name).not.toContain("@");
      expect(await output([...args, "--show-email"], data), name).toContain(sentinel);
    }
    expect(checked).toEqual(
      expect.arrayContaining(["playground status", "runs get", "agent list", "catalog workspaces"]),
    );
  });
});
