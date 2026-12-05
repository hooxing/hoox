import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { shellSingleQuote } from "./shell-quote.js";

// 通过真实 sh 回显结果验证引号语义，比字符串快照更能证明没有命令注入面。
function echoed(value: string): string {
  return execFileSync("sh", ["-c", `printf '%s' ${shellSingleQuote(value)}`], {
    encoding: "utf8",
  });
}

describe("shellSingleQuote", () => {
  it("空串生成空的单引号字面量", () => {
    expect(shellSingleQuote("")).toBe("''");
    expect(echoed("")).toBe("");
  });

  it("单引号被转义而不会结束字面量", () => {
    expect(shellSingleQuote("a'b")).toBe(`'a'"'"'b'`);
    expect(echoed("a'b")).toBe("a'b");
    expect(echoed("'; touch /tmp/should-not-exist; '")).toBe("'; touch /tmp/should-not-exist; '");
  });

  it("换行与 shell 元字符保持为字面量", () => {
    const value = "line1\nline2 $HOME `id` $(id) && ; | > \\";
    expect(echoed(value)).toBe(value);
  });
});
