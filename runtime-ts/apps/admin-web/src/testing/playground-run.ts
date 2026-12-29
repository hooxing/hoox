import { projectTrajectory } from "@hoox/trajectory";
import type { RunTimelineDto } from "../run-explorer-api.js";

type ObservedEvents = Parameters<typeof projectTrajectory>[0];
type Payload = Extract<ObservedEvents[number]["event"], { kind: "agent_event" }>["payload"];

const toolName = "http__policy_search";
const args = { q: "元旦值班" };
const result = "命中 3 条现行规范";

/**
 * 一次成功试跑的两个接口返回：时间线由服务端同一套投影生成，带状态流转和 Agent 启停；
 * 工具参数与结果只在轨迹里。
 */
export function playgroundRunFixture(reply: string, at: string) {
  const agent = (payload: Payload) => ({ kind: "agent_event" as const, payload });
  const state = (status: "running" | "finalizing" | "succeeded", stage: string) => ({
    kind: "attempt_state_changed" as const,
    payload: { status, stage },
  });
  const events = [
    state("running", "model_execution_started"),
    agent({ type: "agent.started" }),
    agent({ type: "thinking.started" }),
    agent({ type: "thinking.delta", delta: "先核对值班要求" }),
    agent({ type: "thinking.completed" }),
    agent({ type: "tool.started", callId: "call_1", name: toolName }),
    agent({ type: "tool.completed", callId: "call_1", name: toolName, isError: false }),
    agent({ type: "message.delta", delta: reply }),
    agent({ type: "message.completed", stopReason: "stop" }),
    agent({ type: "agent.settled" }),
    state("finalizing", "finalizing"),
    state("succeeded", "finished"),
  ].map((event, index) => ({
    event: { schemaVersion: 1, sequence: index + 1, ...event } as ObservedEvents[number]["event"],
    observedAt: at,
  }));

  const trajectory = [
    { type: "prompt", text: "起草一份元旦值班通知" },
    { type: "tool_execution_start", toolCallId: "call_1", toolName, args },
    {
      type: "tool_execution_end",
      toolCallId: "call_1",
      toolName,
      result: { content: [{ type: "text", text: result }] },
      isError: false,
    },
  ].map((event, index) => ({
    schemaVersion: 1 as const,
    sequence: index + 1,
    occurredAt: at,
    monotonicOffsetMs: index,
    source: "pi" as const,
    type: event.type,
    event,
    agentThreadId: "main",
    agentTurnId: "turn-1",
  }));

  return {
    // 经一次 JSON 往返，和接口返回一样不带值为 undefined 的字段。
    timeline: JSON.parse(JSON.stringify(projectTrajectory(events))) as RunTimelineDto,
    trajectory: { events: trajectory, bytes: 512, hasMore: false },
  };
}
