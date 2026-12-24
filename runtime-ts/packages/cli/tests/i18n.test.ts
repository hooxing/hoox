import { readdir, readFile } from "node:fs/promises";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { parseAdminCommand } from "../src/admin-commands.js";
import { type CliDependencies, runCli } from "../src/cli.js";
import { guide } from "../src/guide.js";
import { messages, resolveLocale, withLocale } from "../src/i18n/index.js";

const han = /\p{Script=Han}/u;
const source = new URL("../src/", import.meta.url);
const online = { HOOX_URL: "https://admin.example.invalid", HOOX_TOKEN: "placeholder" };

async function run(args: string[], language: string, overrides: CliDependencies = {}) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    sleep: async () => undefined,
    ...overrides,
    env: { ...online, ...overrides.env, HOOX_LANG: language },
  });
  return { code, stdout, stderr };
}

function commandNames() {
  return withLocale("en", () => messages().docs.commandDocs);
}

/** 源码里的字符串与模板字面量；注释和正则不算用户可见文字。 */
function literals(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

describe("界面语言", () => {
  it.each([
    [{ HOOX_LANG: "en", LANG: "zh_CN.UTF-8" }, "en"],
    [{ HOOX_LANG: "zh", LC_ALL: "en_US.UTF-8" }, "zh"],
    [{ LC_ALL: "zh_CN.UTF-8", LANG: "en_US.UTF-8" }, "zh"],
    [{ LC_ALL: "ja_JP.UTF-8", LC_MESSAGES: "zh_CN.UTF-8" }, "en"],
    [{ LC_MESSAGES: "zh_TW.UTF-8", LANG: "en_US.UTF-8" }, "zh"],
    [{ LANG: "zh-Hans" }, "zh"],
    [{ LANG: "C.UTF-8" }, "en"],
    [{ LANG: "de_DE.UTF-8" }, "en"],
    [{ HOOX_LANG: "", LC_ALL: "", LANG: "zh_CN" }, "zh"],
  ])("%j 选择 %s", (env, expected) => {
    expect(resolveLocale(env, () => "fr-FR")).toBe(expected);
  });

  it("环境变量都没设时按系统区域选择", () => {
    expect(resolveLocale({}, () => "zh-CN")).toBe("zh");
    expect(resolveLocale({}, () => "en-US")).toBe("en");
  });

  it("中文只写在中文文案文件里，避免漏译", async () => {
    const files = (await readdir(source, { recursive: true })).filter((file) =>
      file.endsWith(".ts"),
    );
    const leaked: string[] = [];
    for (const file of files) {
      if (/(^|[\\/])i18n[\\/]zh(-docs)?\.ts$/u.test(file)) continue;
      const text = await readFile(new URL(file.replaceAll("\\", "/"), source), "utf8");
      for (const literal of literals(file, text)) {
        // 这一处是写入 --json 的固定路径值，不随语言变化。
        if (file === "client.ts" && literal === "配置") continue;
        if (han.test(literal)) leaked.push(`${file}: ${literal}`);
      }
    }
    expect(leaked).toEqual([]);
  });

  it("英文下全部帮助和 guide 不含中文", async () => {
    const outputs: [string, string][] = [];
    const collect = async (args: string[]) => {
      const result = await run(args, "en");
      expect(result.code, args.join(" ")).toBe(0);
      outputs.push([args.join(" "), result.stdout + result.stderr]);
    };
    await collect(["--help"]);
    await collect(["guide"]);
    for (const topic of ["create", "test", "eval", "improve", "screening", "issues", "all"])
      await collect(["guide", topic]);
    for (const command of ["use", "login", "validate", "push", "pull"])
      await collect([command, "x", "--help"]);
    for (const name of Object.keys(commandNames())) await collect([...name.split(" "), "--help"]);
    for (const group of ["agent", "eval", "runs", "tool"]) await collect([group, "--help"]);
    expect(outputs.filter(([, text]) => han.test(text)).map(([args]) => args)).toEqual([]);
  });

  it("两种语言的命令集合、主题和示例结构一致", () => {
    const shape = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(shape);
      if (!value || typeof value !== "object") return typeof value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shape(item)]));
    };
    const collect = () => ({
      help: Object.keys(commandNames()).map((name) => {
        const parsed = parseAdminCommand([...name.split(" "), "--help"]);
        return parsed?.help ? parsed.usage.match(/^ *[{[]?"\w+"/gmu) : undefined;
      }),
      guide: ["create", "test", "eval", "improve", "screening", "issues"].map((topic) => {
        const groups = new Set(Object.keys(commandNames()).map((name) => name.split(" ")[0]));
        return [...(guide(topic) ?? "").matchAll(/hoox ([a-z-]+) [a-z-]+/gu)]
          .filter(([, group]) => groups.has(group))
          .map(([command]) => command);
      }),
      docs: shape(messages().docs.commandDocs),
    });
    const zh = withLocale("zh", collect);
    const en = withLocale("en", collect);
    expect(en.help).toEqual(zh.help);
    expect(en.docs).toEqual(zh.docs);
    for (const [index, commands] of zh.guide.entries())
      expect(new Set(en.guide[index])).toEqual(new Set(commands));
  });

  it.each([
    ["离线校验失败", ["validate", "agent.yaml"], "schemaVersion: 2\n", 2],
    ["YAML 语法错误", ["validate", "agent.yaml"], "a: [", 2],
    ["参数错误", ["bogus"], "", 1],
    ["未知查询字段", ["skill", "list", "--query", "nope=1"], "", 1],
    [
      "用例输入无效",
      ["eval", "save-cases", "suite_example", "--input", "a.json"],
      '{"operations":[{"op":"create"}]}',
      2,
    ],
    [
      "用例断言无效",
      ["eval", "save-cases", "suite_example", "--input", "a.json"],
      JSON.stringify({
        expectedContentVersion: 1,
        operations: [{ op: "create" }, { op: "add", value: { assertions: [{ kind: "x" }, 1] } }],
      }),
      2,
    ],
    ["用例文件格式错误", ["eval", "add-cases", "suite_example", "--input", "a.jsonl"], "x", 1],
    ["输入不是 JSON", ["agent", "create", "--input", "a.json"], "x", 1],
    [
      "运行清单格式错误",
      ["eval", "draft-cases", "--input", "a.json", "-o", "/tmp/hoox-i18n-absent/cases.json"],
      '{"items":[]}',
      1,
    ],
    [
      "导入的用例字段无效",
      ["eval", "import-runs", "suite_example", "--input", "a.json"],
      '{"items":[{"tenantId":"tenant_example"}]}',
      2,
    ],
  ])("%s：英文报错，--json 除消息外与中文一致", async (_, args, file, exit) => {
    const fetcher = vi.fn<typeof fetch>();
    const results = [];
    for (const language of ["zh", "en"]) {
      const dependencies = { fetcher, readFile: async () => file };
      const text = await run(args, language, dependencies);
      const json = await run([...args, "--json"], language, dependencies);
      expect(text.code).toBe(exit);
      expect(json.code).toBe(exit);
      results.push({ text, error: JSON.parse(json.stdout).error });
    }
    const [zh, en] = results as [(typeof results)[number], (typeof results)[number]];
    expect(han.test(zh.text.stderr)).toBe(true);
    expect(han.test(en.text.stderr), en.text.stderr).toBe(false);
    const stable = (error: { errors: { path: string; code: string }[] }) => ({
      ...error,
      message: undefined,
      errors: error.errors.map(({ path, code }) => ({ path, code })),
    });
    expect(stable(en.error)).toEqual(stable(zh.error));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("英文下 SDK 通用消息、缺授权和找不到对象都已翻译，服务端字段原样透传", async () => {
    const failed = (status: number, code: string) =>
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith("/agent-access")
          ? Response.json({
              version: "v1",
              requestId: "req_example",
              data: {
                canRead: true,
                canWrite: true,
                workspaceId: "tenant_example",
                delegatedScopes: [],
              },
            })
          : Response.json(
              { version: "v1", requestId: "req_example", error: { code, retryable: false } },
              { status },
            ),
      );
    const conflict = await run(["eval", "suites"], "en", { fetcher: failed(400, "BAD_THING") });
    expect(conflict.stderr).toContain("The Admin API couldn't complete the request");
    const missing = await run(["agent", "revisions", "agent_example"], "en", {
      fetcher: failed(404, "NOT_FOUND"),
    });
    expect(missing.stderr).toContain("Couldn't find the specified Agent.");
    const forbidden = await run(["user-app", "status"], "en", {
      fetcher: failed(403, "FORBIDDEN"),
    });
    expect(forbidden.stderr).toContain(
      "“Update user app settings and request entry point changes”",
    );
    for (const result of [conflict, missing, forbidden])
      expect(han.test(result.stderr)).toBe(false);
  });
});
