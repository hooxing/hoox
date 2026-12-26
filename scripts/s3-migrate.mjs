#!/usr/bin/env node
// S3 兼容对象存储迁移、盘点与校验工具。
// 面向 MinIO → SeaweedFS 或任意 S3 兼容存储之间的停写迁移：
// 保留全部自定义元数据（如 x-amz-meta-sha256、x-amz-meta-evaluation-fence）与 HTTP 头，
// 支持断点续传、全量内容摘要比对、数据库键清单核对以及多域名 path-style 预签名下载校验。
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const requireFromPersistence = createRequire(
  new URL("../runtime-ts/packages/persistence/package.json", import.meta.url),
);

const {
  CreateBucketCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} = requireFromPersistence("@aws-sdk/client-s3");
const { getSignedUrl } = requireFromPersistence("@aws-sdk/s3-request-presigner");

// 单对象上限放宽到 256 MiB，覆盖 Hoox 32 MiB 契约并防止异常超大对象耗尽内存。
const DEFAULT_MAX_OBJECT_BYTES = 256 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;

/** 规范化用户元数据键为小写并排序，确保跨 S3 实现逐键比对稳定。 */
export function normalizeMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") return {};
  const entries = Object.entries(metadata)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key.toLowerCase(), String(value)])
    .sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries);
}

/** 提取并规范化需要保留和比对的对象属性。 */
export function extractObjectAttributes(head) {
  const attributes = {
    contentLength: head.ContentLength ?? 0,
    contentType: head.ContentType ?? "application/octet-stream",
    metadata: normalizeMetadata(head.Metadata),
  };
  if (head.CacheControl !== undefined) attributes.cacheControl = head.CacheControl;
  if (head.ContentDisposition !== undefined) {
    attributes.contentDisposition = head.ContentDisposition;
  }
  if (head.ContentEncoding !== undefined) attributes.contentEncoding = head.ContentEncoding;
  if (head.ContentLanguage !== undefined) attributes.contentLanguage = head.ContentLanguage;
  return attributes;
}

/** 判断两个对象的大小、HTTP 属性与自定义元数据是否完全一致。 */
export function attributesMatch(left, right) {
  if (left.contentLength !== right.contentLength) return false;
  if (left.contentType !== right.contentType) return false;
  if ((left.cacheControl ?? undefined) !== (right.cacheControl ?? undefined)) return false;
  if ((left.contentDisposition ?? undefined) !== (right.contentDisposition ?? undefined)) {
    return false;
  }
  if ((left.contentEncoding ?? undefined) !== (right.contentEncoding ?? undefined)) return false;
  if ((left.contentLanguage ?? undefined) !== (right.contentLanguage ?? undefined)) return false;
  const leftMeta = normalizeMetadata(left.metadata);
  const rightMeta = normalizeMetadata(right.metadata);
  const leftKeys = Object.keys(leftMeta);
  const rightKeys = Object.keys(rightMeta);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => leftMeta[key] === rightMeta[key]);
}

/** 按 Hoox 对象键命名空间分类，用于盘点统计。 */
export function classifyObjectKey(key) {
  if (/^[^/]+\/stable\/skill_catalog\/skill\/sha256\//u.test(key)) return "skill_catalog";
  if (/^[^/]+\/stable\/evaluation_catalog\/evaluation\/sha256\//u.test(key)) {
    return "evaluation_catalog";
  }
  const stableMatch = /^[^/]+\/stable\/[^/]+\/([^/]+)\/sha256\//u.exec(key);
  if (stableMatch?.[1]) return `stable:${stableMatch[1]}`;
  if (/^[^/]+\/tenants\/[^/]+\/staging\//u.test(key)) return "staging";
  return "other";
}

function isNotFoundError(error) {
  const status = error?.$metadata?.httpStatusCode;
  return status === 404 || error?.name === "NotFound" || error?.name === "NoSuchKey";
}

/** 隐藏错误中的凭据、签名参数与原始响应头。 */
export function sanitizeErrorMessage(error) {
  const name = error?.name ?? "Error";
  const status = error?.$metadata?.httpStatusCode;
  const raw = typeof error?.message === "string" ? error.message : String(error);
  const cleaned = raw
    .replace(/(X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=[^&\s]+/giu, "$1=***")
    .replace(/([A-Za-z0-9_]*(?:SECRET|PASSWORD|TOKEN|KEY)[A-Za-z0-9_]*=)[^\s,;]+/giu, "$1***");
  return status === undefined ? `${name}: ${cleaned}` : `${name} (HTTP ${status}): ${cleaned}`;
}

async function readBodyBytes(body, maxBytes) {
  if (body && typeof body.transformToByteArray === "function") {
    const bytes = new Uint8Array(await body.transformToByteArray());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`对象体积 ${bytes.byteLength} 超过允许上限 ${maxBytes}`);
    }
    return bytes;
  }
  if (!body || typeof body[Symbol.asyncIterator] !== "function") {
    throw new Error("对象响应体不可读取");
  }
  const chunks = [];
  let total = 0;
  for await (const raw of body) {
    const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw new Error(`对象体积超过允许上限 ${maxBytes}`);
    }
    chunks.push(chunk);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function encodeRfc5987(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 遍历整个桶（支持超过 1000 对象的分页），按 key 字典序返回。 */
export async function listAllKeys(client, bucket, prefix = "") {
  const keys = [];
  let continuationToken;
  do {
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ...(prefix ? { Prefix: prefix } : {}),
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
    );
    for (const item of response.Contents ?? []) {
      if (typeof item.Key === "string") keys.push(item.Key);
    }
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  keys.sort((left, right) => left.localeCompare(right));
  return keys;
}

async function headOrUndefined(client, bucket, key) {
  try {
    return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    throw error;
  }
}

async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

export async function ensureBucket(client, bucket) {
  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (["BucketAlreadyOwnedByYou", "BucketAlreadyExists"].includes(error?.name)) return;
    throw error;
  }
}

/** 盘点单个对象桶中的对象数量、字节数、命名空间分布与元数据健康度。 */
export async function inventoryBucket(options) {
  const { client, bucket, prefix = "", concurrency = DEFAULT_CONCURRENCY } = options;
  const startedAt = Date.now();
  const keys = await listAllKeys(client, bucket, prefix);
  const byCategory = {};
  let totalBytes = 0;
  let zeroByteObjects = 0;
  let evaluationFences = 0;
  let missingSha256Metadata = 0;
  let largestObjectBytes = 0;

  await mapWithConcurrency(keys, concurrency, async (key) => {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    const attributes = extractObjectAttributes(head);
    const category = classifyObjectKey(key);
    byCategory[category] = (byCategory[category] ?? 0) + 1;
    totalBytes += attributes.contentLength;
    if (attributes.contentLength === 0) zeroByteObjects += 1;
    if (attributes.contentLength > largestObjectBytes) {
      largestObjectBytes = attributes.contentLength;
    }
    if (attributes.metadata["evaluation-fence"] === "true") {
      evaluationFences += 1;
    } else if (!attributes.metadata.sha256) {
      missingSha256Metadata += 1;
    }
  });

  return {
    bucket,
    prefix,
    objectCount: keys.length,
    totalBytes,
    largestObjectBytes,
    zeroByteObjects,
    evaluationFences,
    missingSha256Metadata,
    byCategory,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * 幂等同步对象：跳过目标端已存在且大小、HTTP 头与自定义元数据完全一致的对象；
 * 中断后重跑自动续传剩余对象。绝不修改或删除源端对象，也不删除目标端额外对象。
 */
export async function syncBuckets(options) {
  const {
    sourceClient,
    sourceBucket,
    targetClient,
    targetBucket,
    prefix = "",
    concurrency = DEFAULT_CONCURRENCY,
    createTargetBucket = false,
    dryRun = false,
    maxObjectBytes = DEFAULT_MAX_OBJECT_BYTES,
    onProgress,
  } = options;
  const startedAt = Date.now();
  if (createTargetBucket && !dryRun) {
    await ensureBucket(targetClient, targetBucket);
  }
  const keys = await listAllKeys(sourceClient, sourceBucket, prefix);
  let copied = 0;
  let skipped = 0;
  let bytesCopied = 0;
  let totalBytes = 0;

  await mapWithConcurrency(keys, concurrency, async (key) => {
    const sourceHead = await sourceClient.send(
      new HeadObjectCommand({ Bucket: sourceBucket, Key: key }),
    );
    const sourceAttributes = extractObjectAttributes(sourceHead);
    totalBytes += sourceAttributes.contentLength;

    const targetHead = await headOrUndefined(targetClient, targetBucket, key);
    if (targetHead !== undefined) {
      const targetAttributes = extractObjectAttributes(targetHead);
      if (attributesMatch(sourceAttributes, targetAttributes)) {
        skipped += 1;
        onProgress?.({ action: "skipped", key, size: sourceAttributes.contentLength });
        return;
      }
    }

    if (dryRun) {
      copied += 1;
      bytesCopied += sourceAttributes.contentLength;
      onProgress?.({ action: "dry-run-copy", key, size: sourceAttributes.contentLength });
      return;
    }

    const fetched = await sourceClient.send(
      new GetObjectCommand({ Bucket: sourceBucket, Key: key }),
    );
    const body = await readBodyBytes(fetched.Body, maxObjectBytes);
    if (body.byteLength !== sourceAttributes.contentLength) {
      throw new Error(
        `源对象 ${key} 正文长度（${body.byteLength}）与 HEAD ContentLength（${sourceAttributes.contentLength}）不一致`,
      );
    }
    const digest = sha256Hex(body);
    if (sourceAttributes.metadata.sha256 && sourceAttributes.metadata.sha256 !== digest) {
      throw new Error(`源对象 ${key} 内容 SHA-256 与其元数据 x-amz-meta-sha256 不一致，已停止迁移`);
    }

    const putInput = {
      Bucket: targetBucket,
      Key: key,
      Body: body,
      ContentLength: body.byteLength,
      ContentType: sourceAttributes.contentType,
      ...(sourceAttributes.cacheControl === undefined
        ? {}
        : { CacheControl: sourceAttributes.cacheControl }),
      ...(sourceAttributes.contentDisposition === undefined
        ? {}
        : { ContentDisposition: sourceAttributes.contentDisposition }),
      ...(sourceAttributes.contentEncoding === undefined
        ? {}
        : { ContentEncoding: sourceAttributes.contentEncoding }),
      ...(sourceAttributes.contentLanguage === undefined
        ? {}
        : { ContentLanguage: sourceAttributes.contentLanguage }),
      ...(Object.keys(sourceAttributes.metadata).length === 0
        ? {}
        : { Metadata: sourceAttributes.metadata }),
    };
    await targetClient.send(new PutObjectCommand(putInput));

    const confirmedHead = await headOrUndefined(targetClient, targetBucket, key);
    if (
      confirmedHead === undefined ||
      !attributesMatch(sourceAttributes, extractObjectAttributes(confirmedHead))
    ) {
      throw new Error(`目标对象 ${key} 写入后 HEAD 元数据或大小校验失败`);
    }

    copied += 1;
    bytesCopied += body.byteLength;
    onProgress?.({ action: "copied", key, size: body.byteLength });
  });

  return {
    sourceBucket,
    targetBucket,
    prefix,
    dryRun,
    totalObjects: keys.length,
    copied,
    skipped,
    bytesCopied,
    totalBytes,
    durationMs: Date.now() - startedAt,
  };
}

/** 解析数据库导出的键清单（TSV：physical_object_key\tsha256\tsize，支持 # 注释与空行）。 */
export function parseExpectedKeysManifest(content) {
  const entries = [];
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, sha256, rawSize] = line.split("\t");
    if (!key) continue;
    const entry = { key };
    if (sha256) entry.sha256 = sha256.toLowerCase();
    if (rawSize !== undefined && rawSize !== "") {
      const parsedSize = Number(rawSize);
      if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
        throw new Error(`预期键清单中的大小无效：${key}`);
      }
      entry.size = parsedSize;
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * 全量校验源桶与目标桶：对象集合、大小、HTTP 头、自定义元数据、全量正文 SHA-256，
 * 以及可选的数据库键清单与多域名预签名下载/匿名拒绝校验。
 */
export async function verifyBuckets(options) {
  const {
    sourceClient,
    sourceBucket,
    targetClient,
    targetBucket,
    prefix = "",
    concurrency = DEFAULT_CONCURRENCY,
    allowExtra = false,
    maxObjectBytes = DEFAULT_MAX_OBJECT_BYTES,
    expectedKeys = [],
    presignCheck,
  } = options;
  const startedAt = Date.now();
  const [sourceKeys, targetKeys] = await Promise.all([
    listAllKeys(sourceClient, sourceBucket, prefix),
    listAllKeys(targetClient, targetBucket, prefix),
  ]);

  const sourceSet = new Set(sourceKeys);
  const targetSet = new Set(targetKeys);
  const missingInTarget = sourceKeys.filter((key) => !targetSet.has(key));
  const extraInTarget = targetKeys.filter((key) => !sourceSet.has(key));
  const metadataMismatches = [];
  const digestMismatches = [];
  const expectedKeyFailures = [];
  const verifiedDigests = new Map();
  let totalBytesVerified = 0;

  const commonKeys = sourceKeys.filter((key) => targetSet.has(key));
  await mapWithConcurrency(commonKeys, concurrency, async (key) => {
    const [sourceHead, targetHead] = await Promise.all([
      sourceClient.send(new HeadObjectCommand({ Bucket: sourceBucket, Key: key })),
      targetClient.send(new HeadObjectCommand({ Bucket: targetBucket, Key: key })),
    ]);
    const sourceAttributes = extractObjectAttributes(sourceHead);
    const targetAttributes = extractObjectAttributes(targetHead);
    if (!attributesMatch(sourceAttributes, targetAttributes)) {
      metadataMismatches.push({
        key,
        source: sourceAttributes,
        target: targetAttributes,
      });
      return;
    }

    const [sourceGet, targetGet] = await Promise.all([
      sourceClient.send(new GetObjectCommand({ Bucket: sourceBucket, Key: key })),
      targetClient.send(new GetObjectCommand({ Bucket: targetBucket, Key: key })),
    ]);
    const [sourceBytes, targetBytes] = await Promise.all([
      readBodyBytes(sourceGet.Body, maxObjectBytes),
      readBodyBytes(targetGet.Body, maxObjectBytes),
    ]);
    const sourceDigest = sha256Hex(sourceBytes);
    const targetDigest = sha256Hex(targetBytes);
    if (
      sourceBytes.byteLength !== sourceAttributes.contentLength ||
      targetBytes.byteLength !== targetAttributes.contentLength ||
      sourceDigest !== targetDigest ||
      (targetAttributes.metadata.sha256 && targetAttributes.metadata.sha256 !== targetDigest)
    ) {
      digestMismatches.push({
        key,
        sourceSize: sourceBytes.byteLength,
        targetSize: targetBytes.byteLength,
        sourceDigest,
        targetDigest,
        metadataSha256: targetAttributes.metadata.sha256 ?? null,
      });
      return;
    }
    verifiedDigests.set(key, { sha256: targetDigest, size: targetBytes.byteLength });
    totalBytesVerified += targetBytes.byteLength;
  });

  for (const expected of expectedKeys) {
    const actual = verifiedDigests.get(expected.key);
    if (!actual) {
      expectedKeyFailures.push({ key: expected.key, reason: "missing_or_unverified" });
      continue;
    }
    if (expected.size !== undefined && actual.size !== expected.size) {
      expectedKeyFailures.push({
        key: expected.key,
        reason: "size_mismatch",
        expectedSize: expected.size,
        actualSize: actual.size,
      });
    } else if (expected.sha256 !== undefined && actual.sha256 !== expected.sha256) {
      expectedKeyFailures.push({
        key: expected.key,
        reason: "sha256_mismatch",
        expectedSha256: expected.sha256,
        actualSha256: actual.sha256,
      });
    }
  }

  let presignChecksPassed = 0;
  const presignFailures = [];
  if (presignCheck && commonKeys.length > 0) {
    const candidateKeys =
      presignCheck.keys && presignCheck.keys.length > 0
        ? presignCheck.keys
        : commonKeys.slice(0, presignCheck.sampleCount ?? 1);
    const hosts =
      presignCheck.hosts && presignCheck.hosts.length > 0
        ? presignCheck.hosts
        : [new URL(presignCheck.publicEndpoint).host];
    const fetchImpl = presignCheck.fetch ?? globalThis.fetch;

    for (const key of candidateKeys) {
      const expected = verifiedDigests.get(key);
      if (!expected) {
        presignFailures.push({ key, reason: "key_not_verified" });
        continue;
      }
      for (const host of hosts) {
        const publicUrl = new URL(presignCheck.publicEndpoint);
        publicUrl.host = host;
        const signer = presignCheck.createPresignClient(publicUrl.origin);
        try {
          const downloadName = "校验报告'()*.txt";
          const expectedDisposition = `attachment; filename*=UTF-8''${encodeRfc5987(downloadName)}`;
          const signedUrl = await getSignedUrl(
            signer,
            new GetObjectCommand({
              Bucket: targetBucket,
              Key: key,
              ResponseContentType: "text/plain",
              ResponseContentDisposition: expectedDisposition,
            }),
            { expiresIn: 60 },
          );
          const parsedSigned = new URL(signedUrl);
          const requestUrl = presignCheck.connectUrl
            ? new URL(`${parsedSigned.pathname}${parsedSigned.search}`, presignCheck.connectUrl)
            : parsedSigned;
          const headers = presignCheck.connectUrl ? { host } : {};

          const response = await fetchImpl(requestUrl, { headers, redirect: "error" });
          const downloaded = new Uint8Array(await response.arrayBuffer());
          const actualDigest = sha256Hex(downloaded);
          const actualContentType = response.headers.get("content-type") ?? "";
          const actualDisposition = response.headers.get("content-disposition") ?? "";

          if (
            response.status !== 200 ||
            actualDigest !== expected.sha256 ||
            actualContentType !== "text/plain" ||
            actualDisposition !== expectedDisposition
          ) {
            presignFailures.push({
              key,
              host,
              status: response.status,
              contentType: actualContentType,
              contentDisposition: actualDisposition,
              digestMatched: actualDigest === expected.sha256,
            });
          } else {
            presignChecksPassed += 1;
          }

          // 同时验证不带签名的匿名访问被拒绝（防止桶意外公有化）。
          const anonymousUrl = presignCheck.connectUrl
            ? new URL(parsedSigned.pathname, presignCheck.connectUrl)
            : new URL(parsedSigned.pathname, parsedSigned.origin);
          const anonymous = await fetchImpl(anonymousUrl, { headers, redirect: "error" });
          await anonymous.body?.cancel();
          if (anonymous.status !== 403 && anonymous.status !== 401) {
            presignFailures.push({
              key,
              host,
              reason: "anonymous_access_not_denied",
              status: anonymous.status,
            });
          }
        } finally {
          signer.destroy?.();
        }
      }
    }
  }

  const ok =
    missingInTarget.length === 0 &&
    (allowExtra || extraInTarget.length === 0) &&
    metadataMismatches.length === 0 &&
    digestMismatches.length === 0 &&
    expectedKeyFailures.length === 0 &&
    presignFailures.length === 0;

  return {
    ok,
    sourceBucket,
    targetBucket,
    prefix,
    sourceCount: sourceKeys.length,
    targetCount: targetKeys.length,
    verifiedCount: verifiedDigests.size,
    totalBytesVerified,
    missingInTarget,
    extraInTarget,
    metadataMismatches,
    digestMismatches,
    expectedKeyFailures,
    presignChecksPassed,
    presignFailures,
    durationMs: Date.now() - startedAt,
  };
}

function readEndpointConfig(envPrefix, env = process.env) {
  const endpoint = env[`${envPrefix}_ENDPOINT`]?.trim();
  const bucket = env[`${envPrefix}_BUCKET`]?.trim();
  const region = env[`${envPrefix}_REGION`]?.trim() || "us-east-1";
  const accessKeyId = env[`${envPrefix}_ACCESS_KEY_ID`]?.trim();
  const secretAccessKey = env[`${envPrefix}_SECRET_ACCESS_KEY`]?.trim();
  const forcePathStyle = (env[`${envPrefix}_FORCE_PATH_STYLE`] ?? "true").trim() !== "false";
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error(
      `缺少环境变量：需要 ${envPrefix}_ENDPOINT、${envPrefix}_BUCKET、${envPrefix}_ACCESS_KEY_ID、${envPrefix}_SECRET_ACCESS_KEY`,
    );
  }
  return { endpoint, bucket, region, accessKeyId, secretAccessKey, forcePathStyle };
}

function createClient(config, overrideEndpoint) {
  return new S3Client({
    endpoint: overrideEndpoint ?? config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

export function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {
    prefix: "",
    concurrency: DEFAULT_CONCURRENCY,
    createTargetBucket: false,
    dryRun: false,
    allowExtra: false,
    expectedKeysFile: undefined,
    presignSample: 0,
    presignPublicEndpoint: undefined,
    presignConnectUrl: undefined,
    presignHosts: [],
    progress: false,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === "--prefix") flags.prefix = rest[++index] ?? "";
    else if (arg === "--concurrency") {
      const value = Number(rest[++index]);
      if (!Number.isInteger(value) || value < 1 || value > 64) {
        throw new Error("--concurrency 必须为 1 到 64 的整数");
      }
      flags.concurrency = value;
    } else if (arg === "--create-target-bucket") flags.createTargetBucket = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--allow-extra") flags.allowExtra = true;
    else if (arg === "--progress") flags.progress = true;
    else if (arg === "--expected-keys-file") flags.expectedKeysFile = rest[++index];
    else if (arg === "--presign-sample") {
      const value = Number(rest[++index]);
      if (!Number.isInteger(value) || value < 0) {
        throw new Error("--presign-sample 必须为非负整数");
      }
      flags.presignSample = value;
    } else if (arg === "--presign-public-endpoint") flags.presignPublicEndpoint = rest[++index];
    else if (arg === "--presign-connect-url") flags.presignConnectUrl = rest[++index];
    else if (arg === "--presign-hosts") {
      flags.presignHosts = (rest[++index] ?? "")
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { command, flags };
}

async function runCli(argv) {
  const { command, flags } = parseCliArgs(argv);
  if (command === "inventory") {
    const sourceConfig = readEndpointConfig("S3_SRC");
    const sourceClient = createClient(sourceConfig);
    try {
      const report = await inventoryBucket({
        client: sourceClient,
        bucket: sourceConfig.bucket,
        prefix: flags.prefix,
        concurrency: flags.concurrency,
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    } finally {
      sourceClient.destroy();
    }
  }

  if (command === "sync") {
    const sourceConfig = readEndpointConfig("S3_SRC");
    const targetConfig = readEndpointConfig("S3_DST");
    const sourceClient = createClient(sourceConfig);
    const targetClient = createClient(targetConfig);
    try {
      const report = await syncBuckets({
        sourceClient,
        sourceBucket: sourceConfig.bucket,
        targetClient,
        targetBucket: targetConfig.bucket,
        prefix: flags.prefix,
        concurrency: flags.concurrency,
        createTargetBucket: flags.createTargetBucket,
        dryRun: flags.dryRun,
        onProgress: flags.progress
          ? (event) => {
              process.stderr.write(`${event.action}\t${event.size}\t${event.key}\n`);
            }
          : undefined,
      });
      console.log(JSON.stringify(report, null, 2));
      return;
    } finally {
      sourceClient.destroy();
      targetClient.destroy();
    }
  }

  if (command === "verify") {
    const sourceConfig = readEndpointConfig("S3_SRC");
    const targetConfig = readEndpointConfig("S3_DST");
    const sourceClient = createClient(sourceConfig);
    const targetClient = createClient(targetConfig);
    try {
      const expectedKeys = flags.expectedKeysFile
        ? parseExpectedKeysManifest(await readFile(flags.expectedKeysFile, "utf8"))
        : [];
      const presignCheck =
        flags.presignSample > 0
          ? {
              sampleCount: flags.presignSample,
              publicEndpoint: flags.presignPublicEndpoint ?? targetConfig.endpoint,
              connectUrl: flags.presignConnectUrl,
              hosts: flags.presignHosts,
              createPresignClient: (origin) => createClient(targetConfig, origin),
            }
          : undefined;
      const report = await verifyBuckets({
        sourceClient,
        sourceBucket: sourceConfig.bucket,
        targetClient,
        targetBucket: targetConfig.bucket,
        prefix: flags.prefix,
        concurrency: flags.concurrency,
        allowExtra: flags.allowExtra,
        expectedKeys,
        presignCheck,
      });
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
      return;
    } finally {
      sourceClient.destroy();
      targetClient.destroy();
    }
  }

  throw new Error(
    "用法：node scripts/s3-migrate.mjs <inventory|sync|verify> [--prefix <前缀>] [--concurrency <N>] [--create-target-bucket] [--dry-run] [--progress] [--expected-keys-file <路径>] [--presign-sample <N> --presign-public-endpoint <URL> --presign-connect-url <URL> --presign-hosts <h1,h2>]",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2)).catch((error) => {
    console.error(sanitizeErrorMessage(error));
    process.exitCode = 1;
  });
}
