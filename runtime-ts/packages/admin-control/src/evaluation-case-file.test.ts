import { describe, expect, it } from "vitest";
import { parseEvaluationCaseFile, renderEvaluationCaseFile } from "./evaluation-case-file.js";

const fixture = {
  name: "=1+2",
  inputText: '\t+一行,"两段"\n@第二行',
  assertions: [{ kind: "text_contains", value: "你好" } as const],
};
const parse = (format: "csv" | "jsonl", body: string) =>
  parseEvaluationCaseFile(format, Buffer.from(body));

describe("评测批量文件", () => {
  it.each(["jsonl", "csv"] as const)(
    "%s 保留权重、必须项和裁判定义，缺少评分标准时报告路径",
    (format) => {
      const item = {
        ...fixture,
        assertions: [
          { kind: "model_check", statement: "说明订单状态", weight: 0, required: false },
          { kind: "model_score", minimumScore: 0.5 },
        ] as const,
      };
      const portable = { ...item, assertions: [...item.assertions] };
      const file = renderEvaluationCaseFile(format, [portable]);
      expect(parse(format, file).report.issues).toMatchObject([{ path: "/assertions/1/rubric" }]);
      expect(parseEvaluationCaseFile(format, Buffer.from(file), "开发者的评分标准").cases).toEqual([
        portable,
      ]);
    },
  );
  it("多轮题按 JSONL 往返，拒绝超限轮数和 CSV 丢字段", () => {
    const item = { ...fixture, goal: "确认订单", maxTurns: 20 };
    expect(parse("jsonl", renderEvaluationCaseFile("jsonl", [item])).cases).toEqual([item]);
    for (const fields of [{ goal: "  " }, { maxTurns: 21 }, { maxTurns: 0 }, { maxTurns: 1.5 }])
      expect(parse("jsonl", JSON.stringify({ ...item, ...fields })).report.valid).toBe(false);
    expect(() => renderEvaluationCaseFile("csv", [fixture, item])).toThrow("INVALID_REQUEST");
    expect(
      parse("csv", "name_json,input_text_json,assertions_json,goal,maxTurns\n").report.valid,
    ).toBe(false);
  });
  it.each(["csv", "jsonl"] as const)("%s 往返保留文本但不生成公式单元格", (format) => {
    const withToolSuccess = {
      ...fixture,
      assertions: [
        ...fixture.assertions,
        { kind: "tool_called", toolName: "lookup", requireSuccess: true } as const,
      ],
    };
    const text = renderEvaluationCaseFile(format, [withToolSuccess]);
    if (format === "csv") {
      expect(text).toMatch(/^name_json,input_text_json,assertions_json\r\n"""=/u);
      expect(text).toContain('"""\\t+');
    }
    expect(parse(format, text)).toEqual({
      cases: [withToolSuccess],
      report: { valid: true, rowCount: 1, issues: [], hasMoreIssues: false },
    });
  });
  it.each(["csv", "jsonl"] as const)("%s 往返保留指定工具返回，不丢弃重复配置", (format) => {
    const toolResponses = [
      { toolName: "http__orders", status: 500, body: '{"error":"繁忙"}\n' },
      { toolName: "mcp__orders__status", status: 200, body: "=订单尚未提交" },
    ];
    const item = { ...fixture, toolResponses };
    expect(parse(format, renderEvaluationCaseFile(format, [item])).cases).toEqual([item]);
    expect(
      parse(
        format,
        renderEvaluationCaseFile(format, [
          { ...item, toolResponses: [toolResponses[0]!, toolResponses[0]!] },
        ]),
      ).report,
    ).toMatchObject({
      valid: false,
      issues: [{ field: "toolResponses", path: "/toolResponses/1/toolName" }],
    });
  });
  it("按 UTF-8 字节限制一题配置的正文总量", () => {
    const item = {
      ...fixture,
      toolResponses: ["http__one", "http__two"].map((toolName) => ({
        toolName,
        status: 500,
        body: "错".repeat(11000),
      })),
    };
    expect(parse("jsonl", JSON.stringify(item)).report).toMatchObject({
      valid: false,
      issues: [{ field: "toolResponses", path: "/toolResponses" }],
    });
  });
  it.each([
    '{"name":"原文","name":"替换","inputText":"","assertions":[]}',
    '{"name":"用例","inputText":"","assertions":[],"source":{"tenantId":"fake"}}',
    '{"name":"用例","inputText":"","assertions":[],"attachments":[{"kind":"protected_copy","copyId":"copy_fake"}]}',
    '{"name":"用例","inputText":"","assertions":[{"kind":"tool_called_args","toolName":"tool","expectedArgs":{"a":{"a":1,"\\u0061":2}}}]}',
    '{"name":"用例","inputText":"","assertions":[{"kind":"tool_called_args","toolName":"tool","expectedArgs":{"a":{"__proto__":1}}}]}',
    '{"name":"用例","inputText":"","assertions":[{"kind":"tool_called_args","toolName":"tool","expectedArgs":{"a":9007199254740993}}]}',
    '{"name":"用例","inputText":"","assertions":[{"kind":"tool_called_args","toolName":"tool","expectedArgs":{"a":1e-999}}]}',
    '{"name":"用例","inputText":"","assertions":[{"kind":"tool_called_args","toolName":"tool","expectedArgs":{"a":0.1234567890123456789}}]}',
  ])("拒绝伪造或有损记录且不回显正文", (line) => {
    const data = parse("jsonl", line);
    expect(data.cases).toEqual([]);
    expect(data.report).toMatchObject({ valid: false, rowCount: 1, issues: [{ row: 1 }] });
    expect(JSON.stringify(data.report)).not.toContain("用例");
  });
  it("接受可往返的普通小数，拒绝嵌套参数超深、超宽或超字节", () => {
    const row = (arg: unknown) =>
      JSON.stringify({
        ...fixture,
        assertions: [{ kind: "tool_called_args", toolName: "tool", expectedArgs: { arg } }],
      });
    const exact = row({ fraction: 0.1 }).replace("0.1", "100e-3");
    expect(parse("jsonl", exact).report.valid).toBe(true);
    let nested: unknown = 1;
    for (let i = 0; i < 8; i++) nested = [nested];
    for (const arg of [nested, Array.from({ length: 33 }, () => 1), "甲".repeat(1500)])
      expect(parse("jsonl", row(arg)).report.valid).toBe(false);
  });
  it("批量预检定位无效正则的行和断言下标，且不回显模式", () => {
    const report = parse(
      "jsonl",
      JSON.stringify({
        ...fixture,
        assertions: [
          ...fixture.assertions,
          { kind: "text_regex", pattern: "(private-placeholder)\\1" },
        ],
      }),
    ).report;
    expect(report.issues).toEqual([
      {
        row: 1,
        field: "assertions",
        code: "REGEX_INVALID",
        path: "/assertions/1/pattern",
        message: expect.stringContaining("RE2"),
      },
    ]);
    expect(JSON.stringify(report)).not.toContain("private-placeholder");
  });
  it("批量预检允许单条脚本评分并拒绝重复脚本评分断言", () => {
    const single = {
      ...fixture,
      assertions: [...fixture.assertions, { kind: "local_grader" as const }],
    };
    for (const format of ["csv", "jsonl"] as const) {
      expect(parse(format, renderEvaluationCaseFile(format, [single]))).toEqual({
        cases: [single],
        report: { valid: true, rowCount: 1, issues: [], hasMoreIssues: false },
      });
    }
    const report = parse(
      "jsonl",
      JSON.stringify({
        ...fixture,
        assertions: [{ kind: "local_grader" }, { kind: "local_grader" }],
      }),
    ).report;
    expect(report.issues).toEqual([
      {
        row: 1,
        field: "assertions",
        code: "INVALID_FIELD",
        path: "/assertions/1/kind",
        message: "每题最多一条脚本评分断言",
      },
    ]);
  });
  it("行数、字节、UTF-8 与 CSV 结构有界", () => {
    expect(() =>
      parse(
        "jsonl",
        renderEvaluationCaseFile(
          "jsonl",
          Array.from({ length: 1001 }, () => fixture),
        ),
      ),
    ).toThrow("PAYLOAD_TOO_LARGE");
    expect(() => parseEvaluationCaseFile("csv", new Uint8Array(8 * 1024 * 1024 + 1))).toThrow(
      "PAYLOAD_TOO_LARGE",
    );
    expect(parseEvaluationCaseFile("jsonl", Uint8Array.of(0xc0, 0x80)).report.valid).toBe(false);
    expect(
      parse("csv", 'name_json,input_text_json,assertions_json\r\n"unterminated\n[]').report.issues,
    ).toEqual([{ row: 2, field: "row", code: "INVALID_ROW" }]);
    expect(parse("csv", "name,inputText,assertions\nx,y,z").report.issues).toEqual([
      { row: 1, field: "row", code: "INVALID_HEADER" },
    ]);
  });
});
