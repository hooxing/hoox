import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const envelope = (data: unknown) =>
  Response.json({ version: "v1", requestId: "req_example", data });

describe("hoox 管理工作流", () => {
  it("在 HTTP 工具发布失败时显示地址字段", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          error: { code: "INVALID_REQUEST", retryable: false },
          validationErrors: [
            { path: "/settings/endpoint", code: "PUBLISH_REJECTED", message: "请检查目标地址" },
          ],
        },
        { status: 400 },
      ),
    );
    const stderr = vi.fn();
    expect(
      await runCli(["tool", "publish", "draft_example", "--http", "--input", "publish.json"], {
        env,
        fetcher,
        stderr,
        readFile: async () => '{"expectedGeneration":0}',
      }),
    ).toBe(2);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("/settings/endpoint"));
  });

  it("读取用户端运行时明确提示输出是真实用户对话并受审计", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => envelope({ items: [] }));
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(
      await runCli(["user-runs", "list", "--input", "runs.json", "--json"], {
        env,
        fetcher,
        stdout,
        stderr,
        readFile: async () => "{}",
      }),
    ).toBe(0);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/user-app-runs`,
    );
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).notice).toContain("终端用户的真实对话");
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("已按后台权限审计"));
  });

  it.each([true, false])("只在可读取正文时提取试跑最终回复（%s）", async (contentAccess) => {
    const reply = (text: string, stopReason?: string) => ({
      kind: "assistant",
      event: "message",
      detail: { text, stopReason },
    });
    const records = [
      reply("旧回复", "stop"),
      reply("调用工具之前的说明", "toolUse"),
      reply("最终回复", "stop"),
      reply("长度受限的输出", "length"),
      reply("尚未完成的输出"),
    ];
    const data = { run: { status: "succeeded" }, contentAccess, timeline: { records } };
    const fetcher = vi.fn<typeof fetch>(async () => envelope(data));
    const stdout = vi.fn();
    expect(
      await runCli(["playground", "status", "tenant_example", "run_example", "--wait", "--json"], {
        env,
        fetcher,
        stdout,
      }),
    ).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toEqual({
      ...data,
      finalReply: contentAccess ? "最终回复" : null,
    });
  });

  it.each(["zh", "en"])("试跑帮助列出 mock 键和示例（%s）", async (lang) => {
    const stdout = vi.fn();
    expect(
      await runCli(["playground", "start", "--help"], {
        env: { ...env, HOOX_LANG: lang },
        stdout,
      }),
    ).toBe(0);
    const usage = stdout.mock.calls[0]?.[0];
    expect(usage).toContain('"mocks"');
    expect(usage).toContain('"lookup_order"');
    expect(usage).toContain('"tool_version_example"');
    expect(usage).toContain("tools.externalTools[].versionId");
    expect(usage).not.toContain("modelToolName");
  });

  it.each([["create"], ["save", "agent_example"]])(
    "显示 agent %s 的 Schema 拒绝原因",
    async (...args) => {
      const message = "content.tools.clientTools[0].inputSchema 不支持 minLength。";
      const fetcher = vi.fn<typeof fetch>(async () =>
        Response.json(
          {
            version: "v1",
            requestId: "req_schema",
            error: { code: "BAD_REQUEST", message },
          },
          { status: 400 },
        ),
      );
      const stdout = vi.fn();
      expect(
        await runCli(["agent", ...args, "--input", "agent.json", "--json"], {
          env,
          fetcher,
          stdout,
          readFile: async () => "{}",
        }),
      ).toBe(2);
      expect(JSON.parse(stdout.mock.calls[0]?.[0]).error.message).toBe(message);
    },
  );

  it("读取单个评测集时原样给出评审设置", async () => {
    const reviewer = {
      model: { mode: "pinned", providerKey: "provider_example", modelId: "judge-example" },
      rubric: "核对时间得 1 分。",
    };
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({ suiteId: "suite_example", reviewer }),
    );
    const stdout = vi.fn();
    expect(
      await runCli(["eval", "suite", "suite_example", "--json"], { env, fetcher, stdout }),
    ).toBe(0);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/evaluation-suites/suite_example`,
    );
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data.reviewer).toEqual(reviewer);
  });

  it.each(["publish", "rollback"])("上线后 %s 返回绝对后台确认链接", async (operation) => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({
        status: "pending_confirmation",
        confirmationUrl: "/admin/agent-definitions/agent_civic?confirmPublication=req_example",
      }),
    );
    const stdout = vi.fn();
    expect(
      await runCli(
        ["agent", operation, "agent_civic", "rev_next", "--input", "publish.json", "--json"],
        { env, fetcher, stdout, readFile: async () => '{"expectedGeneration":3}' },
      ),
    ).toBe(0);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toEqual({
      status: "pending_confirmation",
      confirmationUrl: `${env.HOOX_URL}/admin/agent-definitions/agent_civic?confirmPublication=req_example`,
    });
  });

  it.each([
    { batchIds: ["batch_one"], batchId: "batch_one" },
    { batchIds: ["batch_one", "batch_two"] },
    {},
  ])("原样输出后台提供的评测批次 ID %j", async (ids) => {
    const batches = (ids.batchIds ?? ["batch_one"]).map((id) => ({
      batchId: id,
      status: "queued",
    }));
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/batch-preview")
        ? envelope({ totalRuns: batches.length })
        : envelope({ batches, missingTools: [], ...ids }),
    );
    const stdout = vi.fn();
    const stderr = vi.fn();
    const input = {
      maxConcurrency: 1,
      expectedContentVersion: 1,
      targets: [{ definitionId: "agent_example", revisionId: "revision_example" }],
    };
    expect(
      await runCli(["eval", "start", "suite_example", "--input", "launch.json", "--json"], {
        env,
        fetcher,
        stdout,
        stderr,
        readFile: async () => JSON.stringify(input),
      }),
    ).toBe(0);
    expect(String(fetcher.mock.calls[0]?.[0])).toMatch(/\/batch-preview$/u);
    expect(String(fetcher.mock.calls[1]?.[0])).toMatch(/\/batches$/u);
    expect(stderr).toHaveBeenCalledWith(`计划启动 ${batches.length} 次评测运行。\n`);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toEqual({
      batches,
      missingTools: [],
      ...ids,
    });
  });

  it.each([
    ["tool", "create", "credential"],
    ["tool", "create", "headers"],
    ["tool", "create", "proxyUrl"],
    ["skill", "create", "apiKey"],
    ["model", "create", "apiKey"],
    ["model", "create", "reuseCredentialFromRevision"],
    ["model", "create", "headers"],
    ["model", "create", "proxyUrl"],
  ])("拒绝 %s %s 的 %s，且不发送请求或输出字段值", async (group, command, field) => {
    const placeholder = "external-placeholder-never-print";
    const stdout = vi.fn();
    const stderr = vi.fn();
    const fetcher = vi.fn<typeof fetch>();
    const readFile = async () => JSON.stringify({ [field]: placeholder });
    expect(
      await runCli([group, command, "--input", "config.json", "--json"], {
        env,
        stdout,
        stderr,
        fetcher,
        readFile,
      }),
    ).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(stdout.mock.calls.flat().join()).not.toContain(placeholder);
    expect(stderr).not.toHaveBeenCalled();
  });

  it.each([
    ["create", [], "POST", ""],
    ["update", ["draft_example"], "PUT", "/draft_example"],
    ["publish", ["draft_example"], "POST", "/draft_example/publish"],
  ] as const)(
    "tool %s --http 按帮助示例调用 HTTP 草稿路由并拒绝凭据字段",
    async (action, path, method, suffix) => {
      const args = ["tool", action, ...path, "--http"];
      const help = vi.fn();
      expect(await runCli([...args, "--help"], { env, stdout: help })).toBe(0);
      const usage = String(help.mock.calls[0]?.[0]);
      expect(usage).toContain("external-tools:write");
      const input = JSON.parse(usage.slice(usage.indexOf("{\n")));
      if (action !== "publish") expect(input.settings.httpSpec.auth.kind).toBe("none");

      const setupPath = "/admin/external-tools/http?draft=draft_example";
      const data =
        action === "publish"
          ? { source: "http", batchId: "batch_example" }
          : { credentialConfigured: false, credentialSetupUrl: setupPath };
      const fetcher = vi.fn<typeof fetch>(async () => envelope(data));
      const stdout = vi.fn();
      const dependencies = { env, fetcher, stdout };
      const command = [
        ...args,
        "--input",
        "http.json",
        "--idempotency-key",
        "http-test-key",
        "--json",
      ];
      expect(
        await runCli(command, {
          ...dependencies,
          readFile: async () => JSON.stringify(input),
        }),
      ).toBe(0);
      const [url, request] = fetcher.mock.calls[0] ?? [];
      expect(String(url)).toBe(
        `${env.HOOX_URL}/v1/admin/control/external-tools/http-drafts${suffix}`,
      );
      expect(request?.method).toBe(method);
      expect(new Headers(request?.headers).get("idempotency-key")).toBe("http-test-key");
      expect(JSON.parse(String(request?.body))).toEqual(input);
      expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toEqual(
        action === "publish"
          ? data
          : { ...data, credentialSetupUrl: `${env.HOOX_URL}${setupPath}` },
      );

      fetcher.mockClear();
      stdout.mockClear();
      const placeholder = "secret-test-placeholder";
      expect(
        await runCli(command, {
          ...dependencies,
          readFile: async () => JSON.stringify({ ...input, credential: placeholder }),
        }),
      ).toBe(2);
      expect(fetcher).not.toHaveBeenCalled();
      expect(stdout.mock.calls.flat().join()).not.toContain(placeholder);
    },
  );

  it.each([false, true])("HTTP 帮助示例从新建走到发布（先更新：%s）", async (update) => {
    const draftId = "draft_example";
    const base = `${env.HOOX_URL}/v1/admin/control/external-tools/http-drafts`;
    const endpoint = "https://tools.example.com";
    let generation: number | undefined;
    const fetcher = vi.fn<typeof fetch>(async (url, request) => {
      const input = JSON.parse(String(request?.body));
      if (String(url) === base) {
        expect(request?.method).toBe("POST");
        expect(input).toMatchObject({ draftId, expectedGeneration: 0, settings: { endpoint } });
        generation = 0;
      } else {
        if (input.expectedGeneration !== generation) return new Response(null, { status: 409 });
        if (String(url) === `${base}/${draftId}`) {
          expect(request?.method).toBe("PUT");
          expect(input.settings.endpoint).toBe(endpoint);
          generation = 1;
        } else {
          expect(String(url)).toBe(`${base}/${draftId}/publish`);
          expect(request?.method).toBe("POST");
          return envelope({ batchId: "batch_example", draftGeneration: generation });
        }
      }
      return envelope({ draftId, generation, credentialConfigured: false });
    });
    const actions = update ? ["create", "update", "publish"] : ["create", "publish"];
    let previousGeneration: number | undefined;
    for (const action of actions) {
      const args = ["tool", action, ...(action === "create" ? [] : [draftId]), "--http"];
      const stdout = vi.fn();
      expect(await runCli([...args, "--help"], { env, stdout })).toBe(0);
      const help = String(stdout.mock.calls[0]?.[0]);
      const input = JSON.parse(help.slice(help.indexOf("{\n")));
      if (input.settings) {
        expect(help).toContain("出站策略允许的 HTTPS 服务地址");
        expect(help).toContain("不要把密钥写进固定参数");
        input.settings.endpoint = endpoint;
      }
      if (action === "publish" && update) {
        expect(help).toContain("使用回执");
        input.expectedGeneration = previousGeneration;
      }
      stdout.mockClear();
      expect(
        await runCli([...args, "--input", "http.json", "--json"], {
          env,
          stdout,
          fetcher,
          readFile: async () => JSON.stringify(input),
        }),
      ).toBe(0);
      const { data } = JSON.parse(stdout.mock.calls[0]?.[0]);
      if (action === "publish") {
        expect(data).toEqual({ batchId: "batch_example", draftGeneration: update ? 1 : 0 });
      } else {
        previousGeneration = data.generation;
      }
    }
    expect(fetcher).toHaveBeenCalledTimes(actions.length);
  });

  it("catalog tools 保留 HTTP 草稿的代数、密钥状态和后台链接", async () => {
    const draft = {
      draftId: "draft_ready",
      displayName: "公开工单",
      generation: 4,
      credentialConfigured: true,
    };
    const waiting = {
      draftId: "draft_waiting",
      displayName: "私有工单",
      generation: 0,
      credentialConfigured: false,
      credentialSetupUrl: "/admin/external-tools/http?draft=draft_waiting",
    };
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({ drafts: [], httpDrafts: [draft, waiting], batches: [] }),
    );
    const stdout = vi.fn();
    expect(await runCli(["catalog", "tools", "--json"], { env, fetcher, stdout })).toBe(0);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toEqual({
      drafts: [],
      httpDrafts: [
        draft,
        { ...waiting, credentialSetupUrl: `${env.HOOX_URL}${waiting.credentialSetupUrl}` },
      ],
      batches: [],
    });
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/external-tools`,
    );
  });

  it("模型草稿使用独立无密钥路由，并解析同源后台链接", async () => {
    const model = {
      providerKey: "civic_model",
      displayName: "市民服务模型",
      protocol: "openai-completions",
      baseUrl: "https://model.example.invalid/v1",
      defaultModelId: "offline-model",
      models: [
        {
          id: "offline-model",
          name: "地方服务",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 2_048,
        },
      ],
    };
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({
        credentialStatus: "pending_credential",
        credentialSetupUrl: "/admin/models?provider=civic_model&revision=1",
      }),
    );
    const stdout = vi.fn();
    const args = ["model", "create", "--input", "provider.json", "--json"];
    const dependencies = { env, fetcher, stdout, readFile: async () => JSON.stringify(model) };
    expect(await runCli(args, dependencies)).toBe(0);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/model-providers/cli-drafts`,
    );
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data).toMatchObject({
      credentialStatus: "pending_credential",
      credentialSetupUrl: `${env.HOOX_URL}/admin/models?provider=civic_model&revision=1`,
    });
    const secret = "provider-placeholder-never-print";
    for (const baseUrl of [
      `https://user:${secret}@model.example.invalid/v1`,
      `https://model.example.invalid/v1?key=${secret}`,
    ]) {
      expect(
        await runCli(args, {
          ...dependencies,
          readFile: async () => JSON.stringify({ ...model, baseUrl }),
        }),
      ).toBe(2);
    }
    expect(fetcher).toHaveBeenCalledOnce();
    expect(stdout.mock.calls.flat().join()).not.toContain(secret);
  });

  it("按批次 ID 等待完成，只把一个 JSON 结果写到标准输出", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(envelope({ status: "queued", batchId: "batch_example" }))
      .mockResolvedValueOnce(envelope({ status: "completed", batchId: "batch_example" }));
    const stdout = vi.fn();
    const sleep = vi.fn(async () => undefined);
    expect(
      await runCli(["eval", "status", "suite_example", "batch_example", "--wait", "--json"], {
        env,
        fetcher,
        stdout,
        sleep,
      }),
    ).toBe(0);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/evaluation-suites/suite_example/batches/batch_example`,
    );
    expect(stdout).toHaveBeenCalledOnce();
    expect(JSON.parse(stdout.mock.calls[0]?.[0])).toMatchObject({
      ok: true,
      data: { status: "completed" },
    });
  });

  it("等待超时保留批次状态和 waitTimedOut，并返回退出码 6", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const output = vi.fn();
    try {
      const result = await runCli(
        ["eval", "status", "suite_example", "batch_example", "--wait", "--json"],
        {
          env,
          fetcher: async () => envelope({ status: "running", batchId: "batch_example" }),
          stdout: output,
          sleep: async () => {
            clock.mockReturnValue(600_000);
          },
        },
      );
      expect(result).toBe(6);
      expect(output).toHaveBeenCalledOnce();
      expect(JSON.parse(output.mock.calls[0]?.[0])).toMatchObject({
        data: { status: "running", batchId: "batch_example" },
        waitTimedOut: true,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("评审模型目录返回可直接用于建套件的引用", async () => {
    const model = {
      mode: "pinned",
      providerKey: "provider_example",
      providerRevision: 3,
      providerDigest: "a".repeat(64),
      modelId: "judge-example",
    };
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({ contentAccess: true, models: [model] }),
    );
    const stdout = vi.fn();
    expect(await runCli(["eval", "reviewer-models", "--json"], { env, fetcher, stdout })).toBe(0);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      `${env.HOOX_URL}/v1/admin/control/evaluations/reviewer-models`,
    );
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).data.models).toEqual([model]);
  });

  it("可翻页查历史批次，并按指定批次或重复采样组比较", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => envelope({ items: [], rows: [] }));
    const stdout = vi.fn();
    for (const [command, query, pathname, key, value] of [
      ["batches", "cursor=page_example", "batches", "cursor", "page_example"],
      [
        "results",
        "batchIds=batch_first,batch_second",
        "matrix",
        "batchIds",
        "batch_first,batch_second",
      ],
      ["results", "sampleGroupId=group_example", "matrix", "sampleGroupId", "group_example"],
    ] as const) {
      expect(
        await runCli(["eval", command, "suite_example", "--query", query, "--json"], {
          env,
          fetcher,
          stdout,
        }),
      ).toBe(0);
      const url = new URL(String(fetcher.mock.lastCall?.[0]));
      expect(url.pathname).toBe(`/v1/admin/control/evaluation-suites/suite_example/${pathname}`);
      expect(url.searchParams.get(key)).toBe(value);
    }
  });

  it("读正文时同时提示真实对话和审计", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      envelope({ auditId: "audit_example", text: "办理退休需要提前预约吗？" }),
    );
    const stdout = vi.fn();
    const stderr = vi.fn();
    expect(
      await runCli(["runs", "content", "tenant_example", "run_example", "--json"], {
        env,
        fetcher,
        stdout,
        stderr,
      }),
    ).toBe(0);
    expect(stderr.mock.calls[0]?.[0]).toContain("终端用户的真实对话内容");
    expect(JSON.parse(stdout.mock.calls[0]?.[0])).toMatchObject({
      data: { text: "办理退休需要提前预约吗？", auditId: "audit_example" },
    });
  });

  it("停用 Agent 发送 generation 和幂等键并返回 Agent 状态", async () => {
    const data = { id: "agent_example", status: "disabled", generation: 4 };
    const fetcher = vi.fn<typeof fetch>(async () => envelope(data));
    const stdout = vi.fn();
    const body = JSON.stringify({ expectedGeneration: 3 });
    expect(
      await runCli(["agent", "disable", data.id, "--input", "disable.json", "--json"], {
        env,
        fetcher,
        stdout,
        readFile: async () => body,
      }),
    ).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, request] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      `${env.HOOX_URL}/v1/admin/control/agent-definitions/${data.id}/deactivate`,
    );
    expect(request).toMatchObject({ method: "POST", body });
    expect(new Headers(request?.headers).get("idempotency-key")).toBeTruthy();
    expect(JSON.parse(stdout.mock.calls[0]?.[0])).toMatchObject({ ok: true, data });
  });

  it("保留错误码、字段路径、幂等键和后续动作，省略上游错误文本", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json(
        {
          requestId: "req_example",
          error: { code: "CONFLICT", message: "供应商正文", retryable: false },
          validationErrors: [
            { path: "/expectedGeneration", code: "INVALID_VALUE", message: "内部详情" },
          ],
        },
        { status: 409 },
      ),
    );
    const stdout = vi.fn();
    const readFile = vi.fn(async () => '{"expectedGeneration":1}');
    expect(
      await runCli(
        [
          "agent",
          "publish",
          "agent_example",
          "revision_example",
          "--input",
          "publish.json",
          "--idempotency-key",
          "publish_example_key",
          "--json",
        ],
        { env, fetcher, stdout, readFile },
      ),
    ).toBe(2);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      "publish_example_key",
    );
    const result = stdout.mock.calls[0]?.[0];
    expect(result).not.toContain("供应商正文");
    expect(JSON.parse(result)).toMatchObject({
      ok: false,
      error: {
        code: "CONFLICT",
        retryable: false,
        requestId: "req_example",
        nextOperation: expect.any(String),
        errors: [{ path: "/expectedGeneration", message: "内部详情" }],
      },
    });
  });
});

describe("终端用户邮箱", () => {
  const people = [
    { userEmail: "alice@example.com", userDisplayName: "张三" },
    { userEmail: "bob@example.com", userDisplayName: "bob@example.com" },
    { userEmail: "carol@example.com" },
    { userEmail: "bob@example.com", userDisplayName: "bob@example.com" },
    { userEmail: "dave@example.com", userDisplayName: "张三" },
    { userDisplayName: "Erin <erin@example.com>" },
  ];
  const labels = ["张三", "用户 1", "用户 2", "用户 1", "张三（2）", "用户 3"];
  const body = "请回信到 body@example.com";

  async function run(args: string[], data: unknown) {
    const stdout = vi.fn();
    const writeFile = vi.fn(async (_path: string, _text: string) => {});
    const code = await runCli(args, {
      env,
      fetcher: vi.fn<typeof fetch>(async () => envelope(structuredClone(data))),
      stdout,
      stderr: vi.fn(),
      readFile: async () => "{}",
      writeFile,
    });
    return { code, output: String(stdout.mock.calls[0]?.[0]), writeFile };
  }

  it.each([["--json"], []])("运行列表默认隐藏邮箱并区分用户 %s", async (...flags) => {
    const items = people.map((person) => ({ ...person, userInput: body }));
    const { code, output } = await run(["user-runs", "list", "--input", "r.json", ...flags], {
      items,
    });
    expect(code).toBe(0);
    const result = JSON.parse(output);
    expect(result.data.items).toEqual(
      labels.map((userDisplayName) => ({ userDisplayName, userInput: body })),
    );
    expect(result.hint).toContain("--show-email");
  });

  it("--show-email 原样输出", async () => {
    const { output } = await run(
      ["user-runs", "list", "--input", "r.json", "--show-email", "--json"],
      { items: people },
    );
    const result = JSON.parse(output);
    expect(result.data.items).toEqual(people);
    expect(result.hint).toBeUndefined();
  });

  it("筛查结果隐藏邮箱并保留原有提示", async () => {
    const items = people.slice(0, 2).map((person, index) => ({
      runId: `run_${index}`,
      screening: { source: "rule" },
      run: person,
    }));
    const { output } = await run(["user-screening", "results", "t", "b", "--json"], { items });
    expect(output).not.toContain("@example.com");
    const result = JSON.parse(output);
    expect(result.data.items[1].run.userDisplayName).toBe("用户 1");
    expect(result.hint).toContain("Decision API");
    expect(result.hint).toContain("邮箱已隐藏");
  });

  it("邮箱命名的空间默认改用编号", async () => {
    const items = [
      { tenantId: "t1", kind: "personal", displayName: "alice@example.com" },
      { tenantId: "t2", kind: "team", displayName: "bob@example.com 的团队" },
      { tenantId: "t3", kind: "team", displayName: "城市运营部" },
    ];
    const hidden = await run(["catalog", "workspaces", "--json"], { items });
    expect(
      JSON.parse(hidden.output).data.items.map((item: { displayName: string }) => item.displayName),
    ).toEqual(["个人空间 1", "团队空间 1", "城市运营部"]);
    expect(hidden.output).not.toContain("@example.com");
    const shown = await run(["catalog", "workspaces", "--show-email", "--json"], { items });
    expect(JSON.parse(shown.output).data.items).toEqual(items);
  });

  it("空间用姓名称呼，邮箱形式的所有者与接入标识默认隐藏，空名称仍可区分", async () => {
    const personal = { kind: "personal" };
    const items = [
      { ...personal, displayName: "alice@example.com", ownerName: "张三" },
      { ...personal, displayName: "dave@example.com", ownerName: "张三" },
      { ...personal, displayName: "bob@example.com", ownerName: "bob@example.com" },
      { ...personal, displayName: "", apiUserId: "carol@example.com" },
      { ...personal, displayName: "", apiUserId: "user-42" },
      { ...personal, displayName: "" },
      { kind: "team", displayName: "个人空间 1" },
    ];
    const hidden = await run(["catalog", "workspaces", "--json"], { items });
    expect(hidden.output).not.toContain("@example.com");
    expect(JSON.parse(hidden.output).data.items).toEqual([
      { ...personal, displayName: "张三的个人空间", ownerName: "张三" },
      { ...personal, displayName: "张三的个人空间（2）", ownerName: "张三" },
      { ...personal, displayName: "个人空间 2" },
      { ...personal, displayName: "个人空间 3" },
      { ...personal, displayName: "接入用户 user-42", apiUserId: "user-42" },
      { ...personal, displayName: "个人空间 4" },
      { kind: "team", displayName: "个人空间 1" },
    ]);
    const shown = await run(["catalog", "workspaces", "--show-email", "--json"], { items });
    const result = JSON.parse(shown.output);
    expect(result.hint).toBeUndefined();
    expect(result.data.items.slice(0, 3)).toEqual(items.slice(0, 3));
    expect(result.data.items[3]).toEqual({
      ...items[3],
      displayName: "接入用户 carol@example.com",
    });
  });

  it("团队对话创建者的邮箱同样隐藏，同一个人沿用同一称呼", async () => {
    const { output } = await run(["user-runs", "list", "--input", "r.json", "--json"], {
      items: [
        { userEmail: "alice@example.com", conversationCreatorEmail: "bob@example.com" },
        { userEmail: "bob@example.com" },
      ],
    });
    expect(output).not.toContain("@example.com");
    expect(JSON.parse(output).data.items).toEqual([
      { userDisplayName: "用户 1", conversationCreatorDisplayName: "用户 2" },
      { userDisplayName: "用户 2" },
    ]);
  });

  it("编号称呼避开同一批里的真实姓名", async () => {
    const { output } = await run(["user-runs", "list", "--input", "r.json", "--json"], {
      items: [
        { userEmail: "alice@example.com" },
        { userEmail: "bob@example.com", userDisplayName: "用户 1" },
      ],
    });
    expect(JSON.parse(output).data.items).toEqual([
      { userDisplayName: "用户 2" },
      { userDisplayName: "用户 1" },
    ]);
  });

  it.each([false, true])("轨迹导出文件按 --show-email=%s 处理邮箱", async (show) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/trajectory"))
        return envelope({
          events: [{ sequence: 1, kind: "message", content: body }],
          hasMore: false,
        });
      if (path.endsWith("/content"))
        return envelope({ contentAccess: true, timeline: { records: [] } });
      return envelope({
        run: {
          status: "succeeded",
          userEmail: "alice@example.com",
          userDisplayName: "alice@example.com",
          userInput: body,
          attempts: [{ attemptId: "attempt_example" }],
        },
      });
    });
    const writeFile = vi.fn(async (_path: string, _text: string) => {});
    const stdout = vi.fn();
    expect(
      await runCli(
        [
          "user-runs",
          "trace",
          "t",
          "r",
          "-o",
          `trace-email-${show}.json`,
          "--json",
          ...(show ? ["--show-email"] : []),
        ],
        { env, fetcher, stdout, stderr: vi.fn(), writeFile },
      ),
    ).toBe(0);
    const file = String(writeFile.mock.calls[0]?.[1]);
    expect(file.includes("alice@example.com")).toBe(show);
    expect(file).toContain(body);
    expect(JSON.parse(file).hint === undefined).toBe(show);
    expect(JSON.parse(stdout.mock.calls[0]?.[0]).hint === undefined).toBe(show);
  });

  it("不含终端用户身份的命令拒绝 --show-email", async () => {
    const { code } = await run(["eval", "suites", "--show-email", "--json"], {});
    expect(code).not.toBe(0);
  });
});
