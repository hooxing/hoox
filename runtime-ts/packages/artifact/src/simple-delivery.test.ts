import type { ExecutionPhaseTiming } from "@hoox/domain";
import { isoTimestamp, runId, sha256Digest, tenantId, threadId, workspaceId } from "@hoox/domain";
import type { StableBlobRef } from "@hoox/persistence/blob";
import type { ConsumedExternalEffectAuthorization, ExecutionScope } from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import { createArtifactExecutionAuthorizationAuthority } from "./authorization.js";
import {
  SimpleArtifactDeliveryService,
  type SimpleDeliveredFileRepositoryPort,
  SimpleDeliveryCleanupResultUnknownError,
  SimpleDeliveryCommitResultUnknownError,
} from "./simple-delivery.js";

const scope: ExecutionScope = {
  tenantId: tenantId("tenant_simple_delivery"),
  threadId: threadId("thread_simple_delivery"),
  runId: runId("run_simple_delivery"),
  rootRunId: runId("run_simple_delivery"),
  workspaceId: workspaceId("workspace_simple_delivery"),
};

describe("SimpleArtifactDeliveryService", () => {
  it("计算二进制身份并只在 Repository 提交 published 事实后成功", async () => {
    let now = 100;
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => now });
    const argsDigest = sha256Digest("a".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: consumed(argsDigest),
    });
    // Sandbox 读取可以超过短 continuation window；发布阶段由 PG execution boundary 重验。
    now = 351;
    let committed: Parameters<SimpleDeliveredFileRepositoryPort["commit"]>[0] | undefined;
    const service = new SimpleArtifactDeliveryService(
      {
        commit: async (input) => {
          committed = input;
          return {
            artifactId: input.ids.artifactId,
            resourceVersionId: input.ids.resourceVersionId,
            name: input.name,
            size: input.persisted.blob.size,
            sha256: sha256Digest(input.persisted.blob.sha256),
            mediaType: input.mediaType,
          };
        },
      },
      {
        persist: async (input) => ({
          referenceId: "reference-simple-delivery",
          blob: stable(input.tenantId, input.sha256, input.body.byteLength, input.mediaType),
        }),
        abandon: async () => "released",
      },
    );
    const phases: ExecutionPhaseTiming[] = [];
    const result = await service.publish({
      phaseTiming: {
        record: (span) => {
          phases.push(span);
        },
      },
      authorization,
      idempotencyKey: "call-simple-delivery",
      toolArgsDigest: argsDigest,
      sourcePath: "report.docx",
      name: "报告.docx",
      body: new Uint8Array([0, 255, 1]),
    });

    expect(phases.map((span) => [span.phase, span.status])).toEqual([
      ["file_upload", "succeeded"],
      ["file_metadata_commit", "succeeded"],
    ]);
    expect(phases.every((span) => span.toolCallId === authorization.callId)).toBe(true);
    expect(result).toMatchObject({
      name: "报告.docx",
      size: 3,
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(committed).toMatchObject({
      idempotencyKey: "call-simple-delivery",
      sourcePath: "report.docx",
      name: "报告.docx",
      persisted: { referenceId: "reference-simple-delivery" },
    });
    expect(committed?.persisted.blob.sha256).toMatch(/^[a-f0-9]{64}$/u);
  });

  it.each([
    [
      "报告.MD",
      "text/markdown; charset=utf-8",
      "686eae23619eb7e1403f7ba3960cb3d1d7e3f1c252e989c45aef48c48f5809c0",
    ],
    [
      "报告.markdown",
      "text/markdown; charset=utf-8",
      "b49318ecb5560743dd29897f7b28e837eab2bba5f09448a98bc8eb3251a4ce52",
    ],
    [
      "输出.log",
      "text/plain; charset=utf-8",
      "6ca593a922cfcaf2123c992eb6432f415952eac73c8dc7658af6163834502221",
    ],
    [
      "统计.tsv",
      "text/tab-separated-values; charset=utf-8",
      "5019bcebd37d706a5987f52137fd3aacb89b5fc29beba64d9c6970dce789163b",
    ],
  ])("发布 %s 时识别文本类型，并保留旧 Blob 的重放身份", async (name, mediaType, legacyDigest) => {
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => 100 });
    const argsDigest = sha256Digest("a".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: consumed(argsDigest),
    });
    const commit = vi.fn<SimpleDeliveredFileRepositoryPort["commit"]>(async (input) => ({
      artifactId: input.ids.artifactId,
      resourceVersionId: input.ids.resourceVersionId,
      name: input.name,
      size: input.persisted.blob.size,
      sha256: sha256Digest(input.persisted.blob.sha256),
      mediaType: input.mediaType,
    }));
    const persist = vi.fn(
      async (input: { tenantId: string; sha256: string; body: Uint8Array; mediaType: string }) => ({
        referenceId: "reference-simple-delivery",
        blob: stable(input.tenantId, input.sha256, input.body.byteLength, input.mediaType),
      }),
    );
    const service = new SimpleArtifactDeliveryService(
      { commit },
      { persist, abandon: async () => "released" },
    );
    const request = {
      authorization,
      idempotencyKey: "call-simple-delivery",
      toolArgsDigest: argsDigest,
      sourcePath: name,
      name,
      body: new TextEncoder().encode("文本交付物"),
    };
    await expect(service.publish(request)).resolves.toMatchObject({ mediaType });
    expect(persist).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mediaType }));
    expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mediaType }));

    const legacy = "application/octet-stream";
    persist.mockImplementationOnce(async (input) => ({
      referenceId: "reference-legacy",
      blob: stable(input.tenantId, input.sha256, input.body.byteLength, legacy),
    }));
    await expect(service.publish(request)).resolves.toMatchObject({ mediaType: legacy });
    expect(commit).toHaveBeenLastCalledWith(
      expect.objectContaining({ mediaType: legacy, commandDigest: legacyDigest }),
    );
  });

  it("Repository 失败时以 guarded release 回收 stable reference，并保留原始发布错误", async () => {
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => 100 });
    const argsDigest = sha256Digest("b".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: consumed(argsDigest),
    });
    const persisted = {
      referenceId: "reference-failed-delivery",
      blob: stable(scope.tenantId, "c".repeat(64), 3, "application/pdf"),
    } as const;
    const abandoned: unknown[] = [];
    const service = new SimpleArtifactDeliveryService(
      { commit: async () => Promise.reject(new Error("DELIVER_FILE_COMMIT_FAILED")) },
      {
        persist: async () => persisted,
        abandon: async (input) => {
          abandoned.push(input);
          return "released";
        },
      },
    );

    const phases: ExecutionPhaseTiming[] = [];
    await expect(
      service.publish({
        phaseTiming: {
          record: (span) => {
            phases.push(span);
            throw new Error("diagnostic failed");
          },
        },
        authorization,
        idempotencyKey: "call-simple-delivery",
        toolArgsDigest: argsDigest,
        sourcePath: "report.pdf",
        name: "report.pdf",
        body: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toThrow("DELIVER_FILE_COMMIT_FAILED");
    expect(phases.map((span) => [span.phase, span.status])).toEqual([
      ["file_upload", "succeeded"],
      ["file_metadata_commit", "failed"],
    ]);
    expect(abandoned).toEqual([
      {
        tenantId: scope.tenantId,
        persisted: expect.objectContaining({ referenceId: persisted.referenceId }),
      },
    ]);
  });

  it("guarded release 或 GC 未收敛时抛恢复哨兵，不把孤儿清理失败吞掉", async () => {
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => 100 });
    const argsDigest = sha256Digest("e".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: consumed(argsDigest),
    });
    const service = new SimpleArtifactDeliveryService(
      { commit: async () => Promise.reject(new Error("DELIVER_FILE_COMMIT_FAILED")) },
      {
        persist: async () => ({
          referenceId: "reference-cleanup-unknown",
          blob: stable(scope.tenantId, "f".repeat(64), 3, "application/pdf"),
        }),
        abandon: async () => Promise.reject(new Error("GC_RESULT_UNKNOWN")),
      },
    );

    await expect(
      service.publish({
        authorization,
        idempotencyKey: "call-simple-delivery",
        toolArgsDigest: argsDigest,
        sourcePath: "report.pdf",
        name: "report.pdf",
        body: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toBeInstanceOf(SimpleDeliveryCleanupResultUnknownError);
  });

  it("COMMIT unknown 即使伴随 cleanup unknown 也保留发布结果未知哨兵", async () => {
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => 100 });
    const argsDigest = sha256Digest("1".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: consumed(argsDigest),
    });
    const service = new SimpleArtifactDeliveryService(
      { commit: async () => Promise.reject(new SimpleDeliveryCommitResultUnknownError()) },
      {
        persist: async () => ({
          referenceId: "reference-commit-unknown",
          blob: stable(scope.tenantId, "2".repeat(64), 3, "application/pdf"),
        }),
        abandon: async () => Promise.reject(new Error("cleanup unavailable")),
      },
    );

    await expect(
      service.publish({
        authorization,
        idempotencyKey: "call-simple-delivery",
        toolArgsDigest: argsDigest,
        sourcePath: "report.pdf",
        name: "report.pdf",
        body: new Uint8Array([1, 2, 3]),
      }),
    ).rejects.toBeInstanceOf(SimpleDeliveryCommitResultUnknownError);
  });

  it("continuation window 在 249ms 仍有效，250ms 与 251ms 均关闭", () => {
    let now = 0;
    const authority = createArtifactExecutionAuthorizationAuthority({ now: () => now });
    const argsDigest = sha256Digest("d".repeat(64));
    const authorization = authority.issuer.issue({
      attemptId: "attempt-simple-delivery",
      consumed: { ...consumed(argsDigest), consumedAtMonotonicMs: 0, maxContinuationDelayMs: 250 },
    });
    const expectation = { toolName: "deliver_file", argsDigest };

    now = 249;
    expect(() => authority.verifier.assert(authorization, expectation)).not.toThrow();
    now = 250;
    expect(() => authority.verifier.assert(authorization, expectation)).toThrow();
    now = 251;
    expect(() => authority.verifier.assert(authorization, expectation)).toThrow();
  });
});

function consumed(
  argsDigest: ReturnType<typeof sha256Digest>,
): ConsumedExternalEffectAuthorization {
  return {
    permit: {
      permitId: "permit-simple-delivery",
      scope,
      runClaimToken: "claim-simple-delivery",
      runClaimEpoch: 1,
      workspaceRootRunId: scope.rootRunId,
      workspaceLeaseEpoch: 1,
      attemptVersion: 1,
      effect: "tool_execution",
      callId: "call-simple-delivery",
      toolName: "deliver_file",
      argsDigest,
      issuedAt: isoTimestamp("2026-07-30T00:00:00.000Z"),
      expiresAt: isoTimestamp("2026-07-30T00:01:00.000Z"),
    },
    consumedAt: isoTimestamp("2026-07-30T00:00:01.000Z"),
    consumedAtMonotonicMs: 100,
    maxContinuationDelayMs: 1_000,
  };
}

function stable(
  tenant: string,
  sha256: string,
  size: number,
  mediaType: string,
): StableBlobRef & { readonly purpose: "resource" } {
  return {
    kind: "stable",
    tenantId: tenant,
    purpose: "resource",
    sha256,
    size,
    mediaType,
    incarnationId: "00000000-0000-4000-8000-000000000077",
    physicalObjectKey: "agent-runtime/stable/resource/simple-delivery",
  };
}
