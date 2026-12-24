import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { isoTimestamp } from "@hoox/domain";
import { ResourceUploadService } from "@hoox/resource";
import {
  createS3EvaluationProtectedCopyReadStore,
  S3EvaluationAttachmentObjectStore,
} from "../../runtime-ts/packages/persistence/src/evaluation-attachment-store.js";
import { PgBlobLifecycleRepository } from "../../runtime-ts/packages/persistence/src/pg-blob-lifecycle.js";
import {
  createInProcessEvaluationAttachmentProxy,
  PgEvaluationAttachmentCommandHandler,
} from "../../runtime-ts/packages/persistence/src/pg-evaluation-attachment-proxy.js";
import { PgResourceUploadRepository } from "../../runtime-ts/packages/persistence/src/pg-resource-upload.js";
import type { Pool } from "../../runtime-ts/packages/persistence/src/postgres.js";
import { DurableResourceBlobWriter } from "../../runtime-ts/packages/persistence/src/resource-blob-persistence-adapter.js";
import { DurableResourceUploadBlobAdapter } from "../../runtime-ts/packages/persistence/src/resource-upload-adapter.js";
import {
  S3BlobStore,
  type S3ObjectClient,
  S3StableBlobGarbageCollector,
} from "../../runtime-ts/packages/persistence/src/s3-blob-store.js";

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** 内存对象存储与真实附件命令、上传和回收装配；故障开关只影响对象存储，不改变数据库行为。 */
export function createFakeObjectStorage(runtimePool: Pool) {
  const objects = new Map<string, { body: Uint8Array; sha256: string; mediaType: string }>();
  const faults = {
    failPutKeyContains: undefined as string | undefined,
    failDeleteOnce: false,
    failStagingDeleteOnce: false,
    beforeEvaluationPut: undefined as
      | ((key: string) => Promise<"rejected" | undefined>)
      | undefined,
    failEvaluationFence: false,
    beforeProtectedPut: undefined as ((key: string) => Promise<void>) | undefined,
    failProtectedReadSha256: undefined as string | undefined,
  };
  const s3Client = {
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
          ContentType: entry.mediaType,
          Metadata: { sha256: entry.sha256 },
        };
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key ?? "";
        if (faults.failPutKeyContains && key.includes(faults.failPutKeyContains)) {
          throw new Error("Injected S3 PutObject failure");
        }
        if (command.input.IfNoneMatch === "*") await faults.beforeProtectedPut?.(key);
        if (command.input.IfNoneMatch === "*" && objects.has(key)) {
          const error = new Error("PreconditionFailed");
          error.name = "PreconditionFailed";
          throw error;
        }
        const raw = Uint8Array.from(command.input.Body as Uint8Array);
        objects.set(key, {
          body: raw,
          sha256: command.input.Metadata?.sha256 ?? sha256(raw),
          mediaType: command.input.ContentType ?? "application/octet-stream",
        });
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const key = command.input.Key ?? "";
        const entry = objects.get(key);
        if (!entry) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        if (
          faults.failProtectedReadSha256 !== undefined &&
          key.includes(`/sha256/${faults.failProtectedReadSha256}/`)
        ) {
          throw new Error("Injected protected copy read failure");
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
        if (faults.failDeleteOnce) {
          faults.failDeleteOnce = false;
          throw new Error("Injected S3 DeleteObject failure");
        }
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
  };

  const s3ObjectClient: S3ObjectClient = {
    async put(input) {
      const body = Uint8Array.from(input.body);
      objects.set(input.key, {
        body,
        sha256: input.descriptor.sha256,
        mediaType: input.descriptor.mediaType,
      });
    },
    async putEvaluationStaging(input) {
      if ((await faults.beforeEvaluationPut?.(input.key)) === "rejected") return "rejected";
      if (objects.has(input.key)) throw new Error("条件 PUT 被围栏拒绝");
      await this.put(input);
      return "written";
    },
    async fenceEvaluationStaging(key) {
      if (faults.failEvaluationFence) throw new Error("注入评测暂存围栏故障");
      const body = new Uint8Array();
      objects.set(key, { body, sha256: sha256(body), mediaType: "application/octet-stream" });
    },
    async head(key) {
      const entry = objects.get(key);
      return entry === undefined
        ? undefined
        : {
            size: entry.body.byteLength,
            mediaType: entry.mediaType,
            sha256: entry.sha256,
          };
    },
    async get(key) {
      const entry = objects.get(key);
      if (entry === undefined) return undefined;
      const bytes = Uint8Array.from(entry.body);
      return {
        contentLength: bytes.byteLength,
        body: (async function* () {
          yield bytes;
        })(),
      };
    },
    async copy(input) {
      const entry = objects.get(input.sourceKey);
      if (entry === undefined) {
        const error = new Error("NoSuchKey");
        error.name = "NoSuchKey";
        throw error;
      }
      objects.set(input.destinationKey, {
        body: Uint8Array.from(entry.body),
        sha256: entry.sha256,
        mediaType: entry.mediaType,
      });
    },
    async delete(key) {
      if (faults.failDeleteOnce) {
        faults.failDeleteOnce = false;
        throw new Error("Injected S3 DeleteObject failure");
      }
      if (key.includes("/staging/") && faults.failStagingDeleteOnce) {
        faults.failStagingDeleteOnce = false;
        throw new Error("注入 Blob 暂存对象删除故障");
      }
      objects.delete(key);
    },
    async presignGet(input) {
      return `https://objects.example.invalid/${input.key}`;
    },
  };

  const blobLifecycle = new PgBlobLifecycleRepository(runtimePool, {
    objectPrefix: "agent-worker",
  });
  const blobStore = new S3BlobStore(s3ObjectClient, blobLifecycle, {
    bucket: "it-eval-bucket",
    prefix: "agent-worker",
    maxBlobSizeBytes: 16 * 1_024 * 1_024,
  });
  const blobGc = new S3StableBlobGarbageCollector(
    s3ObjectClient,
    blobLifecycle,
    "agent-worker",
    16 * 1_024 * 1_024,
  );
  const attachmentStore = new S3EvaluationAttachmentObjectStore({
    bucket: "it-eval-bucket",
    region: "us-east-1",
    client: s3Client,
  });
  const protectedCopyReader = createS3EvaluationProtectedCopyReadStore({
    bucket: "it-eval-bucket",
    region: "us-east-1",
    client: s3Client,
  });
  const blobWriter = new DurableResourceBlobWriter(
    blobLifecycle,
    blobStore,
    16 * 1_024 * 1_024,
    blobGc,
    blobStore,
  );
  const resourceUploads = new ResourceUploadService(
    new DurableResourceUploadBlobAdapter(blobWriter),
    new PgResourceUploadRepository(runtimePool),
    {
      maxBytes: 16 * 1_024 * 1_024,
      now: () => isoTimestamp(new Date().toISOString()),
    },
  );
  const attachmentHandler = new PgEvaluationAttachmentCommandHandler(runtimePool, attachmentStore, {
    blobLifecycle,
    blobGc,
    blobWriter,
  });
  const attachmentProxy = createInProcessEvaluationAttachmentProxy(attachmentHandler);

  return {
    objects,
    faults,
    blobStore,
    blobLifecycle,
    blobGc,
    attachmentStore,
    protectedCopyReader,
    resourceUploads,
    attachmentHandler,
    attachmentProxy,
  };
}
