import { describe, expect, it } from "vitest";
import {
  formatAgentCreator,
  formatSkillVersionLabel,
  resolveSkillOptionVersionLabel,
  resolveSkillSubmissionVersionLabel,
} from "./skill-version-format.js";

describe("Skill 短版本号与维护人名称格式化", () => {
  it("优先展示后端返回的 versionLabel，缺失时按规则优雅降级", () => {
    expect(formatSkillVersionLabel("upload-20261201091234-abcdef12", "v2")).toBe("v2");
    expect(formatSkillVersionLabel("1.2.0")).toBe("1.2.0");
    expect(formatSkillVersionLabel("v3")).toBe("v3");
    expect(formatSkillVersionLabel("upload-20261201091234-abcdef12")).toBe("upload-20261201…");
    expect(formatSkillVersionLabel("sha256-abcdef1234567890")).toBe("sha256-abc…");
    expect(formatSkillVersionLabel(undefined)).toBe("—");
  });

  it("支持后端协议数组形式与映射形式的 versionLabels 解析", () => {
    const arrayOption = {
      skillId: "skill_notes",
      displayName: "会议纪要",
      description: "整理会议纪要",
      versions: ["upload-20261201-2", "upload-20261201-1"],
      versionLabels: [
        { version: "upload-20261201-2", versionLabel: "v2" },
        { version: "upload-20261201-1", versionLabel: "v1" },
      ],
    };
    expect(resolveSkillOptionVersionLabel(arrayOption, "upload-20261201-2")).toBe("v2");
    expect(resolveSkillOptionVersionLabel(arrayOption, "upload-20261201-1")).toBe("v1");
    expect(resolveSkillOptionVersionLabel(arrayOption, "upload-202612019999-unknown")).toBe(
      "upload-20261201…",
    );

    const mapOption = {
      skillId: "skill_summary",
      displayName: "研报摘要",
      description: "提炼要点",
      versions: ["upload-20261201-3"],
      versionLabels: { "upload-20261201-3": "v3" },
    };
    expect(resolveSkillOptionVersionLabel(mapOption, "upload-20261201-3")).toBe("v3");

    expect(
      resolveSkillSubmissionVersionLabel({
        version: "upload-20261201-12345678",
        versionLabel: "v4",
      }),
    ).toBe("v4");
  });

  it("维护人优先展示 createdByDisplayName，缺失或空白时回退为「管理员」而不暴露 UUID", () => {
    expect(
      formatAgentCreator({
        createdBy: "usr_01955555-aaaa-7bbb-8ccc-1234567890ab",
        createdByDisplayName: "林晓",
      }),
    ).toBe("林晓");
    expect(
      formatAgentCreator({
        createdBy: "usr_01955555-aaaa-7bbb-8ccc-1234567890ab",
        createdByDisplayName: "",
      }),
    ).toBe("管理员");
    expect(
      formatAgentCreator({
        createdBy: "usr_01955555-aaaa-7bbb-8ccc-1234567890ab",
      }),
    ).toBe("管理员");
    expect(formatAgentCreator(undefined)).toBe("管理员");
  });
});
