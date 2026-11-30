import Fastify from "fastify";
import type { EvaluationSuite } from "@hoox/protocol";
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
    checkImportContentAccess: vi.fn(async () => ({ contentAccess: true })),
    searchImportSourceRuns: vi.fn(async () => ({ items: [] })),
    listImportThreadTurns: vi.fn(async () => []),
    previewImportSourceRun: vi.fn(async () => undefined),
    readProtectedAttachmentContent: vi.fn<EvaluationAdminPort["readProtectedAttachmentContent"]>(
      async () => undefined,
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
  return { app, service };
}

describe("评测集管理路由", () => {
  it("保留旧路径读取与按 Agent 取消批次", async () => {
    const { app, service } = await fixture();
    const listed = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations",
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data[0].cases[0].assertions[0]).toEqual({
      kind: "text_contains",
      value: "已完成",
    });
    const cancelled = await app.inject({
      method: "DELETE",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluations/runs/evaluation_run_1",
    });
    expect(cancelled.statusCode).toBe(200);
    expect(service.cancelRun).toHaveBeenCalledWith("admin_1", "agent_1", "evaluation_run_1");
    await app.close();
  }, 15000);

  it("保留真实 Thread 导入来源读取、受保护附件下载与权限探测路由", async () => {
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
