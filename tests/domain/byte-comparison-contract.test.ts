import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sys } from "typescript";
import { expect, it } from "vitest";

it("运行时等长字节比较集中在 Domain，其他直接比较必须有独立语义", () => {
  const runtime = fileURLToPath(new URL("../../runtime-ts/", import.meta.url));
  const allowed = new Set([
    "packages/domain/src/byte-comparison.ts",
    // JWT 长度不同时仍以补零缓冲区执行等长比较。
    "packages/identity/src/production-jwt-auth.ts",
    // 本地口令比较两端是固定长度 scrypt 派生值，沿用现有短路和失败语义。
    "apps/api/src/local-account-auth.ts",
    // 等 #176 合并后迁移后台令牌比较并删除本例外（E22）。
    "apps/admin-control-api/src/production-assembly.ts",
  ]);
  const files = sys.readDirectory(
    runtime,
    [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"],
    ["**/node_modules/**", "**/dist/**", "**/*.test.*", "**/*.spec.*"],
    ["apps/**/*", "packages/**/*"],
  );
  expect(files.length).toBeGreaterThan(0);
  const unexpected = files
    .filter((file) => !allowed.has(relative(runtime, file).replaceAll("\\", "/")))
    .filter((file) => /\btimingSafeEqual\b/u.test(sys.readFile(file) ?? ""));
  expect(unexpected).toEqual([]);
});
