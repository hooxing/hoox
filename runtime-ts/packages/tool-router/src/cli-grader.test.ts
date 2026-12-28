import { describe, expect, it } from "vitest";
import { runCliGrader } from "./cli-grader.js";

describe("本地评分进程", () => {
  it("把参数原样交给可执行文件，stdin 读到 EOF", async () => {
    const argument = "shell metacharacters: & ; | >";
    const result = await runCliGrader(
      process.execPath,
      [
        "-e",
        'console.log(require("node:fs").readFileSync(0, "utf8"), process.argv[1])',
        "--",
        argument,
      ],
      '{"name":"贷款"}',
      process.env,
    );
    expect(result.status).toBe("ok");
    expect(result.stdout.toString("utf8")).toBe(`{"name":"贷款"} ${argument}\n`);
  });

  it("超时终止子进程并保留此前的标准错误", async () => {
    const result = await runCliGrader(
      process.execPath,
      ["-e", 'console.error("查询未完成"); setInterval(() => {}, 1000)'],
      "{}",
      process.env,
      1500,
    );
    expect(result).toMatchObject({ status: "timeout", stderr: "查询未完成\n" });
  });

  it("限制 stdout 超限为无效结果，stderr 超限只截断不影响判定", async () => {
    const stdoutOver = await runCliGrader(
      process.execPath,
      ["-e", 'process.stdout.write("a".repeat(20000))'],
      "{}",
      process.env,
    );
    expect(stdoutOver.status).toBe("output_limit");
    expect(Buffer.byteLength(stdoutOver.stdout)).toBe(16 * 1024);

    const stderrOver = await runCliGrader(
      process.execPath,
      [
        "-e",
        'process.stderr.write("e".repeat(20000)); process.stdout.write(JSON.stringify({passed:true,reason:"ok"}))',
      ],
      "{}",
      process.env,
    );
    expect(stderrOver.status).toBe("ok");
    expect(Buffer.byteLength(stderrOver.stderr)).toBe(16 * 1024);
    expect(JSON.parse(stderrOver.stdout.toString("utf8"))).toEqual({ passed: true, reason: "ok" });
  });

  it.skipIf(process.platform === "win32")("收到 SIGINT 时结束正在运行的脚本进程", async () => {
    const { spawn } = await import("node:child_process");
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "hoox-cli-grader-sigint-"));
    const pidFile = join(dir, "child.pid");
    const graderModule = new URL("../dist/cli-grader.js", import.meta.url).href;
    const childCode = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
    const parent = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { runCliGrader } from ${JSON.stringify(graderModule)}; await runCliGrader(process.execPath, ["-e", ${JSON.stringify(childCode)}], "{}", process.env);`,
      ],
      { stdio: "ignore" },
    );
    try {
      let childPid = 0;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          const text = (await readFile(pidFile, "utf8")).trim();
          if (text) {
            childPid = Number(text);
            break;
          }
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      expect(childPid).toBeGreaterThan(0);
      parent.kill("SIGINT");
      await new Promise<void>((resolve) => parent.once("close", () => resolve()));
      let alive = true;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          process.kill(childPid, 0);
          await new Promise((resolve) => setTimeout(resolve, 25));
        } catch {
          alive = false;
          break;
        }
      }
      expect(alive).toBe(false);
    } finally {
      parent.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  });
});
