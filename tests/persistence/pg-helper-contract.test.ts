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

  it("通用 Date／string 转换只由持久层行映射模块实现", async () => {
    const matches = (await sources("persistence"))
      .filter(({ source }) =>
        /\b(\w+(?:\.\w+)*) instanceof Date\s*\?\s*\1\.toISOString\(\)\s*:\s*new Date\(\1\)\.toISOString\(\)/u.test(
          source,
        ),
      )
      .map(({ name }) => name);
    expect(matches).toEqual(["row-mappers.ts"]);
  });
});
