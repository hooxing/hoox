import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ownerPath = join("runtime-ts", "packages", "protocol", "src", "attachment-facts.ts");
const scannedRoots = [join("runtime-ts", "apps"), join("runtime-ts", "packages")];
const skippedDirectories = new Set(["node_modules", "dist", "coverage", ".turbo", "vendor"]);
/**
 * 附件事实段标题（现行与旧标题）的字面量或正则片段：只允许 protocol 的唯一定义文件出现。
 * 不匹配 `请处理本轮提供的文件。` 这类用户可见的回退提示。
 */
const headingPattern = /用户在本轮|#\s*本轮(?:提供|上传)的文件/u;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skippedDirectories.has(entry.name) ? [] : sourceFiles(path);
    if (!entry.isFile() || !/\.[cm]?tsx?$/u.test(entry.name)) return [];
    // 测试夹具可以写入完整正文样例；生产源码才受单源约束。
    if (/\.(test|spec)\.[cm]?tsx?$/u.test(entry.name) || entry.name.endsWith(".d.ts")) return [];
    return [path];
  });
}

describe("附件事实段标题单源", () => {
  const files = scannedRoots.flatMap((root) => sourceFiles(join(repositoryRoot, root)));
  const relativeFiles = files.map((file) => relative(repositoryRoot, file).split(sep).join("/"));

  it("protocol 是唯一定义标题的生产源码", () => {
    const owners = relativeFiles.filter((file) =>
      headingPattern.test(readFileSync(join(repositoryRoot, file), "utf8")),
    );
    expect(owners).toEqual([ownerPath.split(sep).join("/")]);
  });

  it("扫描范围包含生产源码，避免路径错误时静默通过", () => {
    expect(relativeFiles).toContain("runtime-ts/packages/resource/src/resource-filesystem.ts");
    expect(relativeFiles).toContain("runtime-ts/packages/pi-adapter/src/file-reference-prompt.ts");
  });

  it("标题模式能识别现行与旧标题的正则或字面量写法", () => {
    expect(headingPattern.test("/用户在本轮(?:提供|上传)的文件/u")).toBe(true);
    expect(headingPattern.test("# 用户在本轮上传的文件")).toBe(true);
    expect(headingPattern.test("# 本轮提供的文件")).toBe(true);
    expect(headingPattern.test("请处理本轮提供的文件。")).toBe(false);
    expect(headingPattern.test("# 引用的文件")).toBe(false);
  });
});
