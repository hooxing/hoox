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

type WorkflowContext = Readonly<Record<string, string>>;

/** 最小 GitHub Actions `if:` 表达式求值器，用于证明各发布路径的互斥条件。 */
function evaluateGhaExpression(expression: string, context: WorkflowContext): unknown {
  const tokens: string[] = [];
  const pattern = /'[^']*'|&&|\|\||==|!=|\(|\)|[A-Za-z0-9_.-]+/gu;
  let cursor = 0;
  for (const match of expression.matchAll(pattern)) {
    const gap = expression.slice(cursor, match.index).trim();
    if (gap.length > 0) throw new Error(`未识别的表达式片段: ${gap}`);
    tokens.push(match[0]);
    cursor = (match.index ?? 0) + match[0].length;
  }
  const trailing = expression.slice(cursor).trim();
  if (trailing.length > 0) throw new Error(`未识别的尾随片段: ${trailing}`);

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr(): unknown {
    let left = parseAnd();
    while (peek() === "||") {
      consume();
      const right = parseAnd();
      left = left || right;
    }
    return left;
  }
  function parseAnd(): unknown {
    let left = parseEq();
    while (peek() === "&&") {
      consume();
      const right = parseEq();
      left = left && right;
    }
    return left;
  }
  function parseEq(): unknown {
    let left = parsePrimary();
    while (peek() === "==" || peek() === "!=") {
      const op = consume();
      const right = parsePrimary();
      left = op === "==" ? left === right : left !== right;
    }
    return left;
  }
  function parsePrimary(): unknown {
    const token = consume();
    if (token === undefined) throw new Error("表达式提前结束");
    if (token === "(") {
      const value = parseOr();
      if (consume() !== ")") throw new Error("缺少右括号");
      return value;
    }
    if (token.startsWith("'") && token.endsWith("'")) {
      return token.slice(1, -1);
    }
    return context[token] ?? "";
  }

  const result = parseOr();
  if (pos !== tokens.length) throw new Error(`未消费的令牌: ${tokens.slice(pos).join(" ")}`);
  return result;
}

function extractWorkflowBlock(workflow: string, startMarker: string, endMarker?: string): string {
  const start = workflow.indexOf(startMarker);
  if (start === -1) throw new Error(`缺少工作流段落: ${startMarker}`);
  const afterStart = start + startMarker.length;
  if (!endMarker) return workflow.slice(afterStart);
  const end = workflow.indexOf(endMarker, afterStart);
  if (end === -1) throw new Error(`缺少工作流结束段落: ${endMarker}`);
  return workflow.slice(afterStart, end);
}

function extractSingleIf(block: string, label: string): string {
  const match = block.match(/^\s+if:\s*(.+)$/mu);
  if (!match?.[1]) throw new Error(`段落缺少 if 条件: ${label}`);
  return match[1].trim();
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

  it("阿里云 Agent Sandbox 适配层只在浏览器版之上叠加 MicroVM 组件且不分发密钥或 machine-id", () => {
    const dockerfile = readText("deploy/sandbox/providers/aliyun/Dockerfile");
    const smoke = readText("deploy/sandbox/providers/aliyun/smoke.sh");
    const notices = readText("THIRD_PARTY_NOTICES.md");
    const readme = readText("deploy/sandbox/README.md");

    expect(dockerfile).toContain("ARG BASE_IMAGE=hoox-office-browser:local");
    expect(dockerfile).toMatch(/^FROM \$\{BASE_IMAGE\}$/mu);
    expect(dockerfile).toMatch(/^USER root$/mu);
    expect(dockerfile).toMatch(/^WORKDIR \/home\/user$/mu);
    expect(dockerfile).toMatch(/^CMD \["\/sbin\/init"\]$/mu);
    expect(dockerfile).toContain("command -v chromium;");
    expect(dockerfile).toContain("command -v agent-browser;");
    for (const pkg of [
      "systemd",
      "systemd-sysv",
      "openssh-server",
      "sudo",
      "chrony",
      "fuse3",
      "iptables",
    ]) {
      expect(dockerfile, pkg).toContain(pkg);
      expect(smoke, pkg).toContain(pkg);
      expect(notices, pkg).toContain(pkg);
    }
    expect(dockerfile).toContain("rm -f /etc/ssh/ssh_host_*");
    expect(dockerfile).toContain("truncate -s 0 /etc/machine-id");
    expect(dockerfile).toContain("ExecCondition=/usr/bin/ssh-keygen -A");
    expect(dockerfile).toContain("! command -v gs");
    expect(dockerfile).toContain('test -d /workspace && test -z "$(ls -A /workspace)"');

    expect(smoke).toContain('test "$(id -u)" = 1000');
    expect(smoke).toContain('test "$(sudo -n id -u)" = 0');
    expect(smoke).toContain('test -z "$(ls -A /workspace)"');
    expect(smoke).toContain("test ! -s /etc/machine-id");
    expect(smoke).toContain("/etc/ssh/ssh_host_*");
    expect(smoke).toContain("sudo -n /usr/sbin/sshd -t");
    expect(smoke).toContain("chromium --version");
    expect(smoke).toContain("agent-browser --version");

    const buildSh = fileURLToPath(new URL("deploy/sandbox/build.sh", repositoryRoot));
    const smokeSh = fileURLToPath(
      new URL("deploy/sandbox/providers/aliyun/smoke.sh", repositoryRoot),
    );
    expect(spawnSync("bash", ["-n", buildSh], { encoding: "utf8" }).status).toBe(0);
    expect(spawnSync("bash", ["-n", smokeSh], { encoding: "utf8" }).status).toBe(0);
    const rejectBase = spawnSync("bash", [buildSh, "--variant", "base", "--provider", "aliyun"], {
      encoding: "utf8",
    });
    expect(rejectBase.status).toBe(2);
    expect(rejectBase.stderr).toContain("--variant browser");

    expect(notices).toContain("hoox-office-browser-aliyun");
    expect(readme).toContain("ghcr.io/hooxing/hoox-office-browser-aliyun:<tag>");
    expect(readme).toContain("publish_target=aliyun");
  });

  it("只从官方 main 手动验收，且 E2B 与阿里云发布路径完全互斥", () => {
    const workflow = readText(".github/workflows/sandbox-images.yml");
    const triggerBlock = extractWorkflowBlock(workflow, "on:\n", "\npermissions:\n");
    const smoke = extractWorkflowBlock(workflow, "\n  build-and-smoke:\n", "\n  publish-e2b:\n");
    const releaseE2b = extractWorkflowBlock(
      workflow,
      "\n  publish-e2b:\n",
      "\n  publish-aliyun:\n",
    );
    const releaseAliyun = extractWorkflowBlock(
      workflow,
      "\n  publish-aliyun:\n",
      "\n  verify-aliyun:\n",
    );
    const verifyAliyun = extractWorkflowBlock(workflow, "\n  verify-aliyun:\n");

    expect(triggerBlock).toContain("publish_target:");
    expect(triggerBlock).toContain("default: e2b");
    expect(triggerBlock).toMatch(/options:\n\s+- e2b\n\s+- aliyun/u);

    expect(smoke).not.toMatch(/packages: write|E2B_API_KEY|docker (?:login|push)|skopeo/u);
    expect(smoke).toContain("-f deploy/sandbox/providers/aliyun/Dockerfile");
    expect(smoke).toContain("run_aliyun /mnt/aliyun/smoke.sh");
    expect(smoke).toContain("run_aliyun /mnt/smoke/run-traced-smoke.sh office");
    expect(smoke).toContain("run_aliyun /mnt/smoke/run-traced-smoke.sh browser");

    const aliyunSmokePos = smoke.indexOf("run_aliyun /mnt/smoke/run-traced-smoke.sh browser");
    const packE2bPos = smoke.indexOf(
      "docker save hoox-office-base:ci hoox-office-browser:ci | zstd",
    );
    const packAliyunPos = smoke.indexOf("docker save hoox-office-browser-aliyun:ci | zstd");
    expect(aliyunSmokePos).toBeGreaterThan(
      smoke.indexOf("node deploy/sandbox/providers/e2b/build.mjs --help"),
    );
    expect(packE2bPos).toBeGreaterThan(aliyunSmokePos);
    expect(packAliyunPos).toBeGreaterThan(aliyunSmokePos);

    const archiveE2bStep = extractWorkflowBlock(
      smoke,
      "- name: 打包通过验收的办公版和浏览器版镜像\n",
      "- name: 上传已验收的镜像包\n",
    );
    const uploadE2bStep = extractWorkflowBlock(
      smoke,
      "- name: 上传已验收的镜像包\n",
      "- name: 打包通过验收的阿里云镜像\n",
    );
    const archiveAliyunStep = extractWorkflowBlock(
      smoke,
      "- name: 打包通过验收的阿里云镜像\n",
      "- name: 上传已验收的阿里云镜像包\n",
    );
    const uploadAliyunStep = extractWorkflowBlock(smoke, "- name: 上传已验收的阿里云镜像包\n");

    const conditions = {
      archiveE2b: extractSingleIf(archiveE2bStep, "archive-e2b"),
      uploadE2b: extractSingleIf(uploadE2bStep, "upload-e2b"),
      archiveAliyun: extractSingleIf(archiveAliyunStep, "archive-aliyun"),
      uploadAliyun: extractSingleIf(uploadAliyunStep, "upload-aliyun"),
      publishE2b: extractSingleIf(releaseE2b, "publish-e2b"),
      publishAliyun: extractSingleIf(releaseAliyun, "publish-aliyun"),
      verifyAliyun: extractSingleIf(verifyAliyun, "verify-aliyun"),
    };

    const scenarios: Array<{
      name: string;
      ctx: WorkflowContext;
      expectE2b: boolean;
      expectAliyun: boolean;
    }> = [
      {
        name: "PR 构建只做冒烟不发布",
        ctx: {
          "github.event_name": "pull_request",
          "github.ref": "refs/pull/999/merge",
          "github.repository": "hooxing/hoox",
        },
        expectE2b: false,
        expectAliyun: false,
      },
      {
        name: "main 推送只做冒烟不发布",
        ctx: {
          "github.event_name": "push",
          "github.ref": "refs/heads/main",
          "github.repository": "hooxing/hoox",
        },
        expectE2b: false,
        expectAliyun: false,
      },
      {
        name: "main 手动触发缺省目标走 E2B 且不触发阿里云",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/main",
          "github.repository": "hooxing/hoox",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "123",
          "needs.publish-aliyun.outputs.digest": `sha256:${"a".repeat(64)}`,
        },
        expectE2b: true,
        expectAliyun: false,
      },
      {
        name: "main 手动触发显式 e2b 只走 E2B",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/main",
          "github.repository": "hooxing/hoox",
          "inputs.publish_target": "e2b",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "123",
          "needs.publish-aliyun.outputs.digest": `sha256:${"a".repeat(64)}`,
        },
        expectE2b: true,
        expectAliyun: false,
      },
      {
        name: "main 手动触发 aliyun 只走阿里云且绝不触发 E2B",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/main",
          "github.repository": "hooxing/hoox",
          "inputs.publish_target": "aliyun",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "456",
          "needs.publish-aliyun.outputs.digest": `sha256:${"b".repeat(64)}`,
        },
        expectE2b: false,
        expectAliyun: true,
      },
      {
        name: "非 main 分支手动触发 aliyun 拒绝发布",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/feat/aliyun-sandbox-image",
          "github.repository": "hooxing/hoox",
          "inputs.publish_target": "aliyun",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "456",
          "needs.publish-aliyun.outputs.digest": `sha256:${"b".repeat(64)}`,
        },
        expectE2b: false,
        expectAliyun: false,
      },
      {
        name: "Fork 仓库 main 手动触发 aliyun 拒绝发布",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/main",
          "github.repository": "someone-else/hoox",
          "inputs.publish_target": "aliyun",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "456",
          "needs.publish-aliyun.outputs.digest": `sha256:${"b".repeat(64)}`,
        },
        expectE2b: false,
        expectAliyun: false,
      },
      {
        name: "未知 publish_target 失败关闭",
        ctx: {
          "github.event_name": "workflow_dispatch",
          "github.ref": "refs/heads/main",
          "github.repository": "hooxing/hoox",
          "inputs.publish_target": "both",
          "needs.build-and-smoke.outputs.aliyun_artifact_id": "456",
          "needs.publish-aliyun.outputs.digest": `sha256:${"b".repeat(64)}`,
        },
        expectE2b: false,
        expectAliyun: false,
      },
    ];

    for (const scenario of scenarios) {
      const archiveE2b = Boolean(evaluateGhaExpression(conditions.archiveE2b, scenario.ctx));
      const uploadE2b = Boolean(evaluateGhaExpression(conditions.uploadE2b, scenario.ctx));
      const publishE2b = Boolean(evaluateGhaExpression(conditions.publishE2b, scenario.ctx));
      const archiveAliyun = Boolean(evaluateGhaExpression(conditions.archiveAliyun, scenario.ctx));
      const uploadAliyun = Boolean(evaluateGhaExpression(conditions.uploadAliyun, scenario.ctx));
      const publishAliyun = Boolean(evaluateGhaExpression(conditions.publishAliyun, scenario.ctx));
      const verify = Boolean(evaluateGhaExpression(conditions.verifyAliyun, scenario.ctx));

      expect(archiveE2b, scenario.name).toBe(scenario.expectE2b);
      expect(uploadE2b, scenario.name).toBe(scenario.expectE2b);
      expect(publishE2b, scenario.name).toBe(scenario.expectE2b);
      expect(archiveAliyun, scenario.name).toBe(scenario.expectAliyun);
      expect(uploadAliyun, scenario.name).toBe(scenario.expectAliyun);
      expect(publishAliyun, scenario.name).toBe(scenario.expectAliyun);
      expect(verify, scenario.name).toBe(scenario.expectAliyun);
      expect(publishE2b && publishAliyun, scenario.name).toBe(false);
    }

    expect(smoke).toContain("artifact_id: $" + "{{ steps.upload.outputs.artifact-id }}");
    expect(smoke).toContain("archive_sha256: $" + "{{ steps.archive.outputs.sha256 }}");
    expect(smoke).toContain(
      "aliyun_artifact_id: $" + "{{ steps.upload-aliyun.outputs.artifact-id }}",
    );
    expect(smoke).toContain(
      "aliyun_archive_sha256: $" + "{{ steps.archive-aliyun.outputs.sha256 }}",
    );

    expect(releaseE2b).toContain("needs: [build-and-smoke]");
    expect(releaseE2b).not.toMatch(/aliyun|hoox-office-browser-aliyun/iu);
    expect(releaseE2b).toMatch(/permissions:\n {6}contents: read\n {6}packages: write\n {4}env:/u);
    expect(releaseE2b).toContain(
      "artifact-ids: $" + "{{ needs.build-and-smoke.outputs.artifact_id }}",
    );
    expect(releaseE2b).toContain("if: needs.build-and-smoke.outputs.artifact_id != ''");
    expect(releaseE2b).toContain("merge-multiple: true");
    expect(releaseE2b).toContain(
      "ARCHIVE_SHA256: $" + "{{ needs.build-and-smoke.outputs.archive_sha256 }}",
    );
    expect(releaseE2b).toContain('"$' + '{GITHUB_SHA:0:12}"');
    expect(releaseE2b).not.toMatch(/build\.sh|smoke-images\.sh|docker load/u);
    expect(releaseE2b).toMatch(
      /sha256sum --check --strict[\s\S]+zstd -d[\s\S]+skopeo copy[\s\S]+build\.mjs --json/u,
    );
    expect(releaseE2b).toContain('"docker-archive:$archive:$image:ci" "docker://$remote"');
    expect(releaseE2b).toContain('--digestfile "$registry_state/digest"');
    expect(releaseE2b).toContain("GITHUB_TOKEN: ${{ github.token }}");
    expect(releaseE2b).toContain("E2B_API_KEY: ${{ secrets.E2B_API_KEY }}");
    expect(releaseE2b).toContain('"$IMAGE_REGISTRY" "$image" "$digest" >> "$GITHUB_OUTPUT"');
    expect(releaseE2b).toContain(
      'register_template office "$OFFICE_IMAGE" "hoox-office-base-$IMAGE_TAG" 1024',
    );
    expect(releaseE2b).toContain(
      'register_template browser "$BROWSER_IMAGE" "hoox-office-browser-$IMAGE_TAG" 2048',
    );

    expect(releaseAliyun).toContain("needs: [build-and-smoke]");
    expect(releaseAliyun).toMatch(/permissions:\n {6}packages: write\n {4}env:/u);
    expect(releaseAliyun).toContain("IMAGE_REGISTRY: ghcr.io/hooxing");
    expect(releaseAliyun).toContain("IMAGE_NAME: hoox-office-browser-aliyun");
    expect(releaseAliyun).toContain(
      "artifact-ids: $" + "{{ needs.build-and-smoke.outputs.aliyun_artifact_id }}",
    );
    expect(releaseAliyun).toContain(
      "ARCHIVE_SHA256: $" + "{{ needs.build-and-smoke.outputs.aliyun_archive_sha256 }}",
    );
    expect(releaseAliyun).toContain('"$' + '{GITHUB_SHA:0:12}"');
    expect(releaseAliyun).toContain('"docker-archive:$archive:$IMAGE_NAME:ci" "docker://$remote"');
    expect(releaseAliyun).not.toMatch(
      /E2B_API_KEY|E2B_REGISTRY|build\.mjs|hoox-office-base|hoox-office-browser:|:latest|build\.sh|smoke-images\.sh|docker load/u,
    );

    expect(verifyAliyun).toContain("needs: [publish-aliyun]");
    expect(verifyAliyun).toContain("permissions: {}");
    expect(verifyAliyun).toContain("skopeo copy --src-no-creds --preserve-digests");
    expect(verifyAliyun).toContain("sha256sum --check --strict");
    expect(verifyAliyun).toContain('.os == "linux" and .architecture == "amd64"');
    expect(verifyAliyun).not.toMatch(/GITHUB_TOKEN|github\.token|secrets\./u);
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
