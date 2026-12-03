import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as runner from "../scripts/integration-suites.mjs";
import type {
  IntegrationManifest,
  IntegrationSuite,
  VitestJsonReport,
} from "../scripts/integration-suites.d.mts";

const manifest = JSON.parse(
  readFileSync(new URL("./integration/suites.json", import.meta.url), "utf8"),
) as IntegrationManifest;

const typed = runner as unknown as {
  checkCoverage(manifest: IntegrationManifest, presentFiles: readonly string[]): string[];
  evaluateSuiteReport(suite: IntegrationSuite, report: VitestJsonReport): string[];
  vitestArguments(suite: IntegrationSuite, reportFile: string): string[];
  titlePattern(titles: readonly string[]): string;
  validateManifest(manifest: IntegrationManifest): string[];
};

const wholeFileSuite: IntegrationSuite = {
  id: "whole",
  job: "postgres-integration",
  files: [{ file: "postgres-installation.integration.test.ts", minPassed: 2 }],
};

function report(
  file: string,
  assertions: readonly { title: string; status: string }[],
): VitestJsonReport {
  return {
    testResults: [
      {
        name: `/repo/tests/integration/${file}`,
        status: "passed",
        assertionResults: assertions,
      },
    ],
  };
}

describe("集成套件清单", () => {
  it("仓库中的每个集成测试文件都恰好归属一个套件或延期记录", () => {
    const files = readdirSync(new URL("./integration", import.meta.url)).filter((name) =>
      name.endsWith(".integration.test.ts"),
    );
    expect(typed.checkCoverage(manifest, files)).toEqual([]);
  });

  it("新增未归属的集成测试文件会被判定为失败", () => {
    const problems = typed.checkCoverage(manifest, ["postgres-brand-new.integration.test.ts"]);
    expect(problems.join("\n")).toContain("postgres-brand-new.integration.test.ts 没有归属");
  });

  it("清单引用的文件不存在或同一文件重复归属都会失败", () => {
    const invalid: IntegrationManifest = {
      suites: [
        { id: "a", job: "j", files: [{ file: "ghost.integration.test.ts" }] },
        { id: "b", job: "j", files: [{ file: "ghost.integration.test.ts" }] },
      ],
    };
    const problems = typed.checkCoverage(invalid, []).join("\n");
    expect(problems).toContain("清单引用了不存在的文件：ghost.integration.test.ts");
    expect(problems).toContain("同时被整文件归属");
  });

  it("同一用例不能同时归属两个套件，整文件与标题选择也不能混用", () => {
    const duplicated: IntegrationManifest = {
      suites: [
        {
          id: "a",
          job: "j",
          files: [{ file: "postgres-core.integration.test.ts", tests: ["同一用例"] }],
        },
        {
          id: "b",
          job: "j",
          files: [{ file: "postgres-core.integration.test.ts", tests: ["同一用例"] }],
        },
      ],
    };
    expect(typed.validateManifest(duplicated).join("\n")).toContain("同时归属 a 与 b");

    const mixed: IntegrationManifest = {
      suites: [
        {
          id: "mixed",
          job: "j",
          files: [
            { file: "postgres-core.integration.test.ts", tests: ["甲"] },
            { file: "postgres-cli.integration.test.ts" },
          ],
        },
      ],
    };
    expect(typed.validateManifest(mixed).join("\n")).toContain(
      "不能同时包含整文件与按标题选择的条目",
    );
  });

  it("延期记录必须给出明确的归属位置与原因", () => {
    const problems = typed.validateManifest({
      suites: [{ id: "a", job: "j", files: [{ file: "x.integration.test.ts" }] }],
      deferred: [{ file: "y.integration.test.ts", placement: "weekly", reason: "" }],
    } as unknown as IntegrationManifest);
    expect(problems.join("\n")).toContain("归属必须是");
    expect(problems.join("\n")).toContain("缺少延期原因");
  });
});

describe("集成套件执行结果核对", () => {
  it("整文件套件要求全部用例通过且数量不少于下限", () => {
    expect(
      typed.evaluateSuiteReport(
        wholeFileSuite,
        report("postgres-installation.integration.test.ts", [
          { title: "甲", status: "passed" },
          { title: "乙", status: "passed" },
        ]),
      ),
    ).toEqual([]);
  });

  it("零执行、静默跳过与失败都不能被判定为成功", () => {
    const file = "postgres-installation.integration.test.ts";
    expect(typed.evaluateSuiteReport(wholeFileSuite, { testResults: [] }).join("\n")).toContain(
      "没有出现在执行报告中",
    );
    expect(
      typed
        .evaluateSuiteReport(
          wholeFileSuite,
          report(file, [
            { title: "甲", status: "passed" },
            { title: "乙", status: "skipped" },
          ]),
        )
        .join("\n"),
    ).toContain("被跳过");
    expect(
      typed.evaluateSuiteReport(
        { ...wholeFileSuite, files: [{ file, minPassed: 3 }] },
        report(file, [
          { title: "甲", status: "passed" },
          { title: "乙", status: "passed" },
        ]),
      ),
    ).toEqual(["postgres-installation.integration.test.ts 通过用例 2 个，少于要求的 3 个"]);
  });

  it("只有清单显式允许的可选用例可以跳过，允许列表中的标题改名会失败", () => {
    const file = "postgres-evaluation-thread-import.integration.test.ts";
    const suite: IntegrationSuite = {
      id: "surfaces",
      job: "m4-development-blackbox",
      files: [{ file, allowSkipped: ["可选计划解释"] }],
    };
    expect(
      typed.evaluateSuiteReport(
        suite,
        report(file, [
          { title: "主流程", status: "passed" },
          { title: "可选计划解释", status: "skipped" },
        ]),
      ),
    ).toEqual([]);
    expect(
      typed
        .evaluateSuiteReport(
          suite,
          report(file, [
            { title: "主流程", status: "passed" },
            { title: "其他跳过", status: "skipped" },
          ]),
        )
        .join("\n"),
    ).toContain("其他跳过");
    expect(
      typed
        .evaluateSuiteReport(suite, report(file, [{ title: "主流程", status: "passed" }]))
        .join("\n"),
    ).toContain("允许跳过用例不存在（可能已改名）：可选计划解释");
    expect(
      typed
        .validateManifest({
          suites: [
            {
              id: "bad",
              job: "j",
              files: [{ file, tests: ["主流程"], allowSkipped: ["可选计划解释"] }],
            },
          ],
        } as IntegrationManifest)
        .join("\n"),
    ).toContain("标题选择条目不能声明 allowSkipped");
  });

  it("标题选择必须逐个执行且通过，改名后的标题会失败", () => {
    const suite: IntegrationSuite = {
      id: "titles",
      job: "j",
      files: [{ file: "postgres-core.integration.test.ts", tests: ["旧标题", "保留标题"] }],
    };
    const problems = typed
      .evaluateSuiteReport(
        suite,
        report("postgres-core.integration.test.ts", [
          { title: "保留标题", status: "passed" },
          { title: "其他用例", status: "skipped" },
        ]),
      )
      .join("\n");
    expect(problems).toContain("未执行（可能已改名）：旧标题");
    expect(problems).not.toContain("保留标题");
    expect(problems).not.toContain("其他用例");
  });

  it("标题选择命令精确匹配完整名称末尾，并转义正则元字符", () => {
    const pattern = typed.titlePattern(["A (B).C", "Webhook"]);
    expect(new RegExp(pattern, "u").test("PostgreSQL 任意 describe A (B).C")).toBe(true);
    expect(new RegExp(pattern, "u").test("PostgreSQL A (B)X C")).toBe(false);
    expect(new RegExp(pattern, "u").test("Webhookextra")).toBe(false);
  });

  it("整文件套件不传 -t，标题套件只传标题过滤", () => {
    const whole = typed.vitestArguments(wholeFileSuite, "/tmp/report.json");
    expect(whole).not.toContain("-t");
    expect(whole).toContain("tests/integration/postgres-installation.integration.test.ts");
    const titled = typed.vitestArguments(
      {
        id: "t",
        job: "j",
        files: [{ file: "postgres-core.integration.test.ts", tests: ["甲"] }],
      },
      "/tmp/report.json",
    );
    expect(titled).toContain("-t");
    expect(titled).toContain("--outputFile.json=/tmp/report.json");
  });
});

describe("按标题选择的文件与清单一致", () => {
  const titleManifest: IntegrationManifest = {
    suites: [
      {
        id: "a",
        job: "j",
        files: [{ file: "postgres-core.integration.test.ts", tests: ["甲", "乙"] }],
      },
    ],
  };
  const typedRunner = runner as unknown as {
    checkTitleSelections(manifest: IntegrationManifest, collected: Map<string, string[]>): string[];
    leafTitles(listing: { name: string }[]): string[];
  };

  it("文件中新增未登记的用例会失败，即使清单中的其他标题都存在", () => {
    const problems = typedRunner.checkTitleSelections(
      titleManifest,
      new Map([["postgres-core.integration.test.ts", ["甲", "乙", "新增用例"]]]),
    );
    expect(problems.join("\n")).toContain("存在未登记的用例（不会被任何套件执行）：新增用例");
  });

  it("清单标题在文件中不存在（改名）会失败", () => {
    const problems = typedRunner.checkTitleSelections(
      titleManifest,
      new Map([["postgres-core.integration.test.ts", ["甲", "丙"]]]),
    );
    expect(problems.join("\n")).toContain("清单标题在文件中不存在（可能已改名）：乙");
    expect(problems.join("\n")).toContain("存在未登记的用例（不会被任何套件执行）：丙");
  });

  it("收集不到标题（例如导入失败）时必须失败，而不是视为没有用例", () => {
    const problems = typedRunner.checkTitleSelections(titleManifest, new Map());
    expect(problems.join("\n")).toContain("没有收集到用例标题");
  });

  it("完全一致时通过，并取用例全名的末段标题作为选择依据", () => {
    expect(
      typedRunner.checkTitleSelections(
        titleManifest,
        new Map([["postgres-core.integration.test.ts", ["甲", "乙"]]]),
      ),
    ).toEqual([]);
    expect(
      typedRunner.leafTitles([{ name: "PostgreSQL 核心 > 子分组 > 乙" }, { name: "甲" }]),
    ).toEqual(["乙", "甲"]);
  });
});

describe("夜间套件的执行入口", () => {
  it("每个 nightly- 套件都由带 schedule 触发的工作流执行，且 PR 门禁不执行它", () => {
    const workflows = readdirSync(new URL("../.github/workflows/", import.meta.url));
    const read = (name: string) =>
      readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
    const nightlySuites = manifest.suites.filter((suite) => suite.job.startsWith("nightly-"));
    expect(nightlySuites.length).toBeGreaterThan(0);
    for (const suite of nightlySuites) {
      const scheduled = workflows.filter((name) => {
        const text = read(name);
        return (
          text.includes("schedule:") && text.includes(`integration-suites.mjs run ${suite.id}`)
        );
      });
      expect(scheduled, `${suite.id} 没有定时工作流执行`).not.toEqual([]);
      const gated = workflows.filter(
        (name) => !scheduled.includes(name) && read(name).includes(suite.id),
      );
      expect(gated, `${suite.id} 不应出现在 PR 门禁中`).toEqual([]);
    }
  });
});
