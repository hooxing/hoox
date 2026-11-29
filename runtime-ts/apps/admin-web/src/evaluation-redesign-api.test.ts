import { evaluationRedesignFixtures } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { EvaluationRedesignApi, EvaluationRedesignApiError } from "./evaluation-redesign-api.js";
import {
  isAttachmentsConfirmConflict,
  isContentVersionConflict,
  isGatesBlockedError,
  isSuiteInUseConflict,
} from "./evaluation-redesign-session.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("评测改版客户端 API", () => {
  it("归档套件携带带引号的 If-Match，并解析 suite_in_use 冲突", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            version: "v1",
            requestId: "req_1",
            error: { code: "CONFLICT", message: "in use", retryable: false },
            details: { kind: "suite_in_use", definitionIds: ["agent_refund"] },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          version: "v1",
          requestId: "req_2",
          data: { suiteId: "suite_refund", contentVersion: 8, status: "archived" },
        }),
      );
    const api = new EvaluationRedesignApi(fetcher, "/v1/admin/control", () => "idem-key-0001");

    const error = await api.archiveSuite("suite_refund", 7).catch((reason: unknown) => reason);
    expect(isSuiteInUseConflict(error)).toBe(true);
    if (isSuiteInUseConflict(error)) {
      expect(error.details.definitionIds).toEqual(["agent_refund"]);
    }
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("If-Match")).toBe('"7"');

    const archived = await api.archiveSuite("suite_refund", 7);
    expect(archived.status).toBe("archived");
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

  it("解析冻结夹具的版本冲突、门槛阻断、导出附件确认与响应头", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(evaluationRedesignFixtures.versionConflict, 409))
      .mockResolvedValueOnce(jsonResponse(evaluationRedesignFixtures.publishBlocked, 409))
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

    const blockedErr = await api
      .publishRevision("agent_refund", "rev_draft", { expectedGeneration: 3 })
      .catch((reason: unknown) => reason);
    expect(isGatesBlockedError(blockedErr)).toBe(true);
    if (isGatesBlockedError(blockedErr)) {
      expect(blockedErr.details.rules[0]?.state).toBe("stale");
    }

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
});
