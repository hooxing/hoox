import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ADMIN_OPERATION_FAILED_MESSAGE,
  adminErrorMessage,
  displayError,
} from "./admin-error-message.js";
import { AdminApiError, WRITE_DISCARDED_CODE } from "./api.js";
import { zh } from "./i18n/copy.js";
import { apiErrorNotice, errorNotice, renderNotice } from "./i18n/notice.js";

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

// 防回归约束的覆盖范围：拦截同名符号的 function/const/let/var/class 声明，以及
// export 列表中的同名重导出（含 `export { x } from`）。不覆盖动态赋值或字符串拼接形式。
const forbiddenDeclarationNames = ["errorMessage", "formatTimestamp", "formatAgentTimestamp"];
const forbiddenDeclaration = new RegExp(
  [
    `^(?:export\\s+(?:default\\s+)?)?(?:async\\s+)?(?:function|const|let|var|class)\\s+(?:${forbiddenDeclarationNames.join("|")})\\b`,
    `^export\\s*\\{[^}]*\\b(?:${forbiddenDeclarationNames.join("|")})\\b[^}]*\\}`,
  ].join("|"),
  "mu",
);
const canonicalModules = new Set(["admin-error-message.ts", "format-time.ts"]);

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

  it("除规范模块外，不得以任何声明或同名导出形式重新定义 errorMessage / formatTimestamp / formatAgentTimestamp", () => {
    const offenders = sourceFiles.filter(
      (name) => !canonicalModules.has(name) && forbiddenDeclaration.test(readSource(name)),
    );
    expect(offenders).toEqual([]);
  });

  it("反例：契约能拦住 function、const 箭头函数、let、class 与 export 重导出形式", () => {
    const counterexamples = [
      "export function formatTimestamp(value: string) { return value; }",
      "const formatAgentTimestamp = (value: string) => value;",
      "let errorMessage = (reason: unknown) => String(reason);",
      "class formatTimestamp {}",
      "export { formatTimestamp } from './format-time.js';",
      "export {\n  errorMessage,\n  other,\n} from './elsewhere.js';",
    ];
    for (const source of counterexamples) {
      expect(forbiddenDeclaration.test(source), source).toBe(true);
    }
  });

  it("正例：导入与调用同名函数不算重新定义", () => {
    const allowed = [
      "import { formatTimestamp } from './format-time.js';",
      "<time>{formatTimestamp(item.createdAt)}</time>",
      "setError(adminErrorMessage(reason));",
    ];
    for (const source of allowed) {
      expect(forbiddenDeclaration.test(source), source).toBe(false);
    }
  });
});

describe("被丢弃的写请求（示例后台）", () => {
  const discarded = new AdminApiError("服务暂不可用。", 499, false, WRITE_DISCARDED_CODE);

  it("任何语言都不产生错误文案", () => {
    expect(adminErrorMessage(discarded)).toBe("");
    expect(displayError(discarded, zh)).toBe("");
    expect(renderNotice(errorNotice(discarded, "保存失败"), zh)).toBeUndefined();
    expect(renderNotice(apiErrorNotice(discarded), zh)).toBeUndefined();
  });

  it("其他错误照常显示", () => {
    const failed = new AdminApiError("服务暂不可用。", 499, false);
    expect(renderNotice(errorNotice(failed, "保存失败"), zh)).toBe("服务暂不可用。");
  });
});
