import { describe, expect, it, vi } from "vitest";
import {
  assertThreadActiveHistory,
  threadActiveHistoryDigest,
  type ThreadActiveHistoryV1,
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
  it.each([
    ["en", "f7f80ffebe390964c313471f68081384e9f09f9ce4aa15c8209224b3007422bb"],
    ["sv", "64c08fce7c9d2bde96816ca3f529386cf5dc9ac2db53cc64e1857fc0b92875b5"],
  ])("使用运行时 ICU 默认 locale=%s，历史工具参数的键序可能跨部署变化", (locale, expected) => {
    const compare = String.prototype.localeCompare;
    const spy = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (
      this: string,
      other,
      locales,
      options,
    ) {
      return compare.call(this, other, locales ?? locale, options);
    });
    try {
      expect(threadActiveHistoryDigest(unsignedHistory(argumentsFixture))).toBe(expected);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([NaN, Infinity, -Infinity])("拒绝非有限数字 %s", (value) => {
    expect(() => threadActiveHistoryDigest(unsignedHistory({ nested: [value] }))).toThrow(
      "Thread history 含非法数值",
    );
  });

  it("拒绝数组中的显式 undefined", () => {
    expect(() => threadActiveHistoryDigest(unsignedHistory({ nested: [undefined] }))).toThrow(
      "Thread history 只接受 JSON 值",
    );
  });
});
