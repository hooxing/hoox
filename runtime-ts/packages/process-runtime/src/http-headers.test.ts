import { expect, it } from "vitest";
import { headerValues } from "./http-headers.js";

it("按线上的顺序读取原始同名头，保留空值且不混入框架折叠值", () => {
  const request = {
    raw: { rawHeaders: ["X-Key", "first", "x-extra", "ignored", "x-kEy", "", "x-key"] },
    headers: { "x-key": "folded", "x-missing": "different" },
  };
  expect(headerValues(request, "x-key")).toEqual(["first", ""]);
  expect(headerValues(request, "x-missing")).toEqual([]);
});

it("没有原始头时才读取框架提供的数组、字符串和缺席值", () => {
  const request = {
    raw: {},
    headers: { "x-many": ["a", "b"], "x-one": "", "x-other": 42 },
  };
  expect(headerValues(request, "x-many")).toEqual(["a", "b"]);
  expect(headerValues(request, "x-one")).toEqual([""]);
  expect(headerValues(request, "x-other")).toEqual([]);
  expect(headerValues(request, "x-missing")).toEqual([]);
});

import {
  InvalidRequestHeaderError,
  isValidIdempotencyKey,
  requireIdempotencyKey,
} from "./http-headers.js";

it("幂等键仅接受单个符合既有长度与字符边界的值", () => {
  const valid = "Abcdefg8:._-";
  expect(isValidIdempotencyKey(valid)).toBe(true);
  expect(isValidIdempotencyKey("short7")).toBe(false);
  expect(isValidIdempotencyKey("bad key 000")).toBe(false);
  expect(isValidIdempotencyKey(`a${"b".repeat(128)}`)).toBe(false);
  expect(() =>
    requireIdempotencyKey({ raw: { rawHeaders: ["Idempotency-Key", valid] }, headers: {} }),
  ).not.toThrow();
  for (const rawHeaders of [
    [],
    ["Idempotency-Key", valid, "idempotency-key", valid],
    ["idempotency-key", "bad key 000"],
  ]) {
    expect(() => requireIdempotencyKey({ raw: { rawHeaders }, headers: {} })).toThrow(
      InvalidRequestHeaderError,
    );
  }
});
