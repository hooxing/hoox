import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { IdSchema, ProtocolVersionSchema } from "./schemas.js";

export const publicErrorCodes = [
  "INVALID_REQUEST",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "AGENT_REVISION_UNAVAILABLE",
  "AGENT_BOUND_TO_USER_APP",
  "INVALID_STATE",
  "RATE_LIMITED",
  "DEPENDENCY_UNAVAILABLE",
  "TRANSACTION_OUTCOME_UNKNOWN",
  "FEATURE_DISABLED",
  "TEAM_CREATION_FORBIDDEN",
  "TEAM_CREATION_LIMIT_REACHED",
  "TEAM_MEMBER_LIMIT_REACHED",
  "TEAM_INVITATION_EXPIRED",
  "TEAM_INVITATION_REVOKED",
  "TEAM_EMAIL_INVITES_UNAVAILABLE",
  "TEAM_LAST_OWNER",
  "USER_APP_FEATURE_SETTINGS_CONFLICT",
  "INTERNAL",
] as const;

export const PublicErrorCodeSchema = Type.Union(publicErrorCodes.map((code) => Type.Literal(code)));
export const ErrorEnvelopeSchema = Type.Object(
  {
    version: ProtocolVersionSchema,
    requestId: IdSchema,
    error: Type.Object(
      {
        code: PublicErrorCodeSchema,
        message: Type.String({ minLength: 1, maxLength: 500 }),
        retryable: Type.Boolean(),
      },
      { additionalProperties: false },
    ),
    validationErrors: Type.Optional(
      Type.Array(
        Type.Object(
          {
            path: Type.String({ maxLength: 512 }),
            code: Type.String({ minLength: 1, maxLength: 64 }),
            message: Type.String({ minLength: 1, maxLength: 500 }),
          },
          { additionalProperties: false },
        ),
        { maxItems: 100 },
      ),
    ),
  },
  { additionalProperties: false, $id: "v1.ErrorEnvelope" },
);
export type ErrorEnvelope = Static<typeof ErrorEnvelopeSchema>;

export type PublicFailure =
  | { readonly kind: "bad_request" }
  | { readonly kind: "payload_too_large" }
  | { readonly kind: "unsupported_media_type" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict" }
  | { readonly kind: "agent_revision_unavailable" }
  | { readonly kind: "agent_bound_to_user_app" }
  | { readonly kind: "invalid_state" }
  | { readonly kind: "rate_limited" }
  | { readonly kind: "dependency_unavailable" }
  | { readonly kind: "transaction_outcome_unknown" }
  | { readonly kind: "feature_disabled" }
  | { readonly kind: "team_creation_forbidden" }
  | { readonly kind: "team_creation_limit_reached" }
  | { readonly kind: "team_member_limit_reached" }
  | { readonly kind: "team_invitation_expired" }
  | { readonly kind: "team_invitation_revoked" }
  | { readonly kind: "team_email_invites_unavailable" }
  | { readonly kind: "team_last_owner" }
  | { readonly kind: "user_app_feature_settings_conflict" }
  | { readonly kind: "internal" };

const fixedErrors: Readonly<Record<PublicFailure["kind"], ErrorEnvelope["error"]>> = Object.freeze({
  payload_too_large: Object.freeze({
    code: "PAYLOAD_TOO_LARGE",
    message: "请求正文超过大小限制",
    retryable: false,
  }),
  bad_request: Object.freeze({
    code: "INVALID_REQUEST",
    message: "请求参数无效",
    retryable: false,
  }),
  unsupported_media_type: Object.freeze({
    code: "UNSUPPORTED_MEDIA_TYPE",
    message: "不支持的媒体类型",
    retryable: false,
  }),
  unauthorized: Object.freeze({ code: "UNAUTHORIZED", message: "身份认证失败", retryable: false }),
  forbidden: Object.freeze({ code: "FORBIDDEN", message: "凭据无权执行此操作", retryable: false }),
  not_found: Object.freeze({ code: "NOT_FOUND", message: "请求的资源不存在", retryable: false }),
  conflict: Object.freeze({ code: "CONFLICT", message: "资源状态已经变化", retryable: true }),
  agent_bound_to_user_app: Object.freeze({
    code: "AGENT_BOUND_TO_USER_APP",
    message: "此 Agent 正被用户端使用。请先改绑或关闭用户端。",
    retryable: false,
  }),
  agent_revision_unavailable: Object.freeze({
    code: "AGENT_REVISION_UNAVAILABLE",
    message: "所选 Agent 当前不可用，请联系管理员或选择其他 Agent",
    retryable: false,
  }),
  invalid_state: Object.freeze({
    code: "INVALID_STATE",
    message: "当前状态不允许该操作",
    retryable: false,
  }),
  rate_limited: Object.freeze({ code: "RATE_LIMITED", message: "请求过于频繁", retryable: true }),
  transaction_outcome_unknown: Object.freeze({
    code: "TRANSACTION_OUTCOME_UNKNOWN",
    message: "写入结果未知，请先查询操作结果；不要自动重试。",
    retryable: false,
  }),
  dependency_unavailable: Object.freeze({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "依赖服务暂时不可用",
    retryable: true,
  }),
  feature_disabled: Object.freeze({
    code: "FEATURE_DISABLED",
    message: "该功能已关闭",
    retryable: false,
  }),
  team_creation_forbidden: Object.freeze({
    code: "TEAM_CREATION_FORBIDDEN",
    message: "当前账号未获创建团队的权限",
    retryable: false,
  }),
  team_creation_limit_reached: Object.freeze({
    code: "TEAM_CREATION_LIMIT_REACHED",
    message: "已达到可创建团队数量上限",
    retryable: false,
  }),
  team_member_limit_reached: Object.freeze({
    code: "TEAM_MEMBER_LIMIT_REACHED",
    message: "团队成员数已达上限",
    retryable: false,
  }),
  team_invitation_expired: Object.freeze({
    code: "TEAM_INVITATION_EXPIRED",
    message: "团队邀请已过期",
    retryable: false,
  }),
  team_invitation_revoked: Object.freeze({
    code: "TEAM_INVITATION_REVOKED",
    message: "团队邀请已作废",
    retryable: false,
  }),
  team_email_invites_unavailable: Object.freeze({
    code: "TEAM_EMAIL_INVITES_UNAVAILABLE",
    message: "邮件邀请暂不可用",
    retryable: true,
  }),
  team_last_owner: Object.freeze({
    code: "TEAM_LAST_OWNER",
    message: "团队必须保留至少一名负责人",
    retryable: false,
  }),
  user_app_feature_settings_conflict: Object.freeze({
    code: "USER_APP_FEATURE_SETTINGS_CONFLICT",
    message: "功能设置已变更，请重新加载",
    retryable: false,
  }),
  internal: Object.freeze({ code: "INTERNAL", message: "服务内部错误", retryable: false }),
});

export class ProtocolConstructionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolConstructionError";
  }
}

export function createErrorEnvelope(requestId: unknown, failure: PublicFailure): ErrorEnvelope {
  if (!Value.Check(IdSchema, requestId)) {
    throw new ProtocolConstructionError("requestId 格式无效");
  }
  const envelope: ErrorEnvelope = {
    version: "v1",
    requestId,
    error: fixedErrors[failure.kind],
  };
  if (!Value.Check(ErrorEnvelopeSchema, envelope)) {
    throw new ProtocolConstructionError("错误信封未通过协议校验");
  }
  return envelope;
}

export function createSuccessEnvelope<T>(requestId: unknown, data: T) {
  if (!Value.Check(IdSchema, requestId)) {
    throw new ProtocolConstructionError("requestId 格式无效");
  }
  const envelope = { version: "v1" as const, requestId, data };
  const schema = Type.Object(
    { version: ProtocolVersionSchema, requestId: IdSchema, data: Type.Unknown() },
    { additionalProperties: false },
  );
  if (!Value.Check(schema, envelope)) {
    throw new ProtocolConstructionError("成功信封未通过协议校验");
  }
  return envelope;
}

export function successEnvelopeSchema<T extends TSchema>(data: T) {
  return Type.Object(
    { version: ProtocolVersionSchema, requestId: IdSchema, data },
    { additionalProperties: false },
  );
}
