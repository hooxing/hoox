import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { mapPersistenceError, PersistenceUnavailableCause } from "./errors.js";
import { TransactionCommitUnknownError, TransactionDeadlineExceededError } from "./postgres.js";
import { isRetryablePersistenceFailure, PgExecutionPersistence } from "./pg-run-worker-state.js";

describe("持久层瞬态错误映射", () => {
  it.each(["57014", "55P03", "57P02", "57P03", "53300"])(
    "将 SQLSTATE %s 映射为可重试的 UNAVAILABLE",
    (code) => {
      const mapped = mapPersistenceError(
        Object.assign(new Error("driver details"), { code }),
        "读取数据",
      );
      expect(mapped).toMatchObject({ code: "UNAVAILABLE", message: "读取数据暂时不可用" });
      expect(mapped.message).not.toContain("driver details");
    },
  );

  it("真实事务截止错误可重试，而 COMMIT 结果未知不得自动重试", () => {
    const deadline = mapPersistenceError(new TransactionDeadlineExceededError(), "事务");
    const unknown = mapPersistenceError(new TransactionCommitUnknownError(), "事务");
    expect(deadline.code).toBe("UNAVAILABLE");
    expect(unknown).toMatchObject({
      code: "OUTCOME_UNKNOWN",
      message: "事务结果未知，请勿自动重试",
    });
  });

  it.each(["57014", "55P03", "57P02", "57P03", "53300"])(
    "权限消费对 SQLSTATE %s 允许有限重试",
    (code) => {
      expect(isRetryablePersistenceFailure(Object.assign(new Error("driver"), { code }))).toBe(
        true,
      );
    },
  );

  it("权限消费在连续瞬态失败时最多执行两次事务", async () => {
    let beginCount = 0;
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("BEGIN")) beginCount += 1;
        if (sql.startsWith("SELECT set_config")) return { rows: [], rowCount: 1 };
        const error = Object.assign(new Error("temporary"), { code: "57014" });
        throw error;
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const persistence = new PgExecutionPersistence(pool);
    const input = {
      fence: {
        scope: {
          tenantId: "tenant_1",
          runId: "run_1",
          threadId: "thread_1",
          workspaceId: "workspace_1",
          rootRunId: "run_1",
        },
        runClaim: { token: "claim", epoch: 1, expiresAt: "2026-12-05T00:01:00.000Z" },
        workspaceLease: {
          rootRunId: "run_1",
          epoch: 1,
          expiresAt: "2026-12-05T00:01:00.000Z",
        },
      },
      expectedAttemptVersion: 1,
      permit: {
        permitId: "permit_1",
        scope: {
          tenantId: "tenant_1",
          runId: "run_1",
          threadId: "thread_1",
          workspaceId: "workspace_1",
          rootRunId: "run_1",
        },
        runClaimToken: "claim",
        runClaimEpoch: 1,
        workspaceRootRunId: "run_1",
        workspaceLeaseEpoch: 1,
        attemptVersion: 1,
        effect: "model_start",
        callId: "call_1",
        toolName: "model_start",
        argsDigest: "a".repeat(64),
        issuedAt: "2026-12-05T00:00:00.000Z",
        expiresAt: "2026-12-05T00:01:00.000Z",
      },
    } as unknown as Parameters<PgExecutionPersistence["consumeExternalEffectPermit"]>[0];
    const result = await persistence.consumeExternalEffectPermit(input);
    expect(result).toEqual({ outcome: "unavailable" });
    expect(beginCount).toBe(2);
  });

  it("权限消费在 SERIALIZABLE 40001 回滚时使用独立有界退避重试", async () => {
    let beginCount = 0;
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.startsWith("BEGIN")) beginCount += 1;
        if (sql.startsWith("SELECT set_config")) return { rows: [], rowCount: 1 };
        const error = Object.assign(new Error("serialization failure"), { code: "40001" });
        throw error;
      }),
      release: vi.fn(),
    } as unknown as PoolClient;
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const persistence = new PgExecutionPersistence(pool);
    const input = {
      fence: {
        scope: {
          tenantId: "tenant_1",
          runId: "run_1",
          threadId: "thread_1",
          workspaceId: "workspace_1",
          rootRunId: "run_1",
        },
        runClaim: { token: "claim", epoch: 1, expiresAt: "2026-12-05T00:01:00.000Z" },
        workspaceLease: {
          rootRunId: "run_1",
          epoch: 1,
          expiresAt: "2026-12-05T00:01:00.000Z",
        },
      },
      expectedAttemptVersion: 1,
      permit: {
        permitId: "permit_1",
        scope: {
          tenantId: "tenant_1",
          runId: "run_1",
          threadId: "thread_1",
          workspaceId: "workspace_1",
          rootRunId: "run_1",
        },
        runClaimToken: "claim",
        runClaimEpoch: 1,
        workspaceRootRunId: "run_1",
        workspaceLeaseEpoch: 1,
        attemptVersion: 1,
        effect: "model_start",
        callId: "call_1",
        toolName: "model_start",
        argsDigest: "a".repeat(64),
        issuedAt: "2026-12-05T00:00:00.000Z",
        expiresAt: "2026-12-05T00:01:00.000Z",
      },
    } as unknown as Parameters<PgExecutionPersistence["consumeExternalEffectPermit"]>[0];
    const result = await persistence.consumeExternalEffectPermit(input);
    expect(result).toEqual({ outcome: "unavailable" });
    expect(beginCount).toBe(8);
  });

  it("权限消费只重试明确可重试的事务截止，不重试提交未知", () => {
    expect(isRetryablePersistenceFailure(new TransactionDeadlineExceededError())).toBe(true);
    expect(isRetryablePersistenceFailure(new TransactionCommitUnknownError())).toBe(false);
    expect(isRetryablePersistenceFailure(new Error("unexpected"))).toBe(false);
  });

  it("将持久层不可用原因映射为 UNAVAILABLE", () => {
    class TestUnavailableCause extends PersistenceUnavailableCause {}
    expect(mapPersistenceError(new TestUnavailableCause("temporary"), "读取数据").code).toBe(
      "UNAVAILABLE",
    );
  });
});
