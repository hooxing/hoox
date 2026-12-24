import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../scripts/start-development.mjs";
const launcherUrl = new URL("../scripts/start-development.mjs", import.meta.url);

const scriptUrl = new URL("../scripts/start-development.ps1", import.meta.url);

describe("跨平台开发环境启动入口", () => {
  it("解析跨平台启动参数并拒绝未知或已移除的参数", () => {
    expect(parseArgs(["--skip-build", "--no-browser"])).toMatchObject({
      skipBuild: true,
      noBrowser: true,
    });
    expect(() => parseArgs(["--include-skill"])).toThrow("未知启动参数");
    expect(() => parseArgs(["--unknown"])).toThrow("未知启动参数");
  });

  it.each([
    {
      name: "模板语法及文件优先级",
      contents: [
        "# comment",
        "API_LISTEN_PORT=3010",
        "ADMIN_CONTROL_LISTEN_PORT=3011",
        "FIXTURE_VALUE='key=#tag'",
      ],
      value: "key=#tag",
    },
    {
      name: "带 UTF-8 BOM 的首个端口键",
      contents: [
        "\uFEFFAPI_LISTEN_PORT=3010",
        "ADMIN_CONTROL_LISTEN_PORT=3011",
        "FIXTURE_VALUE=ok",
      ],
      value: "ok",
    },
    {
      name: "无引号值中的 # 按字面保留",
      contents: [
        "API_LISTEN_PORT=3010",
        "ADMIN_CONTROL_LISTEN_PORT=3011",
        "FIXTURE_VALUE=key=#tag",
      ],
      value: "key=#tag",
    },
  ])("启动器按 .env 解析并把结果交给预检：$name", async ({ contents, value }) => {
    const repo = await mkdtemp(join(await realpath(tmpdir()), "hoox-dev-up-"));
    const launcher = join(repo, "scripts", "start-development.mjs");
    const preflight = join(repo, "runtime-ts", "apps", "agent-worker", "dist");
    try {
      await mkdir(join(repo, "scripts"));
      await mkdir(preflight, { recursive: true });
      await copyFile(launcherUrl, launcher);
      await writeFile(join(repo, ".env"), `${contents.join("\n")}\n`);
      // 预检只记录合成字段，随后停止启动器，不启动服务或连接外部依赖。
      await writeFile(
        join(preflight, "development-preflight-main.js"),
        `
        console.log(JSON.stringify([
          process.env.API_LISTEN_PORT,
          process.env.ADMIN_CONTROL_LISTEN_PORT,
          process.env.FIXTURE_VALUE,
          process.env.FIXTURE_INHERITED,
          process.env.HOOX_QUICKSTART_DIAGNOSTICS,
        ]));
        process.exitCode = 1;
      `,
      );
      await expect(
        promisify(execFile)(process.execPath, [launcher, "--skip-build", "--no-browser"], {
          timeout: 5_000,
          env: {
            ...process.env,
            API_LISTEN_PORT: "4010",
            ADMIN_CONTROL_LISTEN_PORT: "4011",
            FIXTURE_VALUE: "inherited",
            FIXTURE_INHERITED: "kept",
            HOOX_QUICKSTART_DIAGNOSTICS: undefined,
          },
        }),
      ).rejects.toMatchObject({
        code: 1,
        stdout: expect.stringContaining(JSON.stringify(["3010", "3011", value, "kept", "true"])),
        stderr: expect.stringContaining("node 执行失败"),
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it("不向模块调用方公开启动器私有 dotenv 解析器", async () => {
    expect(await import("../scripts/start-development.mjs")).not.toHaveProperty("parseDotEnv");
  });

  it("按顺序构建、预检并覆盖完整核心与默认管理拓扑", async () => {
    const script = await readFile(launcherUrl, "utf8");
    expect(script).toContain('"corepack", ["pnpm", "build"]');
    expect(script).toContain("development-preflight-main.js");
    for (const entry of [
      "apps/api/",
      "apps/agent-worker/",
      "apps/scheduler/",
      "apps/admin-control-api/",
    ]) {
      expect(script).toContain(entry);
    }
    expect(script).toContain("@hoox/web");
    expect(script).toContain("@hoox/admin-web");
    expect(script).toContain("waitReady");
    expect(script).toContain("portOpen");
    expect(script).toContain('"pids.json"');
    expect(script).not.toContain("docker compose");
    expect(script).not.toContain("db:setup");
  });

  it("PowerShell 兼容入口保留 Windows PowerShell 5.1 编碼并只转发启动参数", async () => {
    const bytes = await readFile(scriptUrl);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const script = bytes.toString("utf8");
    expect(script).toContain("corepack pnpm dev:up");
    expect(script).toContain("--core-only");
    expect(script).not.toContain("IncludeSkill");
    expect(script).not.toContain("Start-Process");
  });
});
