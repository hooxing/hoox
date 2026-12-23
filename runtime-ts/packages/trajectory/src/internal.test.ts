import { describe, expect, it, vi } from "vitest";
import {
  InternalTrajectoryAttemptRecorder,
  type InternalTrajectoryDiagnosticRecord,
  type InternalTrajectoryDiagnosticsPort,
  snapshotInternalTrajectoryValue,
} from "./internal.js";

describe("snapshotInternalTrajectoryValue", () => {
  it("保留完整普通事件并显式编码 JSON 不支持的值", () => {
    const circular: Record<string, unknown> = { command: "echo ok" };
    circular.self = circular;
    const snapshot = snapshotInternalTrajectoryValue({
      args: { path: "/workspace/a.txt", optional: undefined },
      binary: new Uint8Array([0, 1, 255]),
      count: 3n,
      infinity: Number.POSITIVE_INFINITY,
      circular,
    });

    expect(snapshot).toEqual({
      args: {
        optional: { $cubeInternalType: "undefined" },
        path: "/workspace/a.txt",
      },
      binary: { $cubeInternalType: "bytes", encoding: "base64", value: "AAH/" },
      circular: {
        command: "echo ok",
        self: { $cubeInternalType: "reference", value: "$.circular" },
      },
      count: { $cubeInternalType: "bigint", value: "3" },
      infinity: { $cubeInternalType: "number", value: "Infinity" },
    });
  });
});

describe("InternalTrajectoryAttemptRecorder", () => {
  it("仅在消息结束保留完整助手内容，保留流式增量及边界语义", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      { persist, knownSecrets: ["sample-private-value"] },
    );
    const message = {
      role: "assistant",
      responseId: "response_1",
      content: [{ type: "text", text: "完整正文" }],
    };
    recorder.record("pi", "message_start", { type: "message_start", message });
    recorder.record("pi", "message_update", {
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "thinking_delta",
        contentIndex: 0,
        delta: "sample-private-value",
        partial: message,
      },
    });
    recorder.record("pi", "message_update", {
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "toolcall_delta",
        contentIndex: 2,
        delta: "bare-secret-value",
        partial: { content: [{ type: "toolCall", arguments: { apiKey: "bare-secret-value" } }] },
      },
    });
    recorder.record("pi", "message_update", {
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "text_end",
        contentIndex: 1,
        content: "完整正文",
        partial: message,
      },
    });
    recorder.record("pi", "message_end", { type: "message_end", message });
    recorder.record("pi", "turn_end", { type: "turn_end", message, toolResults: [] });
    recorder.record("pi", "agent_end", { type: "agent_end", messages: [message] });
    await recorder.drain();

    const snapshots = persist.mock.calls.map(([record]) => record.event.event);
    expect(snapshots).toEqual([
      { type: "message_start", message: { role: "assistant", responseId: "response_1" } },
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "[REDACTED]" },
      },
      {
        type: "message_update",
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: "[REDACTED]" },
      },
      { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 1 } },
      { type: "message_end", message },
      { type: "turn_end", toolResultCount: 0 },
      { type: "agent_end", messageCount: 1 },
    ]);
  });

  it("流式突发耗尽增量容量时仍保留消息与工具边界", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const onFailure = vi.fn();
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      { persist, onFailure },
      undefined,
      { queueLimit: 12 },
    );
    // 交替内容块，使每条增量各自成记录。
    for (let i = 0; i < 12; i++) {
      recorder.record("pi", "message_update", {
        assistantMessageEvent: { type: "text_delta", contentIndex: i % 2, delta: "字" },
      });
    }
    recorder.record("pi", "message_end", { message: { role: "assistant" } });
    recorder.record("pi", "tool_execution_start", { toolCallId: "call", toolName: "read" });
    recorder.record("pi", "tool_execution_end", { toolCallId: "call", toolName: "read" });
    await recorder.drain();

    const events = persist.mock.calls.map(([record]) => record.event);
    expect(events.slice(-4, -1).map(({ sequence, type }) => [sequence, type])).toEqual([
      [13, "message_end"],
      [14, "tool_execution_start"],
      [15, "tool_execution_end"],
    ]);
    expect(onFailure.mock.calls.map(([failure]) => failure.sequence)).toEqual([10, 11, 12]);
    expect(events.at(-5)?.sequence).toBe(9);
    expect(events.at(-1)?.type).toBe("trajectory_gap");
  });

  const identity = {
    tenantId: "tenant_1",
    threadId: "thread_1",
    runId: "run_1",
    attemptId: "attempt_1",
  };
  const delta = (type: string, text: string, contentIndex = 0) => ({
    assistantMessageEvent: { type, contentIndex, delta: text },
  });

  it("合并连续同类增量，内容不变且在其他事件前落盘", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(identity, { persist }, undefined, {
      streamFlushChars: 4_000,
    });
    for (let i = 0; i < 10_000; i++)
      recorder.record("pi", "message_update", delta("text_delta", "a"));
    recorder.record("pi", "message_update", delta("thinking_delta", "想"));
    recorder.record("pi", "message_update", delta("thinking_delta", "法", 1));
    recorder.record("pi", "tool_execution_start", { toolName: "read" });
    await recorder.drain();

    const events = persist.mock.calls.map(([record]) => record.event);
    expect(events.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      events.map(
        ({ event }) =>
          (event as { assistantMessageEvent?: { delta: string } }).assistantMessageEvent?.delta
            .length,
      ),
    ).toEqual([4_000, 4_000, 2_000, 1, 1, undefined]);
    expect(events.at(-1)?.type).toBe("tool_execution_start");
  });

  it("停顿的流按时间落盘，跨增量拆开的已知秘密合并后被脱敏", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      identity,
      { persist, knownSecrets: ["sample-private-value"] },
      undefined,
      { streamFlushMs: 5 },
    );
    recorder.record("pi", "message_update", delta("text_delta", "sample-private-"));
    recorder.record("pi", "message_update", delta("text_delta", "value"));
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(persist.mock.calls)).toContain("[REDACTED]");
    expect(JSON.stringify(persist.mock.calls)).not.toContain("sample-private");
  });

  it("写入积压时增量继续合并，不按时间切出新记录", async () => {
    let release: () => void = () => undefined;
    const persist = vi.fn((_record: InternalTrajectoryDiagnosticRecord) =>
      persist.mock.calls.length === 1
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(),
    );
    const recorder = new InternalTrajectoryAttemptRecorder(identity, { persist }, undefined, {
      streamFlushMs: 5,
    });
    recorder.record("pi", "turn_start", {});
    recorder.record("pi", "message_update", delta("text_delta", "甲"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    recorder.record("pi", "message_update", delta("text_delta", "乙"));
    release();
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(2));
    expect(persist.mock.calls[1]?.[0].event.event).toMatchObject({
      assistantMessageEvent: { delta: "甲乙" },
    });
  });

  it("丢失事件后追加带总数的缺口记录，末尾丢失也能从空号发现", async () => {
    const records: InternalTrajectoryDiagnosticRecord[] = [];
    const recorder = new InternalTrajectoryAttemptRecorder(identity, {
      persist: vi.fn(async (record) => {
        if (record.event.type === "agent_end") throw new Error("disk full");
        records.push(record);
      }),
    });
    recorder.record("pi", "agent_start", {});
    recorder.record("pi", "agent_end", {});
    await recorder.drain();
    await recorder.drain();

    expect(records.map(({ event }) => [event.sequence, event.type])).toEqual([
      [1, "agent_start"],
      [3, "trajectory_gap"],
    ]);
    expect(records[1]?.event.event).toEqual({ type: "trajectory_gap", lostEvents: 1 });
  });

  it("按接收顺序分配精确时间和独立 sequence", async () => {
    const records: InternalTrajectoryDiagnosticRecord[] = [];
    const diagnostics: InternalTrajectoryDiagnosticsPort = {
      persist: vi.fn(async (record) => {
        records.push(record);
      }),
    };
    const wallTimes = [new Date("2026-08-15T10:00:00.000Z"), new Date("2026-08-15T10:00:00.025Z")];
    const monotonicTimes = [100, 100, 125];
    const recorder = new InternalTrajectoryAttemptRecorder(
      {
        tenantId: "tenant_1",
        threadId: "thread_1",
        runId: "run_1",
        attemptId: "attempt_1",
      },
      diagnostics,
      {
        now: () => wallTimes.shift() as Date,
        monotonicNow: () => monotonicTimes.shift() as number,
      },
    );

    recorder.record("pi", "turn_start", { type: "turn_start" });
    recorder.record("pi", "tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "call_1",
      args: { cmd: "pwd" },
    });
    await recorder.drain();

    expect(records.map((record) => record.event)).toEqual([
      {
        schemaVersion: 1,
        sequence: 1,
        occurredAt: "2026-08-15T10:00:00.000Z",
        monotonicOffsetMs: 0,
        source: "pi",
        type: "turn_start",
        event: { type: "turn_start" },
      },
      {
        schemaVersion: 1,
        sequence: 2,
        occurredAt: "2026-08-15T10:00:00.025Z",
        monotonicOffsetMs: 25,
        source: "pi",
        type: "tool_execution_start",
        event: {
          args: { cmd: "pwd" },
          toolCallId: "call_1",
          type: "tool_execution_start",
        },
      },
    ]);
  });

  it("保留 usage token 计数，同时继续脱敏凭据字段", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      { persist },
    );
    recorder.record("pi", "message_end", {
      usage: {
        totalTokens: 120,
        inputTokens: 80,
        outputTokens: 40,
        cacheReadTokens: 12,
        cacheWriteTokens: 3,
      },
      accessToken: "private-token",
      apiKey: "private-key",
    });
    await recorder.drain();
    expect(persist.mock.calls[0]?.[0].event.event).toEqual({
      usage: {
        totalTokens: 120,
        inputTokens: 80,
        outputTokens: 40,
        cacheReadTokens: 12,
        cacheWriteTokens: 3,
      },
      accessToken: "[REDACTED]",
      apiKey: "[REDACTED]",
    });
  });

  it("在诊断数据离开记录器前移除认证头和凭据字段", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      { persist },
    );
    recorder.record("pi", "request", {
      headers: { authorization: "Bearer secret", "x-api-key": "key-secret" },
      apiKey: "provider-secret",
      prompt: "保留请求逻辑内容",
    });
    await recorder.drain();
    expect(persist.mock.calls[0]?.[0].event.event).toEqual({
      apiKey: "[REDACTED]",
      headers: "[REDACTED]",
      prompt: "保留请求逻辑内容",
    });
    expect(JSON.stringify(persist.mock.calls)).not.toContain("secret");
  });

  it("在所有字符串中替换运行时秘密并识别命令行和序列化凭据", async () => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      { persist },
    );
    recorder.addKnownSecrets(["external-secret-value"]);
    recorder.record("pi", "tool_execution_start", {
      command: `curl -H "Authorization: Bearer external-secret-value" --api-key external-secret-value`,
      serialized: '{"webhookSecret":"webhook-value","password":"p@ss"}',
      nested: { token: "token-value" },
      unrelated: "contains external-secret-value",
    });
    await recorder.drain();
    const serialized = JSON.stringify(persist.mock.calls[0]?.[0].event.event);
    expect(serialized).not.toMatch(/external-secret-value|webhook-value|p@ss|token-value/u);
    expect(serialized).toContain("[REDACTED]");
  });

  it.each([
    "Authorization: Basic PRIVATE",
    "Authorization: Bearer PRIVATE",
    "Authorization: Token PRIVATE",
    'Authorization: Digest realm="test", response="PRIVATE"',
    "Authorization: Custom-Scheme opaque PRIVATE",
    "Authorization:\r\n Custom PRIVATE",
    "key=PRIVATE&location=x",
    '{"value":"PRIVATE","name":"Authorization"}',
    '{"Authorization":"Basic PRIVATE"}',
    '{"X-Api-Key":"PRIVATE"}',
    '{"X-Client-Token":"PRIVATE"}',
    '{"Session-Secret":"PRIVATE"}',
    '{"Cookie":"id=a; session=PRIVATE"}',
    '{"label":"token","X-Api-Key":"PRIVATE"}',
    '{"X.Acme-Token":"PRIVATE"}',
    '{"X-Secret":["PRIVATE"]}',
    "Set-Cookie: id=a; other=PRIVATE",
    "curl -H 'Authorization: Other PRIVATE'",
    'curl --header="X-Key: PRIVATE"',
    "curl -u user:PRIVATE",
    "curl --user 'user:pass PRIVATE'",
    "https://user:PRIVATE@example.invalid/index",
    "//user:PRIVATE@example.invalid",
    'https://example.invalid/?key="PRIVATE VALUE"',
    "https://example.invalid/?token=PRIVATE",
    "https://example.invalid/?q=1&key=PRIVATE",
    '[["Authorization","Custom PRIVATE"]]',
    JSON.stringify('{"X-Api-Key":"PRIVATE"}'),
    JSON.stringify('{"Authorization":"Custom PRIVATE"}'),
    "Basic PRIVATE",
    "Bearer PRIVATE",
    "Token PRIVATE",
    'Digest realm="test", response="PRIVATE"',
  ])("未注册凭据也不能进入 persist（样例 %#）", async (text) => {
    const persist = vi.fn(async (_record: InternalTrajectoryDiagnosticRecord) => undefined);
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_a", threadId: "thread_a", runId: "run_a", attemptId: "attempt_a" },
      { persist },
    );
    recorder.record("pi", "request", { text });
    await recorder.drain();
    const result = JSON.stringify(persist.mock.calls[0]?.[0].event.event);
    expect(result.includes("PRIVATE")).toBe(false);
    expect(result).toContain("[REDACTED]");
  });

  it("队列有界，写入超时会取消且 drain 不等待诊断后端", async () => {
    const signals: AbortSignal[] = [];
    const failureObserver = vi.fn();
    const recorder = new InternalTrajectoryAttemptRecorder(
      { tenantId: "tenant_1", threadId: "thread_1", runId: "run_1", attemptId: "attempt_1" },
      {
        persist: vi.fn((_record, options) => {
          if (options) signals.push(options.signal);
          return new Promise<void>(() => undefined);
        }),
        onFailure: failureObserver,
      },
      undefined,
      { queueLimit: 1, writeDeadlineMs: 10 },
    );
    recorder.record("pi", "turn_start", {});
    recorder.record("pi", "turn_start", {});
    await recorder.drain();
    expect(signals[0]?.aborted).toBe(true);
    expect(failureObserver).toHaveBeenCalledTimes(2);
  });

  it("诊断失败不阻断后续事件", async () => {
    const persisted: number[] = [];
    const failureObserver = vi.fn();
    const recorder = new InternalTrajectoryAttemptRecorder(
      {
        tenantId: "tenant_1",
        threadId: "thread_1",
        runId: "run_1",
        attemptId: "attempt_1",
      },
      {
        persist: vi.fn(async (record) => {
          if (record.event.sequence === 1) throw new Error("disk full");
          persisted.push(record.event.sequence);
        }),
        onFailure: failureObserver,
      },
    );
    recorder.record("pi", "agent_start", { type: "agent_start" });
    recorder.record("pi", "turn_start", { type: "turn_start" });
    await recorder.drain();
    // 3 是缺口记录。
    expect(persisted).toEqual([2, 3]);
    expect(failureObserver).toHaveBeenCalledWith({ attemptId: "attempt_1", sequence: 1 });
  });
});
