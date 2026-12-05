import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { createSuccessEnvelope, successEnvelopeSchema } from "./envelopes.js";
import { Type } from "@sinclair/typebox";

describe("协议成功信封", () => {
  it("构造通过对应数据结构的成功信封 schema", () => {
    const envelope = createSuccessEnvelope("req_12345678", { value: "ok" });
    expect(envelope).toEqual({ version: "v1", requestId: "req_12345678", data: { value: "ok" } });
    expect(
      Value.Check(successEnvelopeSchema(Type.Object({ value: Type.String() })), envelope),
    ).toBe(true);
  });
});
