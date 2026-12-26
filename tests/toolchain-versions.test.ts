import { describe, expect, it } from "vitest";
import {
  readToolchainVersionInputs,
  validateToolchainVersionContract,
  validateToolchainVersions,
} from "../scripts/validate-toolchain-versions.mjs";

describe("工具链版本契约", () => {
  it("仓库声明保持一致并覆盖全部 GitHub Actions 工作流与 Compose 配置", () => {
    const input = readToolchainVersionInputs();
    expect(input.workflows.map((workflow) => workflow.name)).toEqual(
      expect.arrayContaining([
        "cd-demo.yml",
        "ci.yml",
        "custom-oidc-e2e.yml",
        "nightly-integration.yml",
        "npm-pack.yml",
      ]),
    );
    expect(input.composeFiles.map((compose) => compose.name)).toEqual(
      expect.arrayContaining([
        "deploy/demo/docker-compose.yml",
        "docker-compose.dev.yml",
        "docker-compose.quickstart.yml",
      ]),
    );
    expect(validateToolchainVersionContract()).toEqual([]);
  });

  it("版本文件漂移时失败关闭", () => {
    const input = readToolchainVersionInputs();
    expect(
      validateToolchainVersions({
        ...input,
        nodeVersionFile: "24.17.0\n",
        nvmrc: "24.16.0\n",
      }),
    ).toEqual(
      expect.arrayContaining([
        ".node-version 与 package.json#engines.node 不一致",
        ".nvmrc 与 package.json#engines.node 不一致",
      ]),
    );
  });

  it("Node.js 类型包必须精确固定在相同主版本", () => {
    const input = readToolchainVersionInputs();
    expect(
      validateToolchainVersions({
        ...input,
        packageJson: {
          ...input.packageJson,
          devDependencies: { ...input.packageJson.devDependencies, "@types/node": "^25.0.0" },
        },
      }),
    ).toContain("@types/node 必须使用精确版本");

    expect(
      validateToolchainVersions({
        ...input,
        packageJson: {
          ...input.packageJson,
          devDependencies: { ...input.packageJson.devDependencies, "@types/node": "25.0.0" },
        },
      }),
    ).toContain("@types/node 必须与 Node.js 运行时保持相同主版本");
  });

  it("仓库脚本不得回退到系统全局 pnpm", () => {
    const input = readToolchainVersionInputs();
    expect(
      validateToolchainVersions({
        ...input,
        packageJson: {
          ...input.packageJson,
          scripts: { ...input.packageJson.scripts, build: "pnpm --recursive build" },
        },
      }),
    ).toContain("package.json 脚本不得绕过 Corepack 调用 pnpm：build");
  });

  it("CI、Docker 与 pnpm 的重复声明发生漂移时失败关闭", () => {
    const input = readToolchainVersionInputs();
    const demoImage = input.dockerfiles.find((dockerfile) => dockerfile.name === "Dockerfile.demo");
    expect(demoImage).toBeDefined();

    expect(
      validateToolchainVersions({
        ...input,
        workflows: input.workflows.map((workflow) =>
          workflow.name === "ci.yml"
            ? {
                ...workflow,
                content: workflow.content.replace(
                  "node-version-file: .node-version",
                  "node-version: 24.17.0",
                ),
              }
            : workflow,
        ),
        dockerfiles: input.dockerfiles.map((dockerfile) =>
          dockerfile.name === "Dockerfile.demo"
            ? {
                ...dockerfile,
                content: [
                  dockerfile.content.replace("node:24.18.0", "node:24.17.0"),
                  "RUN corepack prepare pnpm@10.14.0 --activate",
                ].join("\n"),
              }
            : dockerfile,
        ),
      }),
    ).toEqual(
      expect.arrayContaining([
        "ci.yml 中所有 setup-node 步骤都必须读取 .node-version",
        "ci.yml 不得重复硬编码 Node.js 版本",
        "Dockerfile.demo 的 Node.js 基础镜像版本不一致",
        "Dockerfile.demo 的 pnpm 版本不一致",
      ]),
    );
  });

  it("非 ci.yml 工作流的 Node.js 与 pnpm 版本漂移同样失败关闭", () => {
    const input = readToolchainVersionInputs();

    expect(
      validateToolchainVersions({
        ...input,
        workflows: input.workflows.map((workflow) => {
          if (workflow.name === "nightly-integration.yml") {
            return {
              ...workflow,
              content: workflow.content.replace(
                "node-version-file: .node-version",
                "node-version: 24.17.0",
              ),
            };
          }
          if (workflow.name === "custom-oidc-e2e.yml") {
            return {
              ...workflow,
              content: workflow.content
                .replace("node-version-file: .node-version\n", "")
                .replace("run_install: false", "run_install: false\n          version: 10.14.0"),
            };
          }
          if (workflow.name === "cd-demo.yml") {
            return {
              ...workflow,
              content: `${workflow.content}\n      # pnpm@10.14.0\n`,
            };
          }
          return workflow;
        }),
      }),
    ).toEqual(
      expect.arrayContaining([
        "nightly-integration.yml 中所有 setup-node 步骤都必须读取 .node-version",
        "nightly-integration.yml 不得重复硬编码 Node.js 版本",
        "custom-oidc-e2e.yml 中所有 setup-node 步骤都必须读取 .node-version",
        "custom-oidc-e2e.yml 的 pnpm/action-setup 不得重复硬编码 pnpm 版本",
        "cd-demo.yml 的 pnpm 版本不一致",
      ]),
    );
  });

  it("只有 npm 消费者验证可以在固定工具链之外使用当前 Node.js LTS", () => {
    const input = readToolchainVersionInputs();
    const workflows = input.workflows.map((workflow) => {
      if (workflow.name === "npm-pack.yml") {
        return { ...workflow, content: workflow.content.replace("lts/*", "current") };
      }
      if (workflow.name === "ci.yml") {
        return {
          ...workflow,
          content: workflow.content.replace(
            "node-version-file: .node-version",
            "node-version: lts/*",
          ),
        };
      }
      return workflow;
    });
    expect(validateToolchainVersions({ ...input, workflows })).toEqual(
      expect.arrayContaining([
        "npm-pack.yml 必须有且只有一个面向 npm 消费者的 Node.js LTS 步骤",
        "ci.yml 不得重复硬编码 Node.js 版本",
      ]),
    );
  });

  it("其他 Action 的 version 输入不触发 pnpm/action-setup 误报，缺失工作流或 setup-node 失败关闭", () => {
    const input = readToolchainVersionInputs();

    expect(
      validateToolchainVersions({
        ...input,
        workflows: input.workflows.map((workflow) =>
          workflow.name === "cd-demo.yml"
            ? {
                ...workflow,
                content: `${workflow.content}\n      - name: 其他工具\n        uses: example/tool@sha\n        with:\n          version: 1.2.3\n`,
              }
            : workflow,
        ),
      }),
    ).toEqual([]);

    expect(validateToolchainVersions({ ...input, workflows: [] })).toContain(
      "未找到任何 GitHub Actions 工作流文件",
    );

    expect(
      validateToolchainVersions({
        ...input,
        workflows: [
          {
            name: "only-deploy.yml",
            content: "name: deploy\njobs:\n  run:\n    steps:\n      - run: echo ok\n",
          },
        ],
      }),
    ).toContain("GitHub Actions 工作流中未找到任何 setup-node 步骤");
  });

  it("PostgreSQL 镜像版本在工作流、Compose 与脚本间发生漂移或使用浮动标签时失败关闭", () => {
    const input = readToolchainVersionInputs();

    expect(
      validateToolchainVersions({
        ...input,
        workflows: input.workflows.map((workflow) =>
          workflow.name === "nightly-integration.yml"
            ? {
                ...workflow,
                content: workflow.content.replace("postgres:17.12-alpine", "postgres:16.10-alpine"),
              }
            : workflow,
        ),
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("PostgreSQL 镜像版本不一致：")]));

    const demoDriftIssues = validateToolchainVersions({
      ...input,
      composeFiles: input.composeFiles.map((compose) =>
        compose.name === "deploy/demo/docker-compose.yml"
          ? {
              ...compose,
              content: compose.content.replace("postgres:17.12-alpine", "postgres:17.6-alpine"),
            }
          : compose,
      ),
    });
    expect(demoDriftIssues.join("\n")).toContain("PostgreSQL 镜像版本不一致");
    expect(demoDriftIssues.join("\n")).toContain(
      "deploy/demo/docker-compose.yml=postgres:17.6-alpine",
    );

    const floatingIssues = validateToolchainVersions({
      ...input,
      composeFiles: input.composeFiles.map((compose) =>
        compose.name === "docker-compose.dev.yml"
          ? {
              ...compose,
              content: compose.content.replace("postgres:17.12-alpine", "postgres:17-alpine"),
            }
          : compose,
      ),
    });
    expect(floatingIssues).toContain(
      "docker-compose.dev.yml 的 PostgreSQL 镜像必须固定精确小版本：postgres:17-alpine",
    );

    const scriptDriftIssues = validateToolchainVersions({
      ...input,
      scripts: (input.scripts ?? []).map((script) =>
        script.name === "scripts/cleanup-quickstart-ci.mjs"
          ? {
              ...script,
              content: script.content.replace("postgres:17.12-alpine", "postgres:17.6-alpine"),
            }
          : script,
      ),
    });
    expect(scriptDriftIssues.join("\n")).toContain(
      "scripts/cleanup-quickstart-ci.mjs=postgres:17.6-alpine",
    );

    expect(
      validateToolchainVersions({
        ...input,
        workflows: input.workflows.map((workflow) => ({
          ...workflow,
          content: workflow.content.replaceAll("postgres:17.12-alpine", "other:1.0"),
        })),
        composeFiles: [],
        scripts: [],
      }),
    ).toEqual(
      expect.arrayContaining([
        "未找到任何 Docker Compose 配置文件",
        "未找到任何 PostgreSQL 镜像版本声明",
      ]),
    );
  });
});
