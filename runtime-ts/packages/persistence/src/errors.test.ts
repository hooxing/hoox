import { describe, expect, it } from "vitest";
import { mapPersistenceError, PersistenceUnavailableCause } from "./errors.js";
import { TransactionCommitUnknownError, TransactionDeadlineExceededError } from "./postgres.js";
import { isRetryablePersistenceFailure } from "./pg-run-worker-state.js";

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
