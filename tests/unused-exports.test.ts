import { describe, expect, it } from "vitest";
import {
  findUnusedExports,
  validateUnusedExportContract,
} from "../scripts/validate-unused-exports.mjs";

const production = (path: string, source: string) => ({ path, source, definitions: true });
const reference = (path: string, source: string) => ({ path, source, definitions: false });

describe("生产源码零引用导出契约", () => {
  it("仓库当前没有未白名单的生产零引用导出", () => {
    expect(validateUnusedExportContract()).toEqual([]);
  });

  it("只有声明而没有任何引用的生产导出会被报告", () => {
    const issues = findUnusedExports([
      production("runtime-ts/packages/a/src/a.ts", "export function orphan() {}\n"),
    ]);
    expect(issues).toEqual([
      "runtime-ts/packages/a/src/a.ts:1 导出 orphan 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由",
    ]);
  });

  it("其他文件的导入或测试引用视为使用", () => {
    expect(
      findUnusedExports([
        production("runtime-ts/packages/a/src/a.ts", "export const used = 1;\n"),
        reference("tests/a.test.ts", 'import { used } from "../runtime-ts/packages/a/src/a.ts";\n'),
      ]),
    ).toEqual([]);
  });

  it("仅在定义文件内部使用的导出不被判为零引用", () => {
    expect(
      findUnusedExports([
        production(
          "runtime-ts/packages/a/src/a.ts",
          "export type Shape = { readonly id: string };\nexport const make = (): Shape => ({ id: 'x' });\nconst reuse = make();\n",
        ),
      ]),
    ).toEqual([]);
  });

  it("重导出语句不计为引用，因此只经 barrel 转发的导出仍被发现", () => {
    const issues = findUnusedExports([
      production("runtime-ts/packages/a/src/value.ts", "export const forwarded = 1;\n"),
      reference("runtime-ts/packages/a/src/index.ts", 'export { forwarded } from "./value.js";\n'),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 forwarded 没有仓内引用");
  });

  it("测试文件本身不作为定义来源，声明文件不作为引用来源", () => {
    expect(
      findUnusedExports([
        reference("runtime-ts/packages/a/src/a.test.ts", "export const onlyInTests = 1;\n"),
        reference("runtime-ts/packages/a/src/a.d.mts", "export declare const declared: number;\n"),
        production("runtime-ts/packages/a/src/b.ts", "export const declared = 1;\n"),
      ]),
    ).toHaveLength(1);
  });

  it("白名单项必须仍然是零引用导出，失效项会失败", () => {
    const allowlist = [{ path: "runtime-ts/packages/a/src/a.ts", name: "kept", reason: "测试" }];
    expect(
      findUnusedExports(
        [production("runtime-ts/packages/a/src/a.ts", "export const kept = 1;\n")],
        allowlist,
      ),
    ).toEqual([]);
    expect(
      findUnusedExports(
        [production("runtime-ts/packages/a/src/a.ts", "export const other = 1;\n")],
        allowlist,
      ),
    ).toEqual([
      "runtime-ts/packages/a/src/a.ts:1 导出 other 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由",
      "白名单项已失效：runtime-ts/packages/a/src/a.ts 的 kept 不再是零引用导出，请移除该项",
    ]);
  });
});
