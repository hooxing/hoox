import { type Static, Type } from "@sinclair/typebox";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
const code = Type.String({ pattern: "^[A-HJ-NP-Z2-9]{8}$" });
const name = Type.String({ minLength: 1, maxLength: 120 });
export const CLI_DELEGATED_SCOPES = [
  "external-tools:write",
  "skill:publish",
  "model-providers:write",
  "user-app:write",
  "user-app-runs:read",
  "validation-artifacts:read",
] as const;
export type CliDelegatedScope = (typeof CLI_DELEGATED_SCOPES)[number];

export const CliDelegatedScopesSchema = Type.Array(
  Type.Union(CLI_DELEGATED_SCOPES.map((scope) => Type.Literal(scope))),
  { maxItems: CLI_DELEGATED_SCOPES.length, uniqueItems: true },
);

export const adminCliLogin = {
  base: "/v1/admin/control/cli-login",
  start: Type.Object({ name, proofHash: Type.String({ pattern: "^[a-f0-9]{64}$" }) }, strict),
  started: successEnvelopeSchema(
    Type.Object(
      {
        code,
        expiresAt: IsoTimestampSchema,
        intervalSeconds: Type.Integer({ minimum: 1, maximum: 10 }),
        authorizationUrl: Type.String({ minLength: 1, maxLength: 2_048 }),
      },
      strict,
    ),
  ),
  inspect: Type.Object({ code }, strict),
  inspected: successEnvelopeSchema(
    Type.Object(
      {
        name,
        expiresAt: IsoTimestampSchema,
        workspaceId: Type.Optional(IdSchema),
        delegatedScopes: Type.Optional(CliDelegatedScopesSchema),
      },
      strict,
    ),
  ),
  approve: Type.Object(
    {
      code,
      writeAccess: Type.Boolean(),
      workspaceId: Type.Optional(IdSchema),
      delegatedScopes: Type.Optional(CliDelegatedScopesSchema),
    },
    strict,
  ),
  approved: successEnvelopeSchema(Type.Object({ authorized: Type.Literal(true) }, strict)),
  // 凭据只通过 Authorization 头出示，接口没有可指定其他凭据的参数。
  revoked: successEnvelopeSchema(
    Type.Object(
      { status: Type.Union([Type.Literal("revoked"), Type.Literal("inactive")]) },
      strict,
    ),
  ),
  redeem: Type.Object({ token: Type.String({ pattern: "^hoox_at_[A-Za-z0-9_-]{43}$" }) }, strict),
  redeemed: successEnvelopeSchema(
    Type.Union([
      Type.Object({ status: Type.Literal("pending") }, strict),
      Type.Object({ status: Type.Literal("slow_down") }, strict),
      Type.Object({ status: Type.Literal("expired") }, strict),
      Type.Object(
        {
          status: Type.Literal("authorized"),
          expiresAt: IsoTimestampSchema,
          autoRenew: Type.Optional(Type.Boolean()),
        },
        strict,
      ),
    ]),
  ),
};

export type AdminCliLoginStatus = Static<typeof adminCliLogin.redeemed>["data"];
