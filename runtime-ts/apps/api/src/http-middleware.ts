import { BlobStoreError } from "@hoox/persistence/blob";
import {
  PersistenceError,
  TransactionCommitUnknownError,
  UserAppFeatureDisabledError,
} from "@hoox/persistence/postgres";
import { createErrorEnvelope, type ErrorEnvelope } from "@hoox/protocol";
import { ResourceServiceError } from "@hoox/resource";
import { SkillServiceError } from "@hoox/skill";
import type { FastifyError, FastifyInstance, FastifySchemaValidationError } from "fastify";
import { requestId } from "./http.js";
import { ResourceFilesystemHttpError } from "./resource-filesystem-http.js";
import { ApiFailure, type ApiFailureKind } from "./service.js";

export function registerHttpMiddleware(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply) => {
    void reply.header("x-request-id", requestId(request));
  });
  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        requestId: requestId(request),
        method: request.method,
        route: request.routeOptions.url,
        statusCode: reply.statusCode,
        responseTimeMs: reply.elapsedTime,
      },
      "HTTP 请求完成",
    );
  });

  app.setErrorHandler((error, request, reply) => {
    let kind: ApiFailureKind;
    let envelope: ErrorEnvelope | undefined;
    let message: string | undefined;
    const fastify =
      typeof error === "object" && error !== null ? (error as Partial<FastifyError>) : {};
    if (fastify.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      kind = "payload_too_large";
    } else if (Array.isArray(fastify.validation)) {
      kind = "bad_request";
      message = validationMessage(fastify.validation[0], fastify.validationContext);
    } else if (
      fastify.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
      fastify.code === "FST_ERR_CTP_EMPTY_JSON_BODY"
    ) {
      kind = "bad_request";
      message = "请提供有效且非空的 JSON 请求正文";
    } else if (fastify.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      kind = "unsupported_media_type";
      if (request.routeOptions.schema?.body !== undefined) {
        message = "请使用 Content-Type: application/json";
      }
    } else if (fastify.code === "FST_ERR_HANDLER_TIMEOUT") {
      kind = "dependency_unavailable";
    } else if (error instanceof ResourceFilesystemHttpError) {
      void reply.status(error.statusCode).send();
      return;
    } else if (error instanceof ResourceServiceError) {
      kind = resourceFailure(error);
    } else if (error instanceof SkillServiceError) {
      kind = skillFailure(error);
    } else if (error instanceof UserAppFeatureDisabledError) {
      kind = "feature_disabled";
    } else if (error instanceof ApiFailure) {
      kind = error.kind;
      message = error.publicMessage;
    } else if (
      error instanceof TransactionCommitUnknownError ||
      (error instanceof Error && error.name === "TransactionCommitUnknownError")
    ) {
      kind = "internal";
      envelope = createErrorEnvelope(requestId(request), { kind: "transaction_outcome_unknown" });
    } else if (error instanceof PersistenceError) {
      kind = persistenceFailure(error);
      if (error.code === "OUTCOME_UNKNOWN") {
        kind = "internal";
        envelope = createErrorEnvelope(requestId(request), { kind: "transaction_outcome_unknown" });
      }
      if (error.code === "AGENT_REVISION_UNAVAILABLE") {
        envelope = createErrorEnvelope(requestId(request), { kind: "agent_revision_unavailable" });
      }
    } else if (error instanceof BlobStoreError) {
      // 对象已经通过业务授权后，签名、完整性或 provider 失败都是依赖异常，不能泄漏内部对象状态。
      kind = "dependency_unavailable";
    } else {
      kind = "internal";
    }
    // 不记录异常消息、请求体或 Header，避免驱动细节和凭据进入日志。
    request.log.warn(
      { requestId: requestId(request), route: request.routeOptions.url, failure: kind },
      "HTTP 请求失败",
    );
    const baseBody = envelope ?? errorEnvelope(requestId(request), kind);
    if (kind === "payload_too_large") {
      const limit = request.routeOptions.bodyLimit;
      message = `请求正文不能超过 ${limit % (1024 * 1024) === 0 ? `${limit / (1024 * 1024)} MiB` : `${limit} 字节`}`;
    }
    const body =
      message === undefined ? baseBody : { ...baseBody, error: { ...baseBody.error, message } };
    if (kind === "payload_too_large") {
      void reply.status(413).type("application/json; charset=utf-8").send(JSON.stringify(body));
      return;
    }
    void reply.status(statusByFailure[kind]).send(body);
  });
  app.setNotFoundHandler((request, reply) => {
    void reply.status(404).send(errorEnvelope(requestId(request), "not_found"));
  });
}

const validationLocations: Readonly<Record<string, string>> = {
  body: "请求正文",
  params: "路径参数",
  querystring: "查询参数",
  headers: "请求头",
};

function validationMessage(
  error: FastifySchemaValidationError | undefined,
  context: string | undefined,
): string {
  const location = validationLocations[context ?? ""] ?? "请求参数";
  if (error === undefined) return `${location}无效`;
  // 只从服务端 Schema 取字段名，不回显 instancePath、附加属性名或请求值。
  const path = Array.from(
    error.schemaPath.matchAll(/\/properties\/([A-Za-z0-9_-]+)/gu),
    (match) => match[1],
  );
  const missing = error.params.missingProperty;
  if (error.keyword === "required" && typeof missing === "string") {
    return `${location}缺少 ${[...path, missing].join(".")} 字段`;
  }
  const field = path.length === 0 ? location : `${location}的 ${path.join(".")} 字段`;
  return error.keyword === "additionalProperties" ? `${field}包含不支持的字段` : `${field}无效`;
}

const statusByFailure: Readonly<Record<ApiFailureKind, number>> = {
  bad_request: 400,
  payload_too_large: 413,
  end_user_required: 400,
  idempotency_conflict: 409,
  unauthorized: 401,
  forbidden: 403,
  feature_disabled: 403,
  team_creation_forbidden: 403,
  team_creation_limit_reached: 409,
  team_member_limit_reached: 409,
  team_last_owner: 409,
  team_invitation_expired: 410,
  team_invitation_revoked: 410,
  team_email_invites_unavailable: 503,
  rate_limited: 429,
  not_found: 404,
  conflict: 409,
  invalid_state: 422,
  unsupported_media_type: 415,
  dependency_unavailable: 503,
  internal: 500,
};

function persistenceFailure(error: PersistenceError): ApiFailureKind {
  switch (error.code) {
    case "AGENT_NOT_REVOKED":
    case "AGENT_REVOKED":
    case "AGENT_REVISION_UNAVAILABLE":
    case "CONFLICT":
      return "conflict";
    case "UNAVAILABLE":
      return "dependency_unavailable";
    case "OUTCOME_UNKNOWN":
      return "internal";
    case "CONSTRAINT_VIOLATION":
    case "MIGRATION_MISMATCH":
    case "UNEXPECTED":
      return "internal";
  }
}

function resourceFailure(error: ResourceServiceError): ApiFailureKind {
  switch (error.code) {
    case "INVALID_REQUEST":
    case "LIMIT_EXCEEDED":
    case "PREVIEW_BUDGET_EXCEEDED":
      return "bad_request";
    case "CONFLICT":
      return "conflict";
    case "NOT_FOUND":
    case "NOT_AUTHORIZED":
      return "not_found";
    case "DEPENDENCY_FAILURE":
    case "DEPENDENCY_UNAVAILABLE":
      return "dependency_unavailable";
    case "CONTENT_INTEGRITY_ERROR":
      return "internal";
  }
}

function skillFailure(error: SkillServiceError): ApiFailureKind {
  switch (error.code) {
    case "INVALID_REQUEST":
      return "bad_request";
    case "NOT_FOUND":
      return "not_found";
    case "CONFLICT":
    case "LIMIT_EXCEEDED":
      return "conflict";
    case "DEPENDENCY_UNAVAILABLE":
      return "dependency_unavailable";
  }
}

function errorEnvelope(id: string, kind: ApiFailureKind): ErrorEnvelope {
  switch (kind) {
    case "payload_too_large":
      return createErrorEnvelope(id, { kind: "payload_too_large" });
    case "end_user_required": {
      const envelope = createErrorEnvelope(id, { kind: "bad_request" });
      return { ...envelope, error: { ...envelope.error, message: "请提供 Hoox-End-User 请求头" } };
    }
    case "idempotency_conflict": {
      const envelope = createErrorEnvelope(id, { kind: "conflict" });
      return {
        ...envelope,
        error: { ...envelope.error, message: "幂等键已用于不同的请求", retryable: false },
      };
    }
    default:
      return createErrorEnvelope(id, { kind });
  }
}
