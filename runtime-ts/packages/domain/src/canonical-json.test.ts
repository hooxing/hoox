import { describe, expect, it, vi } from "vitest";
import { canonicalJson, digestCanonical } from "./canonical-json.js";

const value = {
  Å: { z: null, A: "内层", missing: undefined },
  z: [Number.MIN_VALUE, -0, Number.MAX_SAFE_INTEGER, 1e21],
  a: undefined,
  Z: { 2: "two", 10: "ten" },
  "\uE000": true,
  𐀀: false,
};

describe("规范 JSON 字节契约", () => {
  it("按 UTF-16 码元排序含整数与代理对的对象键，不使用 ICU", () => {
    const localeCompare = vi.spyOn(String.prototype, "localeCompare").mockImplementation(() => {
      throw new Error("不应调用 localeCompare");
    });
    try {
      expect(canonicalJson(value)).toBe(
        '{"Z":{"10":"ten","2":"two"},"z":[5e-324,0,9007199254740991,1e+21],"Å":{"A":"内层","z":null},"𐀀":false,"\uE000":true}',
      );
      expect(digestCanonical(value)).toBe(
        "ae39f4c1711b6692e379f0d2f1185b0796cb8a30b34969e2d62058add1e176c5",
      );
    } finally {
      localeCompare.mockRestore();
    }
  });

  it("忽略对象的 undefined，但保留 null 与数组顺序，不丢失原型键", () => {
    expect(canonicalJson({ missing: undefined, array: [2, null, 1] })).toBe('{"array":[2,null,1]}');
    expect(canonicalJson(JSON.parse('{"__proto__":{},"10":1}'))).toBe('{"10":1,"__proto__":{}}');
    expect(canonicalJson(Object.assign(Object.create(null), { a: 1 }))).toBe('{"a":1}');
  });

  it.each([undefined, [undefined], Array(1), NaN, Infinity, -Infinity, 1n, new Date(0)])(
    "拒绝空槽、非有限数字与非 JSON 值 %#",
    (input) => expect(() => canonicalJson(input)).toThrow(TypeError),
  );
});
