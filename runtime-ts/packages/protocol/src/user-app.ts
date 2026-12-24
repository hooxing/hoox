import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { AvailableAgentDtoSchema } from "./available-agent.js";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
export const PublicUserAppSchema = Type.Object(
  { enabled: Type.Literal(true), agent: AvailableAgentDtoSchema },
  strict,
);
export type PublicUserApp = Static<typeof PublicUserAppSchema>;
export function isPublicUserApp(value: unknown): value is PublicUserApp {
  return Value.Check(PublicUserAppSchema, value);
}
export const PublicUserAppSuccessEnvelopeSchema = successEnvelopeSchema(PublicUserAppSchema);

export const AdminUserAppSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    agentDefinitionId: IdSchema,
    generation: Type.Integer({ minimum: 0, maximum: 2147483647 }),
    agent: Type.Optional(AvailableAgentDtoSchema),
    /** false 时用户端技能中心装的 Skill 不会进入运行，用户端据此不展示技能中心。 */
    agentUsesTenantSkills: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type AdminUserApp = Static<typeof AdminUserAppSchema>;
export function isAdminUserApp(value: unknown): value is AdminUserApp {
  return Value.Check(AdminUserAppSchema, value);
}
export const AdminUserAppSuccessEnvelopeSchema = successEnvelopeSchema(AdminUserAppSchema);

export const SaveUserAppRequestSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    agentDefinitionId: IdSchema,
    expectedGeneration: Type.Integer({ minimum: 0, maximum: 2147483646 }),
    expectedRevisionId: Type.Optional(IdSchema),
    requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,128}$" }),
  },
  strict,
);
export type SaveUserAppRequest = Static<typeof SaveUserAppRequestSchema>;

export const CliUserAppBindingRequestSchema = Type.Pick(SaveUserAppRequestSchema, [
  "expectedGeneration",
]);
export type CliUserAppBindingRequest = Static<typeof CliUserAppBindingRequestSchema>;
export const CliUserAppBindingSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object(
    {
      status: Type.Literal("pending_confirmation"),
      agent: AvailableAgentDtoSchema,
      expectedGeneration: SaveUserAppRequestSchema.properties.expectedGeneration,
      confirmationUrl: Type.String({ maxLength: 2_048 }),
    },
    strict,
  ),
);

export const UserAppFeaturesSchema = Type.Object(
  {
    teams: Type.Boolean(),
    personalization: Type.Boolean(),
    cloudDrive: Type.Boolean(),
    scheduledTasks: Type.Boolean(),
    skillCenter: Type.Boolean(),
  },
  strict,
);
export type UserAppFeatures = Static<typeof UserAppFeaturesSchema>;
export function isUserAppFeatures(value: unknown): value is UserAppFeatures {
  return Value.Check(UserAppFeaturesSchema, value);
}
export type UserAppFeature = keyof UserAppFeatures;
export const PublicUserAppFeaturesSuccessEnvelopeSchema =
  successEnvelopeSchema(UserAppFeaturesSchema);

export const TeamPolicyLimitsSchema = Type.Object(
  {
    maxTeamsPerCreator: Type.Integer({ minimum: 0, maximum: 100 }),
    maxMembersPerTeam: Type.Union([Type.Integer({ minimum: 1, maximum: 10000 }), Type.Null()]),
  },
  strict,
);
export const TeamPolicySchema = Type.Object(
  {
    ...TeamPolicyLimitsSchema.properties,
    creationMode: Type.Union([Type.Literal("all"), Type.Literal("allowlist")]),
    creatorUserIds: Type.Array(IdSchema, { uniqueItems: true, maxItems: 1000 }),
  },
  strict,
);
export type TeamPolicy = Static<typeof TeamPolicySchema>;

export const AdminUserAppFeatureSettingsSchema = Type.Object(
  {
    generation: Type.Integer({ minimum: 0, maximum: 2147483647 }),
    features: UserAppFeaturesSchema,
    team: TeamPolicySchema,
    mail: Type.Object(
      { configured: Type.Boolean(), configurationPath: Type.Literal("/user-app?tab=auth") },
      strict,
    ),
  },
  strict,
);
export type AdminUserAppFeatureSettings = Static<typeof AdminUserAppFeatureSettingsSchema>;
export const AdminUserAppFeatureSettingsSuccessEnvelopeSchema = successEnvelopeSchema(
  AdminUserAppFeatureSettingsSchema,
);

export const SaveUserAppFeatureSettingsRequestSchema = Type.Object(
  {
    features: UserAppFeaturesSchema,
    team: TeamPolicySchema,
    expectedGeneration: SaveUserAppRequestSchema.properties.expectedGeneration,
    requestId: SaveUserAppRequestSchema.properties.requestId,
  },
  strict,
);
export type SaveUserAppFeatureSettingsRequest = Static<
  typeof SaveUserAppFeatureSettingsRequestSchema
>;

export const TeamCreatorSearchQuerySchema = Type.Object(
  {
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  strict,
);
export type TeamCreatorSearchQuery = Static<typeof TeamCreatorSearchQuerySchema>;
export const TeamCreatorSearchItemSchema = Type.Object(
  {
    userId: IdSchema,
    displayName: Type.String({ minLength: 1, maxLength: 128 }),
    email: Type.String({ minLength: 3, maxLength: 254 }),
  },
  strict,
);
export type TeamCreatorSearchItem = Static<typeof TeamCreatorSearchItemSchema>;
export const TeamCreatorSearchSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object(
    {
      items: Type.Array(TeamCreatorSearchItemSchema, { maxItems: 200 }),
    },
    strict,
  ),
);
