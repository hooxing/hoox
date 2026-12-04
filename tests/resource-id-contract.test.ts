import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";

it("Resource 包内只在私有 ID 校验模块定义 ID 语法", async () => {
  const directory = new URL("../runtime-ts/packages/resource/src/", import.meta.url);
  const sources = await Promise.all(
    (await readdir(directory))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map(async (file) => [file, await readFile(new URL(file, directory), "utf8")] as const),
  );
  const grammar = "/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u";
  expect(sources.filter(([, source]) => source.includes(grammar)).map(([file]) => file)).toEqual([
    "resource-id.ts",
  ]);
  expect(sources.find(([file]) => file === "index.ts")?.[1]).not.toContain("./resource-id.js");
});
