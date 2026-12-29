import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BROWSER_WORKSPACE_DIRS,
  classifyChangedPaths,
  evaluatePathGates,
  QUICKSTART_WORKSPACE_DIRS,
} from "../scripts/ci-path-gate.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

function workspaceClosure(rootPackageNames: readonly string[]): string[] {
  const packages = new Map<string, { dir: string; deps: string[] }>();
  for (const parent of ["runtime-ts/apps", "runtime-ts/packages", "runtime-ts/vendor"]) {
    const parentPath = join(repositoryRoot, parent);
    if (!existsSync(parentPath)) continue;
    for (const entry of readdirSync(parentPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(parentPath, entry.name, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        name: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      const deps = Object.entries({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      })
        .filter(([, version]) => version.startsWith("workspace:"))
        .map(([name]) => name);
      packages.set(manifest.name, { dir: `${parent}/${entry.name}`, deps });
    }
  }
  const visited = new Set<string>();
  const stack = [...rootPackageNames];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    const info = packages.get(current);
    expect(info, `缺少工作区包声明：${current}`).toBeDefined();
    for (const dep of info?.deps ?? []) stack.push(dep);
  }
  return [...visited].map((name) => packages.get(name)?.dir ?? name).sort();
}

describe("CI 路径门禁分类器", () => {
  it("非 pull_request 事件（push/schedule/workflow_dispatch）始终全量开启", () => {
    for (const eventName of ["push", "schedule", "workflow_dispatch", ""]) {
      expect(evaluatePathGates({ eventName, changedPaths: ["docs/development.md"] })).toMatchObject(
        {
          quickstart: true,
          macosProcess: true,
          browser: true,
          benchmarkSmoke: true,
        },
      );
    }
  });

  it("空变更列表或无法读取 PR merge diff 时失败关闭（全量开启）", () => {
    expect(classifyChangedPaths([])).toEqual({
      quickstart: true,
      macosProcess: true,
      browser: true,
      benchmarkSmoke: true,
    });
    expect(evaluatePathGates({ eventName: "pull_request", changedPaths: [] })).toMatchObject({
      quickstart: true,
      macosProcess: true,
      browser: true,
      benchmarkSmoke: true,
    });
  });

  it("仅改文档或纯单元测试时跳过 Quickstart、macOS 与浏览器门禁", () => {
    expect(
      classifyChangedPaths([
        "docs/development.md",
        "tests/ci-path-gate.test.ts",
        "runtime-ts/apps/api/src/app.test.ts",
        "runtime-ts/apps/web/src/main.test.tsx",
        "runtime-ts/apps/admin-web/src/testing/query-client-registry.ts",
      ]),
    ).toEqual({
      quickstart: false,
      macosProcess: false,
      browser: false,
      benchmarkSmoke: true,
    });
  });

  it("纯后端业务源码变更触发 Quickstart，但不触发浏览器与 macOS 进程专项", () => {
    expect(classifyChangedPaths(["runtime-ts/apps/api/src/service.ts"])).toEqual({
      quickstart: true,
      macosProcess: false,
      browser: false,
      benchmarkSmoke: true,
    });
  });

  it("浏览器测试与前端源码均触发浏览器和 Benchmark 门禁，前端源码另触发 Quickstart", () => {
    expect(
      classifyChangedPaths(["runtime-ts/apps/web/browser-tests/file-preview.spec.ts"]),
    ).toEqual({
      quickstart: false,
      macosProcess: false,
      browser: true,
      benchmarkSmoke: true,
    });
    expect(classifyChangedPaths(["runtime-ts/apps/web/src/main.tsx"])).toEqual({
      quickstart: true,
      macosProcess: false,
      browser: true,
      benchmarkSmoke: true,
    });
  });

  it("进程入口、process-runtime 与启动脚本变更触发 macOS 专项", () => {
    expect(classifyChangedPaths(["runtime-ts/apps/api/src/process-entry.ts"])).toEqual({
      quickstart: true,
      macosProcess: true,
      browser: false,
      benchmarkSmoke: true,
    });
    expect(classifyChangedPaths(["scripts/start-development.mjs"])).toEqual({
      quickstart: true,
      macosProcess: true,
      browser: false,
      benchmarkSmoke: false,
    });
    expect(classifyChangedPaths(["runtime-ts/packages/process-runtime/src/lifecycle.ts"])).toEqual({
      quickstart: true,
      macosProcess: true,
      browser: true,
      benchmarkSmoke: true,
    });
  });

  it("工具链、锁文件与 ci.yml 变更始终全量触发", () => {
    for (const file of [
      ".github/workflows/ci-tested-revision.yml",
      "scripts/ci-pr-proof.mjs",
      ".github/workflows/ci.yml",
      ".node-version",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "scripts/ci-path-gate.mjs",
    ]) {
      expect(classifyChangedPaths([file]), file).toEqual({
        quickstart: true,
        macosProcess: true,
        browser: true,
        benchmarkSmoke: true,
      });
    }
  });

  it("单独修改 macOS 工作流时仍在 PR 中运行 macOS 专项", () => {
    expect(classifyChangedPaths([".github/workflows/process-portability-macos.yml"])).toEqual({
      quickstart: false,
      macosProcess: true,
      browser: false,
      benchmarkSmoke: false,
    });
  });

  it("单独修改浏览器分片工作流时运行浏览器测试", () => {
    expect(classifyChangedPaths([".github/workflows/ci-browser-shard.yml"])).toEqual({
      quickstart: false,
      macosProcess: false,
      browser: true,
      benchmarkSmoke: false,
    });
  });

  it("Benchmark 冒烟按工作区、Benchmark 与测试存储配置的变更触发", () => {
    for (const file of [
      "runtime-ts/managed-skills/example/SKILL.md",
      "benchmark/main.mjs",
      ".env.example",
      ".github/scripts/start-ci-seaweedfs.sh",
    ]) {
      expect(classifyChangedPaths([file]).benchmarkSmoke, file).toBe(true);
    }
    expect(
      classifyChangedPaths(["docs/development.md", "tests/ci-path-gate.test.ts"]).benchmarkSmoke,
    ).toBe(false);
  });

  it("浏览器与 Quickstart 路径清单覆盖完整的工作区传递依赖闭包", () => {
    const browserDeclared = new Set(BROWSER_WORKSPACE_DIRS);
    for (const dir of workspaceClosure(["@hoox/web", "@hoox/admin-web"])) {
      expect(browserDeclared.has(dir), `浏览器门禁遗漏依赖目录：${dir}`).toBe(true);
    }

    const quickstartDeclared = new Set(QUICKSTART_WORKSPACE_DIRS);
    for (const dir of workspaceClosure([
      "@hoox/api",
      "@hoox/admin-control-api",
      "@hoox/agent-worker",
      "@hoox/scheduler",
      "@hoox/web",
      "@hoox/admin-web",
    ])) {
      expect(quickstartDeclared.has(dir), `Quickstart 门禁遗漏依赖目录：${dir}`).toBe(true);
    }
  });
});
