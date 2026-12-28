import { createTranslator } from "@hoox/ui-theme/locale";
import { describe, expect, it } from "vitest";
import { assertionKindLabel, summarizeAssertion } from "./evaluation-redesign-session.js";
import { type AdminMessageKey, type AdminTranslate, zh } from "./i18n/copy.js";
import { en } from "./i18n/en.js";

const english: AdminTranslate = createTranslator<AdminMessageKey>(en, "en");

describe("评测断言说明", () => {
  it.each([
    [
      { kind: "text_contains", value: "完美" },
      ["包含「完美」", "回复包含文本"],
      ["Contains “完美”", "Reply contains text"],
    ],
    [
      { kind: "text_contains", value: "完美", negate: true },
      ["不包含「完美」", "回复不包含文本"],
      ["Doesn’t contain “完美”", "Reply doesn’t contain text"],
    ],
    [
      { kind: "text_regex", pattern: "出色|优秀" },
      ["正则 /出色|优秀/", "回复匹配正则"],
      ["Regex /出色|优秀/", "Reply matches regex"],
    ],
    [
      { kind: "text_regex", pattern: "出色|优秀", negate: true },
      ["不匹配正则 /出色|优秀/", "回复不匹配正则"],
      ["Doesn’t match regex /出色|优秀/", "Reply doesn’t match regex"],
    ],
    [
      { kind: "tool_called", toolName: "refund" },
      ["工具 refund", "调用指定工具"],
      ["Tool refund", "Calls a specific tool"],
    ],
    [
      { kind: "tool_called", toolName: "refund", negate: true },
      ["不调用工具 refund", "不调用指定工具"],
      ["Doesn’t call tool refund", "Doesn’t call a specific tool"],
    ],
    [
      { kind: "tool_called", toolName: "refund", negate: true, requireSuccess: true },
      ["未成功调用工具 refund", "不调用指定工具"],
      ["Doesn’t successfully call refund", "Doesn’t call a specific tool"],
    ],
  ] as const)("中英文区分取反与否：%o", (assertion, chinese, englishCopy) => {
    expect([summarizeAssertion(assertion, zh), assertionKindLabel(assertion, zh)]).toEqual(chinese);
    expect([
      summarizeAssertion(assertion, english),
      assertionKindLabel(assertion, english),
    ]).toEqual(englishCopy);
  });

  it("文件类断言带上类型限制", () => {
    const assertion = { kind: "artifact_exists", name: "report.pdf", type: "file" } as const;
    expect(summarizeAssertion(assertion, zh)).toBe("Artifact report.pdf · 类型「file」");
    expect(summarizeAssertion(assertion, english)).toBe("Artifact report.pdf · Type “file”");
  });
});
