import { describe, expect, it } from "vitest";
import { formatTimestamp } from "./format-time.js";

// 行为基线：时间展示在迁移前后保持一致（缺失为占位符、非法值原样返回）。
describe("formatTimestamp", () => {
  const valid = "2026-05-01T08:30:00.000Z";
  const expected = new Date(valid).toLocaleString("zh-CN", { hour12: false });

  it("缺失值显示占位符，合法时间按 zh-CN 本地格式显示，非法值原样返回", () => {
    expect(formatTimestamp(undefined)).toBe("—");
    expect(formatTimestamp("")).toBe("—");
    expect(formatTimestamp(valid)).toBe(expected);
    expect(formatTimestamp("not-a-date")).toBe("not-a-date");
  });
});
