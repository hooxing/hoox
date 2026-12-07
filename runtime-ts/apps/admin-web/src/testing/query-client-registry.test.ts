// @vitest-environment jsdom
import "./track-query-clients.js";

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { settle } from "./query-client-registry.js";

const testingDir = import.meta.dirname;
const adminWebSrcDir = resolve(testingDir, "..");

describe("QueryClient 跟踪测试辅助契约", () => {
  it("query-client-registry 不在运行时导入 @tanstack/react-query，避免与 mock 工厂循环", () => {
    const source = readFileSync(resolve(testingDir, "query-client-registry.ts"), "utf8");
    const runtimeImports = [
      ...source.matchAll(/^\s*import\s+(?!type\b).*@tanstack\/react-query/gmu),
    ];
    const dynamicImports = [...source.matchAll(/import\(\s*["']@tanstack\/react-query["']\s*\)/gu)];
    expect(runtimeImports).toEqual([]);
    expect(dynamicImports).toEqual([]);
  });

  it("共享 track-query-clients 入口能拦截直接构造的 QueryClient 并让 settle 等待其完成", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let finish!: (value: string) => void;
    let settled = false;
    const queryPromise = client.fetchQuery({
      queryKey: ["track-query-clients-smoke"],
      queryFn: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    const waiting = settle(500).then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    expect(settled).toBe(false);
    finish("ok");
    await queryPromise;
    await waiting;
    expect(settled).toBe(true);
  });

  it("admin-web 测试文件复用共享 setup，不再各自复制 vi.mock(@tanstack/react-query)", () => {
    const testFiles = readdirSync(adminWebSrcDir).filter((name) => /\.test\.tsx?$/u.test(name));
    const duplicated = testFiles.filter((name) =>
      readFileSync(resolve(adminWebSrcDir, name), "utf8").includes(
        'vi.mock("@tanstack/react-query"',
      ),
    );
    expect(duplicated).toEqual([]);
  });
});
