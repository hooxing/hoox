import { createHash } from "node:crypto";
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import {
  attributesMatch,
  classifyObjectKey,
  ensureBucket,
  extractObjectAttributes,
  inventoryBucket,
  listAllKeys,
  normalizeMetadata,
  parseCliArgs,
  parseExpectedKeysManifest,
  sanitizeErrorMessage,
  syncBuckets,
  verifyBuckets,
} from "../scripts/s3-migrate.mjs";

interface StoredEntry {
  body: Uint8Array;
  contentType: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentLanguage?: string;
  metadata: Record<string, string>;
}

function sha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function createMemoryS3(initialBuckets: readonly string[] = [], pageSize = 2) {
  const buckets = new Map<string, Map<string, StoredEntry>>();
  for (const name of initialBuckets) buckets.set(name, new Map());

  const put = (
    bucket: string,
    key: string,
    body: Uint8Array,
    options: Partial<Omit<StoredEntry, "body">> = {},
  ) => {
    const entries = buckets.get(bucket);
    if (!entries) throw new Error(`Missing bucket ${bucket}`);
    entries.set(key, {
      body: body.slice(),
      contentType: options.contentType ?? "application/octet-stream",
      ...(options.cacheControl === undefined ? {} : { cacheControl: options.cacheControl }),
      ...(options.contentDisposition === undefined
        ? {}
        : { contentDisposition: options.contentDisposition }),
      ...(options.contentEncoding === undefined
        ? {}
        : { contentEncoding: options.contentEncoding }),
      ...(options.contentLanguage === undefined
        ? {}
        : { contentLanguage: options.contentLanguage }),
      metadata: { ...(options.metadata ?? {}) },
    });
  };

  const client = {
    async send(command: unknown): Promise<unknown> {
      if (command instanceof CreateBucketCommand) {
        const bucket = command.input.Bucket ?? "";
        if (buckets.has(bucket)) {
          const error = new Error("BucketAlreadyOwnedByYou");
          error.name = "BucketAlreadyOwnedByYou";
          throw error;
        }
        buckets.set(bucket, new Map());
        return {};
      }
      if (command instanceof ListObjectsV2Command) {
        const entries = buckets.get(command.input.Bucket ?? "");
        if (!entries) throw new Error("NoSuchBucket");
        const prefix = command.input.Prefix ?? "";
        const allKeys = [...entries.keys()]
          .filter((key) => key.startsWith(prefix))
          .sort((a, b) => a.localeCompare(b));
        const offset = command.input.ContinuationToken
          ? Number(command.input.ContinuationToken)
          : 0;
        const page = allKeys.slice(offset, offset + pageSize);
        const nextOffset = offset + page.length;
        return {
          Contents: page.map((Key) => ({ Key })),
          IsTruncated: nextOffset < allKeys.length,
          ...(nextOffset < allKeys.length ? { NextContinuationToken: String(nextOffset) } : {}),
        };
      }
      if (command instanceof HeadObjectCommand) {
        const entry = buckets.get(command.input.Bucket ?? "")?.get(command.input.Key ?? "");
        if (!entry) {
          const error = Object.assign(new Error("NotFound"), {
            name: "NotFound",
            $metadata: { httpStatusCode: 404 },
          });
          throw error;
        }
        return {
          ContentLength: entry.body.byteLength,
          ContentType: entry.contentType,
          ...(entry.cacheControl === undefined ? {} : { CacheControl: entry.cacheControl }),
          ...(entry.contentDisposition === undefined
            ? {}
            : { ContentDisposition: entry.contentDisposition }),
          ...(entry.contentEncoding === undefined
            ? {}
            : { ContentEncoding: entry.contentEncoding }),
          ...(entry.contentLanguage === undefined
            ? {}
            : { ContentLanguage: entry.contentLanguage }),
          Metadata: { ...entry.metadata },
        };
      }
      if (command instanceof GetObjectCommand) {
        const entry = buckets.get(command.input.Bucket ?? "")?.get(command.input.Key ?? "");
        if (!entry) {
          const error = Object.assign(new Error("NoSuchKey"), {
            name: "NoSuchKey",
            $metadata: { httpStatusCode: 404 },
          });
          throw error;
        }
        return {
          ContentLength: entry.body.byteLength,
          Body: { transformToByteArray: async () => entry.body.slice() },
        };
      }
      if (command instanceof PutObjectCommand) {
        const bucket = command.input.Bucket ?? "";
        const key = command.input.Key ?? "";
        const body = command.input.Body as Uint8Array;
        put(bucket, key, body, {
          contentType: command.input.ContentType ?? "application/octet-stream",
          ...(command.input.CacheControl === undefined
            ? {}
            : { cacheControl: command.input.CacheControl }),
          ...(command.input.ContentDisposition === undefined
            ? {}
            : { contentDisposition: command.input.ContentDisposition }),
          ...(command.input.ContentEncoding === undefined
            ? {}
            : { contentEncoding: command.input.ContentEncoding }),
          ...(command.input.ContentLanguage === undefined
            ? {}
            : { contentLanguage: command.input.ContentLanguage }),
          metadata: (command.input.Metadata as Record<string, string> | undefined) ?? {},
        });
        return {};
      }
      throw new Error(`Unsupported command: ${String(command)}`);
    },
  };

  return { client, buckets, put };
}

describe("scripts/s3-migrate.mjs", () => {
  it("支持超过分页大小的对象列举、分类盘点与零字节围栏统计", async () => {
    const store = createMemoryS3(["src"], 2);
    const doc = Buffer.from("历史对话附件");
    const skill = Buffer.from("# Skill\n");
    const evalCopy = Buffer.from("评测受保护附件");
    const staged = Buffer.from("暂存内容");

    store.put("src", "agent-worker/stable/tenant_1/resource/sha256/a/incarnations/1", doc, {
      contentType: "text/plain",
      cacheControl: "private, no-store",
      metadata: { sha256: sha256(doc) },
    });
    store.put("src", "agent-worker/stable/skill_catalog/skill/sha256/b/incarnations/2", skill, {
      contentType: "text/markdown",
      cacheControl: "private, no-store",
      metadata: { sha256: sha256(skill) },
    });
    store.put(
      "src",
      "agent-worker/stable/evaluation_catalog/evaluation/sha256/c/incarnations/3",
      evalCopy,
      {
        contentType: "application/pdf",
        cacheControl: "private, no-store",
        metadata: { sha256: sha256(evalCopy) },
      },
    );
    store.put("src", "agent-worker/tenants/tenant_1/staging/resource/upload-1", staged, {
      contentType: "application/octet-stream",
      metadata: { sha256: sha256(staged) },
    });
    store.put(
      "src",
      "agent-worker/tenants/tenant_1/staging/resource/deliver-eval-fence",
      new Uint8Array(0),
      {
        contentType: "application/octet-stream",
        metadata: { "evaluation-fence": "true" },
      },
    );

    const keys = await listAllKeys(store.client, "src");
    expect(keys).toHaveLength(5);

    const report = await inventoryBucket({ client: store.client, bucket: "src" });
    expect(report.objectCount).toBe(5);
    expect(report.zeroByteObjects).toBe(1);
    expect(report.evaluationFences).toBe(1);
    expect(report.missingSha256Metadata).toBe(0);
    expect(report.byCategory).toEqual({
      "stable:resource": 1,
      skill_catalog: 1,
      evaluation_catalog: 1,
      staging: 2,
    });
  });

  it("完整同步内容与元数据，支持断点续传跳过已完成对象并通过全量与 DB 清单校验", async () => {
    const source = createMemoryS3(["old"], 2);
    const target = createMemoryS3([], 2);
    const firstBody = Buffer.from("附件 A 中文内容\n");
    const secondBody = Buffer.from("附件 B 内容\n");
    const fenceKey = "agent-worker/stable/evaluation_catalog/evaluation/sha256/d/incarnations/f";
    const firstKey = "agent-worker/stable/tenant_1/resource/sha256/1/incarnations/a";
    const secondKey = "agent-worker/stable/tenant_1/artifact/sha256/2/incarnations/b";

    source.put("old", firstKey, firstBody, {
      contentType: "text/plain",
      cacheControl: "private, no-store",
      metadata: { SHA256: sha256(firstBody) },
    });
    source.put("old", secondKey, secondBody, {
      contentType: "application/pdf",
      cacheControl: "private, no-store",
      metadata: { sha256: sha256(secondBody) },
    });
    source.put("old", fenceKey, new Uint8Array(0), {
      contentType: "application/octet-stream",
      metadata: { "evaluation-fence": "true" },
    });

    // 模拟中断前已同步完成第一个对象。
    await ensureBucket(target.client, "new");
    await ensureBucket(target.client, "new");
    target.put("new", firstKey, firstBody, {
      contentType: "text/plain",
      cacheControl: "private, no-store",
      metadata: { sha256: sha256(firstBody) },
    });

    const synced = await syncBuckets({
      sourceClient: source.client,
      sourceBucket: "old",
      targetClient: target.client,
      targetBucket: "new",
      createTargetBucket: true,
    });
    expect(synced.totalObjects).toBe(3);
    expect(synced.skipped).toBe(1);
    expect(synced.copied).toBe(2);

    // 再次运行应全部跳过。
    const rerun = await syncBuckets({
      sourceClient: source.client,
      sourceBucket: "old",
      targetClient: target.client,
      targetBucket: "new",
    });
    expect(rerun.copied).toBe(0);
    expect(rerun.skipped).toBe(3);

    const expectedKeys = parseExpectedKeysManifest(
      `# 注释行\n${firstKey}\t${sha256(firstBody)}\t${firstBody.byteLength}\n${secondKey}\t${sha256(secondBody)}\t${secondBody.byteLength}\n`,
    );
    const verified = await verifyBuckets({
      sourceClient: source.client,
      sourceBucket: "old",
      targetClient: target.client,
      targetBucket: "new",
      expectedKeys,
    });
    expect(verified.ok).toBe(true);
    expect(verified.verifiedCount).toBe(3);
    expect(verified.missingInTarget).toEqual([]);
    expect(verified.extraInTarget).toEqual([]);
    expect(verified.metadataMismatches).toEqual([]);
    expect(verified.digestMismatches).toEqual([]);
    expect(verified.expectedKeyFailures).toEqual([]);
  });

  it("能检出缺失对象、多余对象、元数据丢失与内容损坏", async () => {
    const source = createMemoryS3(["old"]);
    const target = createMemoryS3(["new"]);
    const bodyA = Buffer.from("alpha");
    const bodyB = Buffer.from("beta");
    const bodyC = Buffer.from("gamma");

    source.put("old", "k/missing", bodyA, { metadata: { sha256: sha256(bodyA) } });
    source.put("old", "k/meta-drift", bodyB, {
      contentType: "text/plain",
      cacheControl: "private, no-store",
      metadata: { sha256: sha256(bodyB) },
    });
    source.put("old", "k/corrupt", bodyC, { metadata: { sha256: sha256(bodyC) } });

    // k/missing 缺失；k/meta-drift 丢失 x-amz-meta-sha256；k/corrupt 内容篡改；k/extra 为多余对象。
    target.put("new", "k/meta-drift", bodyB, {
      contentType: "text/plain",
      cacheControl: "private, no-store",
      metadata: {},
    });
    target.put("new", "k/corrupt", Buffer.from("WRONG"), { metadata: { sha256: sha256(bodyC) } });
    target.put("new", "k/extra", Buffer.from("orphan"), {});

    const verified = await verifyBuckets({
      sourceClient: source.client,
      sourceBucket: "old",
      targetClient: target.client,
      targetBucket: "new",
    });
    expect(verified.ok).toBe(false);
    expect(verified.missingInTarget).toEqual(["k/missing"]);
    expect(verified.extraInTarget).toEqual(["k/extra"]);
    expect(verified.metadataMismatches).toHaveLength(1);
    expect(verified.digestMismatches).toHaveLength(1);
  });

  it("源对象正文与其自身 sha256 元数据不一致时拒绝迁移", async () => {
    const source = createMemoryS3(["old"]);
    const target = createMemoryS3(["new"]);
    source.put("old", "k/bad", Buffer.from("tampered"), {
      metadata: { sha256: "0".repeat(64) },
    });

    await expect(
      syncBuckets({
        sourceClient: source.client,
        sourceBucket: "old",
        targetClient: target.client,
        targetBucket: "new",
      }),
    ).rejects.toThrow(/SHA-256 与其元数据/u);
  });

  it("错误脱敏不泄露签名参数与密钥，CLI 参数与元数据规范化符合预期", () => {
    const redacted = sanitizeErrorMessage(
      new Error(
        "GET https://example.test/b/k?X-Amz-Signature=deadbeef&X-Amz-Credential=AKIA/2026 failed SECRET_KEY=topsecret",
      ),
    );
    expect(redacted).not.toContain("deadbeef");
    expect(redacted).not.toContain("AKIA/2026");
    expect(redacted).not.toContain("topsecret");

    expect(normalizeMetadata({ Sha256: "abc", "Evaluation-Fence": "true" })).toEqual({
      "evaluation-fence": "true",
      sha256: "abc",
    });
    expect(
      attributesMatch(
        extractObjectAttributes({
          ContentLength: 5,
          ContentType: "text/plain",
          CacheControl: "private, no-store",
          Metadata: { SHA256: "abc" },
        }),
        extractObjectAttributes({
          ContentLength: 5,
          ContentType: "text/plain",
          CacheControl: "private, no-store",
          Metadata: { sha256: "abc" },
        }),
      ),
    ).toBe(true);
    expect(classifyObjectKey("agent-worker/other/x")).toBe("other");

    const parsed = parseCliArgs([
      "verify",
      "--concurrency",
      "8",
      "--presign-sample",
      "2",
      "--presign-hosts",
      "example.test,app.example.test",
    ]);
    expect(parsed.command).toBe("verify");
    expect(parsed.flags.concurrency).toBe(8);
    expect(parsed.flags.presignHosts).toEqual(["example.test", "app.example.test"]);
  });
});
