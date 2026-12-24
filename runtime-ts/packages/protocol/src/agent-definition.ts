import { type Static, Type } from "@sinclair/typebox";
import { Equal } from "@sinclair/typebox/value";
import { IdSchema, IsoTimestampSchema, Sha256DigestSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
export const AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES = 32768;
export const AGENT_HARNESS_PROMPT_MAX_BYTES = 16 * 1024;
const boundedText = (maxLength: number) => Type.String({ minLength: 1, maxLength });
export const AgentPinnedModelReferenceSchema = Type.Object(
  {
    mode: Type.Literal("pinned"),
    providerKey: IdSchema,
    providerRevision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    modelId: boundedText(200),
  },
  strict,
);
export type AgentPinnedModelReferenceDto = Static<typeof AgentPinnedModelReferenceSchema>;
const AgentModelReferenceSchema = Type.Union([
  Type.Object({ mode: Type.Literal("platform_default") }, strict),
  AgentPinnedModelReferenceSchema,
]);
export const AgentRevisionContentSchema = Type.Object(
  {
    displayName: boundedText(200),
    description: Type.String({ maxLength: 2048 }),
    avatarRef: Type.Optional(boundedText(512)),
    welcomeMessage: Type.Optional(Type.String({ maxLength: 2048 })),
    suggestedQuestions: Type.Array(boundedText(500), { maxItems: 12 }),
    operatorInstructions: boundedText(AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES),
    harnessPrompt: Type.Optional(boundedText(AGENT_HARNESS_PROMPT_MAX_BYTES)),
    model: AgentModelReferenceSchema,
    tools: Type.Union([
      Type.Object({ mode: Type.Literal("platform_default") }, strict),
      Type.Object(
        {
          mode: Type.Literal("configured"),
          builtinTools: Type.Array(boundedText(100), { maxItems: 64, uniqueItems: true }),
          externalTools: Type.Array(
            Type.Object(
              {
                kind: Type.Union([Type.Literal("mcp"), Type.Literal("http")]),
                versionId: IdSchema,
              },
              strict,
            ),
            { maxItems: 64 },
          ),
          clientTools: Type.Array(
            Type.Object(
              {
                name: boundedText(100),
                description: boundedText(1000),
                inputSchema: Type.Record(Type.String(), Type.Unknown()),
                waitTimeoutMs: Type.Optional(Type.Integer({ minimum: 1_000, maximum: 86_400_000 })),
              },
              strict,
            ),
            { maxItems: 64 },
          ),
          toolCallingMode: Type.Union([Type.Literal("native"), Type.Literal("ptc")]),
        },
        strict,
      ),
    ]),
    skillVersions: Type.Array(
      Type.Object({ skillId: IdSchema, version: boundedText(64) }, strict),
      { maxItems: 64 },
    ),
    includeTenantSkills: Type.Boolean(),
    sandboxTemplateId: Type.Optional(IdSchema),
    sandboxIdleAction: Type.Union([Type.Literal("pause"), Type.Literal("kill")]),
    browserEnabled: Type.Optional(Type.Boolean()),
    memory: Type.Union([
      Type.Object({ mode: Type.Literal("platform_default") }, strict),
      Type.Object({ mode: Type.Literal("configured"), longTermEnabled: Type.Boolean() }, strict),
    ]),
  },
  { ...strict, $id: "v1.AgentRevisionContent" },
);
export type AgentRevisionContentDto = Static<typeof AgentRevisionContentSchema>;
export const AgentVersionNotesSchema = Type.String({ maxLength: 2000 });

type ComparableAgentContent = { readonly [Field in keyof AgentRevisionContentDto]: unknown };
export function agentRevisionChangedFields(
  current: ComparableAgentContent,
  previous: ComparableAgentContent,
): (keyof AgentRevisionContentDto)[] {
  return (
    Object.keys(AgentRevisionContentSchema.properties) as (keyof AgentRevisionContentDto)[]
  ).filter((field) => !Equal(current[field], previous[field]));
}

const sectionFields = {
  instructions: ["operatorInstructions", "harnessPrompt"],
  model: ["model"],
  tools: ["tools"],
  skills: ["skillVersions", "includeTenantSkills"],
  sandbox: ["sandboxTemplateId", "sandboxIdleAction", "browserEnabled"],
  memory: ["memory"],
  display: ["displayName", "description", "avatarRef", "welcomeMessage", "suggestedQuestions"],
} as const satisfies Record<string, readonly (keyof AgentRevisionContentDto)[]>;
export type AgentRevisionSection = keyof typeof sectionFields;
export const AgentRevisionSectionSchema = Type.Union(
  (Object.keys(sectionFields) as AgentRevisionSection[]).map((section) => Type.Literal(section)),
);
export function agentRevisionChangedSections(
  current: ComparableAgentContent,
  previous: ComparableAgentContent,
): AgentRevisionSection[] {
  const fields = agentRevisionChangedFields(current, previous);
  return (Object.keys(sectionFields) as AgentRevisionSection[]).filter((section) =>
    sectionFields[section].some((field) => fields.includes(field)),
  );
}
const AgentDefinitionStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("published"),
  Type.Literal("disabled"),
  Type.Literal("revoked"),
]);
const AgentRevisionStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("published"),
  Type.Literal("revoked"),
]);
export const AgentDefinitionDtoSchema = Type.Object(
  {
    id: IdSchema,
    status: AgentDefinitionStatusSchema,
    generation: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    currentRevisionId: Type.Optional(IdSchema),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  },
  { ...strict, $id: "v1.AgentDefinitionDto" },
);
export type AgentDefinitionDto = Static<typeof AgentDefinitionDtoSchema>;

export const CliAgentPublishPendingSchema = Type.Object(
  {
    status: Type.Literal("pending_confirmation"),
    confirmationUrl: Type.String(),
  },
  { additionalProperties: false },
);

export const CliAgentPublishRequestSchema = Type.Object(
  {
    id: IdSchema,
    definitionId: IdSchema,
    currentVersion: Type.Integer({ minimum: 1 }),
    targetVersion: Type.Integer({ minimum: 1 }),
    displayName: Type.String(),
    expiresAt: IsoTimestampSchema,
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    /** 本人请求已不能确认的原因；省略表示仍可确认。 */
    unavailable: Type.Optional(Type.Union([Type.Literal("expired"), Type.Literal("changed")])),
  },
  { additionalProperties: false },
);
export type CliAgentPublishRequest = Static<typeof CliAgentPublishRequestSchema>;

export const AgentCliOwnershipSchema = Type.Object(
  {
    access: Type.Union([Type.Literal("unassigned"), Type.Literal("mine"), Type.Literal("another")]),
  },
  { additionalProperties: false },
);
export type AgentCliOwnership = Static<typeof AgentCliOwnershipSchema>;
export const AgentRevisionDtoSchema = Type.Object(
  {
    id: IdSchema,
    definitionId: IdSchema,
    revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    status: AgentRevisionStatusSchema,
    content: AgentRevisionContentSchema,
    versionNotes: Type.Optional(AgentVersionNotesSchema),
    digest: Sha256DigestSchema,
    createdAt: IsoTimestampSchema,
    createdBy: IdSchema,
    createdByDisplayName: Type.Optional(Type.String()),
  },
  { ...strict, $id: "v1.AgentRevisionDto" },
);
export type AgentRevisionDto = Static<typeof AgentRevisionDtoSchema>;
export const AgentDefinitionResponseSchema = Type.Object(
  { definition: AgentDefinitionDtoSchema, revision: Type.Optional(AgentRevisionDtoSchema) },
  { additionalProperties: false, $id: "v1.AgentDefinitionResponse" },
);
