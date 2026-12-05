import { describe, expect, it } from "vitest";
import {
  findUnusedExports,
  validateUnusedExportContract,
} from "../scripts/validate-unused-exports.mjs";

/** 单元测试使用空白名单，避免仓库白名单的失效项干扰各条规则的断言。 */
const findIssues = (
  files: Parameters<typeof findUnusedExports>[0],
  allowlist: Parameters<typeof findUnusedExports>[1] = [],
  options?: Parameters<typeof findUnusedExports>[2],
) => findUnusedExports(files, allowlist, options);

const production = (path: string, source: string) => ({ path, source, definitions: true });
const reference = (path: string, source: string) => ({ path, source, definitions: false });

const domainValue = (source: string) =>
  production("runtime-ts/packages/domain/src/value.ts", source);
const domainBarrel = reference(
  "runtime-ts/packages/domain/src/index.ts",
  'export * from "./value.js";\n',
);

describe("生产源码零引用导出契约", () => {
  it("仓库当前没有未白名单的生产零引用导出", () => {
    expect(validateUnusedExportContract()).toEqual([]);
    // 全仓解析 TypeScript AST，并行全量测试时超过默认 5 秒，显式放宽。
  }, 60_000);

  it("只有声明而没有任何引用的生产导出会被报告", () => {
    const issues = findIssues([
      production("runtime-ts/packages/a/src/a.ts", "export function orphan() {}\n"),
    ]);
    expect(issues).toEqual([
      "runtime-ts/packages/a/src/a.ts:1 导出 orphan 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由",
    ]);
  });

  it("生产文件的导入（且被使用）视为使用", () => {
    expect(
      findIssues([
        production("runtime-ts/packages/a/src/a.ts", "export const used = 1;\n"),
        reference(
          "runtime-ts/apps/web/src/main.ts",
          'import { used } from "../../../packages/a/src/a.ts";\nconsole.log(used);\n',
        ),
      ]),
    ).toEqual([]);
  });

  it("仅在定义文件内部由活跃根使用的导出不被判为零引用", () => {
    expect(
      findIssues([
        production(
          "runtime-ts/packages/a/src/a.ts",
          "export type Shape = { readonly id: string };\nexport const make = (): Shape => ({ id: 'x' });\nconsole.log(make());\n",
        ),
      ]),
    ).toEqual([]);
  });

  it("重导出语句不计为引用，因此只经 barrel 转发的导出仍被发现", () => {
    const issues = findIssues([
      production("runtime-ts/packages/a/src/value.ts", "export const forwarded = 1;\n"),
      reference("runtime-ts/packages/a/src/index.ts", 'export { forwarded } from "./value.js";\n'),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 forwarded 没有仓内引用");
  });

  it("测试文件本身不作为定义来源，声明文件不作为引用来源", () => {
    expect(
      findIssues([
        reference("runtime-ts/packages/a/src/a.test.ts", "export const onlyInTests = 1;\n"),
        reference("runtime-ts/packages/a/src/a.d.mts", "export declare const declared: number;\n"),
        production("runtime-ts/packages/a/src/b.ts", "export const declared = 1;\n"),
      ]),
    ).toHaveLength(1);
  });

  it("白名单项必须仍然是违规导出，失效项会失败", () => {
    const allowlist = [{ path: "runtime-ts/packages/a/src/a.ts", name: "kept", reason: "测试" }];
    expect(
      findIssues(
        [production("runtime-ts/packages/a/src/a.ts", "export const kept = 1;\n")],
        allowlist,
      ),
    ).toEqual([]);
    expect(
      findIssues(
        [production("runtime-ts/packages/a/src/a.ts", "export const other = 1;\n")],
        allowlist,
      ),
    ).toEqual([
      "runtime-ts/packages/a/src/a.ts:1 导出 other 没有仓内引用；请删除定义，或在 scripts/validate-unused-exports.mjs 的白名单中写明保留理由",
      "白名单项已失效：runtime-ts/packages/a/src/a.ts 的 kept 不再违反导出门禁，请移除该项",
    ]);
  });

  it("白名单项指向已删除的定义时失败（防止白名单腐烂）", () => {
    expect(
      findIssues(
        [
          production(
            "runtime-ts/packages/a/src/a.ts",
            "export const other = 1;\nconsole.log(other);\n",
          ),
        ],
        [{ path: "runtime-ts/packages/a/src/a.ts", name: "removed", reason: "已删除" }],
      ),
    ).toEqual([
      "白名单项已失效：runtime-ts/packages/a/src/a.ts 的 removed 不再违反导出门禁，请移除该项",
    ]);
  });

  it("白名单项必须写明理由", () => {
    expect(
      findIssues(
        [production("runtime-ts/packages/a/src/a.ts", "export const kept = 1;\n")],
        [{ path: "runtime-ts/packages/a/src/a.ts", name: "kept", reason: " " }],
      ),
    ).toEqual(["白名单项缺少理由：runtime-ts/packages/a/src/a.ts 的 kept"]);
  });

  it("未被使用的导入不算引用", () => {
    expect(
      findIssues([
        domainValue("export const x = 1;\n"),
        reference(
          "runtime-ts/apps/web/src/main.ts",
          'import { x } from "../../../packages/domain/src/value.js";\n',
        ),
      ]),
    ).toHaveLength(1);
  });
});

describe("领域与协议包的测试引用规则", () => {
  it("领域导出只被测试文件引用时失败", () => {
    const issues = findIssues([
      domainValue("export function onlyTests() { return 1; }\n"),
      reference(
        "tests/domain/value.test.ts",
        'import { onlyTests } from "../../runtime-ts/packages/domain/src/value.js";\nexpect(onlyTests()).toBe(1);\n',
      ),
    ]);
    expect(issues).toEqual([
      "runtime-ts/packages/domain/src/value.ts:1 导出 onlyTests 只被测试文件引用（tests/domain/value.test.ts）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由",
    ]);
  });

  it("协议导出只被包内测试引用时失败", () => {
    const issues = findIssues([
      production("runtime-ts/packages/protocol/src/dto.ts", "export const FooSchema = 1;\n"),
      reference(
        "runtime-ts/packages/protocol/src/dto.test.ts",
        'import { FooSchema } from "./dto.js";\nexpect(FooSchema).toBe(1);\n',
      ),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 FooSchema 只被测试文件引用");
  });

  it("应用内部未经公开入口暴露的导出只被测试引用时不构成违规", () => {
    expect(
      findIssues([
        production("runtime-ts/apps/web/src/view.ts", "export const onlyTests = 1;\n"),
        reference(
          "runtime-ts/apps/web/src/view.test.ts",
          'import { onlyTests } from "./view.js";\nexpect(onlyTests).toBe(1);\n',
        ),
      ]),
    ).toEqual([]);
  });

  it("同名标识符碰撞不构成引用", () => {
    const issues = findIssues([
      domainValue("export function deactivate(id: string) { return id; }\n"),
      production(
        "runtime-ts/apps/admin-web/src/control-api.ts",
        "const controlApi = {\n  deactivate(id: string) { return id; },\n  run() { return controlApi.deactivate('x'); },\n};\nconsole.log(controlApi.run());\n",
      ),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 deactivate 没有仓内引用");
  });

  it("经 barrel 转出并被生产代码导入的导出通过", () => {
    expect(
      findIssues([
        domainValue("export const used = 1;\n"),
        domainBarrel,
        reference(
          "runtime-ts/apps/web/src/main.ts",
          'import { used } from "../../../packages/domain/src/index.js";\nconsole.log(used);\n',
        ),
      ]),
    ).toEqual([]);
  });

  it("命名空间导入按成员计为引用", () => {
    const issues = findIssues([
      domainValue("export const used = 1;\nexport const unused = 2;\n"),
      reference(
        "runtime-ts/apps/web/src/main.ts",
        'import * as value from "../../../packages/domain/src/value.js";\nconsole.log(value.used);\n',
      ),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 unused 没有仓内引用");
  });

  it("类型导入 import(...).Name 只使用具名导出", () => {
    const issues = findIssues([
      domainValue("export type Used = number;\nexport type Other = string;\n"),
      reference(
        "runtime-ts/apps/web/src/main.ts",
        'export const n = 1 as import("../../../packages/domain/src/value.js").Used;\n',
      ),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("导出 Other 没有仓内引用");
  });

  it("裸包名导入经包入口解析", () => {
    expect(
      findIssues(
        [
          domainValue("export const used = 1;\n"),
          reference(
            "runtime-ts/apps/web/src/main.ts",
            'import { used } from "@hoox/domain";\nconsole.log(used);\n',
          ),
        ],
        [],
        { packageEntries: new Map([["@hoox/domain", "runtime-ts/packages/domain/src/value.ts"]]) },
      ),
    ).toEqual([]);
  });

  it("只被不可达代码引用的领域导出失败（死代码链不保活）", () => {
    const issues = findIssues([
      domainValue(
        "export function live1() { return 1; }\nexport function viaDead() { return live1(); }\n",
      ),
      reference(
        "tests/domain/value.test.ts",
        'import { viaDead } from "../../runtime-ts/packages/domain/src/value.js";\nexpect(viaDead()).toBe(1);\n',
      ),
    ]);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain("导出 live1 只被不可达的生产代码引用");
    expect(issues[1]).toContain("导出 viaDead 只被测试文件引用");
  });

  it("白名单可放行领域测试接缝", () => {
    expect(
      findIssues(
        [
          domainValue("export const seam = 1;\n"),
          reference(
            "tests/domain/value.test.ts",
            'import { seam } from "../../runtime-ts/packages/domain/src/value.js";\nexpect(seam).toBe(1);\n',
          ),
        ],
        [{ path: "runtime-ts/packages/domain/src/value.ts", name: "seam", reason: "测试期望值" }],
      ),
    ).toEqual([]);
  });
});

describe("持久层公开入口的测试引用规则", () => {
  const persistenceEntries = new Map([
    ["@hoox/persistence/postgres", "runtime-ts/packages/persistence/src/entrypoints/postgres.ts"],
  ]);
  const persistenceEntrypoint = reference(
    "runtime-ts/packages/persistence/src/entrypoints/postgres.ts",
    'export { publicOnlyTests } from "../pg-store.js";\n',
  );
  const persistenceStore = production(
    "runtime-ts/packages/persistence/src/pg-store.ts",
    "export function publicOnlyTests() { return 1; }\n",
  );
  // 内部导出的定义文件；由生产模块顶层语句使用，避免它本身被判为零引用。
  const internalStore = production(
    "runtime-ts/packages/persistence/src/pg-internal.ts",
    "export function internalOnlyTests() { return 2; }\n",
  );
  const persistenceConsumer = production(
    "runtime-ts/packages/persistence/src/pg-consumer.ts",
    'import { internalOnlyTests } from "./pg-internal.js";\nfunction run() { return internalOnlyTests(); }\nrun();\n',
  );

  it("公开入口导出链解析到的定义只被测试文件引用时失败", () => {
    const issues = findIssues(
      [
        persistenceStore,
        persistenceEntrypoint,
        reference(
          "tests/persistence/store.test.ts",
          'import { publicOnlyTests } from "../../runtime-ts/packages/persistence/src/entrypoints/postgres.js";\nexpect(publicOnlyTests()).toBe(1);\n',
        ),
      ],
      [],
      { packageEntries: persistenceEntries },
    );
    expect(issues).toEqual([
      "runtime-ts/packages/persistence/src/pg-store.ts:1 导出 publicOnlyTests 只被测试文件引用（tests/persistence/store.test.ts）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由",
    ]);
  });

  it("未经公开入口的包内内部导出只被测试引用时失败", () => {
    const issues = findIssues(
      [
        internalStore,
        reference(
          "tests/persistence/internal.test.ts",
          'import { internalOnlyTests } from "../../runtime-ts/packages/persistence/src/pg-internal.js";\nexpect(internalOnlyTests()).toBe(2);\n',
        ),
      ],
      [],
      { packageEntries: persistenceEntries },
    );
    expect(issues).toEqual([
      "runtime-ts/packages/persistence/src/pg-internal.ts:1 导出 internalOnlyTests 只被测试文件引用（tests/persistence/internal.test.ts）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由",
    ]);
  });

  it("未经公开入口的持久层内部导出被生产代码使用时通过", () => {
    expect(
      findIssues(
        [
          internalStore,
          persistenceConsumer,
          reference(
            "tests/persistence/internal.test.ts",
            'import { internalOnlyTests } from "../../runtime-ts/packages/persistence/src/pg-internal.js";\nexpect(internalOnlyTests()).toBe(2);\n',
          ),
        ],
        [],
        { packageEntries: persistenceEntries },
      ),
    ).toEqual([]);
  });

  it("公开入口导出被生产代码使用时通过", () => {
    expect(
      findIssues(
        [
          persistenceStore,
          persistenceEntrypoint,
          reference(
            "runtime-ts/apps/api/src/main.ts",
            'import { publicOnlyTests } from "@hoox/persistence/postgres";\nconsole.log(publicOnlyTests());\n',
          ),
        ],
        [],
        { packageEntries: persistenceEntries },
      ),
    ).toEqual([]);
  });
});

describe("全部 @hoox 公开入口的测试引用规则", () => {
  const sandboxEntries = new Map([
    ["@hoox/sandbox", "runtime-ts/packages/sandbox/src/index.ts"],
    ["@hoox/sandbox/smoke-env", "runtime-ts/packages/sandbox/src/smoke-env.ts"],
    ["@hoox/sandbox/testing", "runtime-ts/packages/sandbox/src/testing/fake.ts"],
  ]);
  const sandboxBarrel = reference(
    "runtime-ts/packages/sandbox/src/index.ts",
    'export { rootOnlyTests } from "./root.js";\n',
  );
  const sandboxRoot = production(
    "runtime-ts/packages/sandbox/src/root.ts",
    "export function rootOnlyTests() { return 1; }\n",
  );
  const smokeEnv = production(
    "runtime-ts/packages/sandbox/src/smoke-env.ts",
    "export function smokeOnlyTests() { return 2; }\n",
  );
  const smokeEnvEntry = reference(
    "runtime-ts/packages/sandbox/src/smoke-env.ts",
    "export const marker = 0;\n",
  );

  it("非领域包的公开入口导出只被测试文件引用时失败", () => {
    const issues = findIssues(
      [
        sandboxRoot,
        sandboxBarrel,
        reference(
          "tests/sandbox/root.test.ts",
          'import { rootOnlyTests } from "@hoox/sandbox";\nexpect(rootOnlyTests()).toBe(1);\n',
        ),
      ],
      [],
      { packageEntries: sandboxEntries },
    );
    expect(issues).toEqual([
      "runtime-ts/packages/sandbox/src/root.ts:1 导出 rootOnlyTests 只被测试文件引用（tests/sandbox/root.test.ts）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由",
    ]);
  });

  it("冒烟子入口（/smoke-env）的导出只被测试引用时不失败", () => {
    expect(
      findIssues(
        [
          smokeEnv,
          smokeEnvEntry,
          reference(
            "tests/sandbox/smoke-env.test.ts",
            'import { smokeOnlyTests } from "@hoox/sandbox/smoke-env";\nexpect(smokeOnlyTests()).toBe(2);\n',
          ),
        ],
        [],
        { packageEntries: sandboxEntries },
      ),
    ).toEqual([]);
  });
});

describe("非导出顶层声明的可达性边界", () => {
  const entries = new Map([
    ["@hoox/resource", "runtime-ts/packages/resource/src/index.ts"],
    ["@hoox/persistence/thread", "runtime-ts/packages/persistence/src/entrypoints/thread.ts"],
  ]);

  it("死导出类的私有辅助函数不能保活公开导出（即使同文件另有活跃导出）", () => {
    const issues = findIssues(
      [
        production(
          "runtime-ts/packages/resource/src/index.ts",
          "export function liveContract() { return 1; }\nexport function deadContract() { return 2; }\n",
        ),
        production(
          "runtime-ts/packages/persistence/src/pg-library.ts",
          [
            'import { deadContract, liveContract } from "@hoox/resource";',
            "export type DeadResult = { readonly ok: boolean };",
            "export class LiveCatalog { run() { return liveHelper(); } }",
            "export class DeadPromotion { commit(): DeadResult { return deadHelper(); } }",
            "function liveHelper() { return liveContract(); }",
            "function deadHelper(): DeadResult { deadContract(); return { ok: true }; }",
          ].join("\n"),
        ),
        reference(
          "runtime-ts/packages/persistence/src/entrypoints/thread.ts",
          'export type { DeadResult } from "../pg-library.js";\n',
        ),
        reference(
          "runtime-ts/apps/api/src/main.ts",
          'import { LiveCatalog } from "../../../packages/persistence/src/pg-library.js";\nconsole.log(new LiveCatalog().run());\n',
        ),
        reference(
          "tests/integration/resource.test.ts",
          'import { DeadPromotion } from "../../runtime-ts/packages/persistence/src/pg-library.js";\nexpect(new DeadPromotion().commit()).toEqual({ ok: true });\n',
        ),
      ],
      [],
      { packageEntries: entries },
    );
    expect(issues).toEqual([
      "runtime-ts/packages/persistence/src/pg-library.ts:2 导出 DeadResult 只被不可达的生产代码引用（runtime-ts/packages/persistence/src/pg-library.ts）；请删除定义及其引用链，或在白名单中写明保留理由",
      "runtime-ts/packages/persistence/src/pg-library.ts:4 导出 DeadPromotion 只被测试文件引用（tests/integration/resource.test.ts）；生产代码不使用，请删除定义及其测试，或在白名单中写明测试接缝或契约理由",
      "runtime-ts/packages/resource/src/index.ts:2 导出 deadContract 只被不可达的生产代码引用（runtime-ts/packages/persistence/src/pg-library.ts）；请删除定义及其引用链，或在白名单中写明保留理由",
    ]);
  });

  it("应用内死导出类的私有辅助函数也不能保活共享包的公开导出", () => {
    const issues = findIssues(
      [
        production(
          "runtime-ts/packages/resource/src/index.ts",
          "export function deadContract() { return 2; }\n",
        ),
        production(
          "runtime-ts/apps/worker/src/dead-worker.ts",
          [
            'import { deadContract } from "@hoox/resource";',
            "export class DeadWorker { run() { return deadHelper(); } }",
            "function deadHelper() { return deadContract(); }",
          ].join("\n"),
        ),
        reference(
          "runtime-ts/apps/worker/src/dead-worker.test.ts",
          'import { DeadWorker } from "./dead-worker.js";\nexpect(new DeadWorker().run()).toBe(2);\n',
        ),
      ],
      [],
      { packageEntries: entries },
    );
    expect(issues).toEqual([
      "runtime-ts/packages/resource/src/index.ts:1 导出 deadContract 只被不可达的生产代码引用（runtime-ts/apps/worker/src/dead-worker.ts）；请删除定义及其引用链，或在白名单中写明保留理由",
    ]);
  });
});
