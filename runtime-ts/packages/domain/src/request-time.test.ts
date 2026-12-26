import { describe, expect, it } from "vitest";
import { assertUserTurnRequestTime, buildUserTurnRequestTime } from "./request-time.js";

describe("用户轮次请求时间快照", () => {
  it("同一 UTC 时刻在不同时区换算出对应的日期、英文星期全称与时区", () => {
    const instant = "2026-12-26T20:00:00.000Z";
    expect(buildUserTurnRequestTime(instant, "Asia/Shanghai")).toEqual({
      date: "2026-12-27",
      weekday: "Sunday",
      timeZone: "Asia/Shanghai",
    });
    expect(buildUserTurnRequestTime(instant, "America/Los_Angeles")).toEqual({
      date: "2026-12-26",
      weekday: "Saturday",
      timeZone: "America/Los_Angeles",
    });
    expect(buildUserTurnRequestTime(instant, "UTC")).toEqual({
      date: "2026-12-26",
      weekday: "Saturday",
      timeZone: "UTC",
    });
  });

  it("拒绝非法时间戳、非法时区、非法日历日期、非英文星期与多余字段", () => {
    expect(() => buildUserTurnRequestTime("not-a-date", "Asia/Shanghai")).toThrow(/时间戳/);
    expect(() => buildUserTurnRequestTime("2026-12-26T00:00:00Z", "Mars/Base")).toThrow(/时区/);
    expect(() =>
      assertUserTurnRequestTime({
        date: "2026-02-30",
        weekday: "Monday",
        timeZone: "Asia/Shanghai",
      }),
    ).toThrow(/日期/);
    expect(() =>
      assertUserTurnRequestTime({
        date: "2026-12-26",
        weekday: "星期六",
        timeZone: "Asia/Shanghai",
      }),
    ).toThrow(/星期/);
    expect(() =>
      assertUserTurnRequestTime({
        date: "2026-12-26",
        weekday: "Sat",
        timeZone: "Asia/Shanghai",
      }),
    ).toThrow(/星期/);
    expect(() =>
      assertUserTurnRequestTime({
        date: "2026-12-26",
        weekday: "Saturday",
        timeZone: "Asia/Shanghai",
        extra: true,
      }),
    ).toThrow(/字段/);
  });
});
