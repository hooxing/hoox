import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  loadManagedOfficeSkillPackage,
  MANAGED_OFFICE_SKILL_KEYS,
} from "./managed-office-skills-publisher.js";

const managedSkillsRoot = fileURLToPath(new URL("../../../managed-skills/", import.meta.url));

describe("托管文档 Skills（docx / pptx / xlsx / pdf）发布包", () => {
  it.each(MANAGED_OFFICE_SKILL_KEYS)(
    "校验 %s 保留 Apache-2.0 许可证、NOTICE、上游脚本与 Hoox 中文指引",
    async (key) => {
      const skill = await loadManagedOfficeSkillPackage(managedSkillsRoot, key);

      expect(skill.metadata.canonicalKey).toBe(key);
      expect(skill.metadata.publisher).toBe("Hoox");
      expect(skill.metadata.licenseSpdx).toBe("Apache-2.0");
      expect(skill.metadata.sourceUrl).toBe("https://github.com/anthropics/skills");
      expect(skill.metadata.sourceRevision).toBe("c82f95bc9d46711013adb11f692bcd915f559ce0");

      const paths = skill.files.map((file) => file.path);
      expect(paths).toContain("SKILL.md");
      expect(paths).toContain("LICENSE.txt");
      expect(paths).toContain("NOTICE");

      const licenseFile = skill.files.find((file) => file.path === "LICENSE.txt");
      const licenseText = new TextDecoder().decode(licenseFile?.body);
      expect(licenseText).toContain("Apache License");
      expect(licenseText).toContain("Version 2.0");

      const noticeFile = skill.files.find((file) => file.path === "NOTICE");
      const noticeText = new TextDecoder().decode(noticeFile?.body);
      expect(noticeText).toContain("https://github.com/anthropics/skills");
      expect(noticeText).toContain("c82f95bc9d46711013adb11f692bcd915f559ce0");
      expect(noticeText).toContain("Apache License 2.0");

      expect(skill.entrypointMarkdown).toContain("<package_root>");
      expect(skill.entrypointMarkdown).toContain("deliver_file");
      expect(skill.entrypointMarkdown).toContain("Noto Sans CJK SC");
    },
  );

  it("PDF Skill 明确指引优先使用 WeasyPrint 且说明 ReportLab .ttc 限制", async () => {
    const pdf = await loadManagedOfficeSkillPackage(managedSkillsRoot, "pdf");
    expect(pdf.entrypointMarkdown).toContain("WeasyPrint");
    expect(pdf.entrypointMarkdown).toContain("UnicodeCIDFont");
    expect(pdf.entrypointMarkdown).toContain(".ttc");
  });

  it("拒绝包含符号链接或缺少 NOTICE 的技能目录", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "hoox-office-skill-"));
    try {
      const pdfCopy = join(temporary, "pdf");
      await cp(join(managedSkillsRoot, "pdf"), pdfCopy, { recursive: true });
      await rm(join(pdfCopy, "NOTICE"));
      await expect(loadManagedOfficeSkillPackage(temporary, "pdf")).rejects.toThrow(
        "缺少必需文件：NOTICE",
      );

      await cp(join(managedSkillsRoot, "pdf"), join(temporary, "docx"), { recursive: true });
      await symlink(join(temporary, "docx", "SKILL.md"), join(temporary, "docx", "link.md"));
      await expect(loadManagedOfficeSkillPackage(temporary, "docx")).rejects.toThrow(
        "不允许包含符号链接",
      );
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});
