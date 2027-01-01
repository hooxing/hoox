import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCommandHelp } from "../src/admin-commands.js";
import { runCli } from "../src/cli.js";
import { guide } from "../src/guide.js";
import { messages, withLocale } from "../src/i18n/index.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const envelope = (data: unknown, status = 200) =>
  Response.json({ version: "v1", requestId: "req_example", data }, { status });
let directory: string;
const { delegated: delegatedGrantLabels, workflow: workflowGrantLabel } = messages().grants;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "hoox-cli-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function run(args: string[], fetcher: typeof fetch, sleep?: (ms: number) => Promise<void>) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    env,
    fetcher,
    ...(sleep ? { sleep } : {}),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

function runBackend(events: (cursor: string | null) => unknown, text = "已更正时间。") {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const summary = {
      runId: "run_example",
      status: "succeeded",
      userInput: "写一份通知",
      attempts: [{ attemptId: "attempt_example", status: "succeeded" }],
    };
    if (url.pathname.endsWith("/trajectory"))
      return envelope(events(url.searchParams.get("cursor")));
    const records = [
      { id: "assistant-1", kind: "assistant", detail: { text, stopReason: "stop" } },
    ];
    return envelope({ run: summary, contentAccess: true, timeline: { records } });
  });
}

describe("trace 导出", () => {
  it("自动翻页后写入私有文件，且不覆盖已有文件", async () => {
    const file = join(directory, "trace.json");
    const fetcher = runBackend((cursor) =>
      cursor
        ? { events: [{ sequence: 2 }], hasMore: false, bytes: 1 }
        : { events: [{ sequence: 1 }], hasMore: true, nextCursor: "next", bytes: 1 },
    );
    const args = ["runs", "trace", "tenant_example", "run_example", "-o", file, "--json"];
    const result = await run(args, fetcher);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("真实对话");
    expect(JSON.parse(result.stdout)).toMatchObject({ complete: true, gaps: [] });
    const trace = JSON.parse(await readFile(file, "utf8"));
    expect(trace.input).toBe("写一份通知");
    expect(trace.finalReply.text).toBe("已更正时间。");
    expect(trace.attempts[0].events).toEqual([{ sequence: 1 }, { sequence: 2 }]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

    fetcher.mockClear();
    const again = await run(args, fetcher);
    expect(again.code).toBe(5);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("后台省略事件或回复被截断时标为不完整", async () => {
    const file = join(directory, "trace.json");
    const result = await run(
      ["user-runs", "trace", "tenant_example", "run_example", "-o", file, "--json"],
      runBackend(
        () => ({ events: [{ sequence: 7, truncated: true }], hasMore: false }),
        "长".repeat(32_768),
      ),
    );
    const summary = JSON.parse(result.stdout);
    expect(summary.complete).toBe(false);
    expect(summary.gaps.join("\n")).toContain("sequence：7");
    expect(summary.gaps.join("\n")).toContain("32768");
  });

  it("内部轨迹序号有空号时标为不完整", async () => {
    const file = join(directory, "trace.json");
    const result = await run(
      ["runs", "trace", "tenant_example", "run_example", "-o", file, "--json"],
      runBackend(() => ({ events: [{ sequence: 1 }, { sequence: 4 }], hasMore: false })),
    );
    const summary = JSON.parse(result.stdout);
    expect(summary.complete).toBe(false);
    expect(summary.gaps.join("\n")).toContain("缺少 2 条事件");
  });

  it("评测用例在读不到内部轨迹时保留评测视图并写明缺口", async () => {
    const file = join(directory, "case.json");
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const { pathname } = new URL(String(input));
      if (pathname.includes("/control/runs/"))
        return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
      if (pathname.endsWith("/trajectory"))
        return envelope({ events: [{ sequence: 0 }], evidenceStatus: "available" });
      return envelope({
        contentAccess: true,
        run: {
          tenantId: "tenant_example",
          runId: "run_example",
          attempts: [{ attemptId: "attempt_example" }],
        },
      });
    });
    const result = await run(
      ["eval", "trace", "suite_example", "batch_example", "case_example", "-o", file, "--json"],
      fetcher,
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).gaps).toEqual([
      "当前凭据不能读取这条运行的内部轨迹，文件只含评测视图的轨迹",
    ]);
    expect(JSON.parse(await readFile(file, "utf8")).attempts[0].events).toHaveLength(1);
  });

  it.each([false, true])("评测轨迹按后台标记说明缺口，省略状态 %s", async (omitStatus) => {
    const file = join(directory, "partial.json");
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const { pathname } = new URL(String(input));
      if (pathname.includes("/control/runs/"))
        return Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
      if (pathname.endsWith("/trajectory"))
        return envelope({
          events: [
            { sequence: 3, kind: "tool.started", content: { toolName: "bash", arguments: {} } },
            {
              sequence: 11,
              kind: "tool.started",
              content: { toolName: "write", ...(!omitStatus ? { argumentStatus: "limit" } : {}) },
            },
            {
              sequence: 12,
              kind: "tool.started",
              content: {
                toolName: "skill",
                ...(!omitStatus ? { argumentStatus: "not_retained" } : {}),
              },
            },
          ],
          evidenceStatus: "partial",
          ...(!omitStatus ? { evidenceGaps: { missingEvents: 0, incompleteArguments: true } } : {}),
        });
      return envelope({
        contentAccess: true,
        content: { assertions: [{ kind: "text_contains" }] },
        run: {
          tenantId: "tenant_example",
          runId: "run_example",
          attempts: [{ attemptId: "attempt_example" }],
        },
      });
    });
    const result = await run(
      ["eval", "trace", "suite_example", "batch_example", "case_example", "-o", file, "--json"],
      fetcher,
    );
    const { gaps } = JSON.parse(result.stdout);
    if (omitStatus) {
      expect(gaps[0]).toContain("有工具调用的参数未完整留存");
      expect(gaps[0]).not.toContain("sequence");
    } else {
      expect(gaps[0]).toContain("1 次工具调用的参数未完整留存（sequence 11 write");
    }
    expect(gaps[0]).toContain("本用例的断言无需工具参数");
    expect(gaps[0].includes("超过参数取证上限")).toBe(!omitStatus);
    expect(gaps[0]).not.toContain("skill");
  });
});

describe("本地输入", () => {
  it("validate 识别 agent create 的请求 JSON", async () => {
    const file = join(directory, "create.json");
    await writeFile(
      file,
      JSON.stringify({ id: "agent_example", revisionId: "rev_example", content: {} }),
    );
    const fetcher = vi.fn<typeof fetch>();
    const result = await run(["validate", file, "--json"], fetcher);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).error.message).toContain("hoox agent create --input");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([false, true])("add-cases 保留多轮题目标和轮数，JSONL=%s", async (jsonl) => {
    const file = join(directory, "cases");
    const item = {
      name: "预约",
      inputText: "我想改约。",
      goal: "改到周五",
      maxTurns: 5,
      assertions: [],
    };
    await writeFile(file, JSON.stringify(jsonl ? item : [item]));
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "GET") return envelope({ contentVersion: 1 });
      expect(JSON.parse(String(init?.body))).toMatchObject({
        operations: [{ op: "add", value: item }],
      });
      return envelope({ contentVersion: 2, changedCaseIds: ["case"] });
    });
    const result = await run(
      ["eval", "add-cases", "suite_example", "--input", file, "--json"],
      fetcher,
    );
    expect(result.code).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("add-cases 用输入位置报告匹配分支的错误，JSONL=%s", async (jsonl) => {
    const file = join(directory, "cases");
    const first = { name: "首题", inputText: "输入", assertions: [] };
    const bad = {
      ...first,
      assertions: [
        { kind: "text_contains", value: "确认" },
        { kind: "model_score", minimumScore: 4 },
        { kind: "unknown_kind", value: "确认" },
      ],
    };
    await writeFile(
      file,
      jsonl ? `${JSON.stringify(first)}\n\n${JSON.stringify(bad)}\n` : JSON.stringify([first, bad]),
    );
    const fetcher = vi.fn<typeof fetch>();
    const result = await run(
      ["eval", "add-cases", "suite_example", "--input", file, "--json"],
      fetcher,
    );
    const prefix = jsonl ? "/lines/3" : "/1";
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).error.errors).toEqual([
      {
        path: `${prefix}/assertions/1/minimumScore`,
        code: "INVALID_VALUE",
        message: "model_score 的 minimumScore 须为 0–1 的数字",
      },
      {
        path: `${prefix}/assertions/2/kind`,
        code: "INVALID_VALUE",
        message: expect.stringContaining("text_regex"),
      },
    ]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("按单次上限分批添加用例，中途失败时说明从哪里接着传", async () => {
    const file = join(directory, "cases.jsonl");
    const line = JSON.stringify({ name: "用例", inputText: "输入", assertions: [] });
    await writeFile(file, Array.from({ length: 201 }, () => line).join("\n"));
    let version = 1;
    const sizes: number[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "GET") return envelope({ contentVersion: version });
      const { operations, expectedContentVersion } = JSON.parse(String(init?.body));
      expect(expectedContentVersion).toBe(version);
      if (sizes.length === 2)
        return Response.json(
          {
            error: { code: "INVALID_REQUEST" },
            validationErrors: [
              {
                path: "/operations/0/value",
                code: "INVALID_VALUE",
                message: "包含未声明的字段，是否想用 value",
              },
              { path: "/operations/0/caseId", code: "REQUIRED", message: "缺少必填项" },
              {
                path: "/operations/0/value/assertions/0/pattern",
                code: "REGEX_INVALID",
                message: "无效正则",
              },
            ],
          },
          { status: 400 },
        );
      sizes.push(operations.length);
      version += 1;
      return envelope({ contentVersion: version, changedCaseIds: operations.map(() => "case") });
    });
    const result = await run(
      ["eval", "add-cases", "suite_example", "--input", file, "--json"],
      fetcher,
    );
    expect(sizes).toEqual([100, 100]);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout).error.message).toContain("从第 201 条起");
    expect(JSON.parse(result.stdout).error.errors).toEqual([
      { path: "/lines/201/assertions/0/pattern", code: "REGEX_INVALID", message: "无效正则" },
    ]);
  });

  it("从 Skill 目录组装文件，跳过隐藏文件，拒绝符号链接", async () => {
    const skill = join(directory, "skill");
    await mkdir(join(skill, "scripts"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "# 说明\n");
    await writeFile(join(skill, "scripts", "run.py"), "print(1)\n");
    await writeFile(join(skill, ".env"), "SECRET=placeholder\n");
    const meta = join(directory, "meta.json");
    await writeFile(
      meta,
      JSON.stringify({
        canonicalKey: "notice",
        displayName: "通知",
        publisher: "示例团队",
        description: "撰写通知",
      }),
    );
    let body = "";
    const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      body = String(init?.body);
      return envelope({});
    });
    const args = ["skill", "create", "--input", meta, "--dir", skill, "--json"];
    const result = await run(args, fetcher);
    expect(JSON.parse(result.stdout).skippedFiles).toEqual([".env"]);
    expect(JSON.parse(body).files.map((file: { path: string }) => file.path)).toEqual([
      "SKILL.md",
      "scripts/run.py",
    ]);

    await symlink(meta, join(skill, "linked.json"));
    fetcher.mockClear();
    expect((await run(args, fetcher)).code).toBe(5);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("说明与提示", () => {
  it.each(["completed", "cancelled"])("评测等待在评分期间继续，在 %s 收尾", async (status) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(envelope({ status: "running", unknownCases: 0 }))
      .mockResolvedValueOnce(envelope({ status, unknownCases: status === "completed" ? 1 : 0 }));
    const sleep = vi.fn(async () => {});
    const result = await run(
      ["eval", "status", "suite_example", "batch_example", "--wait", "--json"],
      fetcher,
      sleep,
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).data.status).toBe(status);
    expect(sleep).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["save", "publish", "rollback", "decline", "restore"])(
    "agent %s 指出过期代数和查询方式",
    async (command) => {
      const file = join(directory, "write.json");
      await writeFile(file, '{"expectedGeneration":2}');
      const result = await run(
        [
          "agent",
          command,
          "agent_example",
          ...(["save", "restore"].includes(command) ? [] : ["rev_example"]),
          "--input",
          file,
          "--json",
        ],
        vi.fn<typeof fetch>(async () =>
          Response.json(
            {
              error: { code: "CONFLICT" },
              validationErrors: [
                {
                  path: "/expectedGeneration",
                  code: "STALE_GENERATION",
                  message: "expectedGeneration 已过期，当前 generation 为 3",
                },
              ],
            },
            { status: 409 },
          ),
        ),
      );
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout).error.message).toContain(
        "当前 generation 为 3。用 hoox agent revisions agent_example",
      );
    },
  );

  it("decline 回执指出不发布决定在版本历史中的字段", async () => {
    const file = join(directory, "decline.json");
    await writeFile(file, '{"expectedGeneration":2,"reason":"补充用例"}');
    const result = await run(
      ["agent", "decline", "agent_example", "rev_example", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () => envelope({ outcome: "not_published" })),
    );
    expect(JSON.parse(result.stdout).hint).toContain("publicationDecision");
  });

  it.each([
    [500, true],
    [403, false],
    [400, false],
  ])("HTTP %s 时是否提示提 issue：%s", async (status, hinted) => {
    const result = await run(
      ["agent", "list", "--json"],
      vi.fn<typeof fetch>(async () => Response.json({ error: { code: "FAILED" } }, { status })),
    );
    expect(result.stderr.includes("hoox guide issues")).toBe(hinted);
    expect(JSON.parse(result.stdout).ok).toBe(false);
  });

  it("网络不通时不提示提 issue", async () => {
    const result = await run(
      ["agent", "list", "--json"],
      vi.fn<typeof fetch>(async () => {
        throw new Error("offline");
      }),
    );
    expect(result.stderr).toBe("");
  });

  it("筛查结果标出判定方式，预检与发起对 0 匹配、排除来源和未配置密钥给出说明", async () => {
    const results = await run(
      ["screening", "results", "tenant_example", "batch_example", "--json"],
      vi.fn<typeof fetch>(async () => envelope({ items: [{ screening: { source: "rule" } }] })),
    );
    expect(JSON.parse(results.stdout).methods).toEqual({ decision: 0, rule: 1, manual: 0 });
    const file = join(directory, "scope.json");
    await writeFile(file, "{}");

    const missingKey = await run(
      ["screening", "preview", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({ matchedRuns: 3, plannedRuns: 3, credentialConfigured: false }),
      ),
    );
    expect(JSON.parse(missingKey.stdout).hint).toContain("后台");

    const zeroPreview = await run(
      ["screening", "preview", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({ matchedRuns: 0, plannedRuns: 0, credentialConfigured: true }),
      ),
    );
    const zeroHint = JSON.parse(zeroPreview.stdout).hint as string;
    expect(zeroHint).toContain("放宽时间范围");
    expect(zeroHint).not.toContain("hoox catalog workspaces");
    expect(zeroHint).toContain(delegatedGrantLabels["user-app-runs:read"]);

    const excludedPreview = await run(
      ["screening", "preview", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({
          matchedRuns: 0,
          plannedRuns: 0,
          credentialConfigured: false,
          excludedRuns: [
            { runId: "run_pg_demo", origin: "playground", reason: "unsupported_origin" },
            { runId: "run_eval_demo", origin: "evaluation", reason: "unsupported_origin" },
          ],
        }),
      ),
    );
    const excludedPayload = JSON.parse(excludedPreview.stdout);
    expect(excludedPayload.hint).toContain("run_pg_demo（试跑）");
    expect(excludedPayload.hint).toContain("run_eval_demo（评测）");
    expect(excludedPayload.hint).toContain("没有可用的共用 Decision API 密钥");

    const zeroLaunch = await run(
      ["screening", "start", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({ id: "batch_zero", total: 0, status: "completed" }),
      ),
    );
    expect(JSON.parse(zeroLaunch.stdout).hint).toContain(
      delegatedGrantLabels["user-app-runs:read"],
    );

    const userZeroPreview = await run(
      ["user-screening", "preview", "--input", file, "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({ matchedRuns: 0, plannedRuns: 0, credentialConfigured: true }),
      ),
    );
    expect(JSON.parse(userZeroPreview.stdout).hint).toContain("hoox user-runs list");

    const rejectedLaunch = await run(
      ["screening", "start", "--input", file, "--json"],
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              version: "v1",
              requestId: "req_rejected",
              error: {
                code: "INVALID_REQUEST",
                message: "指定的 runIds 中包含试跑或评测运行",
                retryable: false,
              },
              validationErrors: [
                {
                  path: "/runIds/0",
                  code: "UNSUPPORTED_RUN_ORIGIN",
                  message: "run_pg_demo 来源为试跑（playground），不可筛查",
                },
              ],
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    expect(rejectedLaunch.code).toBe(2);
    expect(JSON.parse(rejectedLaunch.stdout).error.errors).toEqual([
      {
        path: "/runIds/0",
        code: "UNSUPPORTED_RUN_ORIGIN",
        message: "run_pg_demo 来源为试跑（playground），不可筛查",
      },
    ]);
  });

  it("guide 与 Skill 里提到的命令都存在", async () => {
    const commands = new Set(
      [...adminCommandHelp().matchAll(/^ {2}hoox (\S+) ([a-z-]+)/gmu)].map(
        ([, group, action]) => `${group} ${action}`,
      ),
    );
    const groups = new Set([...commands].map((command) => command.split(" ")[0]));
    const skill = new URL("../../../../.agents/skills/hoox-admin/", import.meta.url);
    const text = [
      guide("all"),
      await readFile(new URL("SKILL.md", skill), "utf8"),
      await readFile(new URL("references/workflow.md", skill), "utf8"),
    ].join("\n");
    const mentioned = [...text.matchAll(/hoox ([a-z][a-z-]*) ([a-z][a-z-]+)/gu)].filter(
      ([, group]) => groups.has(group),
    );
    expect(mentioned.length).toBeGreaterThan(20);
    for (const [, group, action] of mentioned) expect(commands).toContain(`${group} ${action}`);
  });
});

describe("空结果与字段错误说明", () => {
  const withInput = async (args: string[], body: object, fetcher: typeof fetch) => {
    const file = join(directory, "in.json");
    await writeFile(file, JSON.stringify(body));
    return run([...args, "--input", file], fetcher);
  };

  it("user-runs list 带 tenantId 且为空时提示去掉它，不带时不提示", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => envelope({ items: [], contentAccess: true }));
    const filtered = await withInput(
      ["user-runs", "list", "--json"],
      { tenantId: "tenant_example", limit: 20 },
      fetcher,
    );
    expect(JSON.parse(filtered.stdout).hint).toContain("去掉 tenantId");
    const all = await withInput(["user-runs", "list", "--json"], { limit: 20 }, fetcher);
    expect(JSON.parse(all.stdout).hint).toBeUndefined();
  });

  it("eval preview 没有 estimate 时说明条件", async () => {
    const result = await withInput(
      ["eval", "preview", "suite_example", "--json"],
      { expectedContentVersion: 2, maxConcurrency: 2, targets: [] },
      vi.fn<typeof fetch>(async () => envelope({ estimate: null })),
    );
    expect(JSON.parse(result.stdout).hint).toContain("跑完全部用例");
  });

  it.each([
    [["playground", "start"], { definition: "agent_example" }, "/definition", "definitionId"],
    [
      ["skill", "publish", "submission_example"],
      { expectedVersionToken: 0, recommend: true },
      "/recommend",
      "recommended",
    ],
  ])("%j 的未声明字段指出路径和正确名称，且不发请求", async (args, body, path, expected) => {
    const fetcher = vi.fn<typeof fetch>();
    const result = await withInput([...args, "--json"], body, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    const error = JSON.parse(result.stdout).error.errors.find(
      (item: { path: string }) => item.path === path,
    );
    expect(error.message).toContain(expected);
  });

  it("非 JSON 输出也带上服务端给出的字段路径", async () => {
    const result = await withInput(
      ["user-runs", "list"],
      { definitionId: "agent_example" },
      vi.fn<typeof fetch>(async () =>
        Response.json(
          {
            version: "v1",
            requestId: "req_example",
            error: { code: "INVALID_REQUEST", retryable: false },
            validationErrors: [
              {
                path: "/definitionId",
                code: "INVALID_VALUE",
                message: "包含未声明的字段，是否想用 agentDefinitionId",
              },
            ],
          },
          { status: 400 },
        ),
      ),
    );
    expect(result.stderr).toContain("/definitionId");
    expect(result.stderr).toContain("agentDefinitionId");
  });
});

describe("缺少授权与复用结果说明", () => {
  const forbidden = () =>
    Response.json(
      { version: "v1", requestId: "req_example", error: { code: "FORBIDDEN", retryable: false } },
      { status: 403 },
    );
  const backend = (access: object, directory: () => Response = () => envelope({ items: [] })) =>
    vi.fn<typeof fetch>(async (input) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith("/agent-access")) return envelope(access);
      if (pathname.endsWith("/integrations/tenants")) return directory();
      return forbidden();
    });
  const personal = { canRead: true, canWrite: true, workspaceId: "tenant_example" };
  const message = async (args: string[], fetcher: typeof fetch) => {
    const result = await run([...args, "--json"], fetcher);
    expect(result.code).toBe(3);
    return JSON.parse(result.stdout).error.message as string;
  };

  it.each([
    ["zh", "zh-CN.ts"],
    ["en", "en.ts"],
  ] as const)("授权项名称与网页授权页一致（%s）", async (locale, file) => {
    // 按文本对照，命令行包不依赖后台应用的源码。
    const copy = await readFile(
      new URL(`../../../apps/admin-web/src/i18n/${file}`, import.meta.url),
      "utf8",
    );
    const { delegated, workflow, write } = withLocale(locale, () => messages().grants);
    for (const label of [...Object.values(delegated), workflow, write])
      expect(copy).toContain(`"${label}"`);
  });

  it.each([
    ["勾了别的项", { ...personal, delegatedScopes: ["skill:publish"] }],
    ["一项都没勾", personal],
  ])("%s 时指出缺的授权并提示重新登录", async (_, access) => {
    const text = await message(["user-app", "status"], backend(access));
    expect(text).toContain("「修改用户端设置并申请入口切换」");
    expect(text).toContain("查看绑定也需要 user-app:write");
    expect(text).toContain("hoox login");
  });

  it("没有授权个人空间时两项都指出", async () => {
    const text = await message(["skill", "list"], backend({ canRead: true, canWrite: true }));
    expect(text).toContain(workflowGrantLabel);
    expect(text).toContain("「发布平台 Skill」");
  });

  it.each([
    ["已有该授权", { ...personal, delegatedScopes: ["user-app:write"] }, undefined],
    ["账号已不是管理员", personal, forbidden],
  ])("%s 时不说缺授权", async (_, access, directory) => {
    const text = await message(["user-app", "status"], backend(access, directory));
    expect(text).not.toContain("缺少授权");
  });

  it("筛查结果指出复用了哪次判定", async () => {
    const items = [
      {
        runId: "run_old",
        screening: { source: "decision" },
        snapshot: { reused: true, finishedAt: "2026-12-20T00:00:00.000Z" },
      },
      { runId: "run_new", screening: { source: "decision" }, snapshot: { reused: false } },
    ];
    const result = await run(
      ["screening", "results", "tenant_example", "batch_example", "--json"],
      vi.fn<typeof fetch>(async () => envelope({ items })),
    );
    const { hint } = JSON.parse(result.stdout);
    expect(hint).toContain("run_old（判定于 2026-12-20T00:00:00.000Z）");
    expect(hint).not.toContain("run_new");
  });

  it.each(["screening", "user-screening"])(
    "%s status 写明复用已有结果和结果时间",
    async (group) => {
      const result = await run(
        [group, "status", "tenant_example", "batch_example", "--json"],
        vi.fn<typeof fetch>(async () =>
          envelope({
            status: "completed",
            reusedRuns: 16,
            reusedFinishedAt: "2026-12-20T00:00:00.000Z",
          }),
        ),
      );
      const { hint } = JSON.parse(result.stdout);
      expect(hint).toContain("16 条复用已有结果");
      expect(hint).toContain("2026-12-20T00:00:00.000Z");
    },
  );

  it("eval case 的模型评分带上理由", async () => {
    const result = await run(
      ["eval", "case", "suite_example", "batch_example", "case_example", "--json"],
      vi.fn<typeof fetch>(async () =>
        envelope({
          assertions: [
            { assertionIndex: 0, outcome: "passed" },
            { assertionIndex: 1, outcome: "failed", score: 0.5 },
          ],
          content: { explanations: [{ assertionIndex: 1, reason: "缺少落款" }] },
        }),
      ),
    );
    expect(JSON.parse(result.stdout).data.assertions).toEqual([
      { assertionIndex: 0, outcome: "passed" },
      { assertionIndex: 1, outcome: "failed", score: 0.5, reason: "缺少落款" },
    ]);
  });
});

it("eval cases 在同一页返回合成题正文和被脱敏的题目，并提示授权", async () => {
  const items = [
    {
      caseId: "case_synthetic",
      name: "合成题",
      imported: false,
      content: { inputText: "合成输入" },
    },
    { caseId: "case_imported", name: "[已脱敏导入用例]", imported: true },
  ];
  const result = await run(["eval", "cases", "suite_example", "--json"], async () =>
    envelope({ contentAccess: true, contentVersion: 1, items }),
  );
  expect(result.code).toBe(0);
  const output = JSON.parse(result.stdout);
  expect(output.data.items).toEqual(items);
  expect(output.hint).toContain(delegatedGrantLabels["user-app-runs:read"]);
});

describe("eval save-cases 输入", () => {
  it.each([
    { requireSuccess: true },
    { negate: true },
    { negate: true, requireSuccess: false },
    { negate: true, requireSuccess: true },
  ])("原样发送工具调用断言 %j", async (options) => {
    const file = join(directory, "cases.json");
    const body = {
      expectedContentVersion: 1,
      operations: [
        {
          op: "add",
          value: {
            name: "查询订单",
            inputText: "请查询订单",
            assertions: [{ kind: "tool_called", toolName: "lookup", ...options }],
          },
        },
      ],
    };
    await writeFile(file, JSON.stringify(body));
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({
        suiteId: "suite_example",
        contentVersion: 2,
        changedCaseIds: ["case_example"],
      }),
    );
    const result = await run(
      ["eval", "save-cases", "suite_example", "--input", file, "--json"],
      fetcher,
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual(body);
  });

  it.each([
    [
      { op: "update", caseId: "case_example", value: { name: "新名称" } },
      "/operations/0/value",
      "changes",
    ],
    [{ op: "delete", caseId: "case_example" }, "/operations/0/op", "retire"],
    [
      { op: "update", caseId: "case_example", changes: { input: "原文" } },
      "/operations/0/changes/input",
      "inputText",
    ],
  ])("%j 指出应使用的写法且不发请求", async (operation, path, expected) => {
    const file = join(directory, "cases.json");
    await writeFile(file, JSON.stringify({ expectedContentVersion: 1, operations: [operation] }));
    const fetcher = vi.fn<typeof fetch>();
    const result = await run(
      ["eval", "save-cases", "suite_example", "--input", file, "--json"],
      fetcher,
    );
    expect(fetcher).not.toHaveBeenCalled();
    const error = JSON.parse(result.stdout).error.errors.find(
      (item: { path: string }) => item.path === path,
    );
    expect(error.message).toContain(expected);
  });
});
