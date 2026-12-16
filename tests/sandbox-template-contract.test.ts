import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = new URL("../", import.meta.url);

function readText(path: string): string {
  return readFileSync(new URL(path, repositoryRoot), "utf8");
}

function activeManifestLines(path: string): string[] {
  return readText(path)
    .split(/\r?\n/u)
    .map((line) => line.replace(/#.*$/u, "").trim())
    .filter(Boolean);
}

describe("统一沙箱双版镜像与文档 Skills 契约", () => {
  it("已移除旧版 CubeSandbox PPTX 模板", () => {
    expect(
      existsSync(new URL("deploy/cubesandbox/agent-sandbox-pptx.Dockerfile", repositoryRoot)),
    ).toBe(false);
  });

  it("hoox-office-base 固定基础镜像摘要、支持清单/extra 扩展与私有源参数", () => {
    const baseDockerfile = readText("deploy/sandbox/base/Dockerfile");
    expect(baseDockerfile).toMatch(
      /^ARG PYTHON_IMAGE=python:3\.12-slim-trixie@sha256:[a-f0-9]{64}$/mu,
    );
    expect(baseDockerfile).toMatch(/^ARG NODE_IMAGE=node:22-trixie-slim@sha256:[a-f0-9]{64}$/mu);

    for (const buildArg of [
      "ARG APT_MIRROR=",
      "ARG APT_SECURITY_MIRROR=",
      "ARG PIP_INDEX_URL=",
      "ARG PIP_EXTRA_INDEX_URL=",
      "ARG PIP_TRUSTED_HOST=",
      "ARG NPM_REGISTRY=",
    ]) {
      expect(baseDockerfile).toContain(buildArg);
    }

    for (const manifestRef of [
      "manifests/apt-packages.txt",
      "manifests/extra/apt-packages.txt",
      "manifests/requirements.txt",
      "manifests/extra/requirements.txt",
      "manifests/npm-packages.txt",
      "manifests/extra/npm-packages.txt",
    ]) {
      expect(baseDockerfile).toContain(manifestRef);
    }

    expect(baseDockerfile).toContain("ln -sf /usr/local/lib/node_modules /node_modules");
    expect(baseDockerfile).toContain("config/fonts-local.conf");
    expect(baseDockerfile).toContain("config/matplotlibrc");
    expect(baseDockerfile).toContain("! command -v gs");
    expect(baseDockerfile).toContain("find_spec('fitz') is None");
    const baseCommands = baseDockerfile
      .split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(baseCommands).not.toMatch(/\/workspace\/(output|browser|downloads)\b/u);
    expect(baseCommands).toContain('test -d /workspace && test -z "$(ls -A /workspace)"');
  });

  it("依赖清单覆盖全部必需办公文档包并避开 AGPL 与非自由字体", () => {
    const aptPackages = activeManifestLines("deploy/sandbox/manifests/apt-packages.txt");
    const pythonPackages = activeManifestLines("deploy/sandbox/manifests/requirements.txt");
    const npmPackages = activeManifestLines("deploy/sandbox/manifests/npm-packages.txt");
    const browserApt = activeManifestLines("deploy/sandbox/manifests/browser-apt-packages.txt");
    const browserNpm = activeManifestLines("deploy/sandbox/manifests/browser-npm-packages.txt");

    for (const pkg of [
      "libreoffice-writer-nogui",
      "libreoffice-calc-nogui",
      "libreoffice-impress-nogui",
      "poppler-utils",
      "pandoc",
      "qpdf",
      "fonts-noto-cjk",
      "fonts-liberation",
      "fonts-crosextra-carlito",
      "fonts-crosextra-caladea",
    ]) {
      expect(aptPackages, pkg).toContain(pkg);
    }

    const joinedPython = pythonPackages.join("\n").toLowerCase();
    for (const pkg of [
      "python-docx==",
      "openpyxl==",
      "python-pptx==",
      "pypdf==",
      "pdfplumber==",
      "reportlab==",
      "weasyprint==",
      "markitdown[docx,pptx,xlsx,pdf]==",
      "defusedxml==",
      "lxml==",
      "pillow==",
      "pypdfium2==",
      "pdf2image==",
      "pandas==",
      "numpy==",
      "matplotlib==",
    ]) {
      expect(joinedPython, pkg).toContain(pkg);
    }

    const joinedNpm = npmPackages.join("\n");
    expect(joinedNpm).toContain("docx@");
    expect(joinedNpm).toContain("pptxgenjs@");

    expect(browserApt).toContain("chromium");
    expect(browserNpm.some((entry) => entry.startsWith("agent-browser@"))).toBe(true);

    // 严禁 AGPL 组件与非 OFL / 非自由字体进入清单。
    const allLower = [
      ...aptPackages,
      ...pythonPackages,
      ...npmPackages,
      ...browserApt,
      ...browserNpm,
    ]
      .join("\n")
      .toLowerCase();
    for (const forbidden of [
      "pymupdf",
      "fitz",
      "ghostscript",
      "ttf-mscorefonts-installer",
      "lightpanda",
    ]) {
      expect(allLower, forbidden).not.toContain(forbidden);
    }

    // extra 扩展清单默认为空，部署者可直接追加而无需改 Dockerfile。
    for (const extraPath of [
      "deploy/sandbox/manifests/extra/apt-packages.txt",
      "deploy/sandbox/manifests/extra/requirements.txt",
      "deploy/sandbox/manifests/extra/npm-packages.txt",
    ]) {
      expect(activeManifestLines(extraPath), extraPath).toEqual([]);
    }
  });

  it("hoox-office-browser 叠层在文档版之上安装 Chromium 与 agent-browser 并写明 >=2 GiB 内存要求", () => {
    const browserDockerfile = readText("deploy/sandbox/browser/Dockerfile");
    const readme = readText("deploy/sandbox/README.md");

    expect(browserDockerfile).toContain("ARG BASE_IMAGE=hoox-office-base:local");
    expect(browserDockerfile).toMatch(/^FROM \$\{BASE_IMAGE\}$/mu);
    expect(browserDockerfile).toContain("manifests/browser-apt-packages.txt");
    expect(browserDockerfile).toContain("manifests/browser-npm-packages.txt");
    const browserCommands = browserDockerfile
      .split(/\r?\n/u)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(browserCommands).not.toContain("--omit=optional");
    expect(browserCommands).not.toMatch(/\/workspace\/(output|browser|downloads)\b/u);
    expect(browserCommands).toContain('test -d /workspace && test -z "$(ls -A /workspace)"');
    expect(browserDockerfile).toContain("AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium");
    expect(browserDockerfile).toContain("/etc/profile.d/hoox-agent-browser.sh");
    expect(browserDockerfile).toMatch(/^USER user$/mu);
    expect(browserDockerfile).toContain("≥ 2 GiB");
    expect(readme).toContain("≥ 2 GiB");
    expect(readme).toContain("如何加包和重建");
    expect(readme).toContain("使用 GitHub Actions 发布和注册");
    expect(readme).toContain("使用 E2B 云端直接构建");
  });

  it("三家沙箱适配层保持极薄并共用统一基础镜像", () => {
    const cube = readText("deploy/sandbox/providers/cube/Dockerfile");
    const ags = readText("deploy/sandbox/providers/tencent-ags/Dockerfile");
    const e2bDockerfile = readText("deploy/sandbox/providers/e2b/Dockerfile");
    const e2bBuild = readText("deploy/sandbox/providers/e2b/build.mjs");

    for (const [name, content] of [
      ["cube", cube],
      ["tencent-ags", ags],
      ["e2b", e2bDockerfile],
    ] as const) {
      expect(content.trim().split(/\r?\n/u).length, name).toBeLessThanOrEqual(40);
      expect(content, name).toContain("ARG BASE_IMAGE=hoox-office-base:local");
      expect(content, name).toMatch(/^FROM \$\{BASE_IMAGE\}$/mu);
    }

    expect(cube).toMatch(
      /^ARG ENVD_IMAGE=ghcr\.io\/tencentcloud\/cubesandbox-base:2026\.16@sha256:[a-f0-9]{64}$/mu,
    );
    expect(cube).toContain("/usr/bin/envd");
    expect(cube).toContain("/usr/local/bin/cube-entrypoint.sh");
    expect(cube).toContain("EXPOSE 49983");

    expect(ags).toMatch(
      /^ARG ENVD_IMAGE=ccr\.ccs\.tencentyun\.com\/ags-image\/envd:v0\.5\.14@sha256:[a-f0-9]{64}$/mu,
    );
    expect(ags).toContain("/usr/bin/envd");
    expect(ags).toContain("EXPOSE 49983");

    expect(e2bBuild).toContain("minMemoryMB: 2048");
    expect(e2bBuild).toContain(".fromImage(args.image, credentials)");
    expect(e2bBuild).toContain('.setUser("user")');
    expect(e2bBuild).toContain("setEnvs(");
    expect(e2bBuild).toContain("AGENT_BROWSER_EXECUTABLE_PATH");
  });

  it("冒烟脚本与专用沙箱 CI 工作流覆盖文档版、浏览器版与 envd 探活", () => {
    const officeSmoke = readText("deploy/sandbox/smoke/smoke-office.sh");
    const browserSmoke = readText("deploy/sandbox/smoke/smoke-browser.sh");
    const tracedSmoke = readText("deploy/sandbox/smoke/run-traced-smoke.sh");
    const imageSmoke = readText("deploy/sandbox/smoke/smoke-images.sh");
    const workflow = readText(".github/workflows/sandbox-images.yml");

    expect(officeSmoke).toContain("ls -A /workspace");
    expect(officeSmoke).toContain("chinese-report.docx");
    expect(officeSmoke).toContain("chinese-deck.pptx");
    expect(officeSmoke).toContain("chinese-budget.xlsx");
    expect(officeSmoke).toContain("chinese-weasy.pdf");
    expect(officeSmoke).toContain("UnicodeCIDFont");
    expect(officeSmoke).toContain("qpdf --check");
    expect(officeSmoke).toContain("smoke-web.py");

    expect(browserSmoke).toContain("ls -A /workspace");
    expect(browserSmoke).toContain("AGENT_BROWSER_DOWNLOAD_PATH=/workspace/downloads");
    expect(browserSmoke).toContain("agent-browser");
    expect(browserSmoke).toContain("snapshot -i");
    expect(browserSmoke).toContain("screenshot");
    expect(browserSmoke).toContain('download "#download-link"');

    expect(workflow).toContain("deploy/sandbox/**");
    expect(workflow).toContain("runtime-ts/managed-skills/**");
    expect(tracedSmoke).toContain("smoke-office.sh");
    expect(tracedSmoke).toContain("smoke-browser.sh");
    expect(tracedSmoke).toContain("check-install-trace.py");
    expect(imageSmoke).toMatch(/--network none[\s\S]*?run-traced-smoke\.sh office/u);
    expect(imageSmoke).toMatch(
      /--network none[^\n]*--memory=2g[\s\S]*?run-traced-smoke\.sh browser/u,
    );
    expect(workflow).toContain("bash deploy/sandbox/smoke/smoke-images.sh ci");
    expect(workflow).toContain("http://127.0.0.1:49983/health");
  });

  it("只从官方 main 手动验收、推送并注册 E2B 模板", () => {
    const workflow = readText(".github/workflows/sandbox-images.yml");
    const [smoke, release] = workflow.split("\n  publish-e2b:\n");
    const manualMain =
      "if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && github.repository == 'hooxing/hoox'";

    expect(smoke).not.toMatch(/packages: write|E2B_API_KEY|docker (?:login|push)|skopeo/u);
    const pack = smoke?.indexOf("docker save hoox-office-base:ci hoox-office-browser:ci") ?? -1;
    expect(pack).toBeGreaterThan(
      smoke?.indexOf("node deploy/sandbox/providers/e2b/build.mjs --help") ?? -1,
    );
    const [, archive, upload] = smoke?.split(/^ {6}- name: (?:打包通过验收|上传已验收)/mu) ?? [];
    expect(archive).toContain(manualMain);
    expect(upload).toContain(manualMain);
    expect(smoke).toContain("artifact_id: $" + "{{ steps.upload.outputs.artifact-id }}");
    expect(smoke).toContain("archive_sha256: $" + "{{ steps.archive.outputs.sha256 }}");
    expect(release).toContain("needs: [build-and-smoke]");
    expect(release).toContain(manualMain);
    expect(release).toMatch(/permissions:\n {6}contents: read\n {6}packages: write\n {4}env:/u);
    expect(release).toContain(
      "artifact-ids: $" + "{{ needs.build-and-smoke.outputs.artifact_id }}",
    );
    expect(release).toContain("if: needs.build-and-smoke.outputs.artifact_id != ''");
    expect(release).toContain("merge-multiple: true");
    expect(release).toContain(
      "ARCHIVE_SHA256: $" + "{{ needs.build-and-smoke.outputs.archive_sha256 }}",
    );
    expect(release).toContain('"$' + '{GITHUB_SHA:0:12}"');
    expect(release).not.toMatch(/build\.sh|smoke-images\.sh|docker load/u);
    expect(release).toMatch(
      /sha256sum --check --strict[\s\S]+zstd -d[\s\S]+skopeo copy[\s\S]+build\.mjs --json/u,
    );
    expect(release).toContain('"docker-archive:$archive:$image:ci" "docker://$remote"');
    expect(release).toContain('--digestfile "$registry_state/digest"');
    expect(release).toContain("GITHUB_TOKEN: ${{ github.token }}");
    expect(release).toContain("E2B_API_KEY: ${{ secrets.E2B_API_KEY }}");
    expect(release).toContain('"$IMAGE_REGISTRY" "$image" "$digest" >> "$GITHUB_OUTPUT"');
    expect(release).toContain(
      'register_template office "$OFFICE_IMAGE" "hoox-office-base-$IMAGE_TAG" 1024',
    );
    expect(release).toContain(
      'register_template browser "$BROWSER_IMAGE" "hoox-office-browser-$IMAGE_TAG" 2048',
    );
  });

  it.each([false, true])("E2B 注册 JSON 模式的私有镜像构建失败=%s", (failBuild) => {
    const script = fileURLToPath(new URL("deploy/sandbox/providers/e2b/build.mjs", repositoryRoot));
    const fakeSdk = `
      const assert = require("node:assert/strict");
      function Template() {
        return {
          fromImage(image, credentials) {
            assert.equal(image, process.argv[process.argv.indexOf("--image") + 1]);
            assert.deepEqual(credentials, { username: "test-user", password: "test-credential" });
            return this;
          },
          setWorkdir(path) { assert.equal(path, "/workspace"); return this; },
          setUser(user) { assert.equal(user, "user"); return this; },
          setEnvs(envs) { assert.equal(envs.AGENT_BROWSER_EXECUTABLE_PATH, "/usr/bin/chromium"); return this; },
        };
      }
      Template.build = async (_, alias, options) => {
        assert.equal(alias, "hoox-office-browser-test");
        assert.equal(options.cpuCount, 2);
        assert.equal(options.memoryMB, 2048);
        assert.equal(options.apiKey, "e2b_0123abcd");
        options.onBuildLogs({ message: "Template created with ID: test-template" });
        options.onBuildLogs({ message: "Waiting for logs..." });
        if (${failBuild}) {
          options.onBuildLogs({ message: "test-credential" });
          throw Object.assign(new Error("failed to pull image, test-credential"), { name: "BuildError" });
        }
        return { templateId: "test-template" };
      };
      module.exports = { Template };
    `;
    const hook = `
      import { registerHooks } from "node:module";
      let sdkUrl;
      registerHooks({
        resolve(specifier, context, next) {
          const result = next(specifier, context);
          if (specifier === "e2b") sdkUrl = result.url;
          return result;
        },
        load(url, context, next) {
          if (url === sdkUrl) {
            return { format: "commonjs", source: ${JSON.stringify(fakeSdk)}, shortCircuit: true };
          }
          return next(url, context);
        },
      });
    `;
    const image = `ghcr.io/hooxing/hoox-office-browser@sha256:${"a".repeat(64)}`;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(hook)}`,
        script,
        "--json",
        "--variant",
        "browser",
        "--image",
        image,
        "--alias",
        "hoox-office-browser-test",
        "--cpu",
        "2",
        "--memory",
        "2048",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          E2B_API_KEY: "  e2b_0123abcd\r\n",
          E2B_REGISTRY_USERNAME: "test-user",
          E2B_REGISTRY_PASSWORD: "test-credential",
        },
      },
    );

    expect(result.status).toBe(failBuild ? 1 : 0);
    expect(result.stderr).not.toContain("test-credential");
    if (failBuild) {
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        "E2B browser 模板注册失败（远端构建）。E2B_IMAGE_PULL_FAILED",
      );
    } else {
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatchObject({ image, templateId: "test-template" });
    }
  });

  it.each([0, 401, 403])("锁定版 E2B SDK 的申请构建诊断，状态码 %i", async (status) => {
    const apiKey = status === 0 ? "test-invalid-format" : "e2b_0123abcd";
    let requests = 0;
    let authorization: string | string[] | undefined;
    const server = createServer((request, response) => {
      requests += 1;
      authorization = request.headers["x-api-key"];
      request.resume();
      response.writeHead(status || 500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ message: `test-provider-body ${apiKey}` }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("冒烟服务地址无效");
      const args = [
        fileURLToPath(new URL("deploy/sandbox/providers/e2b/build.mjs", repositoryRoot)),
        "--json",
        "--image",
        "example.invalid/test-image:fixture",
      ];
      const env = {
        ...process.env,
        E2B_API_KEY: apiKey,
        E2B_API_URL: `http://127.0.0.1:${address.port}`,
        E2B_VALIDATE_API_KEY: "true",
        E2B_REGISTRY_USERNAME: "",
        E2B_REGISTRY_PASSWORD: "",
      };
      const result = await new Promise<{ code: number | null; stderr: string; stdout: string }>(
        (resolve, reject) => {
          const child = spawn(process.execPath, args, { env, timeout: 5000 });
          let stderr = "";
          let stdout = "";
          child.stderr.setEncoding("utf8").on("data", (chunk) => {
            stderr += chunk;
          });
          child.stdout.setEncoding("utf8").on("data", (chunk) => {
            stdout += chunk;
          });
          child.once("error", reject);
          child.once("close", (code) => resolve({ code, stderr, stdout }));
        },
      );
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toContain(apiKey);
      expect(result.stderr).not.toContain("test-provider-body");
      expect(result.stderr).toContain("申请构建");
      if (status === 0) {
        expect(requests).toBe(0);
        expect(result.stderr).toContain("E2B_API_KEY_FORMAT");
      } else {
        expect(requests).toBe(1);
        expect(authorization).toBe(apiKey);
        expect(result.stderr).toContain(`HTTP ${status}`);
      }
    } finally {
      server.close();
    }
  });

  it("托管 Anthropic 文档 Skills 均保留许可证、NOTICE 与中文适配 frontmatter", () => {
    for (const key of ["docx", "pptx", "xlsx", "pdf"] as const) {
      const markdown = readText(`runtime-ts/managed-skills/${key}/SKILL.md`);
      const license = readText(`runtime-ts/managed-skills/${key}/LICENSE.txt`);
      const notice = readText(`runtime-ts/managed-skills/${key}/NOTICE`);

      expect(markdown, key).toContain(`name: ${key}`);
      expect(markdown, key).toContain("publisher: Hoox");
      expect(markdown, key).toContain("license: Apache-2.0");
      expect(markdown, key).toContain("source_url: https://github.com/anthropics/skills");
      expect(markdown, key).toContain("source_revision: c82f95bc9d46711013adb11f692bcd915f559ce0");
      expect(license, key).toContain("Apache License");
      expect(notice, key).toContain("https://github.com/anthropics/skills");
    }
  });
});
