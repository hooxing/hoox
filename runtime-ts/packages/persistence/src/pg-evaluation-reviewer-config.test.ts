import type { EvaluationReviewerModel } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { approvedReviewerModel } from "./pg-evaluation-reviewer-config.js";
import type { PoolClient } from "./postgres.js";

const model = {
  mode: "pinned",
  providerKey: "provider_example",
  providerRevision: 3,
  providerDigest: "a".repeat(64),
  modelId: "judge-example",
} satisfies EvaluationReviewerModel;
const configured = {
  credential: { version: 1, nonce: "nonce", ciphertext: "private-placeholder", authTag: "tag" },
  models: [{ id: model.modelId, enabled: true }],
};
const current = {
  configuration: configured,
  configuration_digest: model.providerDigest,
  revision: "3",
};
const clientFor = (rows: object[]) =>
  ({ query: vi.fn().mockResolvedValue({ rows }) }) as unknown as PoolClient;

describe("评审模型引用校验", () => {
  it.each([
    [[], "providerKey", "REVIEWER_UNPUBLISHED"],
    [[{ ...current, revision: "4" }], "providerRevision", "REVIEWER_STALE"],
    [[{ ...current, configuration_digest: "b".repeat(64) }], "providerDigest", "REVIEWER_STALE"],
    [
      [
        {
          ...current,
          configuration: { ...configured, models: [{ ...configured.models[0], enabled: false }] },
        },
      ],
      "modelId",
      "REVIEWER_DISABLED",
    ],
    [
      [{ ...current, configuration: { models: configured.models } }],
      "providerKey",
      "REVIEWER_KEY_MISSING",
    ],
  ] as const)("区分当前供应商状态并返回字段原因 %#", async (rows, field, code) => {
    const result = approvedReviewerModel(clientFor([...rows]), model);
    await expect(result).rejects.toMatchObject({
      code: "INVALID_REQUEST",
      validationErrors: [{ path: `/reviewer/model/${field}`, code }],
    });
    await expect(result.catch((error: unknown) => JSON.stringify(error))).resolves.not.toContain(
      "private-placeholder",
    );
  });

  it("保留当前目录中的完整模型引用", async () => {
    await expect(approvedReviewerModel(clientFor([current]), model)).resolves.toEqual(model);
  });
});
