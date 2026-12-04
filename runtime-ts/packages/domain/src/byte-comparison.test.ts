import { timingSafeEqual } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytesEqualConstantTime } from "./byte-comparison.js";

vi.mock("node:crypto", { spy: true });

beforeEach(() => {
  vi.mocked(timingSafeEqual).mockClear();
});

describe("等长字节比较", () => {
  it("长度不同直接返回 false，不进入 Node 的等长比较", () => {
    const long = Buffer.from("é", "utf8");
    const short = Buffer.from("e", "utf8");
    expect(bytesEqualConstantTime(long, short)).toBe(false);
    expect(bytesEqualConstantTime(short, long)).toBe(false);
    expect(timingSafeEqual).not.toHaveBeenCalled();
  });

  it("等长输入总是调用 Node 比较，并按视图边界接受二进制数据", () => {
    const backing = Uint8Array.of(70, 0, 255, 71);
    const left = backing.subarray(1, 3);
    const same = Buffer.from([0, 255]);
    const different = Buffer.from([255, 0]);
    expect(bytesEqualConstantTime(left, same)).toBe(true);
    expect(bytesEqualConstantTime(left, different)).toBe(false);
    expect(timingSafeEqual).toHaveBeenNthCalledWith(1, left, same);
    expect(timingSafeEqual).toHaveBeenNthCalledWith(2, left, different);
  });
});
