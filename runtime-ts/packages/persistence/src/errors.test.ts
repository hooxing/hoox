import { describe, expect, it } from "vitest";
import { mapPersistenceError, PersistenceUnavailableCause } from "./errors.js";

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

  it("将持久层不可用原因映射为 UNAVAILABLE", () => {
    class TestUnavailableCause extends PersistenceUnavailableCause {}
    expect(mapPersistenceError(new TestUnavailableCause("temporary"), "读取数据").code).toBe(
      "UNAVAILABLE",
    );
  });
});
