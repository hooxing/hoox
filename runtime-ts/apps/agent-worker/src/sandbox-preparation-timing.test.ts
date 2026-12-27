import { createHash } from "node:crypto";
import {
  type ExecutionPhaseTiming,
  resourceId,
  resourceVersionId,
  runId,
  tenantId,
  threadId,
  workspaceId,
} from "@hoox/domain";
import type { ResourceFilesystemListEntry } from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { SandboxHandle } from "@hoox/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadSandboxSessionLifecyclePort } from "./ports.js";
import { ProviderSandboxSessionRegistry } from "./production-worker-runtime.js";
import type { ExecutionContext } from "./run-worker-context.js";
import { RunSandboxPreparation } from "./run-worker-sandbox-preparation.js";
import { ManagedResourceFilesystemSnapshotMaterializer } from "./sandbox-resource-filesystem-materializer.js";

const SCOPE: ExecutionScope = Object.freeze({
  tenantId: tenantId("tenant_sandbox_timing"),
  threadId: threadId("thread_sandbox_timing"),
  runId: runId("run_sandbox_timing"),
  rootRunId: runId("run_sandbox_timing"),
  workspaceId: workspaceId("workspace_sandbox_timing"),
});

const SENSITIVE_CANARIES = {
  secretPath: "/resources/secret-folder/confidential-contract.txt",
  secretFilename: "confidential-contract.txt",
  secretBody: "TOP_SECRET_ATTACHMENT_PAYLOAD_CANARY",
  secretSkillName: "internal-pricing-skill",
  secretSkillBody: "SECRET_SKILL_INSTRUCTIONS_CANARY",
  secretEndpoint: "https://private-sandbox-gateway.internal.example/v1/upload",
  secretApiKey: "sk-e2b-secret-canary-987654321",
} as const;

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function createMaterializerFixture(options: { readonly uploadError?: Error } = {}) {
  const attachmentBytes = new TextEncoder().encode(SENSITIVE_CANARIES.secretBody);
  const skillBytes = new TextEncoder().encode(SENSITIVE_CANARIES.secretSkillBody);
  const resourceEntry: ResourceFilesystemListEntry = Object.freeze({
    resourceId: resourceId("res_timing"),
    versionId: resourceVersionId("ver_timing"),
    name: SENSITIVE_CANARIES.secretFilename,
    path: SENSITIVE_CANARIES.secretPath,
    mediaType: "text/plain",
    sizeBytes: attachmentBytes.byteLength,
    versionCreatedAtEpochSeconds: 1,
    object: Object.freeze({
      tenantId: SCOPE.tenantId,
      purpose: "resource" as const,
      sha256: sha256(attachmentBytes),
      size: attachmentBytes.byteLength,
      mediaType: "text/plain",
      incarnationId: "inc_timing",
      physicalObjectKey: "opaque_timing_key",
    }),
  });

  const materializer = new ManagedResourceFilesystemSnapshotMaterializer(
    {
      readAccess: async () => ({ generation: "1", cloudDrive: false, skillCenter: false }),
      currentFiles: {
        listCurrentThreadFiles: async () => [resourceEntry],
      },
      listAgentSkillPackages: async () => [[SENSITIVE_CANARIES.secretSkillName, "1.0.0"]],
      listHiddenSkillKeys: async () => [],
      resources: {
        list: async () => [],
        resolve: async () => undefined,
      },
      history: {
        listRecentDirectories: async () => [],
        listThreadIds: async () => [],
        resolveDirectory: async () => undefined,
        listThreadFiles: async () => [],
        resolveHistoryFile: async () => undefined,
        resolveThreadFile: async () => undefined,
      },
      blobs: {
        getBytes: async () => attachmentBytes,
      } as never,
      skills: {
        listDirectory: async ({ segments }) =>
          segments.join("/") === `${SENSITIVE_CANARIES.secretSkillName}/1.0.0`
            ? [
                {
                  kind: "file" as const,
                  name: "SKILL.md",
                  mediaType: "text/markdown",
                  sizeBytes: skillBytes.byteLength,
                  contentDigest: sha256(skillBytes),
                },
              ]
            : [],
        resolveFile: async () => ({
          source: { kind: "inline" as const, body: skillBytes },
          mediaType: "text/markdown",
          contentDigest: sha256(skillBytes),
          sizeBytes: skillBytes.byteLength,
        }),
      },
      skillContents: {
        read: async () => skillBytes,
      } as never,
    },
    { writeAttempts: 1 },
  );

  let uploadedTotalBytes = 0;
  const sandbox: SandboxHandle = {
    id: "sandbox-timing-1",
    command: async (command) => {
      if (command.includes("'probe'")) return { stdout: "view:1:11\n", stderr: "", exitCode: 0 };
      if (command.includes("'init'")) return { stdout: "-\n", stderr: "", exitCode: 0 };
      if (command.includes("HOOX_RESOURCEFS_PROBE_OK")) {
        return { stdout: "HOOX_RESOURCEFS_PROBE_OK\n", stderr: "", exitCode: 0 };
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    runCode: async () => ({ stdout: [], stderr: [] }),
    readFile: async () => "",
    writeFile: async (_path, content) => {
      if (options.uploadError !== undefined) throw options.uploadError;
      uploadedTotalBytes +=
        typeof content === "string" ? Buffer.byteLength(content, "utf8") : content.byteLength;
    },
    pause: async () => undefined,
    kill: async () => undefined,
  };

  return {
    materializer,
    sandbox,
    getUploadedTotalBytes: () => uploadedTotalBytes,
  };
}

function createExecutionContext(attemptId: string): ExecutionContext {
  return {
    scope: SCOPE,
    attemptId,
    leaseEpoch: 1,
    attemptVersion: 1,
    projectionVersion: 1,
    eventAcceptanceOpen: true,
    adapterRejected: false,
    actualCommittedStage: "running",
    toolStartedGates: new Map(),
  } as unknown as ExecutionContext;
}

function createOperations() {
  return {
    stopPoint: async () => undefined,
    checkFeaturePolicy: async () => undefined,
    applyMutation: async () => ({ outcome: "applied" as const }),
    handleMutationFailure: async () => "failed",
    bestEffortOrphanCleanup: async () => undefined,
    recordWorkspaceMaterialization: async () => undefined,
  };
}

function findPreparationLogs(calls: readonly (readonly unknown[])[]) {
  return calls
    .map((args) => args[0])
    .filter((entry): entry is string => typeof entry === "string")
    .flatMap((raw) => {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return parsed.event === "sandbox_preparation" ? [{ raw, parsed }] : [];
      } catch {
        return [];
      }
    });
}

function assertNoSensitiveCanaries(raw: string) {
  for (const value of Object.values(SENSITIVE_CANARIES)) {
    expect(raw).not.toContain(value);
  }
}

const EXPECTED_NUMERIC_FIELDS = [
  "totalMs",
  "acquireMs",
  "createMs",
  "connectMs",
  "initializeMs",
  "resourceFsMs",
  "resourceProbeMs",
  "workspaceMaterializeMs",
  "historyMs",
  "directoryMs",
  "readMs",
  "uploadMs",
  "commandMs",
  "directoryQueries",
  "files",
  "uploadedBytes",
] as const;

describe("沙箱首次准备分段计时日志", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("冷建成功时输出完整分段耗时与计数，保留原阶段计时且不含敏感内容", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { materializer, sandbox, getUploadedTotalBytes } = createMaterializerFixture();
    const registry = new ProviderSandboxSessionRegistry(
      {
        providerKey: "e2b",
        create: async () => sandbox,
        connect: async () => sandbox,
      } as never,
      "hoox-base",
      3600,
      90_000,
      materializer,
      { initialize: async () => undefined },
    );
    const recordedPhases: ExecutionPhaseTiming[] = [];
    const preparation = new RunSandboxPreparation<string>({
      context: createExecutionContext("attempt_cold_ok"),
      workerId: "worker-timing",
      leaseDurationMs: 30_000,
      threadSandboxSessionReuseEnabled: false,
      historyFilesystemEnabled: true,
      directAttachmentPaths: [],
      signal: new AbortController().signal,
      phaseTiming: { record: (span) => recordedPhases.push(span) },
      sandboxes: registry,
      revisions: {
        materialize: async () => undefined,
        verify: async () => ({ outcome: "verified" as const }),
      } as never,
      operations: createOperations() as never,
    });

    await preparation.ensureReady({ reason: "attachment" });

    const logs = findPreparationLogs(infoSpy.mock.calls);
    expect(logs).toHaveLength(1);
    const first = logs[0];
    if (first === undefined) throw new Error("缺少 sandbox_preparation 日志");
    const { raw, parsed } = first;
    expect(parsed).toMatchObject({
      event: "sandbox_preparation",
      status: "succeeded",
      tenantId: SCOPE.tenantId,
      threadId: SCOPE.threadId,
      runId: SCOPE.runId,
      attemptId: "attempt_cold_ok",
      provider: "e2b",
      source: "cold_create",
      files: 2,
      uploadedBytes: getUploadedTotalBytes(),
    });
    for (const field of EXPECTED_NUMERIC_FIELDS) {
      expect(typeof parsed[field]).toBe("number");
      expect(parsed[field] as number).toBeGreaterThanOrEqual(0);
    }
    expect(parsed.directoryQueries as number).toBeGreaterThan(0);
    expect(parsed.uploadedBytes as number).toBeGreaterThan(0);
    assertNoSensitiveCanaries(raw);

    const prepareSpan = recordedPhases.find((span) => span.phase === "sandbox_prepare");
    expect(prepareSpan).toMatchObject({
      phase: "sandbox_prepare",
      status: "succeeded",
      sandboxSource: "cold_created",
    });
    expect(recordedPhases.map((span) => span.phase)).toEqual(
      expect.arrayContaining([
        "sandbox_create",
        "sandbox_initialize",
        "sandbox_resource_prepare",
        "sandbox_acquire",
        "workspace_materialize",
        "workspace_history_prepare",
        "sandbox_prepare",
      ]),
    );
  });

  it("接回实例成功时标记 reconnect 并记录连接、初始化、ResourceFS 与探测耗时", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { materializer, sandbox } = createMaterializerFixture();
    const registry = new ProviderSandboxSessionRegistry(
      {
        providerKey: "e2b",
        create: async () => sandbox,
        connect: async () => sandbox,
      } as never,
      "hoox-base",
      3600,
      90_000,
      materializer,
      { initialize: async () => undefined },
    );
    const threadSandboxes: ThreadSandboxSessionLifecyclePort = {
      acquire: async (input) => {
        const connected = await registry.connect({
          scope: input.scope,
          registryId: "registry_reconnect",
          providerKey: "e2b",
          providerSandboxId: sandbox.id,
          signal: input.signal,
          requiresResourceFilesystem: input.requiresResourceFilesystem,
          ...(input.phaseTiming === undefined ? {} : { phaseTiming: input.phaseTiming }),
        });
        if (connected.outcome !== "ready") throw new Error("预期接回成功");
        return {
          outcome: "ready",
          source: "paused_resumed",
          session: connected.session,
          lease: {
            schemaVersion: 1,
            sessionId: "thread-session-1",
            generation: 2,
            leaseId: "lease-timing-1",
            leaseToken: "lease-token-timing-1",
            leaseEpoch: 1,
          },
          requiresMaterialization: false,
          resourceFilesystemMounted: true,
        };
      },
      renew: async () => "renewed",
      attestMaterialized: async () => "attested",
      completeTerminalEffect: async () => "settled",
      terminate: async () => "settled",
    };

    const preparation = new RunSandboxPreparation<string>({
      context: createExecutionContext("attempt_reconnect_ok"),
      workerId: "worker-timing",
      leaseDurationMs: 30_000,
      threadSandboxSessionReuseEnabled: true,
      historyFilesystemEnabled: false,
      directAttachmentPaths: [],
      signal: new AbortController().signal,
      sandboxes: registry,
      threadSandboxes,
      revisions: {
        materialize: async () => undefined,
        verify: async () => ({ outcome: "verified" as const }),
      } as never,
      operations: createOperations() as never,
    });

    await preparation.ensureReady({ reason: "attachment" });

    const logs = findPreparationLogs(infoSpy.mock.calls);
    expect(logs).toHaveLength(1);
    const first = logs[0];
    if (first === undefined) throw new Error("缺少 sandbox_preparation 日志");
    const { raw, parsed } = first;
    expect(parsed).toMatchObject({
      event: "sandbox_preparation",
      status: "succeeded",
      tenantId: SCOPE.tenantId,
      threadId: SCOPE.threadId,
      runId: SCOPE.runId,
      attemptId: "attempt_reconnect_ok",
      provider: "e2b",
      source: "reconnect",
      files: 2,
      uploadedBytes: 0,
    });
    for (const field of EXPECTED_NUMERIC_FIELDS) {
      expect(typeof parsed[field]).toBe("number");
      expect(parsed[field] as number).toBeGreaterThanOrEqual(0);
    }
    expect(parsed.directoryQueries as number).toBeGreaterThan(0);
    assertNoSensitiveCanaries(raw);
  });

  it("准备失败时同样输出结构化日志，不泄露路径、正文、地址、密钥或异常细节", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { materializer, sandbox } = createMaterializerFixture({
      uploadError: new Error(
        `upload failed to ${SENSITIVE_CANARIES.secretEndpoint} key=${SENSITIVE_CANARIES.secretApiKey} path=${SENSITIVE_CANARIES.secretPath}`,
      ),
    });
    const registry = new ProviderSandboxSessionRegistry(
      {
        providerKey: "e2b",
        create: async () => sandbox,
        connect: async () => sandbox,
      } as never,
      "hoox-base",
      3600,
      90_000,
      materializer,
      { initialize: async () => undefined },
    );
    const preparation = new RunSandboxPreparation<string>({
      context: createExecutionContext("attempt_cold_failed"),
      workerId: "worker-timing",
      leaseDurationMs: 30_000,
      threadSandboxSessionReuseEnabled: false,
      historyFilesystemEnabled: false,
      directAttachmentPaths: [],
      signal: new AbortController().signal,
      sandboxes: registry,
      revisions: {
        materialize: async () => undefined,
        verify: async () => ({ outcome: "verified" as const }),
      } as never,
      operations: createOperations() as never,
    });

    await expect(preparation.ensureReady({ reason: "attachment" })).rejects.toThrow(
      "Sandbox acquire 失败",
    );

    const logs = findPreparationLogs(infoSpy.mock.calls);
    expect(logs).toHaveLength(1);
    const first = logs[0];
    if (first === undefined) throw new Error("缺少 sandbox_preparation 日志");
    const { raw, parsed } = first;
    expect(parsed).toMatchObject({
      event: "sandbox_preparation",
      status: "failed",
      tenantId: SCOPE.tenantId,
      threadId: SCOPE.threadId,
      runId: SCOPE.runId,
      attemptId: "attempt_cold_failed",
      provider: "e2b",
      source: "cold_create",
      files: 2,
      uploadedBytes: 0,
    });
    for (const field of EXPECTED_NUMERIC_FIELDS) {
      expect(typeof parsed[field]).toBe("number");
      expect(parsed[field] as number).toBeGreaterThanOrEqual(0);
    }
    expect(parsed.directoryQueries as number).toBeGreaterThan(0);
    assertNoSensitiveCanaries(raw);
  });
});
