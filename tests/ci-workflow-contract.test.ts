import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const repositoryRoot = new URL("../", import.meta.url);

function source(path: string): string {
  return readFileSync(new URL(path, repositoryRoot), "utf8");
}

function ciJob(name: string, path = ".github/workflows/ci.yml"): string {
  const workflow = source(path);
  const job = new RegExp(`^  ${name}:\\r?\\n([\\s\\S]*?)(?=^  [\\w-]+:|$(?![\\s\\S]))`, "mu").exec(
    workflow,
  )?.[1];
  expect(job, `CI Job ${name} 必须存在`).toBeDefined();
  return job ?? "";
}

function workspaceManifestPaths(): readonly string[] {
  return ["runtime-ts/apps", "runtime-ts/packages"].flatMap((directory) =>
    readdirSync(new URL(directory, repositoryRoot), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${directory}/${entry.name}/package.json`),
  );
}

describe("CI 工作流效率契约", () => {
  it("工程、进程与 M4 Job 只依赖路径与复用判定，工程 Job 复用单一 clean 检查入口并追加生产依赖漏洞审计", () => {
    const engineering = ciJob("engineering-checks");
    expect(engineering).toContain("run: pnpm check:clean-workspace");
    expect(engineering).toContain("run: pnpm security:audit:production");
    expect(engineering).not.toContain("pnpm api:openapi:check");
    expect(engineering).not.toContain("pnpm check:integration-suites");
    expect(engineering).not.toContain("pnpm config:check:production");

    for (const jobName of [
      "engineering-checks",
      "process-portability",
      "m4-development-blackbox",
    ]) {
      expect(ciJob(jobName)).toContain("needs: [path-gates]");
      expect(ciJob(jobName)).not.toContain("continue-on-error:");
    }
    expect(ciJob("process-portability")).toContain("pnpm test:process-runtime:clean");
    expect(ciJob("m4-development-blackbox")).toContain("pnpm test:integration:m4:clean");
  });

  it("Ubuntu 与 Windows 进程骨架仅在复用 PR 证明时跳过环境准备与测试", () => {
    const [job, proof, ...fullRun] = ciJob("process-portability").split(/^ {6}- name: /mu);
    expect(job).toContain("name: 进程骨架（$" + "{{ matrix.os }}）");
    expect(job).not.toMatch(/^ {4}if:/mu);
    expect(proof).toContain("if: needs.path-gates.outputs.reuse == 'true'");
    expect(proof).toContain('test "$GITHUB_EVENT_NAME" = push');
    expect(proof).toContain('test "$GITHUB_REF" = refs/heads/main');
    expect(fullRun).toHaveLength(5);
    for (const step of fullRun) {
      expect(step).toContain("if: needs.path-gates.outputs.reuse != 'true'");
    }
  });

  it("每个 M4 套件仅归属一个实际运行的分片，原必需门禁汇总全部结果", () => {
    const job = ciJob("m4-development-blackbox");
    expect(job).toContain("shard: [agent, platform, worker]");
    expect(job).toContain("fail-fast: false");
    const manifest = JSON.parse(source("tests/integration/suites.json")) as {
      suites: { id: string; job: string }[];
    };
    const steps = job.split(/^      - name: /mu);
    for (const suite of manifest.suites.filter(
      (suite) => suite.job === "m4-development-blackbox",
    )) {
      const command =
        suite.id === "postgres-run-worker"
          ? "run: pnpm test:integration:m4:clean"
          : `run: node scripts/integration-suites.mjs run ${suite.id}`;
      const owners = steps.filter((step) =>
        step.split(/\r?\n/u).some((line) => line.trim() === command),
      );
      expect(owners, suite.id).toHaveLength(1);
      expect(owners[0]).toMatch(
        /^        if: \$\{\{ matrix\.shard == '(agent|platform|worker)' \}\}$/mu,
      );
    }
    const platformSteps = steps.filter((step) =>
      step.includes("if: $" + "{{ matrix.shard == 'platform' }}"),
    );
    expect(platformSteps.at(-1)).toContain("run: pnpm test:integration:m4:clean");
    const gate = ciJob("m4-required");
    expect(gate).toContain("name: M4 开发黑盒（Linux PostgreSQL）");
    expect(gate).toContain("needs: [path-gates, m4-development-blackbox]");
    expect(gate).toContain("if: $" + "{{ always() }}");
    expect(gate).toContain("M4_RESULT: $" + "{{ needs.m4-development-blackbox.result }}");
    expect(gate).toContain('test "$M4_RESULT" = success');
    expect(gate).not.toContain("continue-on-error:");
  });

  it.each([
    [
      ".github/workflows/ci.yml",
      "m4-development-blackbox",
      ["postgres-skill-center", "object-storage-conformance"],
    ],
    [".github/workflows/nightly-integration.yml", "blob-lifecycle", ["postgres-blob-lifecycle"]],
  ] as const)("%s 的 %s 在各自套件之前共用唯一的 SeaweedFS 启动入口", (path, name, suites) => {
    const job = ciJob(name, path);
    const starts = [
      ...job.matchAll(/^ {8}run: bash \.github\/scripts\/start-ci-seaweedfs\.sh\r?$/gmu),
    ];
    expect(starts).toHaveLength(1);
    expect(source(path)).not.toMatch(/chrislusf\/seaweedfs:|s3\.bucket\.create/u);
    for (const suite of suites) {
      expect(job.indexOf(`integration-suites.mjs run ${suite}`), suite).toBeGreaterThan(
        starts[0]?.index ?? 0,
      );
    }
  });

  it("M4 与 PostgreSQL 集成 Job 只通过显式套件清单运行，不再手写用例标题过滤", () => {
    for (const jobName of ["m4-development-blackbox", "postgres-integration"]) {
      const job = ciJob(jobName);
      expect(job, jobName).not.toMatch(/-t "/u);
      expect(job, jobName).not.toMatch(/vitest run --config vitest\.integration\.config\.ts/u);
    }
  });

  it("每个声明在清单中的套件都由对应 CI Job 执行一次，且 CI 中引用的套件都已声明", () => {
    const manifest = JSON.parse(source("tests/integration/suites.json")) as {
      suites: { id: string; job: string }[];
    };
    // 黑盒步骤通过 pnpm 脚本间接执行套件，需沿脚本引用展开后再比对。
    const scripts = (JSON.parse(source("package.json")) as { scripts: Record<string, string> })
      .scripts;
    const suitesOf = (text: string, seen = new Set<string>()): string[] => {
      const ids = [...text.matchAll(/integration-suites\.mjs run ([a-z0-9-]+)/gu)].map(
        (match) => match[1] ?? "",
      );
      for (const match of text.matchAll(/pnpm ([\w:.-]+)/gu)) {
        const script = match[1] ?? "";
        if (scripts[script] !== undefined && !seen.has(script)) {
          ids.push(...suitesOf(scripts[script], new Set([...seen, script])));
        }
      }
      return ids;
    };
    const invoked = new Map<string, string[]>();
    for (const jobName of ["m4-development-blackbox", "postgres-integration"]) {
      for (const id of suitesOf(ciJob(jobName))) {
        const jobs = invoked.get(id) ?? [];
        jobs.push(jobName);
        invoked.set(id, jobs);
      }
    }
    for (const suite of manifest.suites) {
      if (suite.job === "m4-development-blackbox" || suite.job === "postgres-integration") {
        expect(invoked.get(suite.id), suite.id).toEqual([suite.job]);
      }
    }
    const declared = new Set(manifest.suites.map((suite) => suite.id));
    for (const [id] of invoked) {
      expect(declared.has(id), `CI 引用了未声明的套件 ${id}`).toBe(true);
    }
  });

  it("工程基线校验汇总工程与新增门禁，仅路径分类显式判定不适用时允许浏览器门禁跳过", () => {
    const gate = ciJob("verify");
    expect(gate).toContain("name: 工程基线校验");
    expect(gate).toContain("if: $" + "{{ always() }}");
    expect(gate).toContain(
      "needs: [path-gates, engineering-checks, postgres-integration, browser-file-preview, npm-consumer]",
    );
    expect(gate).not.toContain("continue-on-error:");
    expect(gate).toContain("PATH_GATES_RESULT: $" + "{{ needs.path-gates.result }}");
    expect(gate).toContain("ENGINEERING_RESULT: $" + "{{ needs.engineering-checks.result }}");
    expect(gate).toContain("BROWSER_SHOULD_RUN: $" + "{{ needs.path-gates.outputs.browser }}");
    expect(gate).toContain('test "$PATH_GATES_RESULT" = success');
    expect(gate).toContain('test "$ENGINEERING_RESULT" = success');
    expect(gate).toContain('test "$NPM_CONSUMER_RESULT" = success');
    expect(gate).toContain('test "$POSTGRES_INTEGRATION_RESULT" = success');
    expect(gate).toContain('if [ "$BROWSER_SHOULD_RUN" = "false" ]; then');
    expect(gate).toContain('test "$BROWSER_RESULT" = success');
  });

  it("npm 消费者门禁使用打包产物验证，不获取发布权限", () => {
    const workflowPath = ".github/workflows/npm-pack.yml";
    expect(ciJob("npm-consumer")).toContain(`uses: ./${workflowPath}`);
    const pack = ciJob("pack", workflowPath);
    expect(pack).toContain('pnpm npm:pack "$RUNNER_TEMP/hoox-npm"');
    for (const reactMajor of [18, 19]) {
      expect(pack).toContain(`node scripts/smoke-npm.mjs "$RUNNER_TEMP/hoox-npm" ${reactMajor}`);
    }
    expect(source(workflowPath)).not.toMatch(/id-token:|\bnpm\s+(?:stage\s+)?publish\b/u);
  });

  it("M4、PostgreSQL 集成、浏览器与夜间 Job 在同一 Job 内合并为单次拓扑构建", () => {
    const m4 = ciJob("m4-development-blackbox");
    const m4BeforeClean = m4.slice(0, m4.indexOf("pnpm test:integration:m4:clean"));
    expect(m4BeforeClean.match(/pnpm .*build/gu)).toHaveLength(1);
    expect(m4).toContain("pnpm test:integration:m4:clean");

    const pg = ciJob("postgres-integration");
    expect(pg.match(/pnpm --filter .* build/gu)).toHaveLength(1);
    expect(pg).toContain("shard: [foundation, core-remaining]");

    const browser = ciJob("browser", ".github/workflows/ci-browser-shard.yml");
    expect(browser.match(/pnpm --filter .* build/gu)).toHaveLength(1);

    const nightly = ciJob("blob-lifecycle", ".github/workflows/nightly-integration.yml");
    expect(nightly.match(/pnpm --filter .* build/gu)).toHaveLength(1);
  });

  it("Quickstart 与浏览器 Job 接入路径门禁，并保留定时完整冷启动", () => {
    const workflow = source(".github/workflows/ci.yml");
    expect(workflow).toContain("schedule:");
    expect(ciJob("path-gates")).toContain("run: node scripts/ci-path-gate.mjs");
    expect(ciJob("developer-quickstart")).toContain(
      "if: $" + "{{ needs.path-gates.outputs.quickstart == 'true' }}",
    );
    expect(ciJob("process-portability")).toContain("os: [ubuntu-latest, windows-latest]");
    for (const suite of ["web", "admin"]) {
      for (const shard of [1, 2]) {
        const job = ciJob(`browser-${suite}-${shard}`);
        expect(job).toContain("needs: [path-gates]");
        expect(job).toContain("if: needs.path-gates.outputs.browser == 'true'");
        expect(job).toContain("uses: ./.github/workflows/ci-browser-shard.yml");
        expect(job).toContain(`suite: ${suite === "web" ? "web" : "admin-web"}`);
        expect(job).toContain(`shard: ${shard}`);
      }
    }
  });

  it("浏览器汇总保留检查名，任一预期分片失败、取消、跳过或缺少结果时失败", () => {
    const gate = ciJob("browser-file-preview");
    expect(gate).toContain("name: Chromium 文件预览浏览器测试");
    expect(gate).toContain(
      "needs: [path-gates, browser-web-1, browser-web-2, browser-admin-1, browser-admin-2]",
    );
    expect(gate).toContain(
      "always() && (needs.path-gates.result != 'success' || needs.path-gates.outputs.browser != 'false')",
    );
    const shardResults = {
      WEB_1_RESULT: "browser-web-1",
      WEB_2_RESULT: "browser-web-2",
      ADMIN_1_RESULT: "browser-admin-1",
      ADMIN_2_RESULT: "browser-admin-2",
    };
    expect(gate).not.toContain("continue-on-error:");
    expect(gate).toContain('test "$PATH_GATES_RESULT" = success');
    expect(gate).toContain('test "$BROWSER_SHOULD_RUN" = true');
    for (const [key, job] of Object.entries(shardResults)) {
      expect(gate).toContain(`${key}: \${{ needs.${job}.result }}`);
      expect(gate).toContain(`test "$${key}" = success`);
    }
  });

  it("main push 的 CI 与 Demo 独立于 macOS runner，PR 和定时冷启动复用同一测试", () => {
    const ci = source(".github/workflows/ci.yml");
    const macosPath = ".github/workflows/process-portability-macos.yml";
    const macos = source(macosPath);
    expect(ci).toContain("name: 持续集成");
    expect(ci).toContain("push:\n    branches: [main]");
    expect(ci).toContain(
      "group: ci-$" +
        "{{ github.workflow }}-$" +
        "{{ github.event_name }}-$" +
        "{{ github.event.pull_request.number || github.ref }}",
    );
    expect(ci).not.toMatch(/needs: [^\n]*process-portability-macos|runs-on: macos-latest/u);
    const caller = ciJob("process-portability-macos");
    expect(caller).toContain("needs: [path-gates]");
    expect(caller).toContain(
      "if: $" +
        "{{ github.event_name != 'push' && needs.path-gates.outputs.macos_process == 'true' }}",
    );
    expect(caller).toContain(`uses: ./${macosPath}`);
    expect(ciJob("path-gates")).toContain(
      "macos_process: $" + "{{ steps.classify.outputs.macos_process }}",
    );
    expect(macos).toMatch(/^on:\n  push:\n    branches: \[main\]\n  workflow_call:\n\n/mu);
    expect(macos).not.toMatch(/^concurrency:|^    if:|continue-on-error:/mu);
    const job = ciJob("process-portability-macos", macosPath);
    expect(job).toContain("runs-on: macos-latest");
    expect(job).toContain(
      'test "$(git rev-parse HEAD)" = "$(git rev-parse "$GITHUB_SHA^{commit}")"',
    );
    expect(job).toContain("pnpm test:process-runtime:clean");
  });

  it("Benchmark 冒烟在 M4 Worker 分片复用 PostgreSQL 和对象存储并上传四份报告", () => {
    const job = ciJob("m4-development-blackbox");
    expect(ciJob("path-gates")).toContain(
      "benchmark_smoke: $" + "{{ steps.classify.outputs.benchmark_smoke }}",
    );
    expect(job).toContain(
      "if: $" +
        "{{ matrix.shard == 'worker' && needs.path-gates.outputs.benchmark_smoke == 'true' }}",
    );
    expect(job).toContain("-U hooxing benchmark");
    expect(job.indexOf("run: bash .github/scripts/start-ci-seaweedfs.sh")).toBeLessThan(
      job.indexOf("node benchmark/main.mjs --suite ci-smoke"),
    );
    for (const file of ["manifest.json", "runs.ndjson", "summary.json", "report.md"]) {
      expect(job).toContain("$" + `{{ runner.temp }}/benchmark-smoke/${file}`);
    }
  });

  it("工程 Job 经统一 pnpm check 入口校验 OpenAPI、集成套件清单与开发/生产配置契约", () => {
    const packageJson = JSON.parse(source("package.json")) as {
      scripts: Record<string, string>;
    };
    const cleanCheck = packageJson.scripts["check:clean-workspace"] ?? "";
    const check = packageJson.scripts.check ?? "";

    expect(ciJob("engineering-checks")).toContain("run: pnpm check:clean-workspace");
    expect(cleanCheck).toContain("corepack pnpm check");
    expect(check).toContain("corepack pnpm api:openapi:check");
    expect(check).toContain("corepack pnpm check:integration-suites");
    expect(check).toContain("corepack pnpm config:check");
    expect(check).toContain("corepack pnpm config:check:production");
    // check:integration-suites 的 vitest list 会导入已构建的 workspace 包，必须在单次 build 之后执行。
    expect(check.indexOf("corepack pnpm build")).toBeLessThan(
      check.indexOf("corepack pnpm check:integration-suites"),
    );
  });

  it("浏览器镜像与 Playwright 版本一致，构建工作区依赖后运行两套浏览器测试", () => {
    const job = ciJob("browser", ".github/workflows/ci-browser-shard.yml");
    const manifest = JSON.parse(source("package.json")) as {
      devDependencies: Record<string, string>;
    };
    const image = job.match(
      /image: mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[a-f0-9]{64}$/mu,
    );
    expect(image?.[1]).toBe(manifest.devDependencies["@playwright/test"]);
    const buildCommand = 'pnpm --filter "@hoox/$BROWSER_SUITE^..." build';
    expect(job).toContain(buildCommand);
    expect(job).toContain("BROWSER_SHARD: $" + "{{ inputs.shard }}/2");
    for (const command of [
      'xvfb-run --auto-servernum --server-args="-screen 0 1600x1200x24" pnpm test:web:file-preview --shard="$BROWSER_SHARD"',
      'pnpm test:admin-web:browser --fully-parallel --shard="$BROWSER_SHARD"',
    ]) {
      expect(job.indexOf(command)).toBeGreaterThan(job.indexOf(buildCommand));
      expect(job.lastIndexOf(command)).toBe(job.indexOf(command));
    }
    const config = source("playwright.file-preview.config.ts");
    expect(config).toContain("reuseExistingServer: false");
    expect(config).not.toContain("reuseExistingServer: true");
    const adminConfig = source("playwright.admin-web.config.ts");
    expect(adminConfig).toContain("reuseExistingServer: false");
    expect(adminConfig).not.toContain("reuseExistingServer: true");
  });

  it("完整工程 Gate 只构建一次并复用构建结果", () => {
    const packageJson = JSON.parse(source("package.json")) as {
      scripts: Record<string, string>;
    };
    const check = packageJson.scripts.check ?? "";

    expect(check.match(/corepack pnpm build/gu)).toHaveLength(1);
    expect(check).toContain("corepack pnpm typecheck:built");
    expect(check).toContain("corepack pnpm test:built");
    expect(check).not.toContain("corepack pnpm typecheck &&");
    expect(check).not.toContain("corepack pnpm test &&");
    expect(packageJson.scripts["test:built"]).toBe("vitest run");

    expect(packageJson.scripts["typecheck:built"]).toBe(
      "tsc -p tsconfig.json && corepack pnpm --recursive --sort --if-present typecheck:built && " +
        "corepack pnpm --filter @cubesandbox/sdk typecheck",
    );

    for (const manifestPath of workspaceManifestPaths()) {
      const manifest = JSON.parse(source(manifestPath)) as { scripts?: Record<string, string> };
      const scripts = manifest.scripts ?? {};
      if (scripts.typecheck === undefined) continue;
      const regularBuildAlreadyTypechecks =
        scripts.build === "tsc -p tsconfig.json" &&
        scripts.typecheck === "tsc -p tsconfig.json --noEmit";
      if (!regularBuildAlreadyTypechecks) {
        expect(scripts["typecheck:built"], manifestPath).toBeDefined();
      }
    }
    const persistence = JSON.parse(source("runtime-ts/packages/persistence/package.json")) as {
      scripts: Record<string, string>;
    };
    expect(persistence.scripts["typecheck:built"]).toBe("tsc -p scripts/tsconfig.json");
    expect(packageJson.scripts["typecheck:built"]).toContain(
      "corepack pnpm --filter @cubesandbox/sdk typecheck",
    );
  });

  it("真实 Keycloak OIDC E2E 按完整路径触发，保留 main/定时冷启动并覆盖安全边界", () => {
    const workflow = source(".github/workflows/custom-oidc-e2e.yml");
    const scenario = source("scripts/custom-oidc-e2e.mjs");

    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("schedule:");
    expect(workflow).toContain("push:\n    branches: [main]\n    paths: &oidc-paths");
    expect(workflow).toContain("pull_request:\n    paths: *oidc-paths");
    for (const requiredPath of [
      "scripts/start-development.mjs",
      "scripts/ci-pr-proof.mjs",
      ".env.example",
      ".github/workflows/ci-tested-revision.yml",
      "scripts/cleanup-quickstart.mjs",
      "runtime-ts/apps/admin-web/src/user-app-settings.tsx",
      "runtime-ts/packages/persistence/**",
    ]) {
      expect(workflow, requiredPath).toContain(`"${requiredPath}"`);
    }
    expect(workflow).toContain("runs-on: ubuntu-24.04");
    expect(workflow).toContain("playwright install --with-deps chromium");
    const revision = ciJob("tested-revision", ".github/workflows/custom-oidc-e2e.yml");
    expect(revision).toContain("if: github.event_name == 'pull_request'");
    expect(revision).toContain("uses: ./.github/workflows/ci-tested-revision.yml");
    const job = ciJob("keycloak-login", ".github/workflows/custom-oidc-e2e.yml");
    const [, checkout, proof, ...e2e] = job.split(/^ {6}- name: /mu);
    expect(checkout).toContain("actions/checkout@");
    expect(proof).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(proof).toContain("run: node scripts/ci-pr-proof.mjs --oidc");
    for (const step of e2e) expect(step).toContain("steps.proof.outputs.reuse != 'true'");
    expect(e2e.join("\n")).toContain("run: node scripts/custom-oidc-e2e.mjs");
    expect(workflow).toContain(
      "cancel-in-progress: $" + "{{ github.event_name == 'pull_request' }}",
    );
    expect(scenario).toContain("quay.io/keycloak/keycloak:26.3.3");
    expect(scenario).toContain("/v1/admin/control/identity");
    expect(scenario).toContain("${expectedState}-mismatch");
    expect(scenario).toContain("Unverified OIDC email was linked to the existing account");
    expect(scenario).toContain("Disabled provider button is still visible");
  });

  it("PR 取消过期运行而 main 保持完整", () => {
    const workflow = source(".github/workflows/ci.yml");

    expect(workflow).toContain(
      "cancel-in-progress: $" + "{{ github.event_name == 'pull_request' }}",
    );
  });

  it("发布镜像演练与打标签发布使用同一组构建参数和清单合并脚本，且不写外部仓库", () => {
    const buildInputs = (path: string) => {
      const job = ciJob("build", path);
      const inputs =
        /uses: docker\/build-push-action@(\S+)\n {8}with:\n([\s\S]*?)(?=\n {6}- |$)/u.exec(job);
      expect(inputs, path).not.toBeNull();
      const kept = (inputs?.[2] ?? "")
        .split("\n")
        .filter((line) => !/^ {10}(?:push|tags|outputs):/u.test(line))
        .join("\n")
        .trim();
      return `${inputs?.[1]}\n${kept}`;
    };
    const release = ".github/workflows/publish-image.yml";
    const check = ".github/workflows/publish-image-check.yml";

    expect(buildInputs(check)).toBe(buildInputs(release));
    for (const path of [release, check])
      expect(ciJob("manifest", path)).toContain(
        'run: scripts/merge-image-manifest.sh "$IMAGE_NAME" "$TAG"',
      );
    expect(source(check)).not.toMatch(/packages: write|docker\/login-action|ghcr\.io/u);
  });

  it("标签镜像发布在构建和写入 GHCR 前要求该标签提交通过 macOS 测试", () => {
    const release = ".github/workflows/publish-image.yml";
    expect(source(release)).toContain('tags: ["v*"]');
    const macos = ciJob("process-portability-macos", release);
    expect(macos).toContain(
      "vars.HOOX_PUBLISH_IMAGE == 'true' && github.repository == 'hooxing/hoox'",
    );
    expect(macos).toContain("uses: ./.github/workflows/process-portability-macos.yml");
    expect(macos).not.toMatch(/packages: write|continue-on-error:/u);
    expect(ciJob("build", release)).toContain("needs: [process-portability-macos]");
    expect(ciJob("manifest", release)).toContain("needs: [build]");
    for (const job of ["build", "manifest"]) {
      expect(ciJob(job, release)).not.toMatch(/^ {4}if:|continue-on-error:/mu);
    }
  });
});
