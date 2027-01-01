import * as protocol from "@hoox/protocol";
import { evaluationRedesignFixtures as fixtures } from "@hoox/protocol/testing";
import { TypeCompiler } from "@sinclair/typebox/compiler";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  EvaluationCaseFileCommitHeadersSchema,
  EvaluationPortableCaseSchema,
  EvaluationRedesignAssertionSchema,
  EvaluationRedesignErrorEnvelopeSchema,
  evaluationImportBatchLimit,
  evaluationPriorTurnLimits,
  evaluationRedesignRoutes as routes,
} from "./admin-evaluation-redesign.js";

const target = { definitionId: "agent_demo", revisionId: "rev_demo" };

describe("评测改版接口契约", () => {
  it("验证检查项权重和必填的裁判判断内容", () => {
    expect(
      Value.Check(EvaluationRedesignAssertionSchema, {
        kind: "model_check",
        statement: "解释了处理结果",
        weight: 0,
        required: false,
      }),
    ).toBe(true);
    for (const assertion of [
      { kind: "model_check" },
      { kind: "model_check", statement: " " },
      { kind: "text_contains", value: "hello", weight: 101 },
      { kind: "tool_called_args", toolName: "lookup", expectedArgs: { id: 1 }, weight: -1 },
    ]) {
      expect(Value.Check(EvaluationRedesignAssertionSchema, assertion)).toBe(false);
    }
  });

  it("脚本评分不接收脚本定义，材料区分 HTTP 和 MCP 调用", () => {
    expect(Value.Check(EvaluationRedesignAssertionSchema, { kind: "local_grader" })).toBe(true);
    expect(
      Value.Check(EvaluationRedesignAssertionSchema, { kind: "local_grader", script: "check" }),
    ).toBe(false);
    const response = {
      version: "v1",
      requestId: "request",
      data: {
        name: "检查订单",
        input: "提交订单",
        finalReply: "已提交",
        turns: [{ input: "提交订单", finalReply: "已提交" }],
        toolCalls: [
          {
            tool: "http__order",
            idempotencyKey: "order-1",
            request: { method: "POST", path: "/orders?type=online", body: "{}" },
            response: { status: 201, body: "{}" },
          },
          {
            tool: "mcp__lookup",
            idempotencyKey: "lookup-1",
            request: { arguments: { order: 1 } },
            response: null,
          },
        ],
      },
    };
    expect(Value.Check(routes.getLocalGraderEvidence.response, response)).toBe(true);
  });

  it("生产根入口不导出评测夹具", () => {
    expect(protocol).not.toHaveProperty("evaluationRedesignFixtures");
  });

  it("夹具通过响应信封校验", () => {
    for (const [schema, fixture] of [
      [routes.getSuite.response, fixtures.suiteVisible],
      [routes.listCases.response, fixtures.casesVisible],
      [routes.listCases.response, fixtures.casesRedacted],
      [routes.getBatchCase.response, fixtures.detailVisible],
      [routes.getBatchCase.response, fixtures.detailRedacted],
      [routes.getBatchCase.response, fixtures.historicalDetailWithoutEvidence],
      [routes.getCaseTrajectory.response, fixtures.historicalTrajectoryWithoutEvidence],
      [routes.getMatrix.response, fixtures.matrix],
      [routes.publishRevision.response, fixtures.publishedAgent],
      [EvaluationRedesignErrorEnvelopeSchema, fixtures.versionConflict],
    ] as const) {
      expect(TypeCompiler.Compile(schema).Check(JSON.parse(JSON.stringify(fixture)))).toBe(true);
    }
  });

  it("有正文角色权限的页可同时包含有正文和脱敏的用例", () => {
    const items = [...fixtures.casesVisible.data.items, ...fixtures.casesRedacted.data.items];
    const page = { ...fixtures.casesVisible, data: { ...fixtures.casesVisible.data, items } };
    expect(Value.Check(routes.listCases.response, page)).toBe(true);
    expect(
      Value.Check(routes.listCases.response, {
        ...page,
        data: { ...page.data, items: [{ ...items[1], name: "原始导入用例名" }] },
      }),
    ).toBe(false);
  });

  it("脱敏响应拒绝用例正文、理由、工具载荷及套件评审配置", () => {
    expect(
      Value.Check(routes.listCases.response, {
        ...fixtures.casesRedacted,
        data: { ...fixtures.casesRedacted.data, items: fixtures.casesVisible.data.items },
      }),
    ).toBe(false);
    expect(
      Value.Check(routes.getBatchCase.response, {
        ...fixtures.detailVisible,
        data: { ...fixtures.detailVisible.data, contentAccess: false },
      }),
    ).toBe(false);
    expect(
      Value.Check(routes.getSuite.response, {
        ...fixtures.suiteVisible,
        data: { ...fixtures.suiteVisible.data, contentAccess: false },
      }),
    ).toBe(false);
    expect(
      Value.Check(routes.getCaseTrajectory.response, {
        ...fixtures.historicalTrajectoryWithoutEvidence,
        data: {
          ...fixtures.historicalTrajectoryWithoutEvidence.data,
          contentAccess: false,
          events: [
            {
              sequence: 0,
              occurredAt: "2026-11-29T18:00:00Z",
              lane: "tool",
              kind: "tool.started",
              content: { arguments: { order_id: 123 } },
            },
          ],
        },
      }),
    ).toBe(false);
  });

  it("矩阵拒绝暴露真实对话导入用例的原名", () => {
    const invalid = structuredClone(fixtures.matrix);
    expect(Value.Check(routes.getMatrix.response, invalid)).toBe(true);
    if (invalid.data.rows[0] === undefined) throw new Error("缺少矩阵夹具");
    Object.assign(invalid.data.rows[0], { name: "原始导入用例名" });
    expect(Value.Check(routes.getMatrix.response, invalid)).toBe(false);
  });

  it("普通写入与批量交换不得伪造来源或新建受保护副本", () => {
    const item = fixtures.casesVisible.data.items[0];
    if (item === undefined) throw new Error("缺少可见用例夹具");
    const { name, content } = item;
    const portable = { name, inputText: content.inputText, assertions: content.assertions };
    expect(Value.Check(EvaluationPortableCaseSchema, portable)).toBe(true);
    expect(Value.Check(EvaluationPortableCaseSchema, { ...portable, source: content.source })).toBe(
      false,
    );
    expect(
      Value.Check(EvaluationPortableCaseSchema, { ...portable, attachments: content.attachments }),
    ).toBe(false);
    const withCopy = {
      ...portable,
      attachments: [{ kind: "protected_copy", copyId: "copy_fixture" }],
    };
    expect(
      Value.Check(routes.updateCases.body, {
        expectedContentVersion: 7,
        operations: [{ op: "add", value: withCopy }],
      }),
    ).toBe(false);
    expect(
      Value.Check(routes.updateCases.body, {
        expectedContentVersion: 7,
        operations: [
          { op: "update", caseId: "case_refund", changes: { attachments: withCopy.attachments } },
        ],
      }),
    ).toBe(true);
    expect(
      Value.Check(routes.importSourceCase.body, {
        tenantId: "tenant_demo",
        runId: "run_demo",
        expectedContentVersion: 7,
        suiteName: "不能隐式创建",
      }),
    ).toBe(false);
  });

  it("工具调用断言允许独立设置成功要求和取反", () => {
    const tool = { kind: "tool_called", toolName: "refund" };
    const check = TypeCompiler.Compile(EvaluationRedesignAssertionSchema);
    for (const fields of [
      {},
      { negate: true },
      { requireSuccess: false },
      { requireSuccess: true },
      { negate: true, requireSuccess: true },
    ])
      expect(check.Check({ ...tool, ...fields })).toBe(true);
    expect(check.Check({ ...tool, requireSuccess: "true" })).toBe(false);
  });

  it("工具参数断言拒绝空对象、额外属性与保留键", () => {
    const tool = { kind: "tool_called_args", toolName: "refund" };
    const valid = { ...tool, expectedArgs: { order_id: 123, amount: 50, items: ["one", null] } };
    expect(Value.Check(EvaluationRedesignAssertionSchema, valid)).toBe(true);
    expect(Value.Check(EvaluationRedesignAssertionSchema, { ...tool, expectedArgs: {} })).toBe(
      false,
    );
    expect(Value.Check(EvaluationRedesignAssertionSchema, { ...tool, expectedArgs: [] })).toBe(
      false,
    );
    expect(Value.Check(EvaluationRedesignAssertionSchema, { ...valid, negate: true })).toBe(false);
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(
        Value.Check(EvaluationRedesignAssertionSchema, {
          ...tool,
          expectedArgs: { [key]: "value", allowed: 1 },
        }),
      ).toBe(false);
    }
  });

  it("发起批次、文件和矩阵请求保持版本、列数和幂等边界", () => {
    const launch = { expectedContentVersion: 1, targets: [target], maxConcurrency: 1 };
    expect(Value.Check(routes.launchBatches.body, launch)).toBe(true);
    expect(
      Value.Check(routes.launchBatches.body, { ...launch, targets: [target, { ...target }] }),
    ).toBe(false);
    expect(Value.Check(routes.launchBatches.body, { ...launch, reviewerModel: {} })).toBe(false);
    expect(
      Value.Check(routes.getMatrix.query, {
        batchIds: "batch_one,batch_two",
        baselineBatchId: "batch_two",
        change: "regressed",
      }),
    ).toBe(true);
    expect(
      Value.Check(routes.getMatrix.query, { batchIds: Array(7).fill("batch_one").join(",") }),
    ).toBe(false);
    expect(Value.Check(routes.importCaseFile.query, { format: "csv", mode: "commit" })).toBe(false);
    expect(Value.Check(EvaluationCaseFileCommitHeadersSchema, { "content-type": "text/csv" })).toBe(
      false,
    );
    expect(
      Value.Check(EvaluationCaseFileCommitHeadersSchema, {
        "content-type": "text/csv",
        "idempotency-key": "file-import-key",
      }),
    ).toBe(true);
  });

  it("发布请求和响应均不接受旧门槛字段", () => {
    expect(Value.Check(routes.publishRevision.body, { expectedGeneration: 3 })).toBe(true);
    expect(
      Value.Check(routes.publishRevision.body, {
        expectedGeneration: 3,
        evaluationGate: { suiteId: "suite_refund" },
      }),
    ).toBe(false);
    expect(Value.Check(routes.publishRevision.response, fixtures.publishedAgent)).toBe(true);
    expect(
      Value.Check(routes.publishRevision.response, {
        ...fixtures.publishedAgent,
        data: {
          ...fixtures.publishedAgent.data,
          evaluationGateWarnings: [],
        },
      }),
    ).toBe(false);
  });

  it("套件筛选不接受旧门槛过滤器", () => {
    expect(Value.Check(routes.listSuites.query, { definitionId: "agent_refund" })).toBe(true);
    expect(Value.Check(routes.listSuites.query, { gatedOnly: true })).toBe(false);
  });
});

describe("幂等键执行校验与协议 Schema 契约", () => {
  it("保持模式逐字一致，并对合法与非法样例作相同判定", async () => {
    const { IDEMPOTENCY_KEY_PATTERN_SOURCE, isValidIdempotencyKey } = await import(
      "@hoox/process-runtime"
    );
    const schemaPattern =
      EvaluationCaseFileCommitHeadersSchema.properties["idempotency-key"]?.pattern;
    expect(schemaPattern).toBe(IDEMPOTENCY_KEY_PATTERN_SOURCE);
    const samples = [
      ["Abcdefg8", true],
      [`a${"b".repeat(127)}`, true],
      ["short7", false],
      ["bad key 000", false],
      [`a${"b".repeat(128)}`, false],
    ] as const;
    for (const [key, expected] of samples) {
      expect(isValidIdempotencyKey(key)).toBe(expected);
      expect(
        Value.Check(EvaluationCaseFileCommitHeadersSchema, {
          "content-type": "text/csv",
          "idempotency-key": key,
        }),
      ).toBe(expected);
    }
  });

  it("批量加入请求限制条数和前文轮数，用例正文可带前文和判断", () => {
    const item = {
      tenantId: "tenant_1",
      runId: "run_1",
      assertions: [{ kind: "model_score", minimumScore: 0.7, rubric: "标准" }],
    };
    const check = (body: unknown) => Value.Check(routes.importSourceCases.body, body);
    const repeat = (count: number) => ({ items: Array.from({ length: count }, () => item) });
    expect(check(repeat(evaluationImportBatchLimit))).toBe(true);
    expect(check(repeat(evaluationImportBatchLimit + 1))).toBe(false);
    expect(check(repeat(0))).toBe(false);
    const { count } = evaluationPriorTurnLimits;
    expect(check({ items: [{ ...item, priorTurnCount: count }] })).toBe(true);
    expect(check({ items: [{ ...item, priorTurnCount: count + 1 }] })).toBe(false);
    expect(check({ items: [{ ...item, reference: {} }] })).toBe(false);

    const page = structuredClone(fixtures.casesVisible) as {
      data: { items: { content: Record<string, unknown> }[] };
    };
    const content = page.data.items[0]?.content;
    if (!content) throw new Error("夹具缺少用例正文");
    content.priorTurns = [
      {
        runId: "run_0",
        createdAt: "2026-12-01T00:00:00.000Z",
        userText: "前文",
        attachmentNames: [],
      },
    ];
    content.judgement = { category: "model", label: "constraint_ignored" };
    expect(Value.Check(routes.listCases.response, page)).toBe(true);
  });
});
