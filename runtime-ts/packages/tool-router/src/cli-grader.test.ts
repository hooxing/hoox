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

  it("限制 stdout 和 stderr，超限不能作为有效结果", async () => {
    const result = await runCliGrader(
      process.execPath,
      ["-e", 'process.stderr.write("a".repeat(20000))'],
      "{}",
      process.env,
    );
    expect(result.status).toBe("output_limit");
    expect(Buffer.byteLength(result.stderr)).toBe(16 * 1024);
  });
});
