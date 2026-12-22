import { resourceId, resourceVersionId, tenantId } from "@hoox/domain";
import type { BlobStore } from "@hoox/persistence/blob";
import {
  createResourceFilesystemCapabilityCodec,
  type ScopedResourceVolumeAccess,
} from "@hoox/resource";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { registerResourceFilesystemHttp } from "./resource-filesystem-http.js";

it("E2B 出站授权限当前投影，历史保留快照路径，撤销与到期后失败关闭", async () => {
  const tenant = tenantId("tenant-egress");
  const thread = "thread-egress";
  const source = {
    name: "资源.txt",
    mediaType: "text/plain",
    path: "/resources/resource-egress/version-egress/资源.txt",
    resourceId: resourceId("resource-egress"),
    versionId: resourceVersionId("version-egress"),
    sizeBytes: 6,
    object: {
      tenantId: tenant,
      purpose: "resource" as const,
      sha256: "a".repeat(64),
      size: 6,
      mediaType: "text/plain",
      incarnationId: "incarnation-egress",
      physicalObjectKey: "test-resource",
    },
  };
  const archived = {
    ...source,
    entryName: "历史文件.txt",
    directoryName: "旧任务",
    threadId: thread,
  };
  let time = 1_000;
  let access: (ScopedResourceVolumeAccess & { skillCenter: boolean }) | undefined = {
    tenantId: tenant,
    threadId: thread,
    cloudDrive: true,
    skillCenter: false,
    historyEnabled: true,
  };
  const authority = createResourceFilesystemCapabilityCodec({
    secret: "cube-fixture-signing-key-minimum-32-bytes",
    egressSecret: "egress-fixture-signing-key-32-bytes",
    now: () => time,
  });
  const name = `rfs4-${"b".repeat(64)}`;
  const token = authority.issueE2BEgress({ name });
  const getBytes = vi.fn(async () => new TextEncoder().encode("abcdef"));
  const list = vi.fn(async (_input: { readonly tenantId: typeof tenant }) => [source]);
  const resolve = vi.fn(async ({ tenantId }: { readonly tenantId: typeof tenant }) =>
    tenantId === tenant ? source : undefined,
  );
  const directory = {
    threadId: thread,
    name: archived.directoryName,
    createdAt: "2026-01-01",
    lastFileAt: "2026-01-01",
    fileCount: 1,
  };
  const app = Fastify();
  registerResourceFilesystemHttp(app, {
    capabilities: authority,
    scopedVolume: {
      resolve: async () => undefined,
      resolveE2BEgress: async (candidate) => (candidate === name ? access : undefined),
    },
    catalog: { list, resolve },
    currentFiles: {
      listCurrentThreadFiles: async () => [],
      resolveCurrentThreadFile: async () => undefined,
    },
    blobs: { getBytes } as unknown as BlobStore,
    history: {
      listRecentDirectories: async () => [directory],
      resolveDirectory: async () => directory,
      listThreadIds: async () => [thread],
      listThreadFiles: async () => [archived],
      resolveHistoryFile: async ({ entryName }) =>
        entryName === archived.entryName ? archived : undefined,
      resolveThreadFile: async () => undefined,
    },
  });
  const request = (path: string, method: "GET" | "HEAD" | "PROPFIND" = "GET") =>
    app.inject({
      method: method as "GET" | "HEAD",
      url: `/v1/resource-filesystem${path}`,
      headers: { authorization: `Bearer ${token}`, depth: "1" },
    });
  const resourcePath = `/${source.resourceId}/${source.versionId}/${encodeURIComponent(source.name)}`;
  const historyPath = `/history/${encodeURIComponent(archived.directoryName)}`;
  const entry = encodeURIComponent(archived.entryName);
  try {
    expect((await request(resourcePath, "PROPFIND")).statusCode).toBe(207);
    expect(
      (await request(`/${source.resourceId}/${source.versionId}`, "PROPFIND")).statusCode,
    ).toBe(207);
    expect(list).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenNthCalledWith(2, {
      tenantId: tenant,
      resourceId: source.resourceId,
      versionId: source.versionId,
    });
    expect((await request(`/${source.resourceId}`, "PROPFIND")).statusCode).toBe(207);
    expect(list).toHaveBeenCalledExactlyOnceWith({
      tenantId: tenant,
      resourceId: source.resourceId,
    });
    const listing = await request(historyPath, "PROPFIND");
    expect(listing.statusCode).toBe(207);
    expect(listing.body).toContain(`${historyPath}/${entry}`);
    expect((await request(`${historyPath}/${entry}`)).body).toBe("abcdef");
    expect((await request(`${historyPath}/files/${entry}`)).statusCode).toBe(404);
    expect((await request(`/.thread-files/${thread}/files/a.txt`)).statusCode).toBe(404);
    expect((await request("/skills/key/1.0.0/SKILL.md")).statusCode).toBe(403);
    const active = access;
    access = undefined;
    expect((await request(resourcePath)).statusCode).toBe(403);
    access = active;
    time += 120_000;
    expect((await request(resourcePath)).statusCode).toBe(401);
    expect(getBytes).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});
