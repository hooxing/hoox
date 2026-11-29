import Fastify from "fastify";
import type { EvaluationRunSummary, EvaluationSuite } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { type EvaluationAdminPort, registerEvaluationRoutes } from "./evaluation-routes.js";

async function fixture() {
  const suite: EvaluationSuite = {
    id: "suite_1",
    definitionId: "agent_1",
    name: "基础验收",
    description: "检查回复",
    cases: [
      {
        id: "case_1",
        name: "包含确认语",
        inputText: "提交订单",
        attachments: [],
        assertions: [{ kind: "text_contains", value: "已完成" }],
      },
    ],
  };
  const service = {
    listReviewerModels: vi.fn(async () => ({ contentAccess: true, models: [] })),
    listSuites: vi.fn(async () => [suite]),
    saveSuite: vi.fn(async () => undefined),
    deleteSuite: vi.fn(async () => true),
    checkImportContentAccess: vi.fn(async () => ({ contentAccess: true })),
    searchImportSourceRuns: vi.fn(async () => ({ items: [] })),
    listImportThreadTurns: vi.fn(async () => []),
    previewImportSourceRun: vi.fn(async () => undefined),
    importCaseFromRun: vi.fn(async () => undefined),
    readProtectedAttachmentContent: vi.fn<EvaluationAdminPort["readProtectedAttachmentContent"]>(
      async () => undefined,
    ),
    startRun: vi.fn(
      async (): Promise<EvaluationRunSummary | undefined> => ({
        id: "evaluation_run_1",
        definitionId: "agent_1",
        suiteId: "suite_1",
        revisionId: "revision_1",
        status: "queued" as const,
        maxConcurrency: 2,
        totalCases: 1,
        passedCases: 0,
        passRate: 0,
        failedCases: 0,
        unknownCases: 0,
        cancelledCases: 0,
        createdAt: "2026-11-22T00:00:00.000Z",
      }),
    ),
    listRuns: vi.fn(async () => []),
    readRun: vi.fn(async () => undefined),
    cancelRun: vi.fn(async () => false),
    compareRuns: vi.fn(async () => undefined),
  };
  const app = Fastify();
  registerEvaluationRoutes(app, service, {
    actor: async () => "admin_1",
    success: (_request, data) => ({ version: "v1", requestId: "request_1", data }),
    requireJson: () => undefined,
    responseSchemas: (schema) => ({ 200: schema }),
    notFound: () => {
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
  });
  await app.ready();
  return { app, service, suite };
}

describe("评测集管理路由", () => {
  it("要求评测集归属路径中的 Agent，并保存可视化断言数据", async () => {
    const { app, service, suite } = await fixture();
    const saved = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations",
      headers: { "content-type": "application/json" },
      payload: suite,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(service.saveSuite).toHaveBeenCalledWith("admin_1", suite);
    const listed = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations",
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data[0].cases[0].assertions[0]).toEqual({
      kind: "text_contains",
      value: "已完成",
    });
    const started = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/suite_1/runs",
      headers: { "content-type": "application/json" },
      payload: { id: "evaluation_run_1", revisionId: "revision_1", maxConcurrency: 2 },
    });
    expect(started.statusCode, started.body).toBe(200);
    expect(service.startRun).toHaveBeenCalledWith("admin_1", {
      id: "evaluation_run_1",
      revisionId: "revision_1",
      maxConcurrency: 2,
      suiteId: "suite_1",
      definitionId: "agent_1",
    });
    service.startRun.mockResolvedValueOnce(undefined);
    const mismatchedRun = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_other/evaluations/suite_1/runs",
      headers: { "content-type": "application/json" },
      payload: { id: "evaluation_run_2", revisionId: "revision_1", maxConcurrency: 2 },
    });
    expect(mismatchedRun.statusCode).toBe(404);
    expect(service.startRun).toHaveBeenLastCalledWith("admin_1", {
      id: "evaluation_run_2",
      revisionId: "revision_1",
      maxConcurrency: 2,
      suiteId: "suite_1",
      definitionId: "agent_other",
    });
    service.deleteSuite.mockResolvedValueOnce(false);
    const mismatchedDelete = await app.inject({
      method: "DELETE",
      url: "/v1/admin/control/agent-definitions/agent_other/evaluations/suite_1",
    });
    expect(mismatchedDelete.statusCode).toBe(404);
    expect(service.deleteSuite).toHaveBeenCalledWith("admin_1", "agent_other", "suite_1");
    await app.close();
  }, 15000);

  it("暴露真实 Thread 导入、受保护附件下载与权限探测路由", async () => {
    const { app, service } = await fixture();
    const access = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/import-sources/access",
    });
    expect(access.statusCode).toBe(200);
    expect(access.json().data).toEqual({ contentAccess: true });

    const runs = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/import-sources/runs",
      headers: { "content-type": "application/json" },
      payload: { origin: "normal", search: "发票", limit: 10 },
    });
    expect(runs.statusCode).toBe(200);
    expect(service.searchImportSourceRuns).toHaveBeenCalledWith("admin_1", {
      origin: "normal",
      search: "发票",
      limit: 10,
    });

    const turns = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/import-sources/threads/tenant_a/thread_1/turns",
    });
    expect(turns.statusCode).toBe(200);
    expect(service.listImportThreadTurns).toHaveBeenCalledWith("admin_1", "tenant_a", "thread_1");

    const previewData = {
      auditId: "audit_preview_1",
      tenantId: "tenant_a",
      threadId: "thread_1",
      threadTitle: "订单咨询",
      runId: "run_1",
      origin: "normal" as const,
      status: "succeeded",
      createdAt: "2026-11-27T00:00:00.000Z",
      inputText: "请核对附件",
      attachments: [],
      suggestedAssertions: [],
    };
    service.previewImportSourceRun.mockResolvedValueOnce(previewData as never);
    const preview = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/import-sources/preview",
      headers: { "content-type": "application/json" },
      payload: { tenantId: "tenant_a", runId: "run_1" },
    });
    expect(preview.statusCode).toBe(200);
    expect(service.previewImportSourceRun).toHaveBeenCalledWith("admin_1", {
      tenantId: "tenant_a",
      runId: "run_1",
      includeAssistantReply: false,
    });

    service.previewImportSourceRun.mockResolvedValueOnce(previewData as never);
    const textPreview = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/import-sources/preview",
      headers: { "content-type": "application/json" },
      payload: { tenantId: "tenant_a", runId: "run_1", textOnly: true },
    });
    expect(textPreview.statusCode).toBe(200);
    expect(service.previewImportSourceRun).toHaveBeenLastCalledWith("admin_1", {
      tenantId: "tenant_a",
      runId: "run_1",
      textOnly: true,
      includeAssistantReply: false,
    });

    const importedCase = {
      id: "case_imported",
      name: "导入用例",
      inputText: "请核对附件",
      attachments: [
        {
          kind: "protected_copy" as const,
          copyId: "copy_1",
          name: "invoice.pdf",
          mediaType: "application/pdf",
          sizeBytes: 12,
        },
      ],
      assertions: [],
    };
    service.importCaseFromRun.mockResolvedValueOnce({
      suiteId: "suite_1",
      auditId: "audit_import_1",
      testCase: importedCase,
    } as never);
    const imported = await app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/suites/suite_1/import-case",
      headers: { "content-type": "application/json" },
      payload: { tenantId: "tenant_a", runId: "run_1", caseName: "导入用例" },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json().data.testCase.attachments[0]).toMatchObject({
      kind: "protected_copy",
      copyId: "copy_1",
    });

    service.readProtectedAttachmentContent.mockResolvedValueOnce({
      name: "invoice.pdf",
      mediaType: "application/pdf",
      sizeBytes: 12,
      body: new Uint8Array([1, 2, 3, 4]),
    });
    const downloaded = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/suites/suite_1/cases/case_imported/attachments/copy_1/content",
    });
    expect(downloaded.statusCode).toBe(200);
    expect(downloaded.headers["cache-control"]).toContain("no-store");
    expect(downloaded.headers["x-content-type-options"]).toBe("nosniff");
    expect(downloaded.headers["content-disposition"]).toBe("attachment");
    expect(downloaded.headers["x-original-media-type"]).toBeUndefined();
    expect(Buffer.from(downloaded.rawPayload)).toEqual(Buffer.from([1, 2, 3, 4]));

    const missingAttachment = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/suites/suite_1/cases/case_imported/attachments/missing_copy/content",
    });
    expect(missingAttachment.statusCode).toBe(404);
    await app.close();
  });
});
