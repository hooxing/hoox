import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  isoTimestamp,
  membershipId,
  runId,
  tenantId,
  threadId,
  transitionRun,
  userId,
} from "../../runtime-ts/packages/domain/src/index.js";
import { RunDtoSchema, ThreadDtoSchema } from "../../runtime-ts/packages/protocol/src/index.js";
import { toRunDto, toThreadDto } from "@hoox/protocol-mapper";

const now = isoTimestamp("2026-07-26T00:00:00.000Z");
const runningAt = isoTimestamp("2026-07-26T00:01:00.000Z");

function fixture() {
  const user = createUser(userId("user_mapper"), now);
  const { tenant, ownerMembership } = createPersonalTenant({
    id: tenantId("tenant_mapper"),
    ownerMembershipId: membershipId("membership_mapper"),
    owner: user,
    createdAt: now,
  });
  const thread = createThread({
    id: threadId("thread_mapper"),
    tenant,
    user,
    membership: ownerMembership,
    title: "Mapper 投影",
    now,
  });
  const run = transitionRun(
    createRun({ id: runId("run_mapper"), thread, now }),
    "running",
    runningAt,
  );
  return { user, tenant, ownerMembership, thread, run };
}

describe("Domain 到 Protocol 的显式 Mapper", () => {
  it("任务和运行投影符合公开 Schema", () => {
    const source = fixture();
    const projections = [
      [ThreadDtoSchema, toThreadDto(source.thread)],
      [RunDtoSchema, toRunDto(source.run)],
    ] as const;

    for (const [schema, dto] of projections) {
      expect(Value.Check(schema, dto)).toBe(true);
    }
  });

  it("恢复投影只增加执行状态，不改写 Domain Run 状态", () => {
    const source = fixture();
    const dto = toRunDto(source.run, "recovery_required");

    expect(Value.Check(RunDtoSchema, dto)).toBe(true);
    expect(dto).toMatchObject({ status: "running", executionStatus: "recovery_required" });
    expect(source.run.status).toBe("running");
  });
});
