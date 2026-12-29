import { type Static, Type } from "@sinclair/typebox";
import {
  AgentDefinitionDtoSchema,
  AgentPinnedModelReferenceSchema,
  AgentRevisionContentSchema,
  AgentRevisionDtoSchema,
  AgentRevisionSectionSchema,
  AgentVersionNotesSchema,
} from "./agent-definition.js";
import { MAX_RUN_INPUT_UTF8_BYTES } from "./api.js";
import { ErrorEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
const expectedGeneration = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const AdminPlaygroundRunRequestSchema = Type.Object(
  {
    definitionId: IdSchema,
    revisionId: IdSchema,
    threadId: Type.Optional(IdSchema),
    message: Type.String({ minLength: 1, maxLength: MAX_RUN_INPUT_UTF8_BYTES }),
    mocks: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { maxProperties: 64 })),
  },
  strict,
);
export type AdminPlaygroundRunRequest = Static<typeof AdminPlaygroundRunRequestSchema>;

export const AdminCreateAgentDefinitionSchema = Type.Object(
  {
    id: IdSchema,
    revisionId: IdSchema,
    content: AgentRevisionContentSchema,
    versionNotes: Type.Optional(AgentVersionNotesSchema),
    expectedGeneration,
  },
  strict,
);
export type AdminCreateAgentDefinition = Static<typeof AdminCreateAgentDefinitionSchema>;
export const AdminSaveAgentRevisionSchema = Type.Object(
  {
    revisionId: IdSchema,
    content: AgentRevisionContentSchema,
    versionNotes: Type.Optional(AgentVersionNotesSchema),
    expectedGeneration,
  },
  strict,
);
export type AdminSaveAgentRevision = Static<typeof AdminSaveAgentRevisionSchema>;
/** 追加草稿后定义的 generation 也随之前进，回执带上它供下一次发布或保存使用。 */
export const AdminSavedAgentRevisionSchema = Type.Composite(
  [
    AgentRevisionDtoSchema,
    Type.Object({ definitionGeneration: Type.Optional(Type.Integer({ minimum: 0 })) }),
  ],
  strict,
);
export const AdminAgentGenerationSchema = Type.Object({ expectedGeneration }, strict);
export type AdminAgentGeneration = Static<typeof AdminAgentGenerationSchema>;
const publicationReason = Type.String({ minLength: 1, maxLength: 500 });
export const AdminPublishAgentRevisionSchema = Type.Object(
  { expectedGeneration, reason: Type.Optional(publicationReason) },
  strict,
);
export const AdminDeclineAgentRevisionSchema = Type.Object(
  { expectedGeneration, reason: publicationReason },
  strict,
);
export const AgentPublicationDecisionSchema = Type.Object(
  {
    outcome: Type.Union([
      Type.Literal("published"),
      Type.Literal("restored"),
      Type.Literal("not_published"),
    ]),
    reason: publicationReason,
    recordedAt: IsoTimestampSchema,
  },
  strict,
);
export type AgentPublicationDecision = Static<typeof AgentPublicationDecisionSchema>;
export const AdminRestoreAgentDefinitionSchema = Type.Object(
  { revisionId: IdSchema, expectedGeneration },
  strict,
);
export type AdminRestoreAgentDefinition = Static<typeof AdminRestoreAgentDefinitionSchema>;
export const AdminRestoreAgentDefinitionResponseSchema = Type.Object(
  {
    ...AgentDefinitionDtoSchema.properties,
    status: Type.Literal("published"),
    currentRevisionId: IdSchema,
  },
  strict,
);
export type AdminRestoreAgentDefinitionResponse = Static<
  typeof AdminRestoreAgentDefinitionResponseSchema
>;
const agentStateErrors = {
  AGENT_REVOKED: "Agent 已撤销，请使用恢复操作",
  AGENT_NOT_REVOKED: "只有已撤销的 Agent 可以恢复",
} as const;
const { error: baseError, ...baseEnvelope } = ErrorEnvelopeSchema.properties;
export const AdminAgentDefinitionConflictSchema = Type.Union([
  Type.Object(
    {
      ...baseEnvelope,
      error: Type.Object(
        {
          ...baseError.properties,
          code: Type.Union([Type.Literal("AGENT_REVOKED"), Type.Literal("AGENT_NOT_REVOKED")]),
        },
        strict,
      ),
    },
    strict,
  ),
  Type.Object(ErrorEnvelopeSchema.properties, strict),
]);

export function createAdminAgentDefinitionStateError(
  requestId: string,
  code: keyof typeof agentStateErrors,
) {
  return {
    version: "v1" as const,
    requestId,
    error: { code, message: agentStateErrors[code], retryable: false },
  };
}

export const AdminRevokeAgentRevisionSchema = Type.Object(
  { expectedGeneration, reason: Type.String({ minLength: 1, maxLength: 500 }) },
  strict,
);
export type AdminRevokeAgentRevision = Static<typeof AdminRevokeAgentRevisionSchema>;
const AgentRevisionSummarySchema = Type.Object(
  {
    ...Type.Omit(AgentRevisionDtoSchema, ["content"]).properties,
    displayName: Type.String(),
    changedSections: Type.Optional(Type.Array(AgentRevisionSectionSchema)),
    isCurrent: Type.Optional(Type.Boolean()),
    publicationDecision: Type.Optional(AgentPublicationDecisionSchema),
  },
  strict,
);
const SandboxBrowserProviderKeySchema = Type.Union([
  Type.Literal("cube"),
  Type.Literal("e2b"),
  Type.Literal("tencent-ags"),
  Type.Literal("aliyun"),
]);
const SandboxBrowserReadinessSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("ready"),
      Type.Literal("unverified"),
      Type.Literal("missing_template"),
      Type.Literal("unmanaged"),
    ]),
    configuredProviders: Type.Array(SandboxBrowserProviderKeySchema),
    missingProviders: Type.Array(SandboxBrowserProviderKeySchema),
    minMemoryMb: Type.Integer({ minimum: 1, maximum: 1048576 }),
    summary: Type.String(),
    probeFailureCode: Type.Optional(
      Type.Union([
        Type.Literal("BROWSER_MEMORY_INSUFFICIENT"),
        Type.Literal("BROWSER_RUNTIME_UNAVAILABLE"),
      ]),
    ),
  },
  strict,
);
export const AdminAgentDefinitionListSchema = Type.Object(
  {
    canManage: Type.Boolean(),
    defaultHarnessPrompt: Type.String(),
    builtinToolLimit: Type.Array(Type.String()),
    sandboxBrowserStatus: Type.Optional(SandboxBrowserReadinessSchema),
    pinnedModelOptions: Type.Array(AgentPinnedModelReferenceSchema),
    skillOptions: Type.Array(
      Type.Object(
        {
          skillId: IdSchema,
          displayName: Type.String(),
          description: Type.String(),
          versions: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1 }),
          versionLabels: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  version: Type.String({ minLength: 1, maxLength: 64 }),
                  versionLabel: Type.String({ pattern: "^v[1-9][0-9]*$" }),
                },
                strict,
              ),
            ),
          ),
        },
        strict,
      ),
    ),
    externalToolOptions: Type.Array(
      Type.Object(
        {
          toolVersionId: IdSchema,
          source: Type.Union([Type.Literal("mcp"), Type.Literal("http")]),
          modelToolName: Type.String({ maxLength: 128 }),
          description: Type.String({ maxLength: 2048 }),
          batchName: Type.String({ maxLength: 200 }),
        },
        strict,
      ),
    ),
    items: Type.Array(
      Type.Object(
        {
          definition: AgentDefinitionDtoSchema,
          revision: Type.Optional(AgentRevisionSummarySchema),
          description: Type.String(),
          pendingDraftRevisionId: Type.Union([IdSchema, Type.Null()]),
          pendingDraftRevision: Type.Union([
            AgentRevisionDtoSchema.properties.revision,
            Type.Null(),
          ]),
        },
        strict,
      ),
    ),
  },
  strict,
);
export type AdminAgentDefinitionList = Static<typeof AdminAgentDefinitionListSchema>;
export const AdminAgentRevisionHistorySchema = Type.Object(
  {
    definition: AgentDefinitionDtoSchema,
    items: Type.Array(
      Type.Object(
        { ...AgentRevisionSummarySchema.properties, hasEvaluations: Type.Boolean() },
        strict,
      ),
    ),
  },
  strict,
);
export type AdminAgentRevisionHistory = Static<typeof AdminAgentRevisionHistorySchema>;
