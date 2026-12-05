import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  appendResourceVersion,
  archiveThread,
  createPersonalTenant,
  createResource,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  DomainError,
  type DomainErrorCode,
  isoTimestamp,
  membershipId,
  type Run,
  type RunStatus,
  rehydrateResource,
  rehydrateRun,
  rehydrateWorkspace,
  rehydrateWorkspaceRevision,
  resourceId,
  resourceVersionId,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  transitionRun,
  userId,
  workspaceId,
} from "../../runtime-ts/packages/domain/src/index.js";

const now = isoTimestamp("2026-07-26T00:00:00.000Z");
const later = isoTimestamp("2026-07-26T00:01:00.000Z");
const leaseExpiry = isoTimestamp("2026-07-26T01:00:00.000Z");
const digest = sha256Digest("a".repeat(64));

function expectDomainError(operation: () => unknown, code: DomainErrorCode): void {
  try {
    operation();
    throw new Error("预期抛出 DomainError");
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
  }
}

function fixture(prefix = "one") {
  const user = createUser(userId(`usr_${prefix}`), now);
  const { tenant, ownerMembership } = createPersonalTenant({
    id: tenantId(`ten_${prefix}`),
    ownerMembershipId: membershipId(`mem_${prefix}`),
    owner: user,
    createdAt: now,
  });
  const thread = createThread({
    id: threadId(`thr_${prefix}`),
    tenant,
    user,
    membership: ownerMembership,
    title: "领域测试任务",
    now,
  });
  return { user, tenant, ownerMembership, thread };
}

function runningRun(prefix = "running") {
  const { thread } = fixture(prefix);
  return transitionRun(createRun({ id: runId(`run_${prefix}`), thread, now }), "running", later);
}

describe("身份和所有权", () => {
  it.each(["", "ab", "has space", "slash/value", "a".repeat(129)])(
    "拒绝无效品牌 ID：%s",
    (value) => {
      expectDomainError(() => userId(value), "INVALID_ARGUMENT");
    },
  );

  it.each([
    "2026-02-29T00:00:00.000Z",
    "2026-04-31T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-01-01T24:00:00.000Z",
  ])("拒绝不存在的 UTC 日历时间：%s", (value) => {
    expectDomainError(() => isoTimestamp(value), "INVALID_ARGUMENT");
  });

  it("个人 Tenant 自动建立唯一所有者 Membership", () => {
    const { user, tenant, ownerMembership } = fixture();
    expect(tenant).toMatchObject({ kind: "personal", ownerUserId: user.id });
    expect(ownerMembership).toMatchObject({ role: "owner", status: "active" });
    expect(Object.isFrozen(tenant)).toBe(true);
  });

  it("Run 和 Workspace 的 Tenant 只能从 Thread 继承", () => {
    const { thread, tenant } = fixture();
    const run = createRun({ id: runId("run_one"), thread, now });
    const workspace = createWorkspace({ id: workspaceId("wsp_one"), thread, now });
    expect(run.tenantId).toBe(tenant.id);
    expect(workspace).toMatchObject({ tenantId: tenant.id, threadId: thread.id });
  });

  it("领域实体不能通过普通对象字面量伪造", () => {
    const valid = createRun({ id: runId("run_opaque"), thread: fixture().thread, now });
    // @ts-expect-error 缺少模块私有实体品牌，证明所有构造必须经过 create/rehydrate。
    const forged: Run = {
      id: valid.id,
      tenantId: valid.tenantId,
      threadId: valid.threadId,
      status: valid.status,
      createdAt: valid.createdAt,
      updatedAt: valid.updatedAt,
    };
    expect(Object.isFrozen(forged)).toBe(false);
  });

  it("归档 Thread 后不能创建 Run 或 Workspace", () => {
    const archived = archiveThread(fixture().thread, later);
    expectDomainError(
      () => createRun({ id: runId("run_archived"), thread: archived, now: later }),
      "INVALID_STATE_TRANSITION",
    );
    expectDomainError(
      () => createWorkspace({ id: workspaceId("wsp_archived"), thread: archived, now: later }),
      "INVALID_STATE_TRANSITION",
    );
  });
});

describe("状态机", () => {
  const statuses: readonly RunStatus[] = [
    "queued",
    "running",
    "waiting",
    "succeeded",
    "failed",
    "cancelled",
  ];
  const allowed = new Set([
    "queued->running",
    "queued->cancelled",
    "running->waiting",
    "running->succeeded",
    "running->failed",
    "running->cancelled",
    "waiting->running",
    "waiting->failed",
    "waiting->cancelled",
  ]);

  it("Run 只接受状态表中声明的转换", () => {
    fc.assert(
      fc.property(fc.constantFrom(...statuses), fc.constantFrom(...statuses), (source, target) => {
        const thread = fixture().thread;
        const base = createRun({ id: runId("run_state"), thread, now });
        const run: Run = rehydrateRun({ ...base, status: source }, thread);
        if (allowed.has(`${source}->${target}`)) {
          expect(transitionRun(run, target, later).status).toBe(target);
        } else {
          expectDomainError(() => transitionRun(run, target, later), "INVALID_STATE_TRANSITION");
        }
      }),
    );
  });
});

describe("不可变版本", () => {
  it("Workspace Revision 恢复复验版本号、父版本、对象键与当前版本关联", () => {
    const { thread } = fixture("revision_rehydrate");
    const run = runningRun("revision_rehydrate");
    const workspace = rehydrateWorkspace(
      {
        ...createWorkspace({ id: workspaceId("workspace_revision_rehydrate"), thread, now }),
        currentRevisionNumber: 1,
        currentRevisionId: "wrv_restored",
        leaseEpoch: 1,
        writerLease: { rootRunId: run.id, epoch: 1, expiresAt: leaseExpiry },
        updatedAt: later,
      },
      thread,
      run,
    );
    const snapshot = {
      id: "wrv_restored",
      workspaceId: workspace.id,
      tenantId: workspace.tenantId,
      threadId: workspace.threadId,
      revisionNumber: 1,
      createdByRunId: run.id,
      leaseEpoch: 1,
      objectKey: "workspace/restored.tar",
      digest,
      createdAt: later,
    };
    expect(
      rehydrateWorkspaceRevision(JSON.parse(JSON.stringify(snapshot)), workspace),
    ).toMatchObject({ id: "wrv_restored", revisionNumber: 1, objectKey: "workspace/restored.tar" });
    expectDomainError(
      () => rehydrateWorkspaceRevision({ ...snapshot, workspaceId: "workspace_other" }, workspace),
      "OWNERSHIP_MISMATCH",
    );
    expectDomainError(
      () => rehydrateWorkspaceRevision({ ...snapshot, id: "wrv_stale" }, workspace),
      "OWNERSHIP_MISMATCH",
    );
    expectDomainError(
      () => rehydrateWorkspaceRevision({ ...snapshot, objectKey: "   " }, workspace),
      "INVALID_ARGUMENT",
    );
    expectDomainError(
      () => rehydrateWorkspaceRevision({ ...snapshot, parentRevisionId: "wrv_zero" }, workspace),
      "INVALID_ARGUMENT",
    );
  });

  it("Workspace 恢复强制零版本与 currentRevisionId 同时为空", () => {
    const { thread } = fixture("workspace_zero");
    const workspace = createWorkspace({ id: workspaceId("workspace_zero"), thread, now });
    expectDomainError(
      () => rehydrateWorkspace({ ...workspace, currentRevisionId: "revision_impossible" }, thread),
      "INVALID_ARGUMENT",
    );
    expectDomainError(
      () => rehydrateWorkspace({ ...workspace, currentRevisionNumber: 1 }, thread),
      "INVALID_ARGUMENT",
    );
  });

  it("JSON 恢复会复验 Workspace 与 Resource 关联", () => {
    const { thread, tenant } = fixture("rehydrate");
    const run = runningRun("rehydrate");
    const workspace = rehydrateWorkspace(
      {
        ...createWorkspace({ id: workspaceId("workspace_rehydrate"), thread, now }),
        leaseEpoch: 1,
        writerLease: { rootRunId: run.id, epoch: 1, expiresAt: leaseExpiry },
        updatedAt: later,
      },
      thread,
      run,
    );
    expect(rehydrateWorkspace(JSON.parse(JSON.stringify(workspace)), thread, run).id).toBe(
      workspace.id,
    );

    const resourceResult = appendResourceVersion({
      resource: createResource({
        id: resourceId("resource_rehydrate"),
        tenantId: tenant.id,
        name: "恢复资源",
        origin: "upload",
        now,
      }),
      tenantId: tenant.id,
      versionId: resourceVersionId("version_rehydrate"),
      expectedLatestVersionNumber: 0,
      objectKey: "resources/rehydrate",
      digest,
      mediaType: "text/plain",
      sizeBytes: 1,
      now,
    });
    expect(
      rehydrateResource(JSON.parse(JSON.stringify(resourceResult.resource)), tenant.id).id,
    ).toBe(resourceResult.resource.id);
    expectDomainError(
      () =>
        rehydrateWorkspace(
          { ...JSON.parse(JSON.stringify(workspace)), tenantId: "tenant_attacker" },
          thread,
          run,
        ),
      "OWNERSHIP_MISMATCH",
    );
  });

  it("Resource Version 拒绝跨 Tenant 组合", () => {
    const first = fixture("owner_a");
    const second = fixture("owner_b");
    const resource = createResource({
      id: resourceId("res_owned_a"),
      tenantId: first.tenant.id,
      name: "租户 A 资源",
      origin: "upload",
      now,
    });
    expectDomainError(
      () =>
        appendResourceVersion({
          resource,
          tenantId: second.tenant.id,
          versionId: resourceVersionId("rsv_wrong_owner"),
          expectedLatestVersionNumber: 0,
          objectKey: "resources/wrong",
          digest,
          mediaType: "text/plain",
          sizeBytes: 1,
          now,
        }),
      "OWNERSHIP_MISMATCH",
    );
  });

  it("Resource Version 只追加且不覆盖旧快照", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), (count) => {
        const { tenant } = fixture();
        let resource = createResource({
          id: resourceId("res_versions"),
          tenantId: tenant.id,
          name: "版本资源",
          origin: "upload",
          now,
        });
        const versions = [];
        for (let index = 1; index <= count; index += 1) {
          const result = appendResourceVersion({
            resource,
            tenantId: tenant.id,
            versionId: resourceVersionId(`rsv_${index}`),
            expectedLatestVersionNumber: index - 1,
            objectKey: `resources/${index}`,
            digest,
            mediaType: "text/plain",
            sizeBytes: index,
            now,
          });
          resource = result.resource;
          versions.push(result.version);
        }
        expect(resource.latestVersionNumber).toBe(count);
        expect(versions.map((version) => version.versionNumber)).toEqual(
          Array.from({ length: count }, (_, index) => index + 1),
        );
        expect(versions.every(Object.isFrozen)).toBe(true);
        expectDomainError(
          () =>
            appendResourceVersion({
              resource,
              tenantId: tenant.id,
              versionId: resourceVersionId("rsv_conflict"),
              expectedLatestVersionNumber: count - 1,
              objectKey: "resources/conflict",
              digest,
              mediaType: "text/plain",
              sizeBytes: 1,
              now,
            }),
          "VERSION_CONFLICT",
        );
      }),
    );
  });
});
