import { userId, type UserId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import {
  isSkillPortOutcomeUnknown,
  SkillServiceError,
  type SkillPublicationService,
} from "@hoox/skill";
import { authorizationHeader, InvalidRequestHeaderError } from "@hoox/process-runtime";
import {
  createSuccessEnvelope,
  createErrorEnvelope,
  ErrorEnvelopeSchema,
  IdSchema,
  SkillPlatformRoleSchema,
  type PublicFailure,
} from "@hoox/protocol";
import { Type, type Static } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AdminControlApiFailure } from "./admin-control-api-failure.js";

const strict = { additionalProperties: false } as const;
const NamespaceParams = Type.Object(
  { namespace: Type.String({ minLength: 1, maxLength: 63 }) },
  strict,
);
const PublisherParams = Type.Object(
  { namespace: Type.String({ minLength: 1, maxLength: 63 }), userId: IdSchema },
  strict,
);
const CreateNamespaceBody = Type.Object(
  { namespace: Type.String({ minLength: 1, maxLength: 63 }) },
  strict,
);
const GrantPublisherBody = Type.Object({ userId: IdSchema }, strict);
const NamespaceList = Type.Array(
  Type.Object(
    {
      namespace: Type.String(),
      createdBy: IdSchema,
      createdAt: Type.String(),
      publishers: Type.Array(
        Type.Object(
          {
            userId: IdSchema,
            displayName: Type.Optional(Type.String()),
            grantedBy: IdSchema,
            grantedAt: Type.String(),
          },
          strict,
        ),
      ),
    },
    strict,
  ),
);

export function registerSkillNamespaceRoutes(
  app: FastifyInstance,
  input: {
    readonly auth: AuthContextResolver;
    readonly publications: Pick<
      SkillPublicationService,
      | "publicationAccess"
      | "listNamespaces"
      | "createNamespace"
      | "grantNamespace"
      | "revokeNamespace"
    >;
    readonly names?: {
      resolveDisplayNames?(
        actorUserId: string,
        userIds: readonly string[],
      ): Promise<ReadonlyMap<string, string>>;
    };
  },
): void {
  void app.register(async (routes) => {
    routes.setErrorHandler(async (error, request, reply) => {
      if (error instanceof AdminControlApiFailure) throw error;
      const outcomeUnknown = isSkillPortOutcomeUnknown(error);
      const status = outcomeUnknown ? 500 : routeStatus(error);
      // 只记录状态码与请求编号，不记录请求体、用户 ID 或底层依赖的错误文本。
      request.log.warn({ requestId: request.id, status }, "Skill 命名空间管理请求失败");
      await reply.status(status).send(
        createErrorEnvelope(String(request.id), {
          kind: outcomeUnknown ? "transaction_outcome_unknown" : failureKind(status),
        }),
      );
    });
    routes.get(
      "/v1/admin/control/skill-publication-access",
      {
        schema: {
          response: {
            200: Type.Object(
              {
                version: Type.Literal("v1"),
                requestId: Type.String(),
                data: Type.Object(
                  { role: SkillPlatformRoleSchema, namespaces: Type.Array(Type.String()) },
                  strict,
                ),
              },
              strict,
            ),
            401: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) =>
        wrap(request, await input.publications.publicationAccess(await actor(request, input.auth))),
    );
    routes.get(
      "/v1/admin/control/skill-namespaces",
      {
        schema: {
          response: {
            200: Type.Object(
              { version: Type.Literal("v1"), requestId: Type.String(), data: NamespaceList },
              strict,
            ),
            401: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        const actorUserId = await actor(request, input.auth);
        const namespaces = await input.publications.listNamespaces(actorUserId);
        const names = await input.names?.resolveDisplayNames?.(actorUserId, [
          ...new Set(namespaces.flatMap((item) => item.publishers.map(({ userId }) => userId))),
        ]);
        return wrap(
          request,
          namespaces.map((item) => ({
            ...item,
            publishers: item.publishers.map((publisher) => {
              const displayName = names?.get(publisher.userId);
              return displayName === undefined ? publisher : { ...publisher, displayName };
            }),
          })),
        );
      },
    );
    routes.post<{ Body: { namespace: string } }>(
      "/v1/admin/control/skill-namespaces",
      {
        schema: {
          body: CreateNamespaceBody,
          response: {
            200: Type.Unknown(),
            400: ErrorEnvelopeSchema,
            401: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            409: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        const actorUserId = await actor(request, input.auth);
        await input.publications.createNamespace(actorUserId, request.body.namespace);
        return wrap(request, { namespace: request.body.namespace });
      },
    );
    routes.post<{ Params: Static<typeof NamespaceParams>; Body: { userId: string } }>(
      "/v1/admin/control/skill-namespaces/:namespace/publishers",
      {
        schema: {
          params: NamespaceParams,
          body: GrantPublisherBody,
          response: {
            200: Type.Unknown(),
            400: ErrorEnvelopeSchema,
            401: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            409: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        await input.publications.grantNamespace(
          await actor(request, input.auth),
          request.params.namespace,
          userId(request.body.userId),
        );
        return wrap(request, { granted: true });
      },
    );
    routes.delete<{ Params: Static<typeof PublisherParams> }>(
      "/v1/admin/control/skill-namespaces/:namespace/publishers/:userId",
      {
        schema: {
          params: PublisherParams,
          response: {
            200: Type.Unknown(),
            401: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            409: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
            415: ErrorEnvelopeSchema,
          },
        },
      },
      async (request) => {
        await input.publications.revokeNamespace(
          await actor(request, input.auth),
          request.params.namespace,
          userId(request.params.userId),
        );
        return wrap(request, { revoked: true });
      },
    );
  });
}

async function actor(request: FastifyRequest, auth: AuthContextResolver): Promise<UserId> {
  let authorization: string | undefined;
  try {
    authorization = authorizationHeader(request);
  } catch (error) {
    if (error instanceof InvalidRequestHeaderError) throw new NamespaceRouteFailure(400);
    throw error;
  }
  if (typeof authorization !== "string") throw new NamespaceRouteFailure(401);
  const principal = await auth.resolve({ authorization, requestId: String(request.id) });
  if (principal === undefined) throw new NamespaceRouteFailure(401);
  return principal.userId;
}

function wrap<T>(request: FastifyRequest, data: T) {
  return createSuccessEnvelope(String(request.id), data);
}

class NamespaceRouteFailure extends Error {
  constructor(readonly status: number) {
    super("Skill 命名空间请求失败");
  }
}

// Fastify 的参数校验、JSON 解析与正文过大错误都属于客户端输入问题，统一返回 400。
// Content-Length 与声明不一致同属请求格式错误；不支持的媒体类型单独映射为 415。
const fastifyRequestErrorCodes = new Set([
  "FST_ERR_CTP_INVALID_JSON_BODY",
  "FST_ERR_CTP_EMPTY_JSON_BODY",
  "FST_ERR_CTP_BODY_TOO_LARGE",
  "FST_ERR_CTP_INVALID_CONTENT_LENGTH",
]);

function routeStatus(error: unknown): number {
  if (error instanceof NamespaceRouteFailure) return error.status;
  if (error instanceof SkillServiceError) {
    switch (error.code) {
      // LIMIT_EXCEEDED 只由 Skill 安装路径产生，命名空间管理路径不会抛出，故不在此映射。
      case "INVALID_REQUEST":
        return 400;
      case "NOT_FOUND":
        return 404;
      case "CONFLICT":
        return 409;
      case "DEPENDENCY_UNAVAILABLE":
        return 503;
    }
  }
  if (isUnsupportedMediaTypeError(error)) return 415;
  if (isFastifyRequestError(error)) return 400;
  return 500;
}

function isUnsupportedMediaTypeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
  );
}

function isFastifyRequestError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const shape = error as { readonly validation?: unknown; readonly code?: unknown };
  return (
    Array.isArray(shape.validation) ||
    (typeof shape.code === "string" && fastifyRequestErrorCodes.has(shape.code))
  );
}

function failureKind(status: number): PublicFailure["kind"] {
  switch (status) {
    case 400:
      return "bad_request";
    case 401:
      return "unauthorized";
    case 404:
      return "not_found";
    case 415:
      return "unsupported_media_type";
    case 409:
      return "conflict";
    case 503:
      return "dependency_unavailable";
    default:
      return "internal";
  }
}
