import { describe, expect, it } from "vitest";
import { eventContent } from "./pg-evaluation-details.js";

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
