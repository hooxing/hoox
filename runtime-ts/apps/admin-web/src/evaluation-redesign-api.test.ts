import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { describe, expect, it, vi } from "vitest";
import { EvaluationRedesignApi, EvaluationRedesignApiError } from "./evaluation-redesign-api.js";
import {
  isAttachmentsConfirmConflict,
  isContentVersionConflict,
} from "./evaluation-redesign-session.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("评测改版客户端 API", () => {
  it("归档套件携带带引号的 If-Match，保留真实的内容版本冲突", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            version: "v1",
            requestId: "req_1",
            error: { code: "CONFLICT", message: "content version conflict", retryable: false },
            details: { kind: "content_version", suiteId: "suite_refund", currentContentVersion: 8 },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          version: "v1",
          requestId: "req_2",
          data: { suiteId: "suite_refund", contentVersion: 9, status: "archived" },
        }),
      );
    const api = new EvaluationRedesignApi(fetcher, "/v1/admin/control");
    const error = await api.archiveSuite("suite_refund", 7).catch((reason: unknown) => reason);
    expect(isContentVersionConflict(error)).toBe(true);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("If-Match")).toBe('"7"');
    await expect(api.archiveSuite("suite_refund", 8)).resolves.toMatchObject({
      status: "archived",
      contentVersion: 9,
    });
  });

  it("发布参考的评测集与批次请求沿用取消信号", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>(async () =>
      jsonResponse({ version: "v1", data: { items: [] } }),
    );
    const api = new EvaluationRedesignApi(fetcher, "/v1/admin/control");
    await api.listSuites({ limit: 100 }, controller.signal);
    await api.listBatches("suite_refund", { limit: 1 }, controller.signal);
    expect(fetcher.mock.calls.map(([, options]) => options?.signal)).toEqual([
      controller.signal,
      controller.signal,
    ]);
  });

  it("提交批量导入、发起运行、替换门槛和发布均发送幂等键并在可重试失败时复用", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(jsonResponse(evaluationRedesignFixtures.publishWithWarnings))
      .mockResolvedValueOnce(
        jsonResponse({
          version: "v1",
          requestId: "req_commit",
          data: {
            mode: "commit",
            suiteId: "suite_refund",
            contentVersion: 8,
            addedCaseIds: ["case_new"],
          },
        }),
      );
    let seq = 0;
    const api = new EvaluationRedesignApi(
      fetcher,
      "/v1/admin/control",
      () => `eval-idem-key-${++seq}`,
    );

    await expect(
      api.publishRevision("agent_refund", "rev_draft", { expectedGeneration: 3 }),
    ).rejects.toMatchObject({ status: 0, retryable: true });

    const published = await api.publishRevision("agent_refund", "rev_draft", {
      expectedGeneration: 3,
    });
    expect(published.evaluationGateWarnings).toHaveLength(1);
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("Idempotency-Key")).toBe(
      "eval-idem-key-1",
    );
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get("Idempotency-Key")).toBe(
      "eval-idem-key-1",
    );

    const rawJsonl = '{"name":"用例","inputText":"hello","assertions":[]}\n';
    await api.importCaseFile(
      "suite_refund",
      { format: "jsonl", mode: "commit", expectedContentVersion: 7 },
      rawJsonl,
    );
    const commitCall = fetcher.mock.calls[2];
    expect(commitCall?.[0]).toBe(
      "/v1/admin/control/evaluation-suites/suite_refund/cases/import?format=jsonl&mode=commit&expectedContentVersion=7",
    );
    expect(new Headers(commitCall?.[1]?.headers).get("Content-Type")).toBe("application/x-ndjson");
    expect(new Headers(commitCall?.[1]?.headers).get("Idempotency-Key")).toBe("eval-idem-key-2");
    expect(commitCall?.[1]?.body).toBe(rawJsonl);
  });

  it("解析冻结夹具的版本冲突、发布冲突、导出附件确认与响应头", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(evaluationRedesignFixtures.versionConflict, 409))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            version: "v1",
            requestId: "req_publish_conflict",
            error: { code: "CONFLICT", message: "generation conflict", retryable: false },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            version: "v1",
            requestId: "req_exp_1",
            error: { code: "CONFLICT", message: "confirm", retryable: false },
            details: { kind: "attachments_require_confirmation", affectedCaseCount: 3 },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        new Response('name_json,input_text_json,assertions_json\n"a","b","[]"\n', {
          status: 200,
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "x-evaluation-content-version": "7",
            "x-evaluation-next-cursor": "cur_next",
            "content-disposition": 'attachment; filename="suite_refund-v7.csv"',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            version: "v1",
            requestId: "req_503",
            error: {
              code: "DEPENDENCY_UNAVAILABLE",
              message: "internal secret trace",
              retryable: true,
            },
          },
          503,
        ),
      );
    const api = new EvaluationRedesignApi(fetcher, "/v1/admin/control", () => "eval-idem-key-9");

    const conflictErr = await api
      .updateCases("suite_refund", {
        expectedContentVersion: 7,
        operations: [{ op: "retire", caseId: "case_refund" }],
      })
      .catch((reason: unknown) => reason);
    expect(isContentVersionConflict(conflictErr)).toBe(true);
    if (isContentVersionConflict(conflictErr)) {
      expect(conflictErr.details.currentContentVersion).toBe(8);
    }

    await expect(
      api.publishRevision("agent_refund", "rev_draft", { expectedGeneration: 3 }),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      retryable: false,
      message: "资源状态或版本已发生变化，请刷新后重试。",
    });

    const confirmErr = await api
      .exportCaseFile("suite_refund", { format: "csv", contentVersion: 7 })
      .catch((reason: unknown) => reason);
    expect(isAttachmentsConfirmConflict(confirmErr)).toBe(true);
    if (isAttachmentsConfirmConflict(confirmErr)) {
      expect(confirmErr.details.affectedCaseCount).toBe(3);
    }

    const exported = await api.exportCaseFile("suite_refund", {
      format: "csv",
      contentVersion: 7,
      attachments: "omit",
    });
    expect(exported.contentVersion).toBe(7);
    expect(exported.nextCursor).toBe("cur_next");
    expect(exported.filename).toBe("suite_refund-v7.csv");

    const unavailable = await api.getSuite("suite_refund").catch((reason: unknown) => reason);
    expect(unavailable).toBeInstanceOf(EvaluationRedesignApiError);
    expect((unavailable as Error).message).not.toContain("secret");
  });

  it("真实后端全部独立评测与门槛路由使用准确路径、方法、头与响应形状", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/content")) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "content-disposition": "attachment",
          },
        });
      }
      return jsonResponse({ version: "v1", requestId: "req_ok", data: { ok: true } });
    });
    let seq = 0;
    const api = new EvaluationRedesignApi(
      fetcher,
      "/v1/admin/control",
      () => `real-idem-key-${++seq}`,
      () => "Bearer hoox_session_admin",
    );

    await api.listSuites({ search: "退款", definitionId: "agent_refund", includeArchived: true });
    await api.createSuite({ name: "核心集", description: "描述" });
    await api.updateSuite("suite_1", { expectedContentVersion: 1, changes: { name: "核心集2" } });
    await api.listCases("suite_1", { contentVersion: 2, limit: 50 });
    await api.listReviewerModels();
    await api.getImportSourceAccess();
    await api.searchImportSources({ origin: "normal", limit: 20 });
    await api.listImportTurns("tenant_1", "thread_1");
    await api.previewImportSource({ tenantId: "tenant_1", runId: "run_1", textOnly: true });
    await api.importSourceCase("suite_1", {
      tenantId: "tenant_1",
      runId: "run_1",
      expectedContentVersion: 2,
    });
    const blob = await api.downloadAttachment("suite_1", "case_1", "copy_1");
    expect(blob.size).toBe(3);
    await api.previewBatch("suite_1", {
      expectedContentVersion: 3,
      targets: [{ definitionId: "agent_1", revisionId: "rev_1" }],
      maxConcurrency: 4,
    });
    await api.launchBatches("suite_1", {
      expectedContentVersion: 3,
      targets: [{ definitionId: "agent_1", revisionId: "rev_1" }],
      maxConcurrency: 4,
    });
    await api.listBatches("suite_1", { status: "completed", limit: 20 });
    await api.getBatch("suite_1", "batch_1");
    await api.cancelBatch("suite_1", "batch_1");
    await api.getMatrix("suite_1", { batchIds: "b1,b2", baselineBatchId: "b1", change: "changed" });
    await api.getBatchCase("suite_1", "batch_1", "case_1");
    await api.getCaseTrajectory("suite_1", "batch_1", "case_1", { attemptId: "att_1", limit: 50 });
    await api.getGates("agent_1");
    await api.replaceGates("agent_1", {
      expectedGeneration: 1,
      rules: [{ suiteId: "suite_1", minimumPassRateBps: 9500, mode: "block" }],
    });
    await api.precheckGates("agent_1", "rev_1");

    const calls = fetcher.mock.calls.map(([url, init]) => ({
      url: String(url),
      method: init?.method ?? "GET",
      idem: new Headers(init?.headers).get("Idempotency-Key"),
      auth: new Headers(init?.headers).get("Authorization"),
    }));
    expect(calls.every((c) => c.auth === "Bearer hoox_session_admin")).toBe(true);
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "/v1/admin/control/evaluation-suites?search=%E9%80%80%E6%AC%BE&definitionId=agent_refund&includeArchived=true",
    });
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "/v1/admin/control/evaluation-suites",
      idem: null,
    });
    expect(calls[2]).toMatchObject({
      method: "PATCH",
      url: "/v1/admin/control/evaluation-suites/suite_1",
    });
    expect(calls[9]).toMatchObject({
      method: "POST",
      url: "/v1/admin/control/evaluation-suites/suite_1/import-case",
    });
    expect(calls[10]).toMatchObject({
      method: "GET",
      url: "/v1/admin/control/evaluation-suites/suite_1/cases/case_1/attachments/copy_1/content",
    });
    expect(calls[11]).toMatchObject({
      method: "POST",
      url: "/v1/admin/control/evaluation-suites/suite_1/batch-preview",
      idem: null,
    });
    expect(calls[12]).toMatchObject({
      method: "POST",
      url: "/v1/admin/control/evaluation-suites/suite_1/batches",
      idem: "real-idem-key-1",
    });
    expect(calls[15]).toMatchObject({
      method: "DELETE",
      url: "/v1/admin/control/evaluation-suites/suite_1/batches/batch_1",
    });
    expect(calls[16]).toMatchObject({
      method: "GET",
      url: "/v1/admin/control/evaluation-suites/suite_1/matrix?batchIds=b1%2Cb2&baselineBatchId=b1&change=changed",
    });
    expect(calls[18]).toMatchObject({
      method: "GET",
      url: "/v1/admin/control/evaluation-suites/suite_1/batches/batch_1/cases/case_1/trajectory?attemptId=att_1&limit=50",
    });
    expect(calls[20]).toMatchObject({
      method: "PUT",
      url: "/v1/admin/control/agent-definitions/agent_1/evaluation-gates",
      idem: "real-idem-key-2",
    });
    expect(calls[21]).toMatchObject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions/agent_1/revisions/rev_1/evaluation-gates",
    });
  });
});
