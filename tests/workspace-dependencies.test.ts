import { describe, expect, it } from "vitest";
import {
  extractImportSpecifiers,
  packageNameOf,
  validateWorkspaceDependencies,
  validateWorkspaceDependencyContract,
} from "../scripts/validate-workspace-dependencies.mjs";

function workspace(
  name: string,
  kind: "app" | "package",
  dependencies: Record<string, string>,
  files: readonly { path: string; specifiers: readonly string[] }[] = [],
  devDependencies: Record<string, string> = {},
) {
  return {
    name,
    kind,
    directory: `runtime-ts/${kind === "app" ? "apps" : "packages"}/${name.slice(6)}`,
    manifest: { name, dependencies, devDependencies },
    files,
  };
}

const rootManifest = { devDependencies: { vitest: "4.1.10" } };

describe("Workspace 依赖契约", () => {
  it("仓库当前满足依赖声明与依赖方向", () => {
    expect(validateWorkspaceDependencyContract()).toEqual([]);
  });

  it("拒绝绕过单条依赖规则的间接运行环，并给出闭合路径", () => {
    const workspaces = [
      workspace("@hoox/a", "package", { "@hoox/b": "workspace:*" }),
      workspace("@hoox/b", "package", { "@hoox/c": "workspace:*" }),
      workspace("@hoox/c", "package", { "@hoox/a": "workspace:*" }),
    ];
    const expected = ["Workspace 运行依赖形成循环：@hoox/a → @hoox/b → @hoox/c → @hoox/a"];

    expect(validateWorkspaceDependencies({ rootManifest, workspaces })).toEqual(expected);
    expect(
      validateWorkspaceDependencies({ rootManifest, workspaces: workspaces.reverse() }),
    ).toEqual(expected);
  });

  it("运行环包含 optionalDependencies 和包自依赖", () => {
    const a = workspace("@hoox/a", "package", { "@hoox/b": "workspace:*" });
    const b = workspace("@hoox/b", "package", {});
    const optional = {
      ...b,
      manifest: { ...b.manifest, optionalDependencies: { "@hoox/a": "workspace:*" } },
    };
    const c = workspace("@hoox/c", "package", { "@hoox/c": "workspace:*" });

    expect(validateWorkspaceDependencies({ rootManifest, workspaces: [a, optional, c] })).toEqual([
      "Workspace 运行依赖形成循环：@hoox/a → @hoox/b → @hoox/a",
      "Workspace 运行依赖形成循环：@hoox/c → @hoox/c",
    ]);
  });

  it("共享下游和测试或宿主提供的反向依赖不构成运行环", () => {
    const a = workspace("@hoox/a", "package", {
      "@hoox/b": "workspace:*",
      "@hoox/c": "workspace:*",
    });
    const b = workspace("@hoox/b", "package", { "@hoox/c": "workspace:*" });
    const c = workspace("@hoox/c", "package", {}, [], { "@hoox/a": "workspace:*" });
    const hostPeer = {
      ...c,
      manifest: { ...c.manifest, peerDependencies: { "@hoox/b": "workspace:*" } },
    };

    expect(validateWorkspaceDependencies({ rootManifest, workspaces: [a, b, hostPeer] })).toEqual(
      [],
    );
  });

  it("识别静态、类型、重导出与动态导入", () => {
    expect(
      extractImportSpecifiers(`
        import a from "a";
        import type { B } from "@scope/b/sub";
        export * from "./local.js";
        export { c } from "c";
        import "side-effect";
        const d = await import("d");
      `).sort(),
    ).toEqual(["./local.js", "@scope/b/sub", "a", "c", "d", "side-effect"]);
  });

  it("归一包名并忽略内建模块与相对路径", () => {
    expect(packageNameOf("@hoox/run-contracts/sandbox-port")).toBe("@hoox/run-contracts");
    expect(packageNameOf("pg/lib/x")).toBe("pg");
    expect(packageNameOf("node:fs")).toBeUndefined();
    expect(packageNameOf("fs/promises")).toBeUndefined();
    expect(packageNameOf("./x.js")).toBeUndefined();
  });

  it("生产源码使用未声明的 workspace 包时失败关闭", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace("@hoox/sandbox", "package", {}),
        workspace("@hoox/persistence", "package", {}, [
          { path: "src/a.ts", specifiers: ["@hoox/sandbox"] },
        ]),
      ],
    });
    expect(issues).toEqual([
      "runtime-ts/packages/persistence/src/a.ts 导入了未声明的依赖 @hoox/sandbox",
    ]);
  });

  it("测试源码可使用 devDependencies 与根工具链，生产源码不可", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace(
          "@hoox/x",
          "package",
          {},
          [
            { path: "src/a.test.ts", specifiers: ["vitest", "fixture-lib"] },
            { path: "src/a.ts", specifiers: ["fixture-lib"] },
          ],
          { "fixture-lib": "1.0.0" },
        ),
      ],
    });
    expect(issues).toEqual(["runtime-ts/packages/x/src/a.ts 导入了未声明的依赖 fixture-lib"]);
  });

  it("纯类型包由 @types 声明满足", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace("@hoox/web", "app", {}, [{ path: "src/a.ts", specifiers: ["mdast"] }], {
          "@types/mdast": "4.0.4",
        }),
      ],
    });
    expect(issues).toEqual([]);
  });

  it("禁止边只约束运行时依赖，测试装配可使用 devDependencies", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace("@hoox/sandbox", "package", {}),
        workspace("@hoox/pi-adapter", "package", {}, [], { "@hoox/sandbox": "workspace:*" }),
      ],
    });
    expect(issues).toEqual([]);
    expect(
      validateWorkspaceDependencies({
        rootManifest,
        workspaces: [
          workspace("@hoox/sandbox", "package", {}),
          workspace("@hoox/pi-adapter", "package", { "@hoox/sandbox": "workspace:*" }),
        ],
      }),
    ).toEqual(["@hoox/pi-adapter 不得依赖 @hoox/sandbox"]);
  });

  it("生产源码不得使用 persistence 聚合根入口", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace("@hoox/persistence", "package", {}),
        workspace("@hoox/scheduler", "app", { "@hoox/persistence": "workspace:*" }, [
          { path: "src/a.ts", specifiers: ["@hoox/persistence"] },
          { path: "src/b.ts", specifiers: ["@hoox/persistence/postgres"] },
          { path: "src/a.test.ts", specifiers: ["@hoox/persistence"] },
        ]),
      ],
    });
    expect(issues).toEqual([
      "runtime-ts/apps/scheduler/src/a.ts 必须从 @hoox/persistence 的职责子入口导入，不得使用聚合根入口",
    ]);
  });

  it("拒绝契约层反向依赖实现与应用间依赖", () => {
    const issues = validateWorkspaceDependencies({
      rootManifest,
      workspaces: [
        workspace("@hoox/pi-adapter", "package", {}),
        workspace("@hoox/run-contracts", "package", { "@hoox/pi-adapter": "workspace:*" }),
        workspace("@hoox/api", "app", {}),
        workspace("@hoox/skill-admin-api", "app", { "@hoox/api": "workspace:*" }),
        workspace("@hoox/admin-control-api", "app", { "@hoox/skill-admin-api": "workspace:*" }),
        workspace("@hoox/memory", "package", { "@hoox/api": "workspace:*" }),
      ],
    });
    expect(issues).toEqual([
      "@hoox/run-contracts 不得依赖 @hoox/pi-adapter",
      "共享包 @hoox/memory 不得依赖应用 @hoox/api",
      "应用 @hoox/skill-admin-api 不得依赖应用 @hoox/api",
    ]);
  });
});
