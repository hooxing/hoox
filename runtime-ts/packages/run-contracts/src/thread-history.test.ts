import { describe, expect, it } from "vitest";
import {
  assertThreadActiveHistory,
  type ThreadActiveHistoryV1,
  threadActiveHistoryDigest,
} from "./thread-history.js";

describe("Thread Active History 协议", () => {
  it("工具调用与结果必须成对且中间不得插入其他角色", () => {
    const unsigned = {
      schemaVersion: 1 as const,
      projectionSchemaVersion: 1 as const,
      throughSequence: 3,
      messages: [
        {
          sequence: 1,
          role: "assistant" as const,
          content: [
            {
              type: "toolCall" as const,
              id: "call-a",
              name: "exec_command",
              arguments: { cmd: "pwd" },
            },
          ],
          api: "faux",
          provider: "faux",
          model: "faux",
          stopReason: "toolUse" as const,
          timestamp: 1,
        },
        { sequence: 2, role: "user" as const, text: "非法插入", timestamp: 2 },
        {
          sequence: 3,
          role: "toolResult" as const,
          toolCallId: "call-a",
          toolName: "exec_command",
          text: "/workspace",
          isError: false,
          timestamp: 3,
        },
      ],
    };
    const history: ThreadActiveHistoryV1 = {
      ...unsigned,
      digest: threadActiveHistoryDigest(unsigned),
    };
    expect(() => assertThreadActiveHistory(history)).toThrow(
      "Thread tool call/result 之间出现非法消息",
    );
  });
});

const argumentsFixture = {
  z: [Number.MIN_VALUE, -0, Number.MAX_SAFE_INTEGER, 1e21, null],
  Z: { b: "nested", a: undefined },
  Å: null,
  a: true,
};

function unsignedHistory(args: Record<string, unknown>): Omit<ThreadActiveHistoryV1, "digest"> {
  return {
    schemaVersion: 1,
    projectionSchemaVersion: 1,
    throughSequence: 2,
    messages: [
      {
        sequence: 1,
        role: "assistant",
        api: "test",
        provider: "test",
        model: "test",
        content: [{ type: "toolCall", id: "call", name: "test", arguments: args }],
        stopReason: "toolUse",
        timestamp: 100,
      },
      {
        sequence: 2,
        role: "toolResult",
        toolCallId: "call",
        toolName: "test",
        text: "ok",
        isError: false,
        timestamp: 101,
      },
    ],
  };
}

describe("Thread Active History 黄金摘要", () => {
  it("按码元键序编码历史工具参数，包括整数键", () => {
    expect(threadActiveHistoryDigest(unsignedHistory(argumentsFixture))).toBe(
      "40d407d299f4ee902031684dcfb260a137be130f0a4748e9b69b343e4dec9045",
    );
  });

  it("用户消息的 requestTime 参与校验与摘要，缺失时保持兼容", () => {
    const firstMessage = {
      sequence: 1,
      role: "user" as const,
      text: "今天几号？",
      requestTime: {
        date: "2026-12-26",
        weekday: "Saturday" as const,
        timeZone: "Asia/Shanghai",
      },
      timestamp: 100,
    };
    const base = {
      schemaVersion: 1 as const,
      projectionSchemaVersion: 1 as const,
      throughSequence: 1,
      messages: [firstMessage],
    };
    const valid: ThreadActiveHistoryV1 = { ...base, digest: threadActiveHistoryDigest(base) };
    expect(() => assertThreadActiveHistory(valid)).not.toThrow();
    const otherDay = {
      ...base,
      messages: [
        {
          ...firstMessage,
          requestTime: {
            date: "2026-12-27",
            weekday: "Sunday" as const,
            timeZone: "Asia/Shanghai",
          },
        },
      ],
    };
    expect(threadActiveHistoryDigest(otherDay)).not.toBe(valid.digest);
    const invalid = {
      ...base,
      messages: [
        {
          ...firstMessage,
          requestTime: {
            date: "2026-02-30",
            weekday: "Monday" as const,
            timeZone: "Asia/Shanghai",
          },
        },
      ],
    };
    expect(() =>
      assertThreadActiveHistory({ ...invalid, digest: threadActiveHistoryDigest(invalid) }),
    ).toThrow(/日期/);
  });
});
