import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sys } from "typescript";
import { expect, it } from "vitest";

it("运行时等长字节比较集中在 Domain，其他直接比较必须有独立语义", () => {
  const runtime = fileURLToPath(new URL("../../runtime-ts/", import.meta.url));
  const allowed = new Map([
    [
      "packages/domain/src/byte-comparison.ts",
      [
        `import { timingSafeEqual } from "node:crypto";`,
        `return left.byteLength === right.byteLength && timingSafeEqual(left, right);`,
      ],
    ],
    // JWT 长度不同时仍以补零缓冲区执行等长比较。
    [
      "packages/identity/src/production-jwt-auth.ts",
      [
        `import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";`,
        `const signatureValid = timingSafeEqual(comparable, expected);`,
      ],
    ],
    // 本地口令比较两端是固定长度 scrypt 派生值，沿用现有短路和失败语义。
    [
      "apps/api/src/local-account-auth.ts",
      [
        `import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";`,
        `if (account === undefined || !timingSafeEqual(actualHash, expectedHash)) {`,
      ],
    ],
  ]);
  const files = sys.readDirectory(
    runtime,
    [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"],
    ["**/node_modules/**", "**/dist/**", "**/*.test.*", "**/*.spec.*"],
    ["apps/**/*", "packages/**/*"],
  );
  expect(files.length).toBeGreaterThan(0);
  const actual = new Map<string, string[]>();
  for (const file of files) {
    const matches = (sys.readFile(file) ?? "")
      .split("\n")
      .filter((line) => /\btimingSafeEqual\b/u.test(line));
    if (matches.length > 0) {
      actual.set(
        relative(runtime, file).replaceAll("\\", "/"),
        matches.map((line) => line.trim()),
      );
    }
  }
  expect(actual).toEqual(allowed);
});
