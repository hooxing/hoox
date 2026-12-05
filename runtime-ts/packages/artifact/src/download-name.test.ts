import { describe, expect, it } from "vitest";
import { safeDownloadName } from "./download-name.js";

describe("safeDownloadName", () => {
  it("替换路径与控制字符并保留可读名称", () => {
    expect(safeDownloadName("报告/2026:终版?.pdf", "id_1")).toBe("报告_2026_终版_.pdf");
    expect(safeDownloadName("a\u0000b‮c.txt", "id_1")).toBe("a_b_c.txt");
  });

  it("设备名与空名称使用安全回退", () => {
    expect(safeDownloadName("CON.txt", "id_1")).toBe("_CON.txt");
    expect(safeDownloadName("   ", "artifact_9")).toBe("artifact-artifact_9");
    expect(safeDownloadName("...", "artifact_9")).toBe("artifact-artifact_9");
  });

  it("按字符边界截断到 180 个 UTF-16 单位以内且去除尾随点号与空白", () => {
    const long = `${"中".repeat(100)}. ${"x".repeat(200)}`;
    const result = safeDownloadName(long, "id_1");
    expect(result.length).toBeLessThanOrEqual(180);
    expect(result.endsWith(".")).toBe(false);
    expect(result.endsWith(" ")).toBe(false);
  });
});
