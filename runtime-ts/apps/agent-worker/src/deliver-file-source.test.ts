import { runId, tenantId, threadId, workspaceId } from "@hoox/domain";
import type { SandboxHandle } from "@hoox/sandbox";
import type { DeliverFileSessionBinding } from "@hoox/tool-router";
import type { SandboxWorkspacePort } from "@hoox/workspace";
import { describe, expect, it, vi } from "vitest";
import { SandboxDeliverFileSource } from "./deliver-file-source.js";

const binding: DeliverFileSessionBinding = {
  scope: {
    tenantId: tenantId("tenant_deliver_src"),
    threadId: threadId("thread_deliver_src"),
    runId: runId("run_deliver_src"),
    rootRunId: runId("run_deliver_src"),
    workspaceId: workspaceId("workspace_deliver_src"),
  },
  attemptId: "attempt-deliver-src",
  sandbox: {
    registryId: "registry-deliver-src",
    providerKey: "e2b",
    providerSandboxId: "sandbox-deliver-src",
    mode: "created",
    sandbox: {} as SandboxHandle,
  },
};

describe("SandboxDeliverFileSource", () => {
  it("优先使用单次 inspectAndReadRegularFile，避免 stat 与 read 两次远端往返", async () => {
    const inspectAndReadRegularFile = vi.fn<
      NonNullable<SandboxWorkspacePort["inspectAndReadRegularFile"]>
    >(async () => ({
      status: "regular" as const,
      bytes: new Uint8Array([1, 2, 3, 4]),
    }));
    const inspectRegularFile = vi.fn<SandboxWorkspacePort["inspectRegularFile"]>();
    const source = new SandboxDeliverFileSource(
      async () =>
        ({
          currentSession: async () => ({ sessionId: "sandbox-deliver-src", generation: 1 }),
          inspectAndReadRegularFile,
          inspectRegularFile,
        }) as unknown as SandboxWorkspacePort,
      16,
    );

    const result = await source.read({
      binding,
      absolutePath: "/workspace/reports/final.pdf",
    });

    expect(result).toEqual({
      outcome: "found",
      relativePath: "reports/final.pdf",
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(inspectAndReadRegularFile).toHaveBeenCalledTimes(1);
    expect(inspectRegularFile).not.toHaveBeenCalled();
  });

  it("在单次路径下保留 missing、unsafe、超限与 session 失配分类", async () => {
    const cases = [
      {
        sessionId: "sandbox-other",
        inspected: { status: "regular" as const, bytes: new Uint8Array([1]) },
        expected: { outcome: "unavailable" },
      },
      {
        sessionId: "sandbox-deliver-src",
        inspected: { status: "missing" as const },
        expected: { outcome: "not_found" },
      },
      {
        sessionId: "sandbox-deliver-src",
        inspected: { status: "unsafe" as const, kind: "symlink" as const },
        expected: { outcome: "not_regular" },
      },
      {
        sessionId: "sandbox-deliver-src",
        inspected: { status: "regular" as const, bytes: new Uint8Array(17) },
        expected: { outcome: "too_large" },
      },
    ];
    for (const item of cases) {
      const source = new SandboxDeliverFileSource(
        async () =>
          ({
            currentSession: async () => ({ sessionId: item.sessionId, generation: 1 }),
            inspectAndReadRegularFile: async () => item.inspected,
          }) as unknown as SandboxWorkspacePort,
        16,
      );
      await expect(
        source.read({ binding, absolutePath: "/workspace/reports/final.pdf" }),
      ).resolves.toEqual(item.expected);
    }
  });

  it("Workspace 未实现 inspectAndReadRegularFile 时平滑回退 inspectRegularFile", async () => {
    const inspectRegularFile = vi.fn<SandboxWorkspacePort["inspectRegularFile"]>(async () => ({
      status: "regular" as const,
      body: (async function* () {
        yield new Uint8Array([7, 8]);
      })(),
    }));
    const source = new SandboxDeliverFileSource(
      async () =>
        ({
          currentSession: async () => ({ sessionId: "sandbox-deliver-src", generation: 1 }),
          inspectRegularFile,
        }) as unknown as SandboxWorkspacePort,
      16,
    );

    await expect(
      source.read({ binding, absolutePath: "/workspace/reports/fallback.bin" }),
    ).resolves.toEqual({
      outcome: "found",
      relativePath: "reports/fallback.bin",
      body: new Uint8Array([7, 8]),
    });
    expect(inspectRegularFile).toHaveBeenCalledTimes(1);
  });
});
