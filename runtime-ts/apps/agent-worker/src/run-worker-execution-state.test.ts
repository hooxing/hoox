import { milestoneId } from "@hoox/run-contracts/milestone";
import { describe, expect, it } from "vitest";
import type { ExecutionContext } from "./run-worker-context.js";
import { annotateMilestones } from "./run-worker-execution-state.js";

const context = () =>
  ({
    scope: { runId: "run-nodes" },
    attemptId: "attempt-nodes",
    milestones: { after: -1, hasProcess: false, seen: new Set<string>() },
  }) as unknown as ExecutionContext;

const node = (text: string) => ({ type: "milestone.recorded" as const, text });
const range = (after: number, before: number) => ({
  runId: "run-nodes",
  attemptId: "attempt-nodes",
  after,
  before,
});

describe("节点过程定位", () => {
  it("范围从上一个节点到本节点，中间没有思考或工具时省略", () => {
    const state = context();
    expect(
      annotateMilestones(state, [{ type: "thinking.started" }, node("甲"), node("乙")], 4),
    ).toEqual([
      { type: "thinking.started" },
      { ...node("甲"), id: milestoneId("run-nodes", "甲"), process: range(-1, 5) },
      { ...node("乙"), id: milestoneId("run-nodes", "乙") },
    ]);
    annotateMilestones(state, [{ type: "tool.started", callId: "c", name: "read" }], 7);
    expect(annotateMilestones(state, [node("丙")], 9)).toEqual([
      { ...node("丙"), id: milestoneId("run-nodes", "丙"), process: range(6, 9) },
    ]);
  });

  it("重复节点不占序号，它之前的过程并进下一个节点", () => {
    const state = context();
    annotateMilestones(state, [node("甲")], 0);
    annotateMilestones(state, [{ type: "thinking.started" }], 1);
    expect(annotateMilestones(state, [node("甲"), node("乙")], 2)).toEqual([
      { ...node("乙"), id: milestoneId("run-nodes", "乙"), process: range(0, 2) },
    ]);
  });
});
