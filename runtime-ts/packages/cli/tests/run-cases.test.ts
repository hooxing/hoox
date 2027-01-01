import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";
import { messages } from "../src/i18n/index.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const envelope = (data: unknown) =>
  Response.json({ version: "v1", requestId: "req_example", data });
const standard = { kind: "model_score", minimumScore: 0.7, rubric: "只统计运营中的门店" };
const reply = "占位原回复";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "hoox-cli-"));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function run(args: string[], fetcher: typeof fetch) {
  let stdout = "";
  let stderr = "";
  const code = await runCli([...args, "--json"], {
    env,
    fetcher,
    sleep: async () => undefined,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stderr, result: JSON.parse(stdout) };
}

async function input(value: unknown) {
  const file = join(directory, "input.json");
  await writeFile(file, JSON.stringify(value));
  return file;
}

type Item = { tenantId: string; runId: string };
const body = (init: RequestInit | undefined) =>
  JSON.parse(String(init?.body)) as { items: (Item & Record<string, unknown>)[] };
const source = (index: number) => ({ tenantId: "tenant_user", runId: `run_${index}` });

function draft(item: Item) {
  return {
    ...item,
    status: "ready",
    threadId: "thread_1",
    threadTitle: "门店统计",
    runStatus: "succeeded",
    createdAt: "2026-12-01T00:00:00.000Z",
    agentDefinitionId: "agent_1",
    agentRevisionId: "rev_1",
    name: "未遵守限制",
    inputText: "一共多少家门店？",
    attachments: [],
    originalReply: reply,
    judgement: { category: "model", label: "constraint_ignored" },
    assertions: [],
    priorTurns: [
      {
        runId: "run_0",
        createdAt: "2026-12-01T00:00:00.000Z",
        userText: "只统计运营中的",
        attachmentNames: [],
      },
    ],
    availablePriorTurns: 1,
    suggestedPriorTurns: 1,
    limitations: ["prior_workspace"],
  };
}

describe("从真实运行生成评测用例", () => {
  it("草稿写入私有文件，终端只给摘要；同一文件可直接导入", async () => {
    const file = await input({ items: [source(1), { ...source(2), textOnly: true }, source(3)] });
    const output = join(directory, "cases.json");
    const requests: unknown[] = [];
    const turns = [
      { path: "/priorTurnCount", code: "PRIOR_TURNS_UNAVAILABLE", message: "最多能带 1 轮" },
    ];
    const drafted = await run(
      ["eval", "draft-cases", "--input", file, "-o", output],
      vi.fn<typeof fetch>(async (_url, init) => {
        const { items } = body(init);
        requests.push(body(init));
        return envelope({
          items: items.map((item) =>
            item.runId === "run_3"
              ? { ...source(3), status: "failed", reason: "prior_turns_unavailable", errors: turns }
              : {
                  ...draft(item),
                  limitations: ["prior_workspace", "prior_turns_may_be_elsewhere"],
                },
          ),
        });
      }),
    );
    expect(drafted.code).toBe(0);
    expect(requests[0]).toMatchObject({
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(drafted.result).toMatchObject({
      drafted: 2,
      failed: [{ runId: "run_3", reason: "prior_turns_unavailable", errors: turns }],
      hint: expect.stringMatching(/如果对话是从别处转入或分出的/u),
    });
    expect(JSON.stringify(drafted.result)).not.toContain(reply);
    expect((await stat(output)).mode & 0o077).toBe(0);
    const cases = JSON.parse(await readFile(output, "utf8"));
    expect(cases.items).toMatchObject([
      { ...source(1), priorTurnCount: 1, assertions: [], reference: { originalReply: reply } },
      { ...source(2), textOnly: true },
    ]);

    const errors = [
      { path: "/assertions/0", code: "ORIGINAL_REPLY_NOT_ALLOWED", message: "不能用原回复" },
    ];
    const fetcher = vi.fn<typeof fetch>(async (_url, init) =>
      envelope({
        suiteId: "suite_1",
        contentVersion: 4,

        items: body(init).items.map(({ tenantId, runId }) =>
          runId === "run_1"
            ? { tenantId, runId, status: "failed", reason: "assertion_invalid", errors }
            : { tenantId, runId, status: "added", caseId: "case_2" },
        ),
      }),
    );
    const imported = await run(["eval", "import-runs", "suite_1", "--input", output], fetcher);
    expect(imported.code).toBe(0);
    const sent = String(fetcher.mock.calls[0]?.[1]?.body);
    expect(sent).not.toContain("reference");
    expect(sent).not.toContain(reply);
    expect(JSON.parse(sent).items).toMatchObject([{ assertions: [] }, { assertions: [] }]);
    expect(imported.result.data).toMatchObject({
      suiteId: "suite_1",
      contentVersion: 4,
      added: 1,
      existing: 0,
      failed: 1,
      caseIds: ["case_2"],
      items: [{ reason: "assertion_invalid", errors }, { status: "added" }],
    });
    expect(imported.result.data.hint).toMatch(/同一文件重新执行/u);
  });

  it("草稿请求中的旧字段按未知字段报错", async () => {
    const file = await input({ items: [source(1)], omitPlaceholders: true });
    const fetcher = vi.fn<typeof fetch>();
    const { code, result } = await run(
      ["eval", "draft-cases", "--input", file, "-o", join(directory, "cases.json")],
      fetcher,
    );
    expect(code).toBe(2);
    expect(result.error.errors).toEqual([expect.objectContaining({ path: "/omitPlaceholders" })]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("按单次上限分批，字段路径对应输入文件中的位置，有错时一条都不提交", async () => {
    const items = Array.from({ length: 45 }, (_, index) => ({
      ...source(index),
      assertions: [standard],
    }));
    const sizes: number[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const { items: chunk } = body(init);
      sizes.push(chunk.length);
      return envelope({
        suiteId: "suite_1",
        contentVersion: sizes.length,

        items: chunk.map(({ tenantId, runId }) => ({
          tenantId,
          runId,
          status: "existing",
          caseId: `case_${runId}`,
        })),
      });
    });
    const command = async (value: unknown) =>
      run(["eval", "import-runs", "suite_1", "--input", await input(value)], fetcher);
    const imported = await command({ items });
    expect(sizes).toEqual([20, 20, 5]);
    expect(imported.result.data).toMatchObject({ existing: 45, contentVersion: 3 });

    fetcher.mockClear();
    const invalid = await command({
      items: items.map((item, index) => (index === 30 ? { ...item, priorTurnCount: 99 } : item)),
    });
    expect(invalid.code).toBe(2);
    expect(invalid.result.error.errors).toEqual([
      expect.objectContaining({ path: "/items/30/priorTurnCount" }),
    ]);
    for (const value of [{ items: [] }, [], { items: Array(51).fill(items[0]) }])
      expect((await command(value)).result.error.code).toBe("INVALID_INPUT_FILE");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("加入时遇到短暂网关错误会重试；仍失败时说明可以重新执行原命令", async () => {
    const file = await input({ items: [{ ...source(1), assertions: [standard] }] });
    const args = ["eval", "import-runs", "suite_1", "--input", file];
    const page = () => new Response("bad gateway", { status: 502 });
    const recovered = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(envelope({ suiteId: "suite_1", contentVersion: 2, items: [] }));
    expect((await run(args, recovered)).code).toBe(0);
    expect(recovered).toHaveBeenCalledTimes(2);
    const failed = await run(
      args,
      vi.fn<typeof fetch>(async () => page()),
    );
    expect(failed.result.error).toMatchObject({
      retryable: true,
      message: expect.stringContaining("自动跳过"),
    });
  });

  it("同一页返回合成题正文和脱敏的导入题，并提示授权", async () => {
    const items = [
      {
        caseId: "case_synthetic",
        name: "合成题",
        imported: false,
        content: { inputText: "合成输入", assertions: [], attachments: [] },
      },
      { caseId: "case_imported", name: "[已脱敏导入用例]", imported: true },
    ];
    const { code, result } = await run(["eval", "cases", "suite_1"], async () =>
      envelope({ contentVersion: 1, contentAccess: true, items }),
    );
    expect(code).toBe(0);
    expect(result.data.items).toEqual(items);
    expect(result.hint).toContain(messages().grants.delegated["user-app-runs:read"]);
  });
});
