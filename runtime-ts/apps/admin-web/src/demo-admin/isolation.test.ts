import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function reachable(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [resolve(source, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    const imports = readFileSync(file, "utf8").matchAll(/(?:from\s+|import\s*\(?\s*)"([^"]+)"/gu);
    for (const [, specifier] of imports) {
      if (!specifier!.startsWith(".")) {
        packages.add(specifier!);
        continue;
      }
      const target = resolve(dirname(file), specifier!);
      const found = [target.replace(/\.js$/u, ".ts"), target.replace(/\.js$/u, ".tsx")].find(
        existsSync,
      );
      if (found) queue.push(found);
    }
  }
  return { files, packages };
}

it("真实管理台入口不引用示例后台与示例数据", () => {
  const { files, packages } = reachable("main.tsx");
  expect(files.size).toBeGreaterThan(20);
  expect(
    [...files].filter((file) => /[\\/](?:demo-admin|landing-preview)[\\/]/u.test(file)),
  ).toEqual([]);
  expect([...packages].filter((name) => name.startsWith("@hoox/landing-demo"))).toEqual([]);
});
