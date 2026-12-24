// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInstallation } from "./api.js";
import { SkillCenterDialog, type SkillCenterApi } from "./skill-center.js";

const catalog = {
  canonicalKey: "code-review",
  displayName: "代码审阅",
  publisher: "Cube",
  description: "按照团队检查清单审阅代码变更",
  recommendedVersion: "1.2.3",
  compatibility: "runtime >= 1",
  securityStatus: "verified" as const,
};
const installed: SkillInstallation = {
  canonicalKey: catalog.canonicalKey,
  displayName: catalog.displayName,
  publisher: catalog.publisher,
  description: catalog.description,
  skillVersion: catalog.recommendedVersion,
  invocationName: "code-review",
  status: "enabled",
  versionToken: 0,
  installedAt: "2026-08-03T00:00:00.000Z",
  updatedAt: "2026-08-03T00:00:00.000Z",
};

describe("技能中心界面", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("加载用户安装状态并可安装推荐版本", async () => {
    const api: SkillCenterApi = {
      listSkills: vi.fn(async () => ({ items: [catalog] })),
      listInstalledSkills: vi.fn(async () => []),
      installSkill: vi.fn(async () => installed),
      setSkillEnabled: vi.fn(async (value) => value),
      uninstallSkill: vi.fn(async () => undefined),
    };
    await act(async () => {
      root.render(<SkillCenterDialog api={api} onClose={() => undefined} />);
      await Promise.resolve();
    });
    expect(container.textContent).toContain("代码审阅");
    expect(container.textContent).not.toContain("云盘");
    const installButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "安装",
    );
    expect(installButton).toBeDefined();
    await act(async () => {
      installButton?.click();
      await Promise.resolve();
    });
    expect(api.installSkill).toHaveBeenCalledWith("code-review", "code-review");
    expect(container.textContent).toContain("/code-review · 已启用");
  });

  it("关闭按钮把控制权交还给工作区", async () => {
    const onClose = vi.fn();
    const api: SkillCenterApi = {
      listSkills: vi.fn(async () => ({ items: [] })),
      listInstalledSkills: vi.fn(async () => []),
      installSkill: vi.fn(async () => installed),
      setSkillEnabled: vi.fn(async (value) => value),
      uninstallSkill: vi.fn(async () => undefined),
    };
    await act(async () => {
      root.render(<SkillCenterDialog api={api} onClose={onClose} />);
      await Promise.resolve();
    });
    const close = container.querySelector<HTMLButtonElement>('[aria-label="关闭技能中心"]');
    close?.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Skill 版本优先展示短号 versionLabel，缺失时对长上传版本做短截断", async () => {
    const api: SkillCenterApi = {
      listSkills: vi.fn(async () => ({
        items: [
          {
            ...catalog,
            canonicalKey: "briefing",
            displayName: "研报简报",
            recommendedVersion: "upload-20261201102030-abcdef12",
            versionLabel: "v2",
          },
          {
            ...catalog,
            canonicalKey: "checklist",
            displayName: "发版核对",
            recommendedVersion: "upload-20261201102030-99998888",
          },
        ],
      })),
      listInstalledSkills: vi.fn(async () => []),
      installSkill: vi.fn(async () => installed),
      setSkillEnabled: vi.fn(async (value) => value),
      uninstallSkill: vi.fn(async () => undefined),
    };
    await act(async () => {
      root.render(<SkillCenterDialog api={api} onClose={() => undefined} />);
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Cube · v2");
    expect(container.textContent).toContain("upload-20261201…");
    expect(container.textContent).not.toContain("upload-20261201102030-99998888");
  });

  it("自带技能标「已内置」，不给安装与停用，以前装过的只能卸载", async () => {
    const api: SkillCenterApi = {
      listSkills: vi.fn(async () => ({
        items: [
          { ...catalog, builtIn: true as const },
          { ...catalog, canonicalKey: "deploy", displayName: "部署准备", builtIn: true as const },
        ],
      })),
      listInstalledSkills: vi.fn(async () => [{ ...installed, status: "disabled" as const }]),
      installSkill: vi.fn(async () => installed),
      setSkillEnabled: vi.fn(async (value) => value),
      uninstallSkill: vi.fn(async () => undefined),
    };
    await act(async () => {
      root.render(<SkillCenterDialog api={api} onClose={() => undefined} />);
      await Promise.resolve();
    });
    expect(container.textContent).toContain("已内置，可直接使用");
    expect(container.textContent).not.toContain("已停用");
    expect(container.querySelector(".skill-invocation-input")).toBeNull();
    expect(
      [...container.querySelectorAll(".skill-card-actions button")].map((item) => item.textContent),
    ).toEqual(["卸载"]);
  });
});
