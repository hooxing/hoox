import { safeDownloadName } from "@hoox/artifact";
import { resourceId, resourceVersionId, type TenantId } from "@hoox/domain";
import type { BlobStore } from "@hoox/persistence/blob";
import {
  ErrorEnvelopeSchema,
  MAX_RESOURCE_UPLOAD_BYTES,
  type ResourceDownloadPath,
  ResourceDownloadPathSchema,
  ResourceDownloadSuccessEnvelopeSchema,
  type ThreadAttachmentPreviewPath,
  ThreadAttachmentPreviewPathSchema,
  UploadedResourceSuccessEnvelopeSchema,
} from "@hoox/protocol";
import type {
  ResourceFilesystemCatalog,
  ResourceFilesystemFile,
  ThreadAttachmentFilesystemCatalog,
} from "@hoox/resource";
import {
  assertResourceName,
  normalizeUploadMediaType,
  ResourceServiceError,
  type ResourceUploadPort,
} from "@hoox/resource";
import type { FastifyInstance } from "fastify";
import type { ApiDependencies } from "../dependencies.js";
import { isInlineBinaryPreviewMediaType, validateFileDeliveryUrl } from "../file-delivery.js";
import { requireIdempotencyKey, singleHeader, success } from "../http.js";
import type { AuthenticateRequest } from "../request-auth.js";
import { ApiFailure } from "../service.js";

export function registerResourceUploadRoutes(
  app: FastifyInstance,
  resourceUploads: ResourceUploadPort | undefined,
  authenticate: AuthenticateRequest,
  downloads?: Pick<ApiDependencies, "downloadBlobsByHost"> &
    Readonly<{
      resolveCloudDownload?: ResourceFilesystemCatalog["resolve"];
      threadAttachments?: ThreadAttachmentFilesystemCatalog;
      blobs: BlobStore;
    }>,
): void {
  if (resourceUploads !== undefined) {
    app.post<{ Body: Buffer }>(
      "/v1/resources/uploads",
      {
        bodyLimit: MAX_RESOURCE_UPLOAD_BYTES,
        onRequest: async (request, reply) => {
          // 在正文解析前拒绝已知超限的请求；连接上可能仍有未发送的正文，不能复用。
          if (Number(request.headers["content-length"]) > MAX_RESOURCE_UPLOAD_BYTES) {
            void reply.header("Connection", "close");
            throw new ApiFailure("payload_too_large");
          }
          const contentType = request.headers["content-type"];
          if (contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/octet-stream") {
            void reply.header("Connection", "close");
            throw new ApiFailure(
              "unsupported_media_type",
              "请使用 Content-Type: application/octet-stream",
            );
          }
        },
        schema: {
          response: {
            200: UploadedResourceSuccessEnvelopeSchema,
            400: ErrorEnvelopeSchema,
            401: ErrorEnvelopeSchema,
            403: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            409: ErrorEnvelopeSchema,
            413: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        const auth = await authenticate(request, "runs:create");
        const name = decodeUploadFileName(singleHeader(request, "X-File-Name"));
        const mediaType = uploadMediaType(singleHeader(request, "X-File-Media-Type"));
        try {
          const uploaded = await resourceUploads.upload({
            context: auth.scope,
            idempotencyKey: requireIdempotencyKey(request),
            name,
            mediaType,
            body: new Uint8Array(request.body),
          });
          return success(request, uploaded);
        } catch (error) {
          if (error instanceof ResourceServiceError && error.code === "CONFLICT") {
            throw new ApiFailure("idempotency_conflict");
          }
          throw error;
        }
      },
    );
  }
  if (downloads !== undefined) {
    const resolveCloudDownload = downloads.resolveCloudDownload;
    if (resolveCloudDownload !== undefined)
      app.get<{ Params: ResourceDownloadPath }>(
        "/v1/resources/:resourceId/versions/:versionId/download",
        {
          schema: {
            params: ResourceDownloadPathSchema,
            response: {
              200: ResourceDownloadSuccessEnvelopeSchema,
              400: ErrorEnvelopeSchema,
              401: ErrorEnvelopeSchema,
              403: ErrorEnvelopeSchema,
              404: ErrorEnvelopeSchema,
              500: ErrorEnvelopeSchema,
              503: ErrorEnvelopeSchema,
            },
          },
        },
        async (request, reply) => {
          void reply.header("cache-control", "private, no-store");
          void reply.header("pragma", "no-cache");
          void reply.header("x-content-type-options", "nosniff");
          const auth = await authenticate(request, "runs:read");
          const identity = {
            tenantId: auth.scope.tenantId,
            resourceId: resourceId(request.params.resourceId),
            versionId: resourceVersionId(request.params.versionId),
          };
          const delivery = await resolveDelivery(
            downloads.downloadBlobsByHost?.(request.headers.host) ?? downloads.blobs,
            identity.tenantId,
            "artifact-download",
            () => resolveCloudDownload(identity),
          );
          return success(request, delivery);
        },
      );
    const threadAttachments = downloads.threadAttachments;
    if (threadAttachments !== undefined) {
      for (const [suffix, disposition] of [
        ["preview", "inline-preview"],
        ["download", "artifact-download"],
      ] as const) {
        app.get<{ Params: ThreadAttachmentPreviewPath }>(
          `/v1/threads/:threadId/attachments/:resourceId/versions/:versionId/${suffix}`,
          {
            schema: {
              params: ThreadAttachmentPreviewPathSchema,
              response: {
                200: ResourceDownloadSuccessEnvelopeSchema,
                400: ErrorEnvelopeSchema,
                401: ErrorEnvelopeSchema,
                403: ErrorEnvelopeSchema,
                404: ErrorEnvelopeSchema,
                ...(suffix === "preview" ? { 422: ErrorEnvelopeSchema } : {}),
                500: ErrorEnvelopeSchema,
                503: ErrorEnvelopeSchema,
              },
            },
          },
          async (request, reply) => {
            void reply.header("cache-control", "private, no-store");
            void reply.header("pragma", "no-cache");
            void reply.header("x-content-type-options", "nosniff");
            const auth = await authenticate(request, "runs:read");
            const lookup = {
              context: auth.scope,
              threadId: request.params.threadId,
              resourceId: resourceId(request.params.resourceId),
              versionId: resourceVersionId(request.params.versionId),
            };
            const delivery = await resolveDelivery(
              downloads.downloadBlobsByHost?.(request.headers.host) ?? downloads.blobs,
              auth.scope.tenantId,
              disposition,
              () => threadAttachments.resolveThreadAttachment(lookup),
            );
            return success(request, delivery);
          },
        );
      }
    }
  }
}

async function resolveDelivery(
  blobs: BlobStore,
  tenantId: TenantId,
  delivery: "inline-preview" | "artifact-download",
  resolve: () => Promise<ResourceFilesystemFile | undefined>,
) {
  const file = await resolve();
  if (file === undefined || file.object.tenantId !== tenantId) throw new ApiFailure("not_found");
  if (delivery === "inline-preview" && !isInlineBinaryPreviewMediaType(file.mediaType)) {
    throw new ApiFailure("invalid_state");
  }
  const ttlSeconds = 300;
  const url = await blobs.presignDownload({
    scope: { tenantId },
    blob: { kind: "stable", ...file.object },
    ttlSeconds,
    responseMediaType: file.mediaType,
    delivery,
    ...(delivery === "artifact-download"
      ? { downloadName: safeDownloadName(file.name, file.resourceId) }
      : {}),
  });
  const confirmed = await resolve();
  if (confirmed === undefined || !sameResourceFile(file, confirmed)) {
    throw new ApiFailure("not_found");
  }
  return {
    resourceId: file.resourceId,
    versionId: file.versionId,
    name: file.name,
    mediaType: file.mediaType,
    sizeBytes: file.sizeBytes,
    url: validateFileDeliveryUrl(url),
    expiresInSeconds: ttlSeconds,
  };
}

function sameResourceFile(left: ResourceFilesystemFile, right: ResourceFilesystemFile): boolean {
  return (
    left.resourceId === right.resourceId &&
    left.versionId === right.versionId &&
    left.name === right.name &&
    left.path === right.path &&
    left.mediaType === right.mediaType &&
    left.sizeBytes === right.sizeBytes &&
    left.object.tenantId === right.object.tenantId &&
    left.object.purpose === right.object.purpose &&
    left.object.sha256 === right.object.sha256 &&
    left.object.size === right.object.size &&
    left.object.mediaType === right.object.mediaType &&
    left.object.incarnationId === right.object.incarnationId &&
    left.object.physicalObjectKey === right.object.physicalObjectKey
  );
}

function decodeUploadFileName(value: string | undefined): string {
  if (value === undefined) throw new ApiFailure("bad_request", "请提供 X-File-Name 请求头");
  if (value.length <= 1_024) {
    try {
      return assertResourceName(decodeURIComponent(value));
    } catch (error) {
      if (!(error instanceof URIError || error instanceof ResourceServiceError)) throw error;
    }
  }
  throw new ApiFailure("bad_request", "X-File-Name 请求头无效；请提供有效的 URL 编码文件名");
}

function uploadMediaType(value: string | undefined): string {
  try {
    return normalizeUploadMediaType(value ?? "application/octet-stream");
  } catch (error) {
    if (!(error instanceof ResourceServiceError)) throw error;
    throw new ApiFailure("bad_request", "X-File-Media-Type 请求头无效；请使用 type/subtype 格式");
  }
}
