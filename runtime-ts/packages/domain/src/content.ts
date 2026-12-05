import { type Entity, sealEntity } from "./entity.js";
import { assertSameTenant, domainInvariant } from "./errors.js";
import type { Run, Thread } from "./execution.js";
import {
  type IsoTimestamp,
  isoTimestamp,
  type ResourceId,
  type ResourceVersionId,
  type RunId,
  resourceId,
  resourceVersionId,
  runId,
  type Sha256Digest,
  sha256Digest,
  type TenantId,
  type ThreadId,
  tenantId,
  threadId,
  type WorkspaceId,
  type WorkspaceRevisionId,
  workspaceId,
  workspaceRevisionId,
} from "./ids.js";
import {
  enumValue,
  integerValue,
  optionalStringValue,
  recordValue,
  stringValue,
} from "./validation.js";

export interface WorkspaceWriterLease {
  readonly rootRunId: RunId;
  readonly epoch: number;
  readonly expiresAt: IsoTimestamp;
}

interface WorkspaceData {
  readonly id: WorkspaceId;
  readonly tenantId: TenantId;
  readonly threadId: ThreadId;
  readonly currentRevisionNumber: number;
  readonly currentRevisionId?: WorkspaceRevisionId;
  readonly leaseEpoch: number;
  readonly writerLease?: WorkspaceWriterLease;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}
export type Workspace = Entity<"Workspace", WorkspaceData>;

interface WorkspaceRevisionData {
  readonly id: WorkspaceRevisionId;
  readonly workspaceId: WorkspaceId;
  readonly tenantId: TenantId;
  readonly threadId: ThreadId;
  readonly revisionNumber: number;
  readonly parentRevisionId?: WorkspaceRevisionId;
  readonly createdByRunId: RunId;
  readonly leaseEpoch: number;
  readonly objectKey: string;
  readonly digest: Sha256Digest;
  readonly createdAt: IsoTimestamp;
}
export type WorkspaceRevision = Entity<"WorkspaceRevision", WorkspaceRevisionData>;

export interface WorkspaceRevisionCommit {
  readonly expectedCurrentRevisionNumber: number;
  readonly expectedLeaseEpoch: number;
  readonly workspace: Workspace;
  readonly revision: WorkspaceRevision;
}

export function createWorkspace(input: {
  readonly id: WorkspaceId;
  readonly thread: Thread;
  readonly now: IsoTimestamp;
}): Workspace {
  domainInvariant(
    input.thread.status === "active",
    "INVALID_STATE_TRANSITION",
    "不能为已归档任务创建工作区",
  );
  return sealEntity("Workspace", {
    id: input.id,
    tenantId: input.thread.tenantId,
    threadId: input.thread.id,
    currentRevisionNumber: 0,
    leaseEpoch: 0,
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export function rehydrateWorkspace(snapshot: unknown, thread: Thread, writerRun?: Run): Workspace {
  const raw = recordValue(snapshot, "Workspace");
  const restoredTenantId = tenantId(stringValue(raw, "tenantId"));
  assertSameTenant(restoredTenantId, thread.tenantId);
  const restoredThreadId = threadId(stringValue(raw, "threadId"));
  domainInvariant(restoredThreadId === thread.id, "OWNERSHIP_MISMATCH", "工作区任务关联无效");
  const currentRevisionNumber = integerValue(raw, "currentRevisionNumber");
  const leaseEpoch = integerValue(raw, "leaseEpoch");
  domainInvariant(
    currentRevisionNumber >= 0 && leaseEpoch >= 0,
    "INVALID_ARGUMENT",
    "工作区版本无效",
  );
  const currentRevision = optionalStringValue(raw, "currentRevisionId");
  domainInvariant(
    (currentRevisionNumber === 0) === (currentRevision === undefined),
    "INVALID_ARGUMENT",
    "工作区当前版本关联无效",
  );
  const writerRaw = raw.writerLease;
  let writerLease: WorkspaceWriterLease | undefined;
  if (writerRaw !== undefined) {
    domainInvariant(writerRun !== undefined, "INVALID_ARGUMENT", "恢复写租约时缺少关联运行");
    const writer = recordValue(writerRaw, "WorkspaceWriterLease");
    const rootRunId = runId(stringValue(writer, "rootRunId"));
    domainInvariant(rootRunId === writerRun.id, "OWNERSHIP_MISMATCH", "写租约运行关联无效");
    assertSameTenant(writerRun.tenantId, restoredTenantId);
    domainInvariant(
      writerRun.threadId === restoredThreadId,
      "OWNERSHIP_MISMATCH",
      "写租约任务关联无效",
    );
    const epoch = integerValue(writer, "epoch");
    domainInvariant(epoch === leaseEpoch && epoch > 0, "INVALID_ARGUMENT", "写租约 epoch 无效");
    writerLease = Object.freeze({
      rootRunId,
      epoch,
      expiresAt: isoTimestamp(stringValue(writer, "expiresAt")),
    });
  }
  return sealEntity("Workspace", {
    id: workspaceId(stringValue(raw, "id")),
    tenantId: restoredTenantId,
    threadId: restoredThreadId,
    currentRevisionNumber,
    ...(currentRevision === undefined
      ? {}
      : { currentRevisionId: workspaceRevisionId(currentRevision) }),
    leaseEpoch,
    ...(writerLease === undefined ? {} : { writerLease }),
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
    updatedAt: isoTimestamp(stringValue(raw, "updatedAt")),
  });
}

/**
 * 从持久化快照恢复 WorkspaceRevision。它只复验快照与已恢复 Workspace 的关联，
 * 不重新判定写入授权；版本提交的授权由持久层条件写（lease epoch、rootRunId、数据库时钟）负责。
 */
export function rehydrateWorkspaceRevision(
  snapshot: unknown,
  workspace: Workspace,
): WorkspaceRevision {
  const raw = recordValue(snapshot, "WorkspaceRevision");
  assertSameTenant(tenantId(stringValue(raw, "tenantId")), workspace.tenantId);
  domainInvariant(
    workspaceId(stringValue(raw, "workspaceId")) === workspace.id,
    "OWNERSHIP_MISMATCH",
    "工作区版本关联无效",
  );
  domainInvariant(
    threadId(stringValue(raw, "threadId")) === workspace.threadId,
    "OWNERSHIP_MISMATCH",
    "工作区版本任务关联无效",
  );
  const revisionId = workspaceRevisionId(stringValue(raw, "id"));
  const revisionNumber = integerValue(raw, "revisionNumber");
  domainInvariant(
    revisionNumber > 0 &&
      revisionNumber === workspace.currentRevisionNumber &&
      workspace.currentRevisionId === revisionId,
    "OWNERSHIP_MISMATCH",
    "工作区当前版本关联无效",
  );
  const parent = optionalStringValue(raw, "parentRevisionId");
  domainInvariant(
    (revisionNumber === 1) === (parent === undefined),
    "INVALID_ARGUMENT",
    "工作区父版本关联无效",
  );
  const objectKey = stringValue(raw, "objectKey");
  domainInvariant(objectKey.trim().length > 0, "INVALID_ARGUMENT", "对象存储键不能为空");
  const leaseEpoch = integerValue(raw, "leaseEpoch");
  domainInvariant(leaseEpoch > 0, "INVALID_ARGUMENT", "工作区版本租约 epoch 无效");
  return sealEntity("WorkspaceRevision", {
    id: revisionId,
    workspaceId: workspace.id,
    tenantId: workspace.tenantId,
    threadId: workspace.threadId,
    revisionNumber,
    ...(parent === undefined ? {} : { parentRevisionId: workspaceRevisionId(parent) }),
    createdByRunId: runId(stringValue(raw, "createdByRunId")),
    leaseEpoch,
    objectKey,
    digest: sha256Digest(stringValue(raw, "digest")),
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
  });
}

export type ResourceOrigin = "upload" | "file_source" | "promoted_workspace" | "artifact";
interface ResourceData {
  readonly id: ResourceId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly origin: ResourceOrigin;
  readonly latestVersionNumber: number;
  readonly latestVersionId?: ResourceVersionId;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}
export type Resource = Entity<"Resource", ResourceData>;

interface ResourceVersionData {
  readonly id: ResourceVersionId;
  readonly resourceId: ResourceId;
  readonly tenantId: TenantId;
  readonly versionNumber: number;
  readonly parentVersionId?: ResourceVersionId;
  readonly objectKey: string;
  readonly digest: Sha256Digest;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly createdAt: IsoTimestamp;
}
export type ResourceVersion = Entity<"ResourceVersion", ResourceVersionData>;

export function createResource(input: {
  readonly id: ResourceId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly origin: ResourceOrigin;
  readonly now: IsoTimestamp;
}): Resource {
  const name = input.name.trim();
  domainInvariant(name.length > 0 && name.length <= 255, "INVALID_ARGUMENT", "资源名称长度无效");
  return sealEntity("Resource", {
    id: input.id,
    tenantId: input.tenantId,
    name,
    origin: input.origin,
    latestVersionNumber: 0,
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export function appendResourceVersion(input: {
  readonly resource: Resource;
  readonly tenantId: TenantId;
  readonly versionId: ResourceVersionId;
  readonly expectedLatestVersionNumber: number;
  readonly objectKey: string;
  readonly digest: Sha256Digest;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly now: IsoTimestamp;
}): { readonly resource: Resource; readonly version: ResourceVersion } {
  assertSameTenant(input.resource.tenantId, input.tenantId);
  domainInvariant(
    input.expectedLatestVersionNumber === input.resource.latestVersionNumber,
    "VERSION_CONFLICT",
    "资源版本已经变化",
  );
  domainInvariant(input.objectKey.trim().length > 0, "INVALID_ARGUMENT", "对象存储键不能为空");
  domainInvariant(input.mediaType.trim().length > 0, "INVALID_ARGUMENT", "媒体类型不能为空");
  domainInvariant(
    Number.isSafeInteger(input.sizeBytes) && input.sizeBytes >= 0,
    "INVALID_ARGUMENT",
    "资源大小无效",
  );
  const version = sealEntity("ResourceVersion", {
    id: input.versionId,
    resourceId: input.resource.id,
    tenantId: input.resource.tenantId,
    versionNumber: input.resource.latestVersionNumber + 1,
    ...(input.resource.latestVersionId === undefined
      ? {}
      : { parentVersionId: input.resource.latestVersionId }),
    objectKey: input.objectKey,
    digest: input.digest,
    mediaType: input.mediaType,
    sizeBytes: input.sizeBytes,
    createdAt: input.now,
  });
  const resource = sealEntity("Resource", {
    ...input.resource,
    latestVersionNumber: version.versionNumber,
    latestVersionId: version.id,
    updatedAt: input.now,
  });
  return Object.freeze({ resource, version });
}

export function rehydrateResource(snapshot: unknown, expectedTenantId: TenantId): Resource {
  const raw = recordValue(snapshot, "Resource");
  const restoredTenantId = tenantId(stringValue(raw, "tenantId"));
  assertSameTenant(restoredTenantId, expectedTenantId);
  const name = stringValue(raw, "name").trim();
  const latestVersionNumber = integerValue(raw, "latestVersionNumber");
  domainInvariant(name.length > 0 && name.length <= 255, "INVALID_ARGUMENT", "资源名称长度无效");
  domainInvariant(latestVersionNumber >= 0, "INVALID_ARGUMENT", "资源版本序号无效");
  const latest = optionalStringValue(raw, "latestVersionId");
  domainInvariant(
    (latest === undefined) === (latestVersionNumber === 0),
    "INVALID_ARGUMENT",
    "资源最新版本关联无效",
  );
  return sealEntity("Resource", {
    id: resourceId(stringValue(raw, "id")),
    tenantId: restoredTenantId,
    name,
    origin: enumValue(raw, "origin", [
      "upload",
      "file_source",
      "promoted_workspace",
      "artifact",
    ] as const),
    latestVersionNumber,
    ...(latest === undefined ? {} : { latestVersionId: resourceVersionId(latest) }),
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
    updatedAt: isoTimestamp(stringValue(raw, "updatedAt")),
  });
}

export function rehydrateResourceVersion(snapshot: unknown, resource: Resource): ResourceVersion {
  const raw = recordValue(snapshot, "ResourceVersion");
  const restoredResourceId = resourceId(stringValue(raw, "resourceId"));
  domainInvariant(restoredResourceId === resource.id, "OWNERSHIP_MISMATCH", "资源版本关联无效");
  const restoredTenantId = tenantId(stringValue(raw, "tenantId"));
  assertSameTenant(restoredTenantId, resource.tenantId);
  const versionNumber = integerValue(raw, "versionNumber");
  const sizeBytes = integerValue(raw, "sizeBytes");
  domainInvariant(versionNumber > 0 && sizeBytes >= 0, "INVALID_ARGUMENT", "资源版本字段无效");
  domainInvariant(
    versionNumber <= resource.latestVersionNumber,
    "INVALID_ARGUMENT",
    "资源版本超出聚合当前版本",
  );
  const restoredVersionId = resourceVersionId(stringValue(raw, "id"));
  if (versionNumber === resource.latestVersionNumber) {
    domainInvariant(
      resource.latestVersionId === restoredVersionId,
      "OWNERSHIP_MISMATCH",
      "资源最新版本关联无效",
    );
  }
  const parent = optionalStringValue(raw, "parentVersionId");
  domainInvariant(
    (versionNumber === 1) === (parent === undefined),
    "INVALID_ARGUMENT",
    "资源父版本关联无效",
  );
  const objectKey = stringValue(raw, "objectKey");
  const mediaType = stringValue(raw, "mediaType");
  domainInvariant(objectKey.trim().length > 0, "INVALID_ARGUMENT", "对象存储键不能为空");
  domainInvariant(mediaType.trim().length > 0, "INVALID_ARGUMENT", "媒体类型不能为空");
  return sealEntity("ResourceVersion", {
    id: restoredVersionId,
    resourceId: restoredResourceId,
    tenantId: restoredTenantId,
    versionNumber,
    ...(parent === undefined ? {} : { parentVersionId: resourceVersionId(parent) }),
    objectKey,
    digest: sha256Digest(stringValue(raw, "digest")),
    mediaType,
    sizeBytes,
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
  });
}
