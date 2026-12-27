import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExecutionPhaseTimingObserver } from "@hoox/domain";
import { parseControlledToolReceipt } from "@hoox/context-policy";
import { type SandboxHandle, SandboxRuntimeError } from "@hoox/sandbox";
import { Value } from "typebox/value";
import { describe, expect, it, vi } from "vitest";
import { createObservedSandboxTools, createSandboxTools } from "./tools.js";

type ToolExecute = (
  id: string,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onUpdate: () => void,
) => Promise<{
  content: Array<
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
  >;
  details?: unknown;
}>;

function fixture(
  toolName: "read" | "edit" | "write",
  sandbox: SandboxHandle,
  authorize: () => Promise<{
    readonly consumedAtMonotonicMs: number;
    readonly maxContinuationDelayMs: number;
  }> = async () => immediateAuthorization(),
  phaseTiming?: ExecutionPhaseTimingObserver,
) {
  const receipts: string[] = [];
  const authorized: Array<{
    readonly callId: string;
    readonly toolName: string;
    readonly argsDigest: string;
  }> = [];
  const observed = createObservedSandboxTools(
    sandbox,
    {
      ...(phaseTiming === undefined ? {} : { phaseTiming }),
      authorizeToolEffect: async (call) => {
        authorized.push(call);
        return await authorize();
      },
    },
    (outputs) => ({
      record: async (call) => {
        const receipt = await outputs.readControlledReceipt(call);
        if (receipt === undefined) return { outcome: "conflict" as const };
        receipts.push(receipt);
        return { outcome: "recorded" as const, observation: receipt, isTruncated: false };
      },
    }),
  );
  const tool = observed.tools.find((candidate) => candidate.name === toolName);
  if (tool === undefined) throw new Error(`测试缺少 ${toolName}`);
  return {
    execute: tool.execute as unknown as ToolExecute,
    executionMode: tool.executionMode,
    parameters: tool.parameters,
    prepareArguments: tool.prepareArguments,
    receipts,
    authorized,
  };
}

describe("Sandbox 文件工具", () => {
  it("向 Provider 暴露与 Pi 一致的 read、edit、write 参数 schema", () => {
    const tools = createSandboxTools({} as never, {
      authorizeToolEffect: async () => immediateAuthorization(),
    });
    const schemas = Object.fromEntries(
      tools
        .filter((tool) => tool.name !== "exec_command")
        .map((tool) => [tool.name, JSON.parse(JSON.stringify(tool.parameters))]),
    );

    expect(schemas).toMatchInlineSnapshot(`
      {
        "edit": {
          "properties": {
            "edits": {
              "description": "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
              "items": {
                "properties": {
                  "newText": {
                    "description": "Replacement text for this targeted edit.",
                    "type": "string",
                  },
                  "oldText": {
                    "description": "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
                    "type": "string",
                  },
                },
                "required": [
                  "oldText",
                  "newText",
                ],
                "type": "object",
              },
              "type": "array",
            },
            "path": {
              "description": "Path to the file to edit (relative or absolute)",
              "type": "string",
            },
          },
          "required": [
            "path",
            "edits",
          ],
          "type": "object",
        },
        "read": {
          "properties": {
            "limit": {
              "description": "Maximum number of lines to read",
              "type": "number",
            },
            "offset": {
              "description": "Line number to start reading from (1-indexed)",
              "type": "number",
            },
            "path": {
              "description": "Path to the file to read (relative or absolute)",
              "type": "string",
            },
          },
          "required": [
            "path",
          ],
          "type": "object",
        },
        "write": {
          "properties": {
            "content": {
              "description": "Content to write to the file",
              "type": "string",
            },
            "path": {
              "description": "Path to the file to write (relative or absolute)",
              "type": "string",
            },
          },
          "required": [
            "path",
            "content",
          ],
          "type": "object",
        },
      }
    `);
  });

  it("合法工具调用按准备 Sandbox、签发许可、触碰文件系统的顺序执行", async () => {
    const operations: string[] = [];
    const sandbox = {
      command: async () => {
        operations.push("command");
        return { stdout: "", stderr: "", exitCode: 0 };
      },
      writeFile: async () => {
        operations.push("write");
      },
    } as unknown as SandboxHandle;
    const prepareSandboxTool = vi.fn(async () => {
      operations.push("prepare");
      return sandbox;
    });
    const tools = createSandboxTools(
      { prepareSandboxTool },
      {
        authorizeToolEffect: async () => {
          operations.push("authorize");
          return immediateAuthorization();
        },
      },
    );
    const write = tools.find((tool) => tool.name === "write");
    if (write === undefined) throw new Error("测试缺少 write");

    await (write.execute as unknown as ToolExecute)(
      "call_lazy_write",
      { path: "result.txt", content: "done" },
      undefined,
      () => undefined,
    );

    expect(operations).toEqual(["prepare", "authorize", "command", "write"]);
    expect(prepareSandboxTool).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "call_lazy_write",
        toolName: "write",
        argsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      }),
    );
  });

  it("schema 错误不会触发按需 Sandbox 准备", async () => {
    const prepareSandboxTool = vi.fn(async () => {
      throw new Error("不应准备 Sandbox");
    });
    const authorizeToolEffect = vi.fn(async () => immediateAuthorization());
    const tools = createSandboxTools({ prepareSandboxTool }, { authorizeToolEffect });
    const write = tools.find((tool) => tool.name === "write");
    if (write?.prepareArguments === undefined) throw new Error("测试缺少 write 参数桥");
    const prepared = write.prepareArguments({ path: 123 });

    await expect(
      (write.execute as unknown as ToolExecute)(
        "call_invalid_lazy_write",
        prepared as Record<string, unknown>,
        undefined,
        () => undefined,
      ),
    ).rejects.toThrow("WRITE_INVALID_ARGUMENTS");
    expect(prepareSandboxTool).not.toHaveBeenCalled();
    expect(authorizeToolEffect).not.toHaveBeenCalled();
  });

  it("工具执行计时排除授权等待，诊断失败不阻止文件读取或 durable 回执", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const record = vi.fn(() => {
      throw new Error("diagnostic unavailable");
    });
    try {
      const tested = fixture(
        "read",
        {
          command: async () => {
            now += 3;
            return base64Result("ok");
          },
          readFile: async () => {
            now += 2;
            return "ok";
          },
        } as unknown as SandboxHandle,
        async () => {
          now += 100;
          return immediateAuthorization();
        },
        { record },
      );
      await expect(
        tested.execute("timed-read", { path: "input.txt" }, undefined, () => undefined),
      ).resolves.toMatchObject({ content: [{ type: "text", text: "ok" }] });
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          phase: "tool_execute",
          durationMs: 5,
          toolCallId: "timed-read",
          status: "succeeded",
        }),
      );
      expect(tested.receipts).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("read 支持相对路径、offset/limit，并返回继续读取提示", async () => {
    const command = vi.fn(async () => base64Result("line 1\nline 2\nline 3"));
    const readFile = vi.fn(async () => "line 1\nline 2\nline 3");
    const tested = fixture("read", { command, readFile } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_text",
      { path: "docs/input.txt", offset: 2, limit: 1 },
      undefined,
      () => undefined,
    );

    expect(tested.executionMode).toBe("sequential");
    expect(command).toHaveBeenCalledWith(
      expect.stringContaining("/workspace/docs/input.txt"),
      expect.objectContaining({ timeoutMs: 120_000 }),
    );
    expect(readFile).toHaveBeenCalledWith(
      "/workspace/docs/input.txt",
      expect.objectContaining({ timeoutMs: 120_000 }),
    );
    expect(result.content[0]).toEqual({
      type: "text",
      text: "line 2\n\n[1 more lines in file. Use offset=3 to continue.]",
    });
    expect(tested.authorized).toEqual([
      {
        callId: "call_read_text",
        toolName: "read",
        argsDigest: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    ]);
    expect(parseControlledToolReceipt(tested.receipts[0] ?? "")).toMatchObject({
      toolName: "read",
      outcome: "succeeded",
    });
  });

  it("read 按 2000 行截断并给出下一 offset", async () => {
    const text = Array.from({ length: 2_001 }, (_, index) => `line ${index + 1}`).join("\n");
    const tested = fixture("read", {
      command: async () => base64Result(text.slice(0, 4_100)),
      readFile: async () => text,
    } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_lines",
      { path: "/workspace/large.txt" },
      undefined,
      () => undefined,
    );
    const output = textContent(result);

    expect(output).toContain("line 2000");
    expect(output).not.toContain("line 2001\n");
    expect(output).toContain("Use offset=2001 to continue");
  });

  it("read 不把 2000 行文件末尾换行误判为第 2001 行", async () => {
    const text = `${Array.from({ length: 2_000 }, (_, index) => `line ${index + 1}`).join("\n")}\n`;
    const tested = fixture("read", {
      command: async () => base64Result(text.slice(0, 4_100)),
      readFile: async () => text,
    } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_exact_lines",
      { path: "/workspace/exact.txt" },
      undefined,
      () => undefined,
    );

    expect(textContent(result)).toBe(text);
  });

  it("read 在不足 2000 行时仍按 50KB 截断完整行", async () => {
    const text = Array.from({ length: 600 }, (_, index) => `${index}: ${"x".repeat(100)}`).join(
      "\n",
    );
    const tested = fixture("read", {
      command: async () => base64Result(text.slice(0, 4_100)),
      readFile: async () => text,
    } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_bytes",
      { path: "/workspace/bytes.txt" },
      undefined,
      () => undefined,
    );

    expect(textContent(result)).toContain("(50KB limit)");
    expect(result.details).toMatchObject({ truncated: true, truncated_by: "bytes" });
  });

  it.each([
    { text: "", expected: "", truncated: false },
    { text: "x".repeat(51_200), expected: "x".repeat(51_200), truncated: false },
    {
      text: `${"x".repeat(51_200)}\n`,
      expected: `${"x".repeat(51_200)}\n\n[Showing lines 1-1 of 2. Use offset=2 to continue.]`,
      truncated: true,
      truncated_by: "lines",
    },
    {
      text: `${"你".repeat(17_066)}\n😀`,
      expected:
        `${"你".repeat(17_066)}\n\n[Showing lines 1-1 of 2 (50KB limit). ` +
        "Use offset=2 to continue.]",
      truncated: true,
      truncated_by: "bytes",
    },
    {
      text: "你".repeat(17_067),
      expected:
        "[Line 1 exceeds the 50KB read limit. " +
        "Use exec_command with a bounded byte-range command to inspect it.]",
      truncated: true,
      truncated_by: "bytes",
    },
  ])("read 保留字节边界与完整 UTF-8 行：用例 %#", async (input) => {
    const tested = fixture("read", {
      command: async () => base64Result(input.text.slice(0, 4_100)),
      readFile: async () => input.text,
    } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_boundary",
      { path: "/workspace/boundary.txt" },
      undefined,
      () => undefined,
    );

    expect(textContent(result)).toBe(input.expected);
    expect(result.details).toEqual({
      path: "/workspace/boundary.txt",
      start_line: 1,
      end_line: 1,
      total_lines: input.text.split("\n").length,
      truncated: input.truncated,
      ...(input.truncated_by === undefined ? {} : { truncated_by: input.truncated_by }),
    });
  });

  it("read 把受支持的图片作为附件返回，不把 Base64 放进 details", async () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("test-image"),
    ]);
    const command = vi.fn(async () => base64Result(png));
    const readFile = vi.fn();
    const tested = fixture("read", { command, readFile } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_read_image",
      { path: "/workspace/chart.png" },
      undefined,
      () => undefined,
    );

    expect(command).toHaveBeenCalledTimes(2);
    expect(readFile).not.toHaveBeenCalled();
    expect(result.content).toEqual([
      { type: "text", text: "Read image file [image/png]" },
      { type: "image", data: png.toString("base64"), mimeType: "image/png" },
    ]);
    expect(JSON.stringify(result.details)).not.toContain(png.toString("base64"));
  });

  it("edit 的多个替换都匹配原文件，并按反向位置一次写回", async () => {
    const writeFile = vi.fn(async () => undefined);
    const tested = fixture("edit", {
      readFile: async () => "alpha beta gamma",
      writeFile,
    } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_edit_multiple",
      {
        path: "source.txt",
        edits: [
          { oldText: "alpha", newText: "ALPHA" },
          { oldText: "gamma", newText: "GAMMA" },
        ],
      },
      undefined,
      () => undefined,
    );

    expect(writeFile).toHaveBeenCalledWith(
      "/workspace/source.txt",
      "ALPHA beta GAMMA",
      expect.objectContaining({ timeoutMs: 120_000 }),
    );
    expect(textContent(result)).toContain("Successfully applied 2 replacement(s)");
    expect(parseControlledToolReceipt(tested.receipts[0] ?? "")).toMatchObject({
      toolName: "edit",
      outcome: "succeeded",
    });
  });

  it("edit 匹配时隐藏 BOM、统一换行，并在写回时恢复", async () => {
    const writeFile = vi.fn(async () => undefined);
    const tested = fixture("edit", {
      readFile: async () => "\uFEFFalpha\r\nbeta\r\n",
      writeFile,
    } as unknown as SandboxHandle);

    await tested.execute(
      "call_edit_line_endings",
      {
        path: "/workspace/windows.txt",
        edits: [{ oldText: "alpha\nbeta", newText: "ALPHA\nbeta" }],
      },
      undefined,
      () => undefined,
    );

    expect(writeFile).toHaveBeenCalledWith(
      "/workspace/windows.txt",
      "\uFEFFALPHA\r\nbeta\r\n",
      expect.any(Object),
    );
  });

  it("edit 拒绝没有产生变化的替换", async () => {
    const writeFile = vi.fn();
    const tested = fixture("edit", {
      readFile: async () => "unchanged",
      writeFile,
    } as unknown as SandboxHandle);

    await expect(
      tested.execute(
        "call_edit_no_change",
        {
          path: "/workspace/source.txt",
          edits: [{ oldText: "unchanged", newText: "unchanged" }],
        },
        undefined,
        () => undefined,
      ),
    ).rejects.toThrow("EDIT_NO_CHANGE");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "不唯一",
      original: "same and same",
      edits: [{ oldText: "same", newText: "changed" }],
      code: "EDIT_NOT_UNIQUE",
    },
    {
      label: "重叠出现且不唯一",
      original: "aaa",
      edits: [{ oldText: "aa", newText: "changed" }],
      code: "EDIT_NOT_UNIQUE",
    },
    {
      label: "重叠",
      original: "abcdef",
      edits: [
        { oldText: "abc", newText: "A" },
        { oldText: "bcd", newText: "B" },
      ],
      code: "EDIT_OVERLAP",
    },
    {
      label: "未匹配",
      original: "abcdef",
      edits: [{ oldText: "missing", newText: "changed" }],
      code: "EDIT_NO_MATCH",
    },
  ])("edit 拒绝$label的 oldText", async ({ original, edits, code }) => {
    const writeFile = vi.fn();
    const tested = fixture("edit", {
      readFile: async () => original,
      writeFile,
    } as unknown as SandboxHandle);

    await expect(
      tested.execute(
        `call_edit_${code}`,
        { path: "/workspace/source.txt", edits },
        undefined,
        () => undefined,
      ),
    ).rejects.toThrow(code);
    expect(writeFile).not.toHaveBeenCalled();
    expect(parseControlledToolReceipt(tested.receipts[0] ?? "").outcome).toBe("failed");
  });

  it("write 创建父目录后覆盖文件，并按 UTF-8 字节报告结果", async () => {
    const command = vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
    const writeFile = vi.fn(async () => undefined);
    const tested = fixture("write", { command, writeFile } as unknown as SandboxHandle);

    const result = await tested.execute(
      "call_write",
      { path: "reports/a'b.txt", content: "中文" },
      undefined,
      () => undefined,
    );

    expect(command).toHaveBeenCalledWith(
      `mkdir -p -- '/workspace/reports'`,
      expect.objectContaining({ timeoutMs: 120_000 }),
    );
    expect(writeFile).toHaveBeenCalledWith(
      "/workspace/reports/a'b.txt",
      "中文",
      expect.objectContaining({ timeoutMs: 120_000 }),
    );
    expect(textContent(result)).toBe("Successfully wrote 6 bytes to reports/a'b.txt");
    expect(parseControlledToolReceipt(tested.receipts[0] ?? "")).toMatchObject({
      toolName: "write",
      outcome: "succeeded",
    });
  });

  it("write 对同一 Sandbox 路径的重叠修改立即返回 FILE_BUSY", async () => {
    let releaseFirst: () => void = () => undefined;
    let markFirstStarted: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let commandCalls = 0;
    const command = vi.fn(async () => {
      commandCalls += 1;
      if (commandCalls === 1) {
        markFirstStarted();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { stdout: "", stderr: "", exitCode: 0 };
    });
    const writes: string[] = [];
    const sandbox = {
      command,
      writeFile: async (_path: string, content: string) => {
        writes.push(content);
      },
    } as unknown as SandboxHandle;
    const tested = fixture("write", sandbox);

    const first = tested.execute(
      "call_write_first",
      { path: "/workspace/shared.txt", content: "first" },
      undefined,
      () => undefined,
    );
    await firstStarted;
    const second = tested.execute(
      "call_write_second",
      { path: "/workspace/shared.txt", content: "second" },
      undefined,
      () => undefined,
    );
    await expect(second).rejects.toThrow('"code":"FILE_BUSY"');
    expect(tested.authorized.map((call) => call.callId)).toEqual(["call_write_first"]);
    releaseFirst();
    await first;
    expect(writes).toEqual(["first"]);
  });

  it.each(["read", "edit", "write"] as const)(
    "%s 的 schema 错误不申请许可或触碰 Sandbox，但形成失败回执",
    async (toolName) => {
      const sandboxOperation = vi.fn();
      const tested = fixture(toolName, {
        command: sandboxOperation,
        readFile: sandboxOperation,
        writeFile: sandboxOperation,
      } as unknown as SandboxHandle);
      if (tested.prepareArguments === undefined) throw new Error("测试缺少 schema 参数桥");
      const prepared = tested.prepareArguments({ path: 123 });

      expect(Value.Check(tested.parameters, prepared)).toBe(true);
      await expect(
        tested.execute(
          `call_invalid_${toolName}`,
          prepared as Record<string, unknown>,
          undefined,
          () => undefined,
        ),
      ).rejects.toThrow(`${toolName.toUpperCase()}_INVALID_ARGUMENTS`);
      expect(tested.authorized).toEqual([]);
      expect(sandboxOperation).not.toHaveBeenCalled();
      expect(parseControlledToolReceipt(tested.receipts[0] ?? "").outcome).toBe("failed");
    },
  );

  it("read 的非法 offset 在申请许可前失败", async () => {
    const command = vi.fn();
    const tested = fixture("read", { command } as unknown as SandboxHandle);

    await expect(
      tested.execute(
        "call_read_invalid_offset",
        { path: "/workspace/input.txt", offset: 1.5 },
        undefined,
        () => undefined,
      ),
    ).rejects.toThrow("READ_INVALID_ARGUMENTS");
    expect(tested.authorized).toEqual([]);
    expect(command).not.toHaveBeenCalled();
  });

  it("文件工具许可拒绝时不触碰 Sandbox，并阻断后续模型请求", async () => {
    const command = vi.fn();
    const readFile = vi.fn();
    const tested = fixture("read", { command, readFile } as unknown as SandboxHandle, async () => {
      throw new Error("private DB reason");
    });

    await expect(
      tested.execute(
        "call_read_rejected",
        { path: "/workspace/input.txt" },
        undefined,
        () => undefined,
      ),
    ).rejects.toThrow("READ_REJECTED");
    expect(command).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
    expect(parseControlledToolReceipt(tested.receipts[0] ?? "").outcome).toBe("failed");
  });

  describe("协议级请求次数、顺序与错误分类", () => {
    it("write 对已验证自动建父目录的供应商直接写文件（1 次请求），未验证供应商保留前置 mkdir（2 次请求）", async () => {
      const root = mkdtempSync(join(tmpdir(), "hoox-write-proto-"));
      try {
        const verified = createLocalProtocolSandbox(root, {
          writeFileCreatesParentDirectories: true,
        });
        const verifiedWrite = fixture("write", verified.sandbox);
        const result = await verifiedWrite.execute(
          "call_write_verified",
          { path: join(root, "nested/deep/out.txt"), content: "中文内容" },
          undefined,
          () => undefined,
        );
        expect(verified.requests).toEqual(["writeFile"]);
        expect(readFileSync(join(root, "nested/deep/out.txt"), "utf8")).toBe("中文内容");
        expect(textContent(result)).toContain("Successfully wrote 12 bytes");

        // 符号链接指向已有目录时直接写入，仍为 1 次请求。
        const targetDir = join(root, "sym-target");
        mkdirSync(targetDir);
        symlinkSync(targetDir, join(root, "sym-dir"));
        verified.requests.length = 0;
        await verifiedWrite.execute(
          "call_write_symlink_dir",
          { path: join(root, "sym-dir/via-link.txt"), content: "ok" },
          undefined,
          () => undefined,
        );
        expect(verified.requests).toEqual(["writeFile"]);
        expect(readFileSync(join(targetDir, "via-link.txt"), "utf8")).toBe("ok");

        // 未验证供应商（如 AGS/Cube）保持 mkdir -p + writeFile 两次请求。
        const unverified = createLocalProtocolSandbox(root, {
          writeFileCreatesParentDirectories: false,
        });
        const unverifiedWrite = fixture("write", unverified.sandbox);
        await unverifiedWrite.execute(
          "call_write_unverified",
          { path: join(root, "legacy/sub/out.txt"), content: "ok" },
          undefined,
          () => undefined,
        );
        expect(unverified.requests).toEqual(["command", "writeFile"]);
        expect(readFileSync(join(root, "legacy/sub/out.txt"), "utf8")).toBe("ok");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("write 直写失败时保持父目录为文件、只读目录、损坏符号链接、目标为目录、超时与取消的错误分类且不重试写入", async () => {
      const root = mkdtempSync(join(tmpdir(), "hoox-write-err-"));
      const roDir = join(root, "readonly");
      try {
        writeFileSync(join(root, "plain-file"), "data");
        symlinkSync(join(root, "plain-file"), join(root, "link-to-file"));
        symlinkSync(join(root, "does-not-exist"), join(root, "broken-link"));
        mkdirSync(join(root, "existing-dir"));
        mkdirSync(roDir);
        chmodSync(roDir, 0o555);

        const proto = createLocalProtocolSandbox(root, {
          writeFileCreatesParentDirectories: true,
        });
        const tested = fixture("write", proto.sandbox);

        // 父目录是普通文件 -> WRITE_PARENT_FAILED，且 writeFile 仅调用 1 次。
        await expect(
          tested.execute(
            "call_parent_file",
            { path: join(root, "plain-file/child.txt"), content: "x" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("WRITE_PARENT_FAILED");
        expect(proto.requests).toEqual(["writeFile", "command"]);

        // 父目录是符号链接指向文件 -> WRITE_PARENT_FAILED。
        proto.requests.length = 0;
        await expect(
          tested.execute(
            "call_parent_link_file",
            { path: join(root, "link-to-file/child.txt"), content: "x" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("WRITE_PARENT_FAILED");
        expect(proto.requests).toEqual(["writeFile", "command"]);

        // 父目录是损坏符号链接 -> WRITE_PARENT_FAILED。
        proto.requests.length = 0;
        await expect(
          tested.execute(
            "call_parent_broken_link",
            { path: join(root, "broken-link/child.txt"), content: "x" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("WRITE_PARENT_FAILED");
        expect(proto.requests).toEqual(["writeFile", "command"]);

        // 在只读目录下创建不存在的子目录 -> WRITE_PARENT_FAILED（非 root 进程可观察只读权限）。
        if (process.getuid?.() !== 0) {
          proto.requests.length = 0;
          await expect(
            tested.execute(
              "call_parent_ro_nested",
              { path: join(roDir, "sub/child.txt"), content: "x" },
              undefined,
              () => undefined,
            ),
          ).rejects.toThrow("WRITE_PARENT_FAILED");
          expect(proto.requests).toEqual(["writeFile", "command"]);

          // 直接写入已存在的只读目录（mkdir -p 原路径本会成功） -> WRITE_UNAVAILABLE。
          proto.requests.length = 0;
          await expect(
            tested.execute(
              "call_parent_ro_direct",
              { path: join(roDir, "child.txt"), content: "x" },
              undefined,
              () => undefined,
            ),
          ).rejects.toThrow("WRITE_UNAVAILABLE");
          expect(proto.requests).toEqual(["writeFile", "command"]);
        }

        // 目标本身是目录（父目录有效） -> WRITE_UNAVAILABLE。
        proto.requests.length = 0;
        await expect(
          tested.execute(
            "call_target_dir",
            { path: join(root, "existing-dir"), content: "x" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("WRITE_UNAVAILABLE");
        expect(proto.requests).toEqual(["writeFile", "command"]);

        // 可写祖先下的瞬时 UPSTREAM 故障不误报为 WRITE_PARENT_FAILED，且不重试写入。
        const transientProto = createLocalProtocolSandbox(root, {
          writeFileCreatesParentDirectories: true,
          writeError: new SandboxRuntimeError("UPSTREAM", "upstream 500"),
        });
        const transientTested = fixture("write", transientProto.sandbox);
        await expect(
          transientTested.execute(
            "call_transient",
            { path: join(root, "fresh-dir/child.txt"), content: "x" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("WRITE_UNAVAILABLE");
        expect(transientProto.requests).toEqual(["writeFile", "command"]);

        // TIMEOUT 与 CANCELLED 绝不发后续命令也不重试写入。
        for (const [code, expected] of [
          ["TIMEOUT", "WRITE_TIMEOUT"],
          ["CANCELLED", "WRITE_CANCELLED"],
        ] as const) {
          const errProto = createLocalProtocolSandbox(root, {
            writeFileCreatesParentDirectories: true,
            writeError: new SandboxRuntimeError(code, code),
          });
          await expect(
            fixture("write", errProto.sandbox).execute(
              `call_${code}`,
              { path: join(root, "any/child.txt"), content: "x" },
              undefined,
              () => undefined,
            ),
          ).rejects.toThrow(expected);
          expect(errProto.requests).toEqual(["writeFile"]);
        }
      } finally {
        chmodSync(roDir, 0o755);
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("read 对 <=4100 字节小文件与小图片只发 1 次请求，超界、BOM、非法 UTF-8 与特殊文件回退原路径", async () => {
      const root = mkdtempSync(join(tmpdir(), "hoox-read-proto-"));
      const unreadable = join(root, "unreadable.txt");
      try {
        const emptyPath = join(root, "empty.txt");
        const smallPath = join(root, "small.txt");
        const exactBoundaryPath = join(root, "exact-4100.txt");
        const overBoundaryPath = join(root, "over-4101.txt");
        const manyLinesSmallPath = join(root, "many-lines.txt");
        const overLimitPath = join(root, "over-50kb.txt");
        const bomPath = join(root, "bom.txt");
        const invalidUtf8Path = join(root, "invalid-utf8.bin");
        const smallPngPath = join(root, "small.png");
        const largePngPath = join(root, "large.png");
        const symlinkToSmallPath = join(root, "link-small.txt");
        const brokenSymlinkPath = join(root, "broken-link.txt");
        const dirPath = join(root, "adir");

        writeFileSync(emptyPath, "");
        writeFileSync(smallPath, "line1\n中文行2\nline3");
        writeFileSync(exactBoundaryPath, "a".repeat(4_100));
        writeFileSync(overBoundaryPath, "b".repeat(4_101));
        writeFileSync(manyLinesSmallPath, "\n".repeat(2_005));
        writeFileSync(overLimitPath, `${"x".repeat(100)}\n`.repeat(600));
        writeFileSync(
          bomPath,
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("bom")]),
        );
        writeFileSync(invalidUtf8Path, Buffer.from([0xff, 0xfe, 0x61, 0x62]));
        const smallPng = Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from("small-png-body"),
        ]);
        const largePng = Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.alloc(4_200, 0x41),
        ]);
        writeFileSync(smallPngPath, smallPng);
        writeFileSync(largePngPath, largePng);
        symlinkSync(smallPath, symlinkToSmallPath);
        symlinkSync(join(root, "nonexistent"), brokenSymlinkPath);
        mkdirSync(dirPath);
        writeFileSync(unreadable, "secret");
        chmodSync(unreadable, 0o000);

        const proto = createLocalProtocolSandbox(root);
        const tested = fixture("read", proto.sandbox);

        // 1. 空文件：1 次请求。
        const emptyResult = await tested.execute(
          "call_empty",
          { path: emptyPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(textContent(emptyResult)).toBe("");
        expect(emptyResult.details).toMatchObject({ total_lines: 1, truncated: false });

        // 2. 小文本文件与 offset/limit：1 次请求。
        proto.requests.length = 0;
        const smallResult = await tested.execute(
          "call_small",
          { path: smallPath, offset: 2, limit: 1 },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(textContent(smallResult)).toBe(
          "中文行2\n\n[1 more lines in file. Use offset=3 to continue.]",
        );

        // 3. 恰好 4100 字节边界：证明完整，1 次请求。
        proto.requests.length = 0;
        const exactResult = await tested.execute(
          "call_exact_4100",
          { path: exactBoundaryPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(textContent(exactResult)).toBe("a".repeat(4_100));

        // 4. 4101 字节：超出探测上限，回退到 readFile（2 次请求）。
        proto.requests.length = 0;
        const overResult = await tested.execute(
          "call_over_4101",
          { path: overBoundaryPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "readFile"]);
        expect(textContent(overResult)).toBe("b".repeat(4_101));

        // 5. 小于 4100 字节但超过 2000 行：1 次请求且保留行数截断。
        proto.requests.length = 0;
        const manyLinesResult = await tested.execute(
          "call_many_lines",
          { path: manyLinesSmallPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(manyLinesResult.details).toMatchObject({ truncated: true, truncated_by: "lines" });

        // 6. 超过 50KB：2 次请求并按 50KB 截断。
        proto.requests.length = 0;
        const overLimitResult = await tested.execute(
          "call_over_50kb",
          { path: overLimitPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "readFile"]);
        expect(overLimitResult.details).toMatchObject({ truncated: true, truncated_by: "bytes" });

        // 7. UTF-8 BOM：回退 readFile（2 次请求），与供应商解码语义一致。
        proto.requests.length = 0;
        const bomResult = await tested.execute(
          "call_bom",
          { path: bomPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "readFile"]);
        expect(textContent(bomResult)).toBe("bom");

        // 8. 非法 UTF-8：回退 readFile（2 次请求），与供应商解码语义一致。
        proto.requests.length = 0;
        const invalidUtf8Result = await tested.execute(
          "call_invalid_utf8",
          { path: invalidUtf8Path },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "readFile"]);
        expect(textContent(invalidUtf8Result)).toBe("\uFFFD\uFFFDab");

        // 9. 小图片（<=4100 字节）：1 次请求直接返回图片附件。
        proto.requests.length = 0;
        const smallImgResult = await tested.execute(
          "call_small_png",
          { path: smallPngPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(smallImgResult.content).toEqual([
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data: smallPng.toString("base64"), mimeType: "image/png" },
        ]);

        // 10. 大图片（>4100 字节）：2 次 command 请求，不走 readFile。
        proto.requests.length = 0;
        const largeImgResult = await tested.execute(
          "call_large_png",
          { path: largePngPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "command"]);
        expect(largeImgResult.content).toEqual([
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data: largePng.toString("base64"), mimeType: "image/png" },
        ]);

        // 11. 符号链接指向小普通文件：1 次请求。
        proto.requests.length = 0;
        const symlinkResult = await tested.execute(
          "call_symlink_small",
          { path: symlinkToSmallPath },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command"]);
        expect(textContent(symlinkResult)).toBe("line1\n中文行2\nline3");

        // 12. 特殊文件 /dev/null：不标记 COMPLETE，回退 readFile（2 次请求）。
        proto.requests.length = 0;
        const devNullResult = await tested.execute(
          "call_dev_null",
          { path: "/dev/null" },
          undefined,
          () => undefined,
        );
        expect(proto.requests).toEqual(["command", "readFile"]);
        expect(textContent(devNullResult)).toBe("");

        // 13. 缺失文件、损坏符号链接、目录、不可读文件：均 1 次请求返回 READ_NOT_FOUND。
        const missingCases = [
          join(root, "does-not-exist.txt"),
          brokenSymlinkPath,
          dirPath,
          ...(process.getuid?.() === 0 ? [] : [unreadable]),
        ];
        for (const [index, targetPath] of missingCases.entries()) {
          proto.requests.length = 0;
          await expect(
            tested.execute(
              `call_missing_${index}`,
              { path: targetPath },
              undefined,
              () => undefined,
            ),
          ).rejects.toThrow("READ_NOT_FOUND");
          expect(proto.requests).toEqual(["command"]);
        }

        // 14. 取消信号：在探测返回 PARTIAL 后立即中止，不发起二次 readFile。
        const abort = new AbortController();
        const cancelProto = createLocalProtocolSandbox(root, {
          onAfterCommand: () => abort.abort(),
        });
        await expect(
          fixture("read", cancelProto.sandbox).execute(
            "call_read_cancel",
            { path: overBoundaryPath },
            abort.signal,
            () => undefined,
          ),
        ).rejects.toThrow("READ_CANCELLED");
        expect(cancelProto.requests).toEqual(["command"]);
      } finally {
        chmodSync(unreadable, 0o600);
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("read 探测帧被截断、摘要不匹配或携带 stderr 时失败关闭，不误信残缺内容", async () => {
      const payload = Buffer.from("hello", "utf8");
      const validDigest = createHash("sha256").update(payload).digest("hex");
      const cases = [
        {
          stdout: `HOOXREAD1:COMPLETE:5:${validDigest}\n${payload.toString("base64")}`,
          stderr: "",
        },
        {
          stdout: `HOOXREAD1:COMPLETE:5:${"0".repeat(64)}\n${payload.toString("base64")}\nHOOXREAD1:END:5:${"0".repeat(64)}\n`,
          stderr: "",
        },
        {
          stdout: `HOOXREAD1:COMPLETE:5:${validDigest}\n${payload.toString("base64")}\nHOOXREAD1:END:5:${validDigest}\n`,
          stderr: "warning",
        },
        {
          stdout: `HOOXREAD1:COMPLETE:4101:${validDigest}\n${payload.toString("base64")}\nHOOXREAD1:END:4101:${validDigest}\n`,
          stderr: "",
        },
      ];
      for (const [index, probeOutput] of cases.entries()) {
        const readFile = vi.fn();
        const tested = fixture("read", {
          command: async () => ({ ...probeOutput, exitCode: 0 }),
          readFile,
        } as unknown as SandboxHandle);
        await expect(
          tested.execute(
            `call_bad_frame_${index}`,
            { path: "/workspace/bad.txt" },
            undefined,
            () => undefined,
          ),
        ).rejects.toThrow("READ_UNAVAILABLE");
        expect(readFile).not.toHaveBeenCalled();
      }
    });
  });
});

function createLocalProtocolSandbox(
  _root: string,
  options: {
    readonly writeFileCreatesParentDirectories?: boolean;
    readonly writeError?: SandboxRuntimeError;
    readonly onAfterCommand?: () => void;
  } = {},
) {
  const requests: Array<"command" | "readFile" | "writeFile"> = [];
  const sandbox: SandboxHandle = {
    id: "protocol-local-sandbox",
    ...(options.writeFileCreatesParentDirectories === undefined
      ? {}
      : { writeFileCreatesParentDirectories: options.writeFileCreatesParentDirectories }),
    command: async (command, control) => {
      requests.push("command");
      if (control?.signal?.aborted) throw new SandboxRuntimeError("CANCELLED", "命令已取消");
      // Sandbox 均为 Linux（GNU base64 -w0）；macOS 本机跑单测时在协议替身中适配 BSD base64。
      const effectiveCommand =
        process.platform === "linux" ? command : command.replaceAll("base64 -w0 -- ", "base64 -i ");
      const result = spawnSync("/bin/bash", ["-c", effectiveCommand], { encoding: "utf8" });
      options.onAfterCommand?.();
      return {
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
        exitCode: result.status ?? 1,
      };
    },
    runCode: async () => ({ stdout: [], stderr: [] }),
    readFile: async (path, control) => {
      requests.push("readFile");
      if (control?.signal?.aborted) throw new SandboxRuntimeError("CANCELLED", "读取已取消");
      try {
        // 使用 Fetch Response.text() 模拟 E2B/Cube HTTP GET /files 的 WHATWG UTF-8 解码（含 BOM 与替换字符）。
        const raw = readFileSync(path);
        return await new Response(raw).text();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new SandboxRuntimeError("NOT_FOUND", "文件不存在");
        throw new SandboxRuntimeError("UPSTREAM", "读取失败");
      }
    },
    writeFile: async (path, data, control) => {
      requests.push("writeFile");
      if (control?.signal?.aborted) throw new SandboxRuntimeError("CANCELLED", "写入已取消");
      if (options.writeError !== undefined) throw options.writeError;
      try {
        if (options.writeFileCreatesParentDirectories === true) {
          mkdirSync(dirname(path), { recursive: true });
        }
        writeFileSync(path, data);
      } catch {
        throw new SandboxRuntimeError("UPSTREAM", "写入失败");
      }
    },
    pause: async () => undefined,
    kill: async () => undefined,
  };
  return { sandbox, requests };
}

function immediateAuthorization() {
  return {
    consumedAtMonotonicMs: performance.now(),
    maxContinuationDelayMs: 1_000,
  };
}

function base64Result(value: string | Uint8Array) {
  const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  return { stdout: bytes.toString("base64"), stderr: "", exitCode: 0 };
}

function textContent(result: Awaited<ReturnType<ToolExecute>>): string {
  const first = result.content[0];
  if (first?.type !== "text") throw new Error("测试结果缺少文本内容");
  return first.text;
}
