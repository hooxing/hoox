import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { legacy } from "./i18n/message.js";
import { AdminApiError } from "./api.js";
import {
  isBoundToUserAppConflict,
  isFeatureSettingsConflict,
  USER_APP_BOUND_ERROR_CODE,
  USER_APP_FEATURE_CONFLICT_ERROR_CODE,
  USER_APP_FEATURE_LABELS,
} from "./user-app-api.js";

describe("用户端配置冲突判定", () => {
  it("只有 409 且错误码匹配时才视为对应冲突", () => {
    const bound = new AdminApiError("bound", 409, false, USER_APP_BOUND_ERROR_CODE);
    expect(isBoundToUserAppConflict(bound)).toBe(true);
    expect(
      isBoundToUserAppConflict(new AdminApiError("bad", 400, false, USER_APP_BOUND_ERROR_CODE)),
    ).toBe(false);
    expect(isBoundToUserAppConflict(new AdminApiError("other", 409, false, "OTHER"))).toBe(false);
    expect(isBoundToUserAppConflict(new Error("bound"))).toBe(false);

    const features = new AdminApiError(
      "conflict",
      409,
      false,
      USER_APP_FEATURE_CONFLICT_ERROR_CODE,
    );
    expect(isFeatureSettingsConflict(features)).toBe(true);
    expect(isFeatureSettingsConflict(bound)).toBe(false);
    expect(isFeatureSettingsConflict(undefined)).toBe(false);
  });
});

describe("用户端功能开关名称", () => {
  it("五项开关名称与用户端一致，并且通过共享词表取值", () => {
    const labels = Object.fromEntries(
      Object.entries(USER_APP_FEATURE_LABELS).map(([name, key]) => [name, legacy(key)]),
    );
    expect(labels).toEqual({
      teams: "团队",
      personalization: "个性化",
      cloudDrive: "云盘",
      scheduledTasks: "定时任务",
      skillCenter: "技能中心",
    });
    // 防回归：功能面板与设置摘要若重新写死同名字面量，就会与开关文案分叉。
    const srcDir = import.meta.dirname;
    const owners = readdirSync(srcDir)
      .filter((name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name))
      .filter((name) => {
        const source = readFileSync(join(srcDir, name), "utf8");
        // 同时覆盖带引号的字面量与 JSX 文本节点（如 <strong>团队</strong>）。
        return Object.values(labels).some(
          (label) => source.includes(`"${label}"`) || source.includes(`>${label}<`),
        );
      });
    expect(owners).toEqual([]);
  });
});
