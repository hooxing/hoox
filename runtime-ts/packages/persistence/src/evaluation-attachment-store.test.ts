import { createHash, randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import {
  createS3EvaluationProtectedCopyReadStore,
  evaluationProtectedCopyObjectKey,
  isEvaluationProtectedCopyObjectKey,
  S3EvaluationAttachmentObjectStore,
} from "./evaluation-attachment-store.js";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fakeS3Client() {
  const objects = new Map<string, { body: Uint8Array; sha256?: string }>();
  let loseNextPutResponse = false;
  return {
    objects,
    loseNextPutResponse() {
      loseNextPutResponse = true;
    },
    client: {
      async send(
        command: HeadObjectCommand | PutObjectCommand | GetObjectCommand | DeleteObjectCommand,
      ) {
        if (command instanceof HeadObjectCommand) {
          const entry = objects.get(command.input.Key ?? "");
          if (!entry) {
            const error = new Error("NotFound");
            error.name = "NotFound";
            throw error;
          }
          return {
            ContentLength: entry.body.byteLength,
            Metadata: entry.sha256 === undefined ? {} : { sha256: entry.sha256 },
          };
        }
        if (command instanceof PutObjectCommand) {
          const key = command.input.Key ?? "";
          if (command.input.IfNoneMatch === "*" && objects.has(key)) {
            const error = new Error("PreconditionFailed");
            error.name = "PreconditionFailed";
            throw error;
          }
          const raw = command.input.Body as Uint8Array;
          objects.set(key, {
            body: Uint8Array.from(raw),
            ...(command.input.Metadata?.sha256 === undefined
              ? {}
              : { sha256: command.input.Metadata.sha256 }),
          });
          if (loseNextPutResponse) {
            loseNextPutResponse = false;
            throw new Error("模拟 PUT 成功但响应丢失");
          }
          return {};
        }
        if (command instanceof GetObjectCommand) {
          const entry = objects.get(command.input.Key ?? "");
          if (!entry) {
            const error = new Error("NoSuchKey");
            error.name = "NoSuchKey";
            throw error;
          }
          return {
            ContentLength: entry.body.byteLength,
            Body: {
              async transformToByteArray() {
                return Uint8Array.from(entry.body);
              },
            },
          };
        }
        if (command instanceof DeleteObjectCommand) {
          const key = command.input.Key ?? "";
          if (!objects.has(key)) {
            const error = new Error("NoSuchKey");
            error.name = "NoSuchKey";
            throw error;
          }
          objects.delete(key);
          return {};
        }
        throw new Error("Unsupported command");
      },
    },
  };
}

describe("评测受保护附件对象存储", () => {
  it("复制源附件到受控评测前缀并校验摘要与释放", async () => {
    const fake = fakeS3Client();
    const store = new S3EvaluationAttachmentObjectStore({
      bucket: "test-bucket",
      region: "us-east-1",
      client: fake.client,
    });
    const body = Buffer.from("真实附件正文-pdf", "utf8");
    const digest = sha256(body);
    const sourceIncarnation = randomUUID();
    const sourceKey = `agent-worker/stable/tenant_src/resource/sha256/${digest}/incarnations/${sourceIncarnation}`;
    fake.objects.set(sourceKey, { body, sha256: digest });

    const copyIncarnation = randomUUID();
    const stored = await store.copyFromSource({
      sourcePhysicalObjectKey: sourceKey,
      sha256: digest,
      sizeBytes: body.byteLength,
      mediaType: "application/pdf",
      incarnationId: copyIncarnation,
    });

    expect(stored.physicalObjectKey).toBe(
      evaluationProtectedCopyObjectKey(digest, copyIncarnation),
    );
    expect(isEvaluationProtectedCopyObjectKey(stored.physicalObjectKey)).toBe(true);
    expect(isEvaluationProtectedCopyObjectKey(sourceKey)).toBe(false);

    // 即使源 Tenant 对象随后被删除，受保护副本仍可独立读取与校验。
    fake.objects.delete(sourceKey);
    const readBack = await store.readProtectedCopy({
      physicalObjectKey: stored.physicalObjectKey,
      expectedSha256: digest,
      expectedSizeBytes: body.byteLength,
    });
    expect(Buffer.from(readBack).toString("utf8")).toBe("真实附件正文-pdf");

    await store.deleteProtectedCopy(stored.physicalObjectKey);
    expect(fake.objects.has(stored.physicalObjectKey)).toBe(false);
    await expect(store.deleteProtectedCopy(stored.physicalObjectKey)).resolves.toBeUndefined();
  });

  it("PUT 成功但响应丢失后按预登记的确定键对账并幂等重试", async () => {
    const fake = fakeS3Client();
    const store = new S3EvaluationAttachmentObjectStore({
      bucket: "test-bucket",
      region: "us-east-1",
      client: fake.client,
    });
    const body = Buffer.from("响应丢失附件", "utf8");
    const digest = sha256(body);
    const incarnationId = randomUUID();
    const sourceKey = `agent-worker/stable/tenant_src/resource/sha256/${digest}/incarnations/${randomUUID()}`;
    fake.objects.set(sourceKey, { body, sha256: digest });
    fake.loseNextPutResponse();

    const input = {
      sourcePhysicalObjectKey: sourceKey,
      expectedSourceTenantId: "tenant_src",
      sha256: digest,
      sizeBytes: body.byteLength,
      mediaType: "application/pdf",
      incarnationId,
    };
    await expect(store.copyFromSource(input)).rejects.toThrow("模拟 PUT 成功但响应丢失");
    const destinationKey = evaluationProtectedCopyObjectKey(digest, incarnationId);
    expect(fake.objects.has(destinationKey)).toBe(true);
    await expect(store.copyFromSource(input)).resolves.toEqual({
      physicalObjectKey: destinationKey,
    });
  });

  it("拒绝从非 resource 前缀复制或用保护副本接口读取源租户路径", async () => {
    const fake = fakeS3Client();
    const store = new S3EvaluationAttachmentObjectStore({
      bucket: "test-bucket",
      region: "us-east-1",
      client: fake.client,
    });
    const body = Buffer.from("secret", "utf8");
    const digest = sha256(body);
    const sourceKey = `agent-worker/stable/tenant_src/resource/sha256/${digest}/incarnations/${randomUUID()}`;
    fake.objects.set(sourceKey, { body, sha256: digest });

    await expect(
      store.readProtectedCopy({
        physicalObjectKey: sourceKey,
        expectedSha256: digest,
        expectedSizeBytes: body.byteLength,
      }),
    ).rejects.toThrow("评测保护副本对象键或预期摘要无效");

    await expect(store.deleteProtectedCopy(sourceKey)).rejects.toThrow(
      "禁止释放非评测保护副本前缀的对象",
    );

    await expect(
      store.copyFromSource({
        sourcePhysicalObjectKey: `agent-worker/stable/tenant_src/trace/sha256/${digest}/incarnations/${randomUUID()}`,
        sha256: digest,
        sizeBytes: body.byteLength,
        mediaType: "text/plain",
        incarnationId: randomUUID(),
      }),
    ).rejects.toThrow("源附件物理对象键或摘要无效");

    await expect(
      store.copyFromSource({
        sourcePhysicalObjectKey: sourceKey,
        expectedSourceTenantId: "tenant_other",
        sha256: digest,
        sizeBytes: body.byteLength,
        mediaType: "application/pdf",
        incarnationId: randomUUID(),
      }),
    ).rejects.toThrow("源附件物理对象键或摘要无效");
  });

  it("执行期只读读取器仅允许读取 evaluation_catalog/evaluation/ 前缀，且不暴露复制或删除能力", async () => {
    const fake = fakeS3Client();
    const writer = new S3EvaluationAttachmentObjectStore({
      bucket: "test-bucket",
      region: "us-east-1",
      client: fake.client,
    });
    const reader = createS3EvaluationProtectedCopyReadStore({
      bucket: "test-bucket",
      region: "us-east-1",
      client: fake.client,
    });
    const body = Buffer.from("eval-only-binary", "utf8");
    const digest = sha256(body);
    const sourceKey = `agent-worker/stable/tenant_src/resource/sha256/${digest}/incarnations/${randomUUID()}`;
    const traceKey = `agent-worker/stable/tenant_src/trace/sha256/${digest}/incarnations/${randomUUID()}`;
    fake.objects.set(sourceKey, { body, sha256: digest });
    fake.objects.set(traceKey, { body, sha256: digest });

    const copied = await writer.copyFromSource({
      sourcePhysicalObjectKey: sourceKey,
      expectedSourceTenantId: "tenant_src",
      sha256: digest,
      sizeBytes: body.byteLength,
      mediaType: "application/pdf",
      incarnationId: randomUUID(),
    });

    const readBack = await reader.readProtectedCopy({
      physicalObjectKey: copied.physicalObjectKey,
      expectedSha256: digest,
      expectedSizeBytes: body.byteLength,
    });
    expect(Buffer.from(readBack).toString("utf8")).toBe("eval-only-binary");

    for (const forbiddenKey of [sourceKey, traceKey]) {
      await expect(
        reader.readProtectedCopy({
          physicalObjectKey: forbiddenKey,
          expectedSha256: digest,
          expectedSizeBytes: body.byteLength,
        }),
      ).rejects.toThrow("评测保护副本对象键或预期摘要无效");
    }
    expect("copyFromSource" in reader).toBe(false);
    expect("deleteProtectedCopy" in reader).toBe(false);
  });
});
