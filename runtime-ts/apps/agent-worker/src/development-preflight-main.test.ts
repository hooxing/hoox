import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DevelopmentPreflightError, runDevelopmentPreflightStage } from "./process-entry.js";

describe("Agent Worker 开发预检入口", () => {
  it("只调用只读依赖 probe，不会启动 polling 或领取 dispatch", async () => {
    const source = await readFile(
      fileURLToPath(new URL("./development-preflight-main.ts", import.meta.url)),
      "utf8",
    );
    expect(source).toContain("probeDevelopmentWorkerDependencies(configuration)");
    expect(source).not.toContain("startWorkerProcess");
    expect(source).not.toContain("AgentWorkerPollingLoop");
    expect(source).not.toContain("queue.claim");
  });

  it("失败时只在消息里给出依赖类别，底层错误留给诊断模式", async () => {
    const cause = new Error("synthetic-provider-response");
    const failure = await runDevelopmentPreflightStage("对象存储", async () => {
      throw cause;
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DevelopmentPreflightError);
    expect(failure).toMatchObject({ message: "对象存储检查未通过", cause });
  });
});
