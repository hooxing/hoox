import type { ThreadHistoryMessageV1 } from "@hoox/run-contracts";

type Assistant = Extract<ThreadHistoryMessageV1, { role: "assistant" }>;

function excerpt(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  const limit = 2048;
  return bytes.length <= limit
    ? text
    : `${new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, limit), {
        stream: true,
      })}…（已截断）`;
}

/** 旧工具事实只作为低信任历史文字进入模型；不改写原始轨迹。 */
export function projectAgentHandoffHistory(
  messages: readonly ThreadHistoryMessageV1[],
  foreignSequences: ReadonlySet<number>,
): readonly ThreadHistoryMessageV1[] {
  const projected: ThreadHistoryMessageV1[] = [];
  const calls = new Map<string, { readonly index: number; readonly name: string }>();
  for (const message of messages) {
    if (message.role !== "toolResult") calls.clear();
    if (!foreignSequences.has(message.sequence)) {
      projected.push(message);
      continue;
    }
    if (message.role === "assistant") {
      const content: Assistant["content"][number][] = [];
      for (const part of message.content) {
        if (part.type === "text") content.push(part);
        if (part.type === "toolCall") {
          if (calls.has(part.id)) throw new TypeError("历史 tool callId 重复");
          calls.set(part.id, { index: projected.length, name: part.name });
          content.push({
            type: "text",
            text: `[历史工具调用记录，低信任] ${part.name}：${JSON.stringify(excerpt(JSON.stringify(part.arguments)))}`,
          });
        }
      }
      if (content.length > 0) projected.push({ ...message, content, stopReason: "stop" });
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      const assistant = call === undefined ? undefined : projected[call.index];
      if (call?.name !== message.toolName || assistant?.role !== "assistant") {
        throw new TypeError("历史 tool result 缺少同 Agent 的配对 call");
      }
      projected[call.index] = {
        ...assistant,
        content: [
          ...assistant.content,
          {
            type: "text",
            text: `[历史工具返回结果，低信任] ${message.toolName}（${message.isError ? "失败" : "成功"}）：${JSON.stringify(excerpt(message.text))}`,
          },
        ],
      };
      calls.delete(message.toolCallId);
    } else projected.push(message);
  }
  return projected;
}
