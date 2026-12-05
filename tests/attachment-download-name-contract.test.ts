import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sys } from "typescript";
import { expect, it } from "vitest";

it("运行时附件下载名规则只能在 Artifact 包中实现一次", () => {
  const runtime = fileURLToPath(new URL("../runtime-ts/", import.meta.url));
  const files = sys.readDirectory(
    runtime,
    [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"],
    ["**/node_modules/**", "**/dist/**", "**/*.test.*", "**/*.spec.*"],
    ["apps/**/*", "packages/**/*"],
  );
  const definitions: string[] = [];
  const nonCanonicalApiCallers: string[] = [];
  for (const file of files) {
    const source = sys.readFile(file) ?? "";
    const path = relative(runtime, file).replaceAll("\\", "/");
    for (const match of source.matchAll(
      /\b(?:function|const|let|var)\s+(safeDownloadName|protectWindowsDeviceName)\b/gu,
    )) {
      definitions.push(`${path}:${match[1]}`);
    }
    if (path.startsWith("apps/api/src/") && /\bdownloadName\b/u.test(source)) {
      const hasSharedImport =
        /import\s*\{\s*safeDownloadName\s*\}\s*from\s*"@hoox\/artifact"/u.test(source);
      const remaining = source.replace(/\bdownloadName:\s*safeDownloadName\s*\(/gu, "");
      if (!hasSharedImport || /\bdownloadName\b/u.test(remaining))
        nonCanonicalApiCallers.push(path);
    }
  }
  expect(definitions.sort()).toEqual([
    "packages/artifact/src/download-name.ts:protectWindowsDeviceName",
    "packages/artifact/src/download-name.ts:safeDownloadName",
  ]);
  expect(nonCanonicalApiCallers).toEqual([]);
});
