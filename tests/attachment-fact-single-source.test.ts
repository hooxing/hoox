import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ownerPath = join("runtime-ts", "packages", "protocol", "src", "attachment-facts.ts");
const scannedRoots = [join("runtime-ts", "apps"), join("runtime-ts", "packages"), "scripts"];
const skippedDirectories = new Set(["node_modules", "dist", "coverage", ".turbo", "vendor"]);
/**
 * 附件事实段标题（现行与旧标题）的字面量或正则片段：只允许 protocol 的唯一定义文件出现。
 * 不匹配 `请处理本轮提供的文件。` 这类用户可见的回退提示。
 */
const headingPattern = /用户在本轮|#\s*本轮(?:提供|上传)的文件/u;
/**
 * `文件地址` 行解析的结构性写法：转义斜杠的 `/^\/resources\/` 地址正则字面量、`.文件地址` 属性读取、
 * `文件地址?:` 类型形状与 `["文件地址"]` 索引读取。写入端的 `文件地址: value` 对象字面量不在此列；
 * 未转义的 `"^/resources/"` 字符串（如 API Schema 的路径 pattern）也不在此列，它不解析附件事实行。
 * 这是文本护栏：只能拦截上述写法，等价改写（如拆分字符串、别名变量）仍需依靠契约测试。
 */
const fileAddressParsePattern =
  /\^\\\/resources\\\/|\.文件地址|文件地址\?\s*:|\[\s*["'`]文件地址["'`]\s*\]/u;
const singleSourcePatterns = [
  { name: "附件事实段标题", pattern: headingPattern },
  { name: "文件地址行解析", pattern: fileAddressParsePattern },
] as const;

const sourceExtension = /\.[cm]?[jt]sx?$/u;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skippedDirectories.has(entry.name) ? [] : sourceFiles(path);
    if (!entry.isFile() || !sourceExtension.test(entry.name)) return [];
    // 测试夹具可以写入完整正文样例；生产源码才受单源约束。
    if (/\.(test|spec)\.[cm]?[jt]sx?$/u.test(entry.name) || entry.name.endsWith(".d.ts")) {
      return [];
    }
    return [path];
  });
}

describe("附件事实段单源守卫", () => {
  const files = scannedRoots.flatMap((root) => sourceFiles(join(repositoryRoot, root)));
  const relativeFiles = files.map((file) => relative(repositoryRoot, file).split(sep).join("/"));

  for (const { name, pattern } of singleSourcePatterns) {
    it(`${name}只在 protocol 的唯一定义文件中出现`, () => {
      const owners = relativeFiles.filter((file) =>
        pattern.test(readFileSync(join(repositoryRoot, file), "utf8")),
      );
      expect(owners).toEqual([ownerPath.split(sep).join("/")]);
    });
  }

  it("扫描范围包含 TypeScript 与 JavaScript 生产源码，避免路径错误时静默通过", () => {
    expect(relativeFiles).toContain("runtime-ts/packages/resource/src/resource-filesystem.ts");
    expect(relativeFiles).toContain("runtime-ts/packages/pi-adapter/src/file-reference-prompt.ts");
    expect(relativeFiles).toContain("scripts/check-idempotency-key-single-source.mjs");
  });

  it("标题模式能识别现行与旧标题的正则或字面量写法", () => {
    expect(headingPattern.test("/用户在本轮(?:提供|上传)的文件/u")).toBe(true);
    expect(headingPattern.test("# 用户在本轮上传的文件")).toBe(true);
    expect(headingPattern.test("# 本轮提供的文件")).toBe(true);
    expect(headingPattern.test("请处理本轮提供的文件。")).toBe(false);
    expect(headingPattern.test("# 引用的文件")).toBe(false);
  });

  it("地址解析模式能识别结构性解析写法，且不误伤写入端的对象字面量", () => {
    expect(fileAddressParsePattern.test("/^\\/resources\\/([^/]+)\\/([^/]+)\\/[^/]+$/u")).toBe(
      true,
    );
    expect(fileAddressParsePattern.test("const path = fact.文件地址;")).toBe(true);
    expect(fileAddressParsePattern.test('const path = fact["文件地址"];')).toBe(true);
    expect(fileAddressParsePattern.test("{ readonly 文件地址?: unknown }")).toBe(true);
    expect(fileAddressParsePattern.test("JSON.stringify({ 文件名: name, 文件地址: path })")).toBe(
      false,
    );
  });
});
