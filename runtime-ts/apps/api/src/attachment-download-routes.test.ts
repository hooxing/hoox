import {
  createPersonalTenant,
  createUser,
  isoTimestamp,
  membershipId,
  resourceId,
  resourceVersionId,
  runId,
  tenantId,
  threadId,
  userId,
} from "@hoox/domain";
import type { BlobStore } from "@hoox/persistence/blob";
import type { RunExperienceReadPort } from "@hoox/persistence/postgres";
import { HistoryFileLibraryService, type ResourceFilesystemFile } from "@hoox/resource";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerHttpMiddleware } from "./http-middleware.js";
import { registerArtifactRoutes } from "./routes/artifacts.js";
import { registerHistoryFileRoutes } from "./routes/history-files.js";
import { registerResourceUploadRoutes } from "./routes/resource-uploads.js";

const downloads = [
  "/v1/threads/thread_1/runs/run_1/artifacts/artifact_1/download",
  "/v1/me/history-files/resource_1/versions/version_1/download",
  "/v1/resources/resource_1/versions/version_1/download",
];

function fixture(name: string) {
  const app = Fastify({
    ajv: {
      onCreate: (ajv) => {
        ajv.addFormat("hoox-iso-utc-timestamp-v1", true);
      },
    },
    serializerOpts: { ajv: { formats: { "hoox-iso-utc-timestamp-v1": true } } },
  });
  registerHttpMiddleware(app);
  const time = isoTimestamp("2026-12-04T00:00:00.000Z");
  const tenant = tenantId("tenant_1");
  const user = createUser(userId("user_1"), time);
  const personal = createPersonalTenant({
    id: tenant,
    ownerMembershipId: membershipId("membership_1"),
    owner: user,
    createdAt: time,
  });
  const authenticate = async () => ({
    scope: { tenantId: tenant, userId: user.id },
    principal: { userId: user.id },
    tenant: { user, tenant: personal.tenant, membership: personal.ownerMembership },
  });
  const run = {
    id: runId("run_1"),
    tenantId: tenant,
    threadId: threadId("thread_1"),
    status: "succeeded" as const,
    createdAt: time,
    updatedAt: time,
  };
  const file: ResourceFilesystemFile = {
    resourceId: resourceId("resource_1"),
    versionId: resourceVersionId("version_1"),
    name,
    path: "/resources/file",
    mediaType: "image/png",
    sizeBytes: 1,
    object: {
      tenantId: tenant,
      purpose: "resource",
      sha256: "a".repeat(64),
      size: 1,
      mediaType: "image/png",
      incarnationId: "00000000-0000-4000-8000-000000000001",
      physicalObjectKey: "stable/file",
    },
  };
  const presignDownload = vi.fn<BlobStore["presignDownload"]>(
    async () => "https://objects.example.test/signed",
  );
  const blobs: BlobStore = {
    putStaging: vi.fn(),
    promote: vi.fn(),
    head: vi.fn(),
    read: vi.fn(),
    getBytes: vi.fn(),
    deleteStaging: vi.fn(),
    presignDownload,
  };
  const experience: RunExperienceReadPort = {
    listArtifacts: vi.fn(),
    listEvents: vi.fn(),
    getArtifact: async () => ({
      outcome: "found",
      artifact: {
        ...run,
        runId: run.id,
        id: "artifact_1",
        resourceVersionId: file.versionId,
        authorizationRevision: "1",
        name,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
        blob: { kind: "stable", ...file.object },
      },
    }),
  };
  const historyFiles = new HistoryFileLibraryService({
    listTaskPage: vi.fn(),
    resolveLibraryFile: async () => ({
      ...file,
      name: "原始名称.png",
      threadId: run.threadId,
      taskName: "附件任务",
      entryName: name,
      attachedAt: time,
    }),
  });
  registerArtifactRoutes(app, { experience, blobs }, { getRun: async () => run }, authenticate);
  registerHistoryFileRoutes(app, { blobs, historyFiles }, authenticate, authenticate);
  registerResourceUploadRoutes(app, undefined, authenticate, {
    catalog: { list: vi.fn(), resolve: async () => file },
    blobs,
  });
  return { app, presignDownload };
}

it.each(downloads)("下载向签名器传递统一的附件名：%s", async (url) => {
  const { app, presignDownload } = fixture("ＮＵＬ.png");
  try {
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(presignDownload).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ delivery: "artifact-download", downloadName: "_NUL.png" }),
    );
  } finally {
    await app.close();
  }
});

it.each(downloads)("不安全的附件名返回 503，不签发下载地址：%s", async (url) => {
  const { app, presignDownload } = fixture("报告\u202E.png");
  try {
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: "DEPENDENCY_UNAVAILABLE" } });
    expect(presignDownload).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
