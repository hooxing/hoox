import { type Static, Type } from "@sinclair/typebox";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";

import { RUNTIME_TOOL_NAMES } from "./tool-configuration.js";

const strict = { additionalProperties: false } as const;
const ProviderKeySchema = Type.String({
  pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
  maxLength: 64,
});
const VersionTokenSchema = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const RevisionNumberSchema = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const ChangeReasonSchema = Type.String({ minLength: 1, maxLength: 500 });
const ProviderUrlSchema = Type.String({ minLength: 9, maxLength: 2_048 });

export const MODEL_PROVIDER_PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;
export type ModelProviderProtocol = (typeof MODEL_PROVIDER_PROTOCOLS)[number];
export const ModelProviderProtocolSchema = Type.Union([
  Type.Literal("openai-completions"),
  Type.Literal("openai-responses"),
  Type.Literal("anthropic-messages"),
  Type.Literal("google-generative-ai"),
]);

export const ControlRevisionStatusSchema = Type.Union([
  Type.Literal("draft"),
  Type.Literal("active"),
  Type.Literal("retired"),
]);
export const ProviderProbeStatusSchema = Type.Union([
  Type.Literal("untested"),
  Type.Literal("healthy"),
  Type.Literal("failed"),
]);

const ModelPricingDtoSchema = Type.Object(
  {
    currency: Type.String({ pattern: "^[A-Z]{3}$" }),
    inputPerMillion: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000 })),
    outputPerMillion: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000 })),
    cacheReadPerMillion: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000 })),
  },
  strict,
);

export const ModelProviderModelConfigurationDtoSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 255 }),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    protocol: Type.Optional(ModelProviderProtocolSchema),
    enabled: Type.Boolean(),
    reasoning: Type.Boolean(),
    input: Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
    }),
    contextWindow: Type.Integer({ minimum: 1, maximum: 10_000_000 }),
    maxTokens: Type.Integer({ minimum: 1, maximum: 10_000_000 }),
    pricing: Type.Optional(ModelPricingDtoSchema),
  },
  strict,
);
export type ModelProviderModelConfigurationDto = Static<
  typeof ModelProviderModelConfigurationDtoSchema
>;

export const ModelProviderConfigurationDtoSchema = Type.Object(
  {
    providerKey: ProviderKeySchema,
    displayName: Type.String({ minLength: 1, maxLength: 120 }),
    protocol: ModelProviderProtocolSchema,
    baseUrl: ProviderUrlSchema,
    credentialConfigured: Type.Boolean(),
    defaultModelId: Type.String({ minLength: 1, maxLength: 255 }),
    models: Type.Array(ModelProviderModelConfigurationDtoSchema, {
      minItems: 1,
      maxItems: 100,
    }),
  },
  strict,
);
export const AgentMetricsQueryDtoSchema = Type.Object(
  {
    from: IsoTimestampSchema,
    to: IsoTimestampSchema,
    agentDefinitionId: Type.Optional(IdSchema),
    agentRevisionId: Type.Optional(IdSchema),
    tenantId: Type.Optional(IdSchema),
    origin: Type.Optional(
      Type.Union([
        Type.Literal("normal"),
        Type.Literal("api"),
        Type.Literal("playground"),
        Type.Literal("evaluation"),
      ]),
    ),
  },
  strict,
);
export type AgentMetricsQueryDto = Static<typeof AgentMetricsQueryDtoSchema>;

export const AgentMetricsRowDtoSchema = Type.Object(
  {
    windowStart: IsoTimestampSchema,
    agentName: Type.Optional(Type.String()),
    revisionLabel: Type.Optional(Type.String()),
    revisionNumber: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
    versionNotes: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    tenantName: Type.Optional(Type.String()),
    tenantKind: Type.Optional(
      Type.Union([
        Type.Literal("team"),
        Type.Literal("personal"),
        Type.Literal("api_user"),
        Type.Literal("removed"),
      ]),
    ),
    tenantOwner: Type.Optional(Type.String()),
    originLabel: Type.Optional(Type.String()),
    agentDefinitionId: Type.Union([IdSchema, Type.Null()]),
    agentRevisionId: Type.Union([IdSchema, Type.Null()]),
    tenantId: IdSchema,
    origin: Type.String(),
    currency: Type.Union([Type.String(), Type.Null()]),
    runCount: Type.Integer({ minimum: 0 }),
    succeededCount: Type.Integer({ minimum: 0 }),
    failedCount: Type.Integer({ minimum: 0 }),
    resultUnknownCount: Type.Integer({ minimum: 0 }),
    resolvedCount: Type.Integer({
      minimum: 0,
      description: "已结束的运行数（成功、失败、取消或结果未知），即各比率的分母。",
    }),
    successRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    failureRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    resultUnknownRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    feedbackUpCount: Type.Integer({ minimum: 0 }),
    feedbackDownCount: Type.Integer({ minimum: 0 }),
    feedbackUpRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    feedbackDownRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    toolFailureRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    latencyP50Ms: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    latencyP90Ms: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    latencyP99Ms: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    averageModelRounds: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    toolCalls: Type.Integer({ minimum: 0 }),
    failedToolCalls: Type.Integer({ minimum: 0 }),
    inputTokens: Type.Number({ minimum: 0 }),
    outputTokens: Type.Number({ minimum: 0 }),
    cacheReadTokens: Type.Number({ minimum: 0 }),
    cost: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  },
  strict,
);
export type AgentMetricsRowDto = Static<typeof AgentMetricsRowDtoSchema>;
export const AgentMetricsSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object({ items: Type.Array(AgentMetricsRowDtoSchema) }, strict),
);

export const PiModelCatalogProviderDtoSchema = Type.Object(
  {
    providerId: ProviderKeySchema,
    displayName: Type.String({ minLength: 1, maxLength: 120 }),
    protocol: ModelProviderProtocolSchema,
    protocols: Type.Array(ModelProviderProtocolSchema, {
      minItems: 1,
      maxItems: MODEL_PROVIDER_PROTOCOLS.length,
      uniqueItems: true,
    }),
    baseUrl: ProviderUrlSchema,
    modelCount: Type.Integer({ minimum: 1, maximum: 10_000 }),
  },
  strict,
);
export type PiModelCatalogProviderDto = Static<typeof PiModelCatalogProviderDtoSchema>;

export const PiModelCatalogModelDtoSchema = Type.Object(
  {
    providerId: ProviderKeySchema,
    providerName: Type.String({ minLength: 1, maxLength: 120 }),
    id: Type.String({ minLength: 1, maxLength: 255 }),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    api: ModelProviderProtocolSchema,
    reasoning: Type.Boolean(),
    input: Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
    }),
    contextWindow: Type.Integer({ minimum: 1, maximum: 10_000_000 }),
    maxTokens: Type.Integer({ minimum: 1, maximum: 10_000_000 }),
    pricing: Type.Optional(ModelPricingDtoSchema),
  },
  strict,
);
export type PiModelCatalogModelDto = Static<typeof PiModelCatalogModelDtoSchema>;

export const MemoryProviderConfigurationDtoSchema = Type.Object(
  {
    providerKey: ProviderKeySchema,
    displayName: Type.String({ minLength: 1, maxLength: 120 }),
    providerKind: Type.Literal("mem0"),
    baseUrl: ProviderUrlSchema,
    apiSecretRef: Type.Union([
      Type.Literal("deployment:memory-api"),
      Type.Literal("managed:memory-api"),
    ]),
    scopeSecretRef: Type.Union([
      Type.Literal("deployment:memory-scope"),
      Type.Literal("platform:memory-scope"),
    ]),
    requestTimeoutMs: Type.Integer({ minimum: 100, maximum: 120_000 }),
    enabled: Type.Boolean(),
  },
  strict,
);
const TitleGenerationConfigurationSchema = Type.Union([
  Type.Object({ enabled: Type.Literal(false) }, strict),
  Type.Object(
    {
      enabled: Type.Literal(true),
      providerKey: ProviderKeySchema,
      providerRevision: RevisionNumberSchema,
      modelId: Type.String({ minLength: 1, maxLength: 512 }),
    },
    strict,
  ),
]);

export const RuntimeSettingsConfigurationDtoSchema = Type.Object(
  {
    enabledTools: Type.Optional(
      Type.Array(Type.Union(RUNTIME_TOOL_NAMES.map((name) => Type.Literal(name))), {
        uniqueItems: true,
        maxItems: RUNTIME_TOOL_NAMES.length,
      }),
    ),
    toolCallingMode: Type.Optional(Type.Union([Type.Literal("native"), Type.Literal("ptc")])),
    titleGeneration: Type.Optional(TitleGenerationConfigurationSchema),
    compactionEnabled: Type.Optional(Type.Boolean()),
    workerMaxConcurrentRuns: Type.Integer({ minimum: 1, maximum: 200 }),
    userMaxConcurrentRunsPerTenant: Type.Integer({ minimum: 1, maximum: 100 }),
    compactionSoftLimitPercent: Type.Integer({ minimum: 50, maximum: 95 }),
    compactionTargetPercent: Type.Integer({ minimum: 20, maximum: 90 }),
    compactionRecentUserTokens: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
    compactionMaxOutputTokens: Type.Integer({ minimum: 128, maximum: 1_000_000 }),
    compactionTimeoutMs: Type.Integer({ minimum: 1_000, maximum: 600_000 }),
  },
  strict,
);
export type RuntimeSettingsConfigurationDto = Static<typeof RuntimeSettingsConfigurationDtoSchema>;

export const SaveRuntimeSettingsConfigurationRequestSchema = Type.Composite(
  [
    RuntimeSettingsConfigurationDtoSchema,
    Type.Object({ expectedGeneration: Type.Integer({ minimum: 0 }) }, strict),
  ],
  strict,
);
export type SaveRuntimeSettingsConfigurationRequest = Static<
  typeof SaveRuntimeSettingsConfigurationRequestSchema
>;

function revisionSchema<T extends ReturnType<typeof Type.Object>>(configuration: T) {
  return Type.Object(
    {
      revision: RevisionNumberSchema,
      versionToken: VersionTokenSchema,
      status: ControlRevisionStatusSchema,
      configuration,
      probeStatus: ProviderProbeStatusSchema,
      createdBy: IdSchema,
      createdAt: IsoTimestampSchema,
      updatedAt: IsoTimestampSchema,
      activatedAt: Type.Optional(IsoTimestampSchema),
    },
    strict,
  );
}

export const ModelProviderRevisionDtoSchema = revisionSchema(ModelProviderConfigurationDtoSchema);
export type ModelProviderRevisionDto = Static<typeof ModelProviderRevisionDtoSchema>;
export const MemoryProviderRevisionDtoSchema = revisionSchema(MemoryProviderConfigurationDtoSchema);
export type MemoryProviderRevisionDto = Static<typeof MemoryProviderRevisionDtoSchema>;
export const RuntimeSettingsRevisionDtoSchema = revisionSchema(
  RuntimeSettingsConfigurationDtoSchema,
);
export type RuntimeSettingsRevisionDto = Static<typeof RuntimeSettingsRevisionDtoSchema>;

export const ModelUsage24hDtoSchema = Type.Object(
  {
    inputTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    outputTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    cacheReadTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    cacheWriteTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    outputTokensPerSecond: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
    cacheHitRate: Type.Union([Type.Number({ minimum: 0, maximum: 1 }), Type.Null()]),
    modelId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    models: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 500 }),
  },
  strict,
);
export type ModelUsage24hDto = Static<typeof ModelUsage24hDtoSchema>;

export const ModelUsageQueryDtoSchema = Type.Object(
  { modelId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })) },
  strict,
);
export type ModelUsageQueryDto = Static<typeof ModelUsageQueryDtoSchema>;

export const ModelUsageSuccessEnvelopeSchema = successEnvelopeSchema(ModelUsage24hDtoSchema);

export const RuntimeStatisticsDtoSchema = Type.Object(
  {
    generatedAt: IsoTimestampSchema,
    users: Type.Object(
      {
        total: Type.Integer({ minimum: 0 }),
        registered24h: Type.Integer({ minimum: 0 }),
        active7d: Type.Integer({ minimum: 0 }),
        disabled: Type.Integer({ minimum: 0 }),
      },
      strict,
    ),
    conversations: Type.Object(
      {
        total: Type.Integer({ minimum: 0 }),
        created24h: Type.Integer({ minimum: 0 }),
        active24h: Type.Integer({ minimum: 0 }),
        archived: Type.Integer({ minimum: 0 }),
      },
      strict,
    ),
    runs: Type.Object(
      {
        total: Type.Integer({ minimum: 0 }),
        queued: Type.Integer({ minimum: 0 }),
        running: Type.Integer({ minimum: 0 }),
        succeeded24h: Type.Integer({ minimum: 0 }),
        failed24h: Type.Integer({ minimum: 0 }),
        cancelled24h: Type.Integer({ minimum: 0 }),
        topModelFailure24h: Type.Optional(
          Type.Object(
            {
              category: Type.Union([
                Type.Literal("quota_exhausted"),
                Type.Literal("invalid_credentials"),
                Type.Literal("rate_limited"),
                Type.Literal("provider_unavailable"),
                Type.Literal("timeout"),
                Type.Literal("request_rejected"),
              ]),
              count: Type.Integer({ minimum: 1 }),
            },
            {
              ...strict,
              description:
                "failed24h 中次数最多的一类模型调用失败。每个运行按最后一次 Attempt 计一次，没有记录的失败不归入任何类别；全部没有记录时缺省。",
            },
          ),
        ),
      },
      strict,
    ),
    dispatch: Type.Object(
      { pending: Type.Integer({ minimum: 0 }), claimed: Type.Integer({ minimum: 0 }) },
      strict,
    ),
    sandboxes: Type.Object(
      {
        active: Type.Integer({ minimum: 0 }),
        paused: Type.Integer({ minimum: 0 }),
        cleanupPending: Type.Integer({ minimum: 0 }),
      },
      strict,
    ),
    memory: Type.Object(
      { pending: Type.Integer({ minimum: 0 }), failed: Type.Integer({ minimum: 0 }) },
      strict,
    ),
    automations: Type.Object(
      { active: Type.Integer({ minimum: 0 }), failedOccurrences24h: Type.Integer({ minimum: 0 }) },
      strict,
    ),
    skills: Type.Object(
      { published: Type.Integer({ minimum: 0 }), installed: Type.Integer({ minimum: 0 }) },
      strict,
    ),
    modelUsage24h: ModelUsage24hDtoSchema,
  },
  strict,
);
export const PlatformUserSummaryDtoSchema = Type.Object(
  {
    userId: IdSchema,
    email: Type.String({ maxLength: 254 }),
    displayName: Type.String({ minLength: 1, maxLength: 128 }),
    source: Type.Optional(Type.Literal("api_mapping")),
    status: Type.Union([Type.Literal("active"), Type.Literal("disabled")]),
    createdAt: IsoTimestampSchema,
    lastActiveAt: Type.Optional(IsoTimestampSchema),
    activeSessions: Type.Integer({ minimum: 0 }),
    conversationCount: Type.Integer({ minimum: 0 }),
    runCount: Type.Integer({ minimum: 0 }),
  },
  strict,
);
export type PlatformUserSummaryDto = Static<typeof PlatformUserSummaryDtoSchema>;

export const PlatformUserPageDtoSchema = Type.Object(
  {
    items: Type.Array(PlatformUserSummaryDtoSchema, { maxItems: 200 }),
    total: Type.Integer({ minimum: 0 }),
  },
  strict,
);
export type PlatformUserPageDto = Static<typeof PlatformUserPageDtoSchema>;

export const DeploymentSettingDescriptorDtoSchema = Type.Object(
  {
    key: Type.String({ minLength: 1, maxLength: 128 }),
    category: Type.Union([
      Type.Literal("bootstrap"),
      Type.Literal("secret"),
      Type.Literal("restart_required"),
    ]),
    source: Type.Literal("environment"),
    configured: Type.Boolean(),
    mutable: Type.Literal(false),
    description: Type.String({ minLength: 1, maxLength: 500 }),
  },
  strict,
);
export const AdminControlOverviewDtoSchema = Type.Object(
  {
    runtimeEnvironment: Type.Optional(
      Type.Union([Type.Literal("development"), Type.Literal("test"), Type.Literal("production")]),
    ),
    generation: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    activeModel: Type.Optional(ModelProviderRevisionDtoSchema),
    activeMemory: Type.Optional(MemoryProviderRevisionDtoSchema),
    activeRuntimeSettings: Type.Optional(RuntimeSettingsRevisionDtoSchema),
    statistics: RuntimeStatisticsDtoSchema,
    deploymentSettings: Type.Array(DeploymentSettingDescriptorDtoSchema, { maxItems: 256 }),
  },
  { ...strict, $id: "v1.AdminControlOverviewDto" },
);
export type AdminControlOverviewDto = Static<typeof AdminControlOverviewDtoSchema>;

export const CreateModelProviderDraftRequestSchema = Type.Composite(
  [
    Type.Omit(ModelProviderConfigurationDtoSchema, ["credentialConfigured", "protocol"]),
    Type.Object(
      {
        protocol: Type.Optional(ModelProviderProtocolSchema),
        apiKey: Type.Optional(Type.String({ minLength: 1, maxLength: 8_192 })),
        reuseCredentialFromRevision: Type.Optional(RevisionNumberSchema),
      },
      strict,
    ),
  ],
  strict,
);

export const CliModelDraftRequestSchema = Type.Composite(
  [
    Type.Omit(CreateModelProviderDraftRequestSchema, [
      "apiKey",
      "reuseCredentialFromRevision",
      "baseUrl",
    ]),
    Type.Object({
      baseUrl: Type.String({
        minLength: 9,
        maxLength: 2_048,
        pattern: "^https://[^/?#@]+(?:/[^?#]*)?$",
      }),
    }),
  ],
  strict,
);
export type CliModelDraftRequest = Static<typeof CliModelDraftRequestSchema>;
export const CliModelDraftSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Composite(
    [
      ModelProviderRevisionDtoSchema,
      Type.Object({
        credentialStatus: Type.Literal("pending_credential"),
        credentialSetupUrl: Type.String({ maxLength: 2_048 }),
      }),
    ],
    strict,
  ),
);

export const DiscoverModelProviderModelsRequestSchema = Type.Object(
  {
    providerKey: Type.Optional(ProviderKeySchema),
    protocol: Type.Optional(ModelProviderProtocolSchema),
    baseUrl: ProviderUrlSchema,
    apiKey: Type.Optional(Type.String({ minLength: 1, maxLength: 8_192 })),
    reuseCredentialFromRevision: Type.Optional(RevisionNumberSchema),
  },
  strict,
);
export type DiscoverModelProviderModelsRequest = Static<
  typeof DiscoverModelProviderModelsRequestSchema
>;

export function sameModelProviderBaseUrl(left: string, right: string): boolean {
  try {
    const normalize = (value: string) => {
      const url = new URL(value);
      return `${url.origin}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
    };
    return normalize(left) === normalize(right);
  } catch {
    return false;
  }
}

const DiscoveredModelDtoSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 255 }),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    protocol: Type.Optional(ModelProviderProtocolSchema),
    reasoning: Type.Optional(Type.Boolean()),
    input: Type.Optional(
      Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
        minItems: 1,
        maxItems: 2,
        uniqueItems: true,
      }),
    ),
    contextWindow: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000_000 })),
    maxTokens: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000_000 })),
    pricing: Type.Optional(ModelPricingDtoSchema),
  },
  strict,
);
const DiscoverModelProviderModelsResponseDtoSchema = Type.Object(
  {
    protocol: ModelProviderProtocolSchema,
    items: Type.Array(DiscoveredModelDtoSchema, { maxItems: 2_000 }),
  },
  strict,
);
export type DiscoverModelProviderModelsResponseDto = Static<
  typeof DiscoverModelProviderModelsResponseDtoSchema
>;
export const DiscoverModelProviderModelsSuccessEnvelopeSchema = successEnvelopeSchema(
  DiscoverModelProviderModelsResponseDtoSchema,
);

export const ModelProviderControlRevisionRequestSchema = Type.Object(
  { expectedVersionToken: VersionTokenSchema },
  strict,
);
export type ModelProviderControlRevisionRequest = Static<
  typeof ModelProviderControlRevisionRequestSchema
>;

export const CreateMemoryProviderDraftRequestSchema = Type.Composite(
  [
    MemoryProviderConfigurationDtoSchema,
    Type.Object({ reason: Type.Optional(ChangeReasonSchema) }, strict),
  ],
  strict,
);

const SaveConfigurationExpectationSchema = Type.Object(
  { expectedGeneration: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) },
  strict,
);

export const SaveModelProviderConfigurationRequestSchema = Type.Composite(
  [CreateModelProviderDraftRequestSchema, SaveConfigurationExpectationSchema],
  strict,
);
export type SaveModelProviderConfigurationRequest = Static<
  typeof SaveModelProviderConfigurationRequestSchema
>;

export const SaveMemoryProviderConfigurationRequestSchema = Type.Composite(
  [
    CreateMemoryProviderDraftRequestSchema,
    SaveConfigurationExpectationSchema,
    Type.Object(
      {
        apiKey: Type.Optional(Type.String({ minLength: 1, maxLength: 8192 })),
        reuseCredentialFromRevision: Type.Optional(
          Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
        ),
      },
      strict,
    ),
  ],
  strict,
);
export type SaveMemoryProviderConfigurationRequest = Static<
  typeof SaveMemoryProviderConfigurationRequestSchema
>;

export const CreateRuntimeSettingsDraftRequestSchema = Type.Composite(
  [RuntimeSettingsConfigurationDtoSchema, Type.Object({ reason: ChangeReasonSchema }, strict)],
  strict,
);
export type CreateRuntimeSettingsDraftRequest = Static<
  typeof CreateRuntimeSettingsDraftRequestSchema
>;

export const ProbeControlRevisionRequestSchema = Type.Object(
  { expectedVersionToken: VersionTokenSchema, reason: Type.Optional(ChangeReasonSchema) },
  strict,
);
export type ProbeControlRevisionRequest = Static<typeof ProbeControlRevisionRequestSchema>;

export const PublishControlRevisionRequestSchema = ProbeControlRevisionRequestSchema;
export type PublishControlRevisionRequest = Static<typeof PublishControlRevisionRequestSchema>;

export const UpdatePlatformUserStatusRequestSchema = Type.Object(
  {
    status: Type.Union([Type.Literal("active"), Type.Literal("disabled")]),
    reason: Type.Optional(ChangeReasonSchema),
  },
  strict,
);
export type UpdatePlatformUserStatusRequest = Static<typeof UpdatePlatformUserStatusRequestSchema>;

export const PlatformUserPathSchema = Type.Object({ userId: IdSchema }, strict);
export type PlatformUserPath = Static<typeof PlatformUserPathSchema>;

export const PlatformUserQuerySchema = Type.Object(
  {
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  strict,
);

export const ControlRevisionPathSchema = Type.Object(
  { providerKey: ProviderKeySchema, revision: RevisionNumberSchema },
  strict,
);
export type ControlRevisionPath = Static<typeof ControlRevisionPathSchema>;

export const ControlAuditEventDtoSchema = Type.Object(
  {
    auditId: IdSchema,
    actorUserId: IdSchema,
    actorName: Type.Optional(Type.String({ minLength: 1 })),
    objectKind: Type.Union([
      Type.Literal("model_provider"),
      Type.Literal("memory_provider"),
      Type.Literal("runtime_settings"),
    ]),
    objectKey: Type.String({ minLength: 1, maxLength: 64 }),
    revision: RevisionNumberSchema,
    action: Type.Union([
      Type.Literal("create_draft"),
      Type.Literal("probe"),
      Type.Literal("publish"),
      Type.Literal("rollback"),
    ]),
    reason: ChangeReasonSchema,
    outcome: Type.Union([Type.Literal("succeeded"), Type.Literal("failed")]),
    createdAt: IsoTimestampSchema,
  },
  strict,
);
export type ControlAuditEventDto = Static<typeof ControlAuditEventDtoSchema>;

export const ModelProviderRevisionListDtoSchema = Type.Object(
  { items: Type.Array(ModelProviderRevisionDtoSchema, { maxItems: 500 }) },
  strict,
);
export const MemoryProviderRevisionListDtoSchema = Type.Object(
  { items: Type.Array(MemoryProviderRevisionDtoSchema, { maxItems: 500 }) },
  strict,
);
export const RuntimeSettingsRevisionListDtoSchema = Type.Object(
  { items: Type.Array(RuntimeSettingsRevisionDtoSchema, { maxItems: 500 }) },
  strict,
);
export const ControlAuditListDtoSchema = Type.Object(
  { items: Type.Array(ControlAuditEventDtoSchema, { maxItems: 200 }) },
  strict,
);
export const PiModelCatalogProviderListDtoSchema = Type.Object(
  { items: Type.Array(PiModelCatalogProviderDtoSchema, { maxItems: 100 }) },
  strict,
);
export const PiModelCatalogModelListDtoSchema = Type.Object(
  { items: Type.Array(PiModelCatalogModelDtoSchema, { maxItems: 100 }) },
  strict,
);

export const AdminControlOverviewSuccessEnvelopeSchema = successEnvelopeSchema(
  AdminControlOverviewDtoSchema,
);
export const ModelProviderRevisionSuccessEnvelopeSchema = successEnvelopeSchema(
  ModelProviderRevisionDtoSchema,
);
export const MemoryProviderRevisionSuccessEnvelopeSchema = successEnvelopeSchema(
  MemoryProviderRevisionDtoSchema,
);
export const ModelProviderRevisionListSuccessEnvelopeSchema = successEnvelopeSchema(
  ModelProviderRevisionListDtoSchema,
);
export const MemoryProviderRevisionListSuccessEnvelopeSchema = successEnvelopeSchema(
  MemoryProviderRevisionListDtoSchema,
);
export const RuntimeSettingsRevisionSuccessEnvelopeSchema = successEnvelopeSchema(
  RuntimeSettingsRevisionDtoSchema,
);
export const RuntimeSettingsRevisionListSuccessEnvelopeSchema = successEnvelopeSchema(
  RuntimeSettingsRevisionListDtoSchema,
);
export const ControlAuditListSuccessEnvelopeSchema =
  successEnvelopeSchema(ControlAuditListDtoSchema);
export const PiModelCatalogProviderListSuccessEnvelopeSchema = successEnvelopeSchema(
  PiModelCatalogProviderListDtoSchema,
);
export const PiModelCatalogModelListSuccessEnvelopeSchema = successEnvelopeSchema(
  PiModelCatalogModelListDtoSchema,
);
export const PlatformUserPageSuccessEnvelopeSchema =
  successEnvelopeSchema(PlatformUserPageDtoSchema);
export const PlatformUserSummarySuccessEnvelopeSchema = successEnvelopeSchema(
  PlatformUserSummaryDtoSchema,
);

const IdentityProviderKeyAdminSchema = Type.Union([
  Type.Literal("google"),
  Type.Literal("github"),
  Type.Literal("wechat"),
  Type.Literal("qq"),
]);

const customIdentityFields = {
  enabled: Type.Boolean(),
  displayName: Type.String({ maxLength: 128 }),
  protocol: Type.Union([Type.Literal("oidc"), Type.Literal("oauth2")]),
  issuerUrl: Type.Optional(ProviderUrlSchema),
  authorizationUrl: Type.Optional(ProviderUrlSchema),
  tokenUrl: Type.Optional(ProviderUrlSchema),
  userInfoUrl: Type.Optional(ProviderUrlSchema),
  clientId: Type.String({ maxLength: 512 }),
  scopes: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), { maxItems: 32 }),
  tokenEndpointAuth: Type.Optional(
    Type.Union([Type.Literal("client_secret_post"), Type.Literal("client_secret_basic")]),
  ),
  disableBuiltinLogin: Type.Boolean(),
};

export const IdentityAdminConfigurationDtoSchema = Type.Object(
  {
    versionToken: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    emailPasswordEnabled: Type.Boolean(),
    emailVerificationEnabled: Type.Boolean(),
    emailFromAddress: Type.Optional(Type.String({ format: "email", maxLength: 320 })),
    emailFromName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    smtpHost: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    smtpPort: Type.Integer({ minimum: 1, maximum: 65_535 }),
    smtpSecure: Type.Boolean(),
    smtpUsername: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    smtpPasswordConfigured: Type.Boolean(),
    registrationEnabled: Type.Boolean(),
    phoneEnabled: Type.Boolean(),
    smsWebhookUrl: Type.Optional(ProviderUrlSchema),
    smsWebhookSecretConfigured: Type.Boolean(),
    customOidc: Type.Optional(
      Type.Object({ ...customIdentityFields, secretConfigured: Type.Boolean() }, strict),
    ),
    providers: Type.Array(
      Type.Object(
        {
          key: IdentityProviderKeyAdminSchema,
          enabled: Type.Boolean(),
          clientId: Type.String({ maxLength: 512 }),
          secretConfigured: Type.Boolean(),
        },
        strict,
      ),
      { minItems: 4, maxItems: 4 },
    ),
    updatedAt: Type.Optional(IsoTimestampSchema),
    updatedBy: Type.Optional(IdSchema),
  },
  strict,
);
export type IdentityAdminConfigurationDto = Static<typeof IdentityAdminConfigurationDtoSchema>;

export const UpdateIdentityAdminConfigurationRequestSchema = Type.Object(
  {
    expectedVersionToken: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    emailPasswordEnabled: Type.Boolean(),
    emailVerificationEnabled: Type.Boolean(),
    emailFromAddress: Type.Optional(Type.String({ format: "email", maxLength: 320 })),
    emailFromName: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    smtpHost: Type.Optional(Type.String({ minLength: 1, maxLength: 253 })),
    smtpPort: Type.Integer({ minimum: 1, maximum: 65_535 }),
    smtpSecure: Type.Boolean(),
    smtpUsername: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    smtpPassword: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    registrationEnabled: Type.Boolean(),
    phoneEnabled: Type.Boolean(),
    smsWebhookUrl: Type.Optional(ProviderUrlSchema),
    smsWebhookSecret: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    customOidc: Type.Optional(
      Type.Object(
        {
          ...customIdentityFields,
          clientSecret: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
        },
        strict,
      ),
    ),
    providers: Type.Array(
      Type.Object(
        {
          key: IdentityProviderKeyAdminSchema,
          enabled: Type.Boolean(),
          clientId: Type.String({ maxLength: 512 }),
          clientSecret: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
        },
        strict,
      ),
      { minItems: 4, maxItems: 4 },
    ),
    reason: Type.Optional(ChangeReasonSchema),
  },
  strict,
);
export type UpdateIdentityAdminConfigurationRequest = Static<
  typeof UpdateIdentityAdminConfigurationRequestSchema
>;
export const IdentityAdminConfigurationSuccessEnvelopeSchema = successEnvelopeSchema(
  IdentityAdminConfigurationDtoSchema,
);
