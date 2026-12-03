import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdminApiError } from "./api.js";
import { ADMIN_OPERATION_FAILED_MESSAGE, adminErrorMessage } from "./admin-error-message.js";

describe("adminErrorMessage", () => {
  it("AdminApiError 透出服务端给出的用户可读文案", () => {
    expect(adminErrorMessage(new AdminApiError("技能包已存在。", 409, false))).toBe(
      "技能包已存在。",
    );
  });

  it("非 AdminApiError（网络或未知异常）使用统一通用文案，不暴露内部信息", () => {
    expect(adminErrorMessage(new TypeError("Failed to fetch"))).toBe(
      ADMIN_OPERATION_FAILED_MESSAGE,
    );
    expect(adminErrorMessage(undefined)).toBe("操作未完成，请刷新后重试。");
  });
});

// 防回归：各页面不得重新定义本地错误文案函数或时间格式化函数，单一实现位于下列模块。
describe("管理端前端单一实现约束", () => {
  const srcDir = join(import.meta.dirname);
  const sourceFiles = readdirSync(srcDir).filter(
    (name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name),
  );
  const readSource = (name: string) => readFileSync(join(srcDir, name), "utf8");

  it("通用操作失败文案只在 admin-error-message.ts 中出现", () => {
    const offenders = sourceFiles.filter(
      (name) =>
        name !== "admin-error-message.ts" &&
        readSource(name).includes("操作未完成，请刷新后重试。"),
    );
    expect(offenders).toEqual([]);
  });

  it("不得在页面中重新定义 errorMessage / formatTimestamp / formatAgentTimestamp", () => {
    const pattern = /\bfunction (errorMessage|formatTimestamp|formatAgentTimestamp)\b/u;
    const offenders = sourceFiles.filter(
      (name) =>
        name !== "admin-error-message.ts" &&
        name !== "format-time.ts" &&
        pattern.test(readSource(name)),
    );
    expect(offenders).toEqual([]);
  });
});
