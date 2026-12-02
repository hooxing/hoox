import { type Static, Type } from "@sinclair/typebox";
import { AvailableAgentDtoSchema } from "./available-agent.js";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
export const PublicUserAppSchema = Type.Object(
  { enabled: Type.Literal(true), agent: AvailableAgentDtoSchema },
  strict,
);
export type PublicUserApp = Static<typeof PublicUserAppSchema>;
export const PublicUserAppSuccessEnvelopeSchema = successEnvelopeSchema(PublicUserAppSchema);

export const AdminUserAppSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    agentDefinitionId: IdSchema,
    generation: Type.Integer({ minimum: 0, maximum: 2147483647 }),
    agent: Type.Optional(AvailableAgentDtoSchema),
  },
  strict,
);
export type AdminUserApp = Static<typeof AdminUserAppSchema>;
export const AdminUserAppSuccessEnvelopeSchema = successEnvelopeSchema(AdminUserAppSchema);

export const SaveUserAppRequestSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    agentDefinitionId: IdSchema,
    expectedGeneration: Type.Integer({ minimum: 0, maximum: 2147483646 }),
    requestId: Type.String({ pattern: "^[A-Za-z0-9_-]{8,128}$" }),
  },
  strict,
);
export type SaveUserAppRequest = Static<typeof SaveUserAppRequestSchema>;
