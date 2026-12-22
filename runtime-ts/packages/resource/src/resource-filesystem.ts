import { createHmac } from "node:crypto";
import {
  bytesEqualConstantTime,
  canonicalJson,
  type ResourceId,
  type ResourceVersionId,
  type TenantId,
} from "@hoox/domain";
import {
  ATTACHMENT_FACT_MARKER,
  type AttachmentFactParseStrategy,
  parseAttachmentFactSection,
} from "@hoox/protocol/attachment-facts";
import type { ResourceCatalog, TrustedResourceContext } from "./contracts.js";
import { ResourceServiceError, resourceInvariant } from "./errors.js";

const LENIENT_ATTACHMENT_FACTS: AttachmentFactParseStrategy = { kind: "lenient" };

export const RESOURCE_FILESYSTEM_ROOT = "/resources" as const;
export const HISTORY_FILESYSTEM_ROOT_SEGMENT = "history" as const;
export const THREAD_FILESYSTEM_INTERNAL_ROOT_SEGMENT = ".thread-files" as const;
export const MAX_ATTACHMENTS_PER_INPUT = 20;

export interface ResourceAttachmentReference {
  readonly resourceId: ResourceId;
  readonly versionId: ResourceVersionId;
}

export interface ResourceAttachment {
  readonly resourceId: ResourceId;
  readonly versionId: ResourceVersionId;
  readonly name: string;
  readonly path: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

export interface ResourceFilesystemStoredObject {
  readonly tenantId: string;
  readonly purpose: "resource" | "workspace";
  readonly sha256: string;
  readonly size: number;
  readonly mediaType: string;
  readonly incarnationId: string;
  readonly physicalObjectKey: string;
}

export interface ResourceFilesystemFile extends ResourceAttachment {
  readonly object: ResourceFilesystemStoredObject;
}

export interface HistoryFilesystemDirectory {
  readonly threadId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lastFileAt: string;
  readonly fileCount: number;
}

export interface HistoryFilesystemFile extends ResourceFilesystemFile {
  readonly threadId: string;
  readonly directoryName: string;
  readonly entryName: string;
}

/**
 * 历史目录只通过路径定向查询读取，不能退化为加载 Tenant 全部 Resource 后在内存中过滤。
 * `undefined` 表示当前 Tenant 不具备历史目录能力，空数组表示能力存在但目录为空。
 */
export interface HistoryFilesystemCatalog {
  listRecentDirectories(input: {
    readonly tenantId: TenantId;
  }): Promise<readonly HistoryFilesystemDirectory[] | undefined>;
  listThreadIds(input: { readonly tenantId: TenantId }): Promise<readonly string[] | undefined>;
  resolveDirectory(input: {
    readonly tenantId: TenantId;
    readonly directoryName: string;
  }): Promise<HistoryFilesystemDirectory | undefined>;
  listThreadFiles(input: {
    readonly tenantId: TenantId;
    readonly threadId: string;
  }): Promise<readonly HistoryFilesystemFile[] | undefined>;
  resolveHistoryFile(input: {
    readonly tenantId: TenantId;
    readonly directoryName: string;
    readonly entryName: string;
  }): Promise<HistoryFilesystemFile | undefined>;
  resolveThreadFile(input: {
    readonly tenantId: TenantId;
    readonly threadId: string;
    readonly entryName: string;
  }): Promise<HistoryFilesystemFile | undefined>;
}

export interface ResourceFilesystemCatalog {
  list(input: {
    readonly tenantId: TenantId;
    readonly resourceId?: ResourceId;
  }): Promise<readonly ResourceFilesystemFile[]>;
  resolve(input: {
    readonly tenantId: TenantId;
    readonly resourceId: ResourceId;
    readonly versionId: ResourceVersionId;
  }): Promise<ResourceFilesystemFile | undefined>;
}

/** Agent 的当前对话资源不能回退到同租户全量资源查询。 */
export interface CurrentThreadResourceFile extends ResourceFilesystemFile {
  readonly historyEntryName?: string;
}

export interface CurrentThreadResourceFilesystemCatalog {
  listCurrentThreadFiles(input: {
    readonly tenantId: TenantId;
    readonly threadId: string;
  }): Promise<readonly CurrentThreadResourceFile[]>;
  resolveCurrentThreadFile(
    input: ResourceAttachmentReference & {
      readonly tenantId: TenantId;
      readonly threadId: string;
    },
  ): Promise<ResourceFilesystemFile | undefined>;
}

export interface ThreadAttachmentFilesystemCatalog {
  resolveThreadAttachment(input: {
    readonly context: TrustedResourceContext;
    readonly threadId: string;
    readonly resourceId: ResourceId;
    readonly versionId: ResourceVersionId;
  }): Promise<ResourceFilesystemFile | undefined>;
}

export interface ResourceAttachmentResolverPort {
  resolve(input: {
    readonly context: TrustedResourceContext;
    readonly attachments: readonly ResourceAttachmentReference[];
  }): Promise<readonly ResourceAttachment[]>;
}

export class ResourceAttachmentResolver implements ResourceAttachmentResolverPort {
  constructor(private readonly catalog: ResourceCatalog) {}

  async resolve(input: {
    readonly context: TrustedResourceContext;
    readonly attachments: readonly ResourceAttachmentReference[];
  }): Promise<readonly ResourceAttachment[]> {
    resourceInvariant(
      input.attachments.length <= MAX_ATTACHMENTS_PER_INPUT,
      "INVALID_REQUEST",
      `每条消息最多上传 ${MAX_ATTACHMENTS_PER_INPUT} 个文件`,
    );
    const seen = new Set<string>();
    const resolved: ResourceAttachment[] = [];
    for (const attachment of input.attachments) {
      const identity = `${attachment.resourceId}\0${attachment.versionId}`;
      resourceInvariant(!seen.has(identity), "INVALID_REQUEST", "消息附件不能重复");
      seen.add(identity);
      const found = await this.catalog.resolveVersion({
        context: input.context,
        resourceId: attachment.resourceId,
        versionId: attachment.versionId,
      });
      if (found.status === "not_found") {
        throw new ResourceServiceError("NOT_FOUND", "附件不存在或不属于当前用户");
      }
      resolved.push(
        Object.freeze({
          resourceId: found.resource.id,
          versionId: found.version.id,
          name: found.resource.name,
          path: resourceFilesystemPath(found.resource.id, found.version.id, found.resource.name),
          mediaType: found.version.mediaType,
          sizeBytes: found.version.sizeBytes,
        }),
      );
    }
    return Object.freeze(resolved);
  }
}

/**
 * 附件事实只追加到最新 user turn；调用方不得把返回文本拼入 system/developer prompt。
 * 标题、段定位与 `文件地址` 解析统一在 `@hoox/protocol/attachment-facts`；此处只负责写入与资源语义。
 * JSON 字符串化文件名，避免文件名中的换行或 Markdown 被误解释成额外指令。
 */
export function appendAttachmentsToLatestUserPrompt(
  prompt: string,
  attachments: readonly ResourceAttachment[],
): string {
  if (attachments.length === 0) return prompt;
  const facts = attachments.map((attachment) =>
    JSON.stringify({ 文件名: attachment.name, 文件地址: attachment.path }),
  );
  const prefix = prompt.trim().length === 0 ? "请处理本轮提供的文件。" : prompt;
  return `${prefix}${ATTACHMENT_FACT_MARKER}${facts.map((fact) => `- ${fact}`).join("\n")}`;
}

/** 从 Runtime 追加的文件事实恢复不可变 Resource 引用；宽松解析，非法或重复行直接忽略。 */
export function attachmentReferencesFromUserPrompt(
  prompt: string,
): readonly ResourceAttachmentReference[] {
  const section = parseAttachmentFactSection(prompt, LENIENT_ATTACHMENT_FACTS);
  if (section === undefined) return Object.freeze([]);
  const references: ResourceAttachmentReference[] = [];
  const seen = new Set<string>();
  for (const fact of section.facts) {
    const identity = `${fact.resourceId}\0${fact.versionId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    references.push({
      resourceId: fact.resourceId as ResourceId,
      versionId: fact.versionId as ResourceVersionId,
    });
  }
  return Object.freeze(references);
}

/** API 对话投影隐藏 Runtime 追加的附件事实，模型侧持久历史仍保留完整最新 user turn。 */
export function stripAttachmentsFromUserFacingPrompt(prompt: string): string {
  const section = parseAttachmentFactSection(prompt, LENIENT_ATTACHMENT_FACTS);
  return section === undefined ? prompt : prompt.slice(0, section.start);
}

export function resourceFilesystemPath(
  resourceId: ResourceId,
  versionId: ResourceVersionId,
  name: string,
): string {
  return `${RESOURCE_FILESYSTEM_ROOT}/${resourceId}/${versionId}/${resourceFilesystemFileName(name)}`;
}

export function resourceFilesystemFileName(name: string): string {
  const normalized = name.normalize("NFKC").trim();
  let safe = normalized
    .replace(/[\\/]/gu, "_")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "_")
    .replace(/[. ]+$/gu, "");
  if (safe === "" || safe === "." || safe === "..") safe = "file";
  const points = [...safe];
  while (Buffer.byteLength(points.join(""), "utf8") > 180) points.pop();
  const bounded = points.join("").replace(/[. ]+$/gu, "");
  return bounded.length === 0 ? "file" : bounded;
}

const historyTimestampFormatter = new Map<string, Intl.DateTimeFormat>();

export function historyFilesystemTimestamp(value: string | Date, timeZone: string): string {
  const date = value instanceof Date ? value : new Date(value);
  resourceInvariant(!Number.isNaN(date.valueOf()), "INVALID_REQUEST", "历史文件时间无效");
  let formatter = historyTimestampFormatter.get(timeZone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      throw new ResourceServiceError("INVALID_REQUEST", "历史目录时区无效");
    }
    historyTimestampFormatter.set(timeZone, formatter);
  }
  const values = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const required = ["year", "month", "day", "hour", "minute", "second"] as const;
  resourceInvariant(
    required.every((part) => /^\d{2,4}$/u.test(values.get(part) ?? "")),
    "INVALID_REQUEST",
    "历史文件时间格式化失败",
  );
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}_${values.get("hour")}-${values.get("minute")}-${values.get("second")}`;
}

export function historyFilesystemDirectoryName(input: { readonly title: string }): string {
  return resourceFilesystemFileName(input.title);
}

export function historyFilesystemEntryName(input: { readonly name: string }): string {
  return resourceFilesystemFileName(input.name);
}

export function historyFilesystemCollisionName(baseName: string, ordinal: number): string {
  resourceInvariant(
    Number.isSafeInteger(ordinal) && ordinal >= 1,
    "INVALID_REQUEST",
    "历史目录冲突序号无效",
  );
  return ordinal === 1 ? baseName : `${baseName}-${ordinal}`;
}

export function historyFilesystemEntryCollisionName(baseName: string, ordinal: number): string {
  resourceInvariant(
    Number.isSafeInteger(ordinal) && ordinal >= 1,
    "INVALID_REQUEST",
    "历史文件冲突序号无效",
  );
  if (ordinal === 1) return baseName;
  const dot = baseName.lastIndexOf(".");
  return dot > 0
    ? `${baseName.slice(0, dot)}-${ordinal}${baseName.slice(dot)}`
    : `${baseName}-${ordinal}`;
}
export interface SandboxResourceFilesystemCapability {
  readonly tenantId: TenantId;
  readonly sandboxId: string;
  readonly expiresAt: number;
}

/** 只供 Cubelet 宿主机 Volume 插件持有；不会进入 Sandbox 或模型上下文。 */
export interface HostVolumeResourceFilesystemCapability {
  readonly kind: "host_volume";
  readonly tenantId: TenantId;
}

export interface ScopedResourceVolumeAccess {
  readonly tenantId: TenantId;
  readonly threadId: string;
  readonly cloudDrive: boolean;
  readonly historyEnabled: boolean;
  /** 未定义表示市场开放，否则仅这些 Agent 快照中的精确版本可见。 */
  readonly agentSkillPackages?: readonly (readonly [string, string])[];
}

export const SCOPED_RESOURCE_VOLUME_NAME_PATTERN = /^rfs3-[0-9a-f]{64}$/u;
export const E2B_RESOURCE_GRANT_NAME_PATTERN = /^rfs4-[0-9a-f]{64}$/u;
const E2B_RESOURCE_GRANT_TTL_MS = 120_000;

export type ResourceFilesystemCapability =
  | SandboxResourceFilesystemCapability
  | HostVolumeResourceFilesystemCapability
  | { readonly kind: "scoped_host_volume"; readonly name: string }
  | { readonly kind: "e2b_egress"; readonly name: string; readonly expiresAt: number };

export interface ResourceFilesystemCapabilityCodec {
  issue(input: {
    readonly tenantId: TenantId;
    readonly sandboxId: string;
    readonly ttlSeconds: number;
  }): string;
  issueHostVolume(input: { readonly tenantId: TenantId }): string;
  issueScopedHostVolume(input: { readonly name: string }): string;
  issueE2BEgress(input: { readonly name: string }): string;
  verify(token: string): ResourceFilesystemCapability | undefined;
}

interface CapabilityPayload {
  readonly v: 1;
  readonly tenantId: string;
  readonly sandboxId: string;
  readonly expiresAt: number;
}

interface HostVolumeCapabilityPayload {
  readonly v: 2;
  readonly tenantId: string;
}

const CAPABILITY_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const SANDBOX_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;

export function createResourceFilesystemCapabilityCodec(input: {
  readonly secret: string | Uint8Array;
  readonly egressSecret?: string | Uint8Array;
  readonly now?: () => number;
}): ResourceFilesystemCapabilityCodec {
  const secret = capabilityKey(input.secret);
  const egressSecret =
    input.egressSecret === undefined ? undefined : capabilityKey(input.egressSecret);
  // Cube 已将卷签名密钥交给宿主插件，E2B 的签名域必须独立。
  resourceInvariant(
    egressSecret === undefined || !bytesEqualConstantTime(secret, egressSecret),
    "INVALID_REQUEST",
    "E2B ResourceFS 签名密钥必须独立",
  );
  const now = input.now ?? Date.now;
  const sign = (body: string, key = secret) => createHmac("sha256", key).update(body).digest();
  const codec: ResourceFilesystemCapabilityCodec = {
    issue(request: {
      readonly tenantId: TenantId;
      readonly sandboxId: string;
      readonly ttlSeconds: number;
    }) {
      resourceInvariant(ID_PATTERN.test(request.tenantId), "INVALID_REQUEST", "Tenant ID 无效");
      resourceInvariant(
        SANDBOX_ID_PATTERN.test(request.sandboxId),
        "INVALID_REQUEST",
        "Sandbox ID 无效",
      );
      resourceInvariant(
        Number.isSafeInteger(request.ttlSeconds) &&
          request.ttlSeconds >= 1 &&
          request.ttlSeconds <= 86_400,
        "INVALID_REQUEST",
        "Resource 文件系统 capability TTL 无效",
      );
      const payload: CapabilityPayload = {
        v: 1,
        tenantId: request.tenantId,
        sandboxId: request.sandboxId,
        expiresAt: now() + request.ttlSeconds * 1_000,
      };
      const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      // Capability 签名覆盖令牌中的字节，而非解析后的字段。
      return `${body}.${sign(body).toString("base64url")}`;
    },
    issueHostVolume(request: { readonly tenantId: TenantId }) {
      resourceInvariant(ID_PATTERN.test(request.tenantId), "INVALID_REQUEST", "Tenant ID 无效");
      const payload: HostVolumeCapabilityPayload = { v: 2, tenantId: request.tenantId };
      const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      return `${body}.${sign(body).toString("base64url")}`;
    },
    issueScopedHostVolume({ name }: { readonly name: string }) {
      resourceInvariant(
        SCOPED_RESOURCE_VOLUME_NAME_PATTERN.test(name),
        "INVALID_REQUEST",
        "Resource 卷名无效",
      );
      const body = Buffer.from(JSON.stringify({ v: 3, name }), "utf8").toString("base64url");
      return `${body}.${sign(body).toString("base64url")}`;
    },
    issueE2BEgress({ name }) {
      resourceInvariant(egressSecret !== undefined, "INVALID_REQUEST", "E2B ResourceFS 签名未配置");
      resourceInvariant(
        E2B_RESOURCE_GRANT_NAME_PATTERN.test(name),
        "INVALID_REQUEST",
        "E2B ResourceFS 授权名无效",
      );
      const body = Buffer.from(
        canonicalJson({ v: 4, name, expiresAt: now() + E2B_RESOURCE_GRANT_TTL_MS }),
        "utf8",
      ).toString("base64url");
      return `${body}.${sign(body, egressSecret).toString("base64url")}`;
    },
    verify(token: string) {
      if (token.length > 2_048 || !CAPABILITY_PATTERN.test(token)) return undefined;
      const [body, rawSignature] = token.split(".");
      if (body === undefined || rawSignature === undefined) return undefined;
      let signature: Buffer;
      let payload: unknown;
      try {
        signature = Buffer.from(rawSignature, "base64url");
        payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      } catch {
        return undefined;
      }
      const record =
        typeof payload === "object" && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : undefined;
      const key = record?.v === 4 ? egressSecret : secret;
      if (key === undefined || !bytesEqualConstantTime(signature, sign(body, key))) {
        return undefined;
      }
      if (isCapabilityPayload(payload)) {
        if (payload.expiresAt <= now()) return undefined;
        return Object.freeze({
          tenantId: payload.tenantId as TenantId,
          sandboxId: payload.sandboxId,
          expiresAt: payload.expiresAt,
        });
      }
      if (record !== undefined) {
        if (
          Object.keys(record).length === 2 &&
          record.v === 3 &&
          typeof record.name === "string" &&
          SCOPED_RESOURCE_VOLUME_NAME_PATTERN.test(record.name)
        ) {
          return Object.freeze({ kind: "scoped_host_volume" as const, name: record.name });
        }
        if (
          Object.keys(record).length === 3 &&
          record.v === 4 &&
          typeof record.name === "string" &&
          E2B_RESOURCE_GRANT_NAME_PATTERN.test(record.name) &&
          typeof record.expiresAt === "number" &&
          Number.isSafeInteger(record.expiresAt) &&
          record.expiresAt > now()
        ) {
          return Object.freeze({
            kind: "e2b_egress" as const,
            name: record.name,
            expiresAt: record.expiresAt,
          });
        }
      }
      if (!isHostVolumeCapabilityPayload(payload)) return undefined;
      return Object.freeze({
        kind: "host_volume" as const,
        tenantId: payload.tenantId as TenantId,
      });
    },
  };
  return Object.freeze(codec);
}

function capabilityKey(value: string | Uint8Array): Uint8Array {
  const key = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  resourceInvariant(
    key.byteLength >= 32 && key.byteLength <= 256,
    "INVALID_REQUEST",
    "Resource 文件系统签名密钥长度无效",
  );
  return key;
}

function isHostVolumeCapabilityPayload(value: unknown): value is HostVolumeCapabilityPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    record.v === 2 &&
    typeof record.tenantId === "string" &&
    ID_PATTERN.test(record.tenantId)
  );
}

function isCapabilityPayload(value: unknown): value is CapabilityPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 4 &&
    record.v === 1 &&
    typeof record.tenantId === "string" &&
    ID_PATTERN.test(record.tenantId) &&
    typeof record.sandboxId === "string" &&
    SANDBOX_ID_PATTERN.test(record.sandboxId) &&
    typeof record.expiresAt === "number" &&
    Number.isSafeInteger(record.expiresAt)
  );
}
