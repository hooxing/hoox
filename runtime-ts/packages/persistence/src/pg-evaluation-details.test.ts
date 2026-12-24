import { describe, expect, it } from "vitest";
import { eventContent, unsettledReason } from "./pg-evaluation-details.js";

describe("评测轨迹正文投影", () => {
  it("普通事件正文缺失时仍返回已授权的独立参数证据", () => {
    expect(
      eventContent({ event_type: "tool.started", payload: null, arguments: { order: 1 } }),
    ).toEqual({ content: { arguments: { order: 1 } } });
    expect(eventContent({ event_type: "tool.started", payload: null, arguments: null })).toEqual(
      {},
    );
  });
});

describe("没有落库结果的断言原因", () => {
  it("取消与失败按用例状态说明，未结束的不填原因", () => {
    for (const kind of ["model_score", "text_contains"] as const) {
      expect(unsettledReason("cancelled", kind)).toBe("case_cancelled");
      expect(unsettledReason("failed", kind)).toBe("run_not_succeeded");
      for (const status of ["queued", "starting", "running"] as const)
        expect(unsettledReason(status, kind)).toBeUndefined();
    }
    expect(unsettledReason("completed", "model_score")).toBe("review_unavailable");
    expect(unsettledReason("unknown", "text_contains")).toBe("evidence_unavailable");
  });
});
