import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

async function sources(packageName: string) {
  const directory = new URL(`../../runtime-ts/packages/${packageName}/src/`, import.meta.url);
  const files = (await readdir(directory)).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  return Promise.all(
    files.map(async (name) => ({ name, source: await readFile(new URL(name, directory), "utf8") })),
  );
}

const inlineTimestampCopy =
  /\b(\w+(?:\.\w+)*)\s+instanceof\s+Date\s*\?\s*\1\.toISOString\(\)\s*:\s*new Date\(\1\)\.toISOString\(\)/u;
const guardedTimestampCopy = new RegExp(
  [
    String.raw`\bif\s*\(\s*(\w+(?:\.\w+)*)\s+instanceof\s+Date\s*\)`,
    String.raw`\s*\{?\s*return\s+(?:isoTimestamp\(\s*)?\1\.toISOString\(\)\s*\)?\s*;?\s*\}?`,
    String.raw`\s*(?:else\s+)?if\s*\(\s*typeof\s+\1\s*===\s*["']string["']\s*\)`,
    String.raw`\s*\{?\s*return\s+(?:isoTimestamp\(\s*)?new Date\(\s*\1\s*\)\.toISOString\(\)`,
  ].join(""),
  "u",
);

// #176 叠栈的 pg-run-dispatch、pg-thread-input 交给 E07；状态仓储也在 #176 中。
const pendingTimestampMigration = new Set([
  "pg-run-dispatch.ts",
  "pg-thread-input.ts",
  "pg-run-worker-state.ts",
]);

function definesTimestampConversion(source: string): boolean {
  return inlineTimestampCopy.test(source) || guardedTimestampCopy.test(source);
}

describe("PG 仓储转换规则的归属", () => {
  it("唯一冲突 SQLSTATE 只在持久层错误模块中定义", async () => {
    const matches = (await Promise.all([sources("persistence"), sources("artifact")]))
      .flat()
      .filter(
        ({ name, source }) => name !== "pg-run-worker-state.ts" && /["']23505["']/u.test(source),
      )
      .map(({ name }) => name)
      .sort();
    // Worker 状态仓储受 #176 限制；与其重试规则一起单独迁移。
    expect(matches).toEqual(["errors.ts"]);
  });

  it.each([
    "return value instanceof Date ? value.toISOString() : new Date(value).toISOString();",
    `if (value instanceof Date) return value.toISOString();
     if (typeof value === "string") return new Date(value).toISOString();`,
    `if (value instanceof Date) { return isoTimestamp(value.toISOString()); }
     else if (typeof value === 'string') { return isoTimestamp(new Date(value).toISOString()); }`,
  ])("识别通用时间转换的不同写法", (source) => {
    expect(definesTimestampConversion(source)).toBe(true);
  });

  it("不把已复用的校验或仅将字符串原样返回的映射视为副本", () => {
    expect(
      definesTimestampConversion(
        'if (value instanceof Date || typeof value === "string") return pgTimestamp(value);',
      ),
    ).toBe(false);
    expect(
      definesTimestampConversion(
        "return value instanceof Date ? value.toISOString() : String(value);",
      ),
    ).toBe(false);
  });

  it("通用 Date／string 转换只由持久层行映射模块实现", async () => {
    const matches = (await sources("persistence"))
      .filter(
        ({ name, source }) =>
          !pendingTimestampMigration.has(name) && definesTimestampConversion(source),
      )
      .map(({ name }) => name);
    expect(matches).toEqual(["row-mappers.ts"]);
  });
});
