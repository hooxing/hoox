import { describe, expect, it, vi } from "vitest";
import {
  ModelThreadTitleGenerator,
  normalizeGeneratedThreadTitle,
  parseGeneratedThreadTitle,
  type ThreadTitleCompletionInvoker,
  ThreadTitleGenerationConsumer,
  ThreadTitleGenerationError,
  type ThreadTitleGenerationClaim,
  type ThreadTitleGenerationStore,
} from "./index.js";

const claim = Object.freeze({
  tenantId: "tenant-a",
  threadId: "thread-a",
  sourceReceiptId: "receipt-a",
  requestDigest: "a".repeat(64),
  expectedTitleGenerationVersion: 0,
  claimToken: "claim-a",
  claimGeneration: 1,
  attemptCount: 1,
  sourceText: "请审查这份采购合同并找出付款风险",
  attachments: Object.freeze([
    Object.freeze({ name: "供应商采购合同.docx", mediaType: "application/vnd.openxmlformats" }),
  ]),
}) satisfies ThreadTitleGenerationClaim;

describe("低成本 Thread 标题模型", () => {
  it("严格解析单字段 JSON，并清理文件系统危险字符", () => {
    expect(parseGeneratedThreadTitle('{"title":"采购合同/付款风险"}')).toBe("采购合同-付款风险");
    expect(() => parseGeneratedThreadTitle('```json\n{"title":"合同审查"}\n```')).toThrow(
      "INVALID_RESPONSE",
    );
    expect(() => parseGeneratedThreadTitle('{"title":"合同审查","reason":"x"}')).toThrow(
      "INVALID_RESPONSE",
    );
    expect(() => normalizeGeneratedThreadTitle("2026-08-07 合同审查")).toThrow("INVALID_TITLE");
  });

  it("只提交受限原文与附件元数据，并记录脱敏模型键与用量", async () => {
    const calls: Parameters<ThreadTitleCompletionInvoker>[0][] = [];
    const complete: ThreadTitleCompletionInvoker = async (input) => {
      calls.push(input);
      return {
        ok: true,
        text: '{"title":"采购合同付款风险"}',
        promptTokens: 42,
        completionTokens: 8,
      };
    };
    let now = 1_000;
    const generator = new ModelThreadTitleGenerator({
      modelId: "cheap-title-model",
      inputMaximumBytes: 256,
      complete,
      now: () => {
        now += 25;
        return now;
      },
    });

    const result = await generator.generate({
      ...claim,
      sourceText: `${claim.sourceText}${"长".repeat(300)}`,
    });
    expect(result).toMatchObject({
      title: "采购合同付款风险",
      durationMs: 25,
      promptTokens: 42,
      completionTokens: 8,
    });
    expect(result.modelKey).toMatch(/^[a-f0-9]{64}$/u);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.systemPrompt).toContain("只输出严格 JSON");
    expect(calls[0]?.maxOutputTokens).toBe(128);
    const dynamic = JSON.parse(calls[0]?.userPrompt ?? "{}") as Record<string, unknown>;
    expect(Buffer.byteLength(String(dynamic.input), "utf8")).toBeLessThanOrEqual(256);
    expect(dynamic.attachments).toEqual([
      { name: "供应商采购合同.docx", mediaType: "application/vnd.openxmlformats" },
    ]);
  });

  it("不回显 Provider 错误正文，并将超时与无效响应收敛为稳定错误码", async () => {
    const unavailable = new ModelThreadTitleGenerator({
      modelId: "cheap-title-model",
      complete: async () => ({ ok: false, errorCode: "PROVIDER_UNAVAILABLE" }),
    });
    await expect(unavailable.generate(claim)).rejects.toEqual(
      expect.objectContaining({ code: "PROVIDER_UNAVAILABLE" }),
    );

    const threw = new ModelThreadTitleGenerator({
      modelId: "cheap-title-model",
      complete: async () => {
        throw new Error("provider leaked secret");
      },
    });
    await expect(threw.generate(claim)).rejects.toEqual(
      expect.objectContaining({ code: "PROVIDER_UNAVAILABLE" }),
    );

    const invalid = new ModelThreadTitleGenerator({
      modelId: "cheap-title-model",
      complete: async () => ({ ok: false, errorCode: "INVALID_RESPONSE" }),
    });
    await expect(invalid.generate(claim)).rejects.toEqual(
      expect.objectContaining({ code: "INVALID_RESPONSE" }),
    );

    const timeout = new ModelThreadTitleGenerator({
      modelId: "cheap-title-model",
      timeoutMs: 1_000,
      complete: async ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    });
    await expect(timeout.generate(claim)).rejects.toEqual(
      expect.objectContaining({ code: "MODEL_TIMEOUT" }),
    );
  });
});

class FakeStore implements ThreadTitleGenerationStore {
  readonly complete = vi.fn(async () => true);
  readonly fail = vi.fn(async () => true);
  private delivered = false;

  async claimNext(): Promise<ThreadTitleGenerationClaim | undefined> {
    if (this.delivered) return undefined;
    this.delivered = true;
    return claim;
  }
}

describe("标题 Outbox 消费器", () => {
  it("未配置或配置读取失败不领取，后台保存后同一个消费者开始工作", async () => {
    const store = new FakeStore();
    const claimNext = vi.spyOn(store, "claimNext");
    const generator = {
      generate: vi.fn(async () => ({ title: "合同审查", modelKey: "b".repeat(64), durationMs: 1 })),
    };
    const resolve = vi.fn<() => Promise<typeof generator | undefined>>(async () => undefined);
    const consumer = new ThreadTitleGenerationConsumer(
      store,
      undefined,
      "worker-a",
      60_000,
      3,
      1_000,
      resolve,
    );
    expect(await consumer.drainTenant("tenant-a")).toBe(0);
    expect(claimNext).not.toHaveBeenCalled();
    resolve.mockRejectedValueOnce(new Error("配置不可用"));
    await expect(consumer.drainTenant("tenant-a")).rejects.toThrow("配置不可用");
    expect(claimNext).not.toHaveBeenCalled();
    resolve.mockResolvedValue(generator);
    expect(await consumer.drainTenant("tenant-a")).toBe(1);
    expect(generator.generate).toHaveBeenCalledWith(claim);
    await consumer.close();
  });

  it("显式关闭收敛待处理目录，不调用部署回退模型", async () => {
    const store = new FakeStore();
    const generate = vi.fn();
    const consumer = new ThreadTitleGenerationConsumer(
      store,
      { generate },
      "worker-a",
      60_000,
      3,
      1_000,
      async () => null,
    );
    expect(await consumer.drainTenant("tenant-a")).toBe(1);
    expect(store.fail).toHaveBeenCalledWith(claim, expect.objectContaining({ maximumAttempts: 1 }));
    expect(generate).not.toHaveBeenCalled();
  });

  it("成功时只提交 claim-fenced 完成", async () => {
    const store = new FakeStore();
    const consumer = new ThreadTitleGenerationConsumer(
      store,
      {
        generate: vi.fn(async () => ({
          title: "采购合同付款风险",
          modelKey: "b".repeat(64),
          durationMs: 120,
        })),
      },
      "scheduler-a",
      30_000,
      3,
      1_000,
    );
    await expect(consumer.drainTenant("tenant-a")).resolves.toBe(1);
    expect(store.complete).toHaveBeenCalledWith(
      claim,
      expect.objectContaining({ title: "采购合同付款风险" }),
    );
    expect(store.fail).not.toHaveBeenCalled();
  });

  it("模型错误只写稳定类别并由 Store 决定重试或 fallback", async () => {
    const store = new FakeStore();
    const consumer = new ThreadTitleGenerationConsumer(
      store,
      {
        generate: vi.fn(async () => {
          throw new ThreadTitleGenerationError("INVALID_TITLE");
        }),
      },
      "scheduler-a",
      30_000,
      3,
      1_000,
    );
    await expect(consumer.drainTenant("tenant-a")).resolves.toBe(1);
    expect(store.fail).toHaveBeenCalledWith(claim, {
      errorCode: "INVALID_TITLE",
      maximumAttempts: 3,
      retryBaseMs: 1_000,
    });
    expect(store.complete).not.toHaveBeenCalled();
  });

  it("数据库完成写回失败不会被误记成模型失败", async () => {
    const store = new FakeStore();
    store.complete.mockRejectedValue(new Error("database unavailable"));
    const consumer = new ThreadTitleGenerationConsumer(
      store,
      {
        generate: vi.fn(async () => ({
          title: "采购合同付款风险",
          modelKey: "b".repeat(64),
          durationMs: 120,
        })),
      },
      "scheduler-a",
      30_000,
      3,
      1_000,
    );
    await expect(consumer.drainTenant("tenant-a")).rejects.toThrow("database unavailable");
    expect(store.fail).not.toHaveBeenCalled();
  });
});
