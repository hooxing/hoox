import { createHash } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { RUNTIME_BLOB_OBJECT_PREFIX } from "./blob-storage-contract.js";
import {
  applyS3ConditionalWrite,
  isS3ObjectAlreadyExists,
  resolveS3ConditionalWrite,
  type S3ConditionalWrite,
} from "./s3-compatibility.js";

const catalogTenantId = "evaluation_catalog";
const catalogPurpose = "evaluation";
const defaultMaxAttachmentBytes = 16 * 1_024 * 1_024;
const digestPattern = /^[0-9a-f]{64}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const sourceResourceKeyPattern = new RegExp(
  `^${RUNTIME_BLOB_OBJECT_PREFIX}/stable/[A-Za-z0-9][A-Za-z0-9._-]{0,127}/resource/sha256/[0-9a-f]{64}/incarnations/[0-9a-f-]{36}$`,
  "u",
);
const protectedCopyPrefix = `${RUNTIME_BLOB_OBJECT_PREFIX}/stable/${catalogTenantId}/${catalogPurpose}/sha256/`;

export interface EvaluationAttachmentObjectStore {
  copyFromSource(input: {
    readonly sourcePhysicalObjectKey: string;
    readonly expectedSourceTenantId?: string;
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly mediaType: string;
    readonly incarnationId: string;
  }): Promise<{ readonly physicalObjectKey: string }>;
  readProtectedCopy(input: {
    readonly physicalObjectKey: string;
    readonly expectedSha256: string;
    readonly expectedSizeBytes: number;
  }): Promise<Uint8Array>;
  deleteProtectedCopy(physicalObjectKey: string): Promise<void>;
  fenceProtectedCopy(physicalObjectKey: string): Promise<void>;
  close?(): void;
}

export interface EvaluationProtectedCopyReader {
  readProtectedCopy(input: {
    readonly physicalObjectKey: string;
    readonly expectedSha256: string;
    readonly expectedSizeBytes: number;
  }): Promise<Uint8Array>;
  close?(): void;
}

export interface EvaluationAttachmentS3Client {
  send(
    command: HeadObjectCommand | PutObjectCommand | GetObjectCommand | DeleteObjectCommand,
  ): Promise<unknown>;
  destroy?(): void;
}

export interface S3EvaluationAttachmentObjectStoreConfig {
  readonly conditionalWrite?: S3ConditionalWrite;
  readonly bucket: string;
  readonly endpoint?: string;
  readonly region: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  readonly forcePathStyle?: boolean;
  readonly maxBlobSizeBytes?: number;
  readonly client?: EvaluationAttachmentS3Client;
}

export function evaluationProtectedCopyObjectKey(sha256: string, incarnationId: string): string {
  if (!digestPattern.test(sha256)) throw new TypeError("评测附件保护副本摘要无效");
  if (!uuidPattern.test(incarnationId)) throw new TypeError("评测附件保护副本 incarnation 无效");
  return `${protectedCopyPrefix}${sha256}/incarnations/${incarnationId.toLowerCase()}`;
}

export function isEvaluationProtectedCopyObjectKey(key: string): boolean {
  if (!key.startsWith(protectedCopyPrefix)) return false;
  const suffix = key.slice(protectedCopyPrefix.length);
  const parts = suffix.split("/");
  return (
    parts.length === 3 &&
    digestPattern.test(parts[0] ?? "") &&
    parts[1] === "incarnations" &&
    uuidPattern.test(parts[2] ?? "")
  );
}

/**
 * 评测集持有的受保护附件副本存储在独立前缀，内容按 sha256 与唯一 incarnation 不可变写入；
 * 仅允许按固定前缀读取或释放，禁止把任意源租户前缀当成受保护副本读取。
 */
export class S3EvaluationAttachmentObjectStore implements EvaluationAttachmentObjectStore {
  private readonly client: EvaluationAttachmentS3Client;
  private readonly ownsClient: boolean;
  private readonly bucket: string;
  private readonly conditionalWrite: S3ConditionalWrite;
  private readonly maxBlobSizeBytes: number;

  constructor(config: S3EvaluationAttachmentObjectStoreConfig) {
    assertConfiguration(config);
    this.bucket = config.bucket;
    this.conditionalWrite = resolveS3ConditionalWrite(config);
    this.maxBlobSizeBytes = config.maxBlobSizeBytes ?? defaultMaxAttachmentBytes;
    this.ownsClient = config.client === undefined;
    this.client =
      config.client ??
      (new S3Client(s3Configuration(config)) as unknown as EvaluationAttachmentS3Client);
  }

  async copyFromSource(input: {
    readonly sourcePhysicalObjectKey: string;
    readonly expectedSourceTenantId?: string;
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly mediaType: string;
    readonly incarnationId: string;
  }): Promise<{ readonly physicalObjectKey: string }> {
    if (
      !digestPattern.test(input.sha256) ||
      !Number.isSafeInteger(input.sizeBytes) ||
      input.sizeBytes < 0 ||
      input.sizeBytes > this.maxBlobSizeBytes ||
      !sourceResourceKeyPattern.test(input.sourcePhysicalObjectKey) ||
      !input.sourcePhysicalObjectKey.includes(`/sha256/${input.sha256}/incarnations/`) ||
      (input.expectedSourceTenantId !== undefined &&
        !input.sourcePhysicalObjectKey.startsWith(
          `${RUNTIME_BLOB_OBJECT_PREFIX}/stable/${input.expectedSourceTenantId}/resource/sha256/${input.sha256}/incarnations/`,
        ))
    ) {
      throw new TypeError("源附件物理对象键或摘要无效");
    }
    const destinationKey = evaluationProtectedCopyObjectKey(input.sha256, input.incarnationId);
    const body = await this.getAndVerify(
      input.sourcePhysicalObjectKey,
      input.sha256,
      input.sizeBytes,
    );
    const existing = await this.head(destinationKey);
    if (existing === undefined) {
      try {
        const command = new PutObjectCommand({
          Bucket: this.bucket,
          Key: destinationKey,
          Body: body,
          ContentLength: body.byteLength,
          ContentType: input.mediaType,
          Metadata: { sha256: input.sha256 },
          CacheControl: "private, no-store",
        });
        applyS3ConditionalWrite(command, this.conditionalWrite);
        await this.client.send(command);
      } catch (error) {
        if (!isS3ObjectAlreadyExists(error)) throw error;
      }
    }
    const stored = await this.head(destinationKey);
    if (stored === undefined || stored.size !== body.byteLength || stored.sha256 !== input.sha256) {
      throw new Error("评测保护副本 HEAD 完整性校验失败");
    }
    await this.getAndVerify(destinationKey, input.sha256, body.byteLength);
    return { physicalObjectKey: destinationKey };
  }

  async readProtectedCopy(input: {
    readonly physicalObjectKey: string;
    readonly expectedSha256: string;
    readonly expectedSizeBytes: number;
  }): Promise<Uint8Array> {
    if (
      !isEvaluationProtectedCopyObjectKey(input.physicalObjectKey) ||
      !input.physicalObjectKey.includes(`/sha256/${input.expectedSha256}/incarnations/`) ||
      !digestPattern.test(input.expectedSha256) ||
      !Number.isSafeInteger(input.expectedSizeBytes) ||
      input.expectedSizeBytes < 0 ||
      input.expectedSizeBytes > this.maxBlobSizeBytes
    ) {
      throw new TypeError("评测保护副本对象键或预期摘要无效");
    }
    return this.getAndVerify(
      input.physicalObjectKey,
      input.expectedSha256,
      input.expectedSizeBytes,
    );
  }

  async fenceProtectedCopy(physicalObjectKey: string): Promise<void> {
    if (!isEvaluationProtectedCopyObjectKey(physicalObjectKey)) {
      throw new TypeError("禁止围栏非评测保护副本前缀的对象");
    }
    // 不确定的迟到条件 PUT 只能写不存在的键，零字节围栏必须保留。
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: physicalObjectKey,
        Body: new Uint8Array(0),
        ContentLength: 0,
        ContentType: "application/octet-stream",
        Metadata: { "evaluation-fence": "true" },
      }),
    );
  }

  async deleteProtectedCopy(physicalObjectKey: string): Promise<void> {
    if (!isEvaluationProtectedCopyObjectKey(physicalObjectKey)) {
      throw new TypeError("禁止释放非评测保护副本前缀的对象");
    }
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: physicalObjectKey,
        }),
      );
    } catch (error) {
      if (isMissingObject(error)) return;
      throw error;
    }
  }

  close(): void {
    if (this.ownsClient) this.client.destroy?.();
  }

  private async head(
    key: string,
  ): Promise<{ readonly size: number; readonly sha256?: string } | undefined> {
    try {
      const value = (await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      )) as {
        readonly ContentLength?: number;
        readonly Metadata?: Readonly<Record<string, string | undefined>>;
      };
      if (value.ContentLength === undefined) {
        throw new Error("评测保护副本缺少固定长度元数据");
      }
      return {
        size: value.ContentLength,
        ...(value.Metadata?.sha256 === undefined ? {} : { sha256: value.Metadata.sha256 }),
      };
    } catch (error) {
      if (isMissingObject(error)) return undefined;
      throw error;
    }
  }

  private async getAndVerify(key: string, expectedDigest: string, expectedSize: number) {
    const value = (await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    )) as { readonly Body?: unknown; readonly ContentLength?: number };
    if (value.Body === undefined || value.ContentLength !== expectedSize) {
      throw new Error("评测附件对象 GET 元数据与固定大小不一致");
    }
    const body = await bodyBytes(value.Body, expectedSize);
    if (
      body.byteLength !== expectedSize ||
      createHash("sha256").update(body).digest("hex") !== expectedDigest
    ) {
      throw new Error("评测附件对象正文完整性校验失败");
    }
    return body;
  }
}

export function createS3EvaluationAttachmentObjectStore(
  config: S3EvaluationAttachmentObjectStoreConfig,
): S3EvaluationAttachmentObjectStore {
  return new S3EvaluationAttachmentObjectStore(config);
}

/** 执行物化侧只暴露受保护副本前缀的只读句柄，不向物化路径暴露写入、删除或源租户读方法。 */
export function createS3EvaluationProtectedCopyReadStore(
  config: S3EvaluationAttachmentObjectStoreConfig,
): EvaluationProtectedCopyReader {
  const store = new S3EvaluationAttachmentObjectStore(config);
  return Object.freeze({
    readProtectedCopy: (input: {
      readonly physicalObjectKey: string;
      readonly expectedSha256: string;
      readonly expectedSizeBytes: number;
    }) => store.readProtectedCopy(input),
    close: () => store.close(),
  });
}

function assertConfiguration(config: S3EvaluationAttachmentObjectStoreConfig): void {
  if (config.bucket.trim().length === 0 || config.region.trim().length === 0) {
    throw new TypeError("评测附件对象存储配置无效");
  }
  if ((config.accessKeyId === undefined) !== (config.secretAccessKey === undefined)) {
    throw new TypeError("评测附件对象存储凭据必须成对提供");
  }
}

function s3Configuration(config: S3EvaluationAttachmentObjectStoreConfig): S3ClientConfig {
  return {
    region: config.region,
    maxAttempts: 1,
    forcePathStyle: config.forcePathStyle ?? false,
    ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint }),
    ...(config.accessKeyId === undefined
      ? {}
      : {
          credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey as string,
          },
        }),
  };
}

async function bodyBytes(value: unknown, maximumSize: number): Promise<Uint8Array> {
  if (
    typeof value === "object" &&
    value !== null &&
    "transformToByteArray" in value &&
    typeof value.transformToByteArray === "function"
  ) {
    return new Uint8Array(await value.transformToByteArray());
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !(Symbol.asyncIterator in value) ||
    typeof value[Symbol.asyncIterator] !== "function"
  ) {
    throw new Error("评测附件对象响应体不可读取");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const raw of value as AsyncIterable<Uint8Array>) {
    const chunk = new Uint8Array(raw);
    size += chunk.byteLength;
    if (size > maximumSize) throw new Error("评测附件对象响应超过固定大小");
    chunks.push(chunk);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function isMissingObject(error: unknown): boolean {
  const value = error as {
    readonly name?: string;
    readonly $metadata?: { readonly httpStatusCode?: number };
  };
  return (
    value.name === "NotFound" ||
    value.name === "NoSuchKey" ||
    value.$metadata?.httpStatusCode === 404
  );
}
