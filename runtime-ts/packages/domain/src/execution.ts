import { sealEntity, type Entity } from "./entity.js";
import { assertSameTenant, domainInvariant } from "./errors.js";
import {
  isoTimestamp,
  runId,
  tenantId,
  threadId,
  userId,
  type IsoTimestamp,
  type RunId,
  type TenantId,
  type ThreadId,
  type UserId,
} from "./ids.js";
import { assertActiveMembership, type Membership, type Tenant, type User } from "./identity.js";
import { enumValue, recordValue, stringValue } from "./validation.js";

export type ThreadStatus = "active" | "archived";
export const DEFAULT_AGENT_DEFINITION_ID = "agent_default";
interface ThreadData {
  readonly id: ThreadId;
  readonly tenantId: TenantId;
  readonly createdByUserId: UserId;
  readonly agentDefinitionId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}
export type Thread = Entity<"Thread", ThreadData>;

export function createThread(input: {
  readonly id: ThreadId;
  readonly tenant: Tenant;
  readonly user: User;
  readonly membership: Membership;
  readonly title: string;
  readonly now: IsoTimestamp;
}): Thread {
  assertActiveMembership(input.tenant, input.user, input.membership);
  const title = input.title.trim();
  domainInvariant(title.length > 0 && title.length <= 200, "INVALID_ARGUMENT", "任务标题长度无效");
  return sealEntity("Thread", {
    id: input.id,
    tenantId: input.tenant.id,
    createdByUserId: input.user.id,
    agentDefinitionId: DEFAULT_AGENT_DEFINITION_ID,
    title,
    status: "active",
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export function rehydrateThread(
  snapshot: unknown,
  tenant: Tenant,
  user: User,
  membership: Membership,
): Thread {
  // 创建者 Membership 是历史归属证明；退出团队后仍需反序列化团队持有的任务。
  assertSameTenant(tenant.id, membership.tenantId);
  domainInvariant(membership.userId === user.id, "OWNERSHIP_MISMATCH", "任务创建者成员关联无效");
  const raw = recordValue(snapshot, "Thread");
  const restoredTenantId = tenantId(stringValue(raw, "tenantId"));
  assertSameTenant(restoredTenantId, tenant.id);
  const createdByUserId = userId(stringValue(raw, "createdByUserId"));
  domainInvariant(createdByUserId === user.id, "OWNERSHIP_MISMATCH", "任务创建者关联无效");
  const title = stringValue(raw, "title").trim();
  domainInvariant(title.length > 0 && title.length <= 200, "INVALID_ARGUMENT", "任务标题长度无效");
  return sealEntity("Thread", {
    id: threadId(stringValue(raw, "id")),
    tenantId: restoredTenantId,
    createdByUserId,
    agentDefinitionId:
      typeof raw.agentDefinitionId === "string"
        ? raw.agentDefinitionId
        : DEFAULT_AGENT_DEFINITION_ID,
    title,
    status: enumValue(raw, "status", ["active", "archived"] as const),
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
    updatedAt: isoTimestamp(stringValue(raw, "updatedAt")),
  });
}

export function renameThread(thread: Thread, rawTitle: string, now: IsoTimestamp): Thread {
  domainInvariant(thread.status === "active", "INVALID_STATE_TRANSITION", "已归档任务不能改名");
  const title = rawTitle.trim();
  domainInvariant(title.length > 0 && title.length <= 200, "INVALID_ARGUMENT", "任务标题长度无效");
  return sealEntity("Thread", { ...thread, title, updatedAt: now });
}

export function archiveThread(thread: Thread, now: IsoTimestamp): Thread {
  domainInvariant(thread.status === "active", "INVALID_STATE_TRANSITION", "任务已经归档");
  return sealEntity("Thread", { ...thread, status: "archived" as const, updatedAt: now });
}

export type RunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
interface RunData {
  readonly id: RunId;
  readonly tenantId: TenantId;
  readonly threadId: ThreadId;
  readonly status: RunStatus;
  readonly createdAt: IsoTimestamp;
  readonly updatedAt: IsoTimestamp;
}
export type Run = Entity<"Run", RunData>;

export function createRun(input: {
  readonly id: RunId;
  readonly thread: Thread;
  readonly now: IsoTimestamp;
}): Run {
  domainInvariant(
    input.thread.status === "active",
    "INVALID_STATE_TRANSITION",
    "不能在已归档任务中创建运行",
  );
  // tenantId 只能从 Thread 派生，调用方没有传入并伪造所有权的机会。
  return sealEntity("Run", {
    id: input.id,
    tenantId: input.thread.tenantId,
    threadId: input.thread.id,
    status: "queued",
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export function rehydrateRun(snapshot: unknown, thread: Thread): Run {
  const raw = recordValue(snapshot, "Run");
  const restoredTenantId = tenantId(stringValue(raw, "tenantId"));
  assertSameTenant(restoredTenantId, thread.tenantId);
  const restoredThreadId = threadId(stringValue(raw, "threadId"));
  domainInvariant(restoredThreadId === thread.id, "OWNERSHIP_MISMATCH", "运行任务关联无效");
  return sealEntity("Run", {
    id: runId(stringValue(raw, "id")),
    tenantId: restoredTenantId,
    threadId: restoredThreadId,
    status: enumValue(raw, "status", [
      "queued",
      "running",
      "waiting",
      "succeeded",
      "failed",
      "cancelled",
    ] as const),
    createdAt: isoTimestamp(stringValue(raw, "createdAt")),
    updatedAt: isoTimestamp(stringValue(raw, "updatedAt")),
  });
}

const runTransitions: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["running", "cancelled"],
  running: ["waiting", "succeeded", "failed", "cancelled"],
  waiting: ["running", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export function transitionRun(run: Run, target: RunStatus, now: IsoTimestamp): Run {
  domainInvariant(
    runTransitions[run.status].includes(target),
    "INVALID_STATE_TRANSITION",
    "运行状态转换不被允许",
  );
  return sealEntity("Run", { ...run, status: target, updatedAt: now });
}
