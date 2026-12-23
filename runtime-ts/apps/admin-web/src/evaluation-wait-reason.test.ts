import { describe, expect, it } from "vitest";
import { batchWaitText } from "./evaluation-redesign-session.js";

describe("评测批次排队说明", () => {
  it("只在后端给出原因时显示，上限取自响应", () => {
    expect(batchWaitText({ waitReason: { code: "user_run_limit", limit: 3 } })).toBe(
      "正在等待你的其他任务完成（最多同时 3 个）",
    );
    expect(batchWaitText({})).toBeUndefined();
  });
});
