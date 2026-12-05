import { describe, expect, it } from "vitest";
import { normalizeSearchQuery } from "./search-query.js";

describe("normalizeSearchQuery", () => {
  it("按 NFKC 折叠、合并空白并小写化", () => {
    expect(normalizeSearchQuery("  Ｆｏｏ   BAR\t\nbaz  ")).toBe("foo bar baz");
  });

  it("拒绝格式控制字符、未配对 surrogate 与超长查询", () => {
    expect(() => normalizeSearchQuery("a​b")).toThrow();
    expect(() => normalizeSearchQuery("a\uD800b")).toThrow();
    expect(() => normalizeSearchQuery("x".repeat(257))).toThrow();
    expect(normalizeSearchQuery("x".repeat(256))).toHaveLength(256);
  });
});
