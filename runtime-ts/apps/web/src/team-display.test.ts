import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { message, zh } from "./i18n/copy.js";
import { ApiError } from "./api.js";
import {
  formatTeamDate,
  memberDisplayName,
  teamErrorMessage,
  teamMonogram,
  teamRoleBadgeClass,
  teamRoleLabel,
} from "./team-display.js";

const FALLBACK = message("createTeamError");
const localized = (reason: unknown) => {
  const value = teamErrorMessage(reason, FALLBACK);
  return value.chinese ?? zh(value.key);
};

describe("团队展示规则基线", () => {
  it("已知业务错误码映射到固定中文文案，未知或非 ApiError 使用调用方兜底", () => {
    expect(localized(new ApiError("x", 403, false, "FEATURE_DISABLED"))).toBe(
      "团队功能当前未开启，请联系管理员。",
    );
    expect(localized(new ApiError("x", 409, false, "TEAM_LAST_OWNER"))).toBe(
      "你是当前唯一的负责人，请先指定其他负责人，或改为解散团队。",
    );
    expect(localized(new ApiError("x", 429, true, "RATE_LIMITED"))).toBe(
      "操作过于频繁，请稍后再试。",
    );
    expect(localized(new ApiError("pool exhausted", 503, true))).toBe("创建团队失败，请稍后重试。");
    expect(localized(new TypeError("Failed to fetch"))).toBe("创建团队失败，请稍后重试。");
  });

  it("角色文案与徽标类名保持三种角色的既有取值", () => {
    expect(teamRoleLabel("owner")).toBe("负责人");
    expect(teamRoleLabel("admin")).toBe("管理员");
    expect(teamRoleLabel("member")).toBe("成员");
    expect(teamRoleBadgeClass("owner")).toBe("team-badge is-owner");
    expect(teamRoleBadgeClass("admin")).toBe("team-badge is-admin");
    expect(teamRoleBadgeClass("member")).toBe("team-badge is-member");
  });

  it("成员展示名优先姓名，其次邮箱前缀，绝不回显内部 userId", () => {
    expect(memberDisplayName({ displayName: " 陈思语 ", email: "a@b.cn" })).toBe("陈思语");
    expect(memberDisplayName({ displayName: null, email: "chen.siyu@qinghe-ops.cn" })).toBe(
      "chen.siyu",
    );
    expect(memberDisplayName({ displayName: null, email: null })).toBe("未命名成员");
  });

  it("团队首字母取第一个码位并大写，空名称回退为“团”", () => {
    expect(teamMonogram("east team")).toBe("E");
    expect(teamMonogram("  华东")).toBe("华");
    expect(teamMonogram("   ")).toBe("团");
  });

  it("有效时间按 zh-CN 年月日展示，非法时间原样返回", () => {
    expect(formatTeamDate("2026-12-10T08:00:00.000Z")).toMatch(/2026/u);
    expect(formatTeamDate("not-a-date")).toBe("not-a-date");
  });
});

// 防回归契约：团队展示规则只能声明在 team-display.tsx；账号菜单与邀请确认页不得再依赖整个工作台组件。
describe("团队展示规则单一来源约束", () => {
  const srcDir = import.meta.dirname;
  const sourceFiles = readdirSync(srcDir).filter(
    (name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name),
  );
  const readSource = (name: string) => readFileSync(join(srcDir, name), "utf8");
  const declarationPattern =
    /^export (?:async )?(?:function|const) (?:teamErrorMessage|teamRoleLabel|teamRoleBadgeClass|teamMonogram|memberDisplayName|formatTeamDate|MemberAvatar)\b/mu;

  it("上述符号只在 team-display.tsx 中声明", () => {
    const owners = sourceFiles.filter((name) => declarationPattern.test(readSource(name)));
    expect(owners).toEqual(["team-display.tsx"]);
  });

  it("账号菜单与邀请确认页不从团队工作台组件模块导入", () => {
    for (const name of ["account-access.tsx", "team-invite-page.tsx"]) {
      expect(readSource(name)).not.toMatch(/from "\.\/team-workspace\.js"/u);
    }
  });
});
