// 此文件由管理 OpenAPI 生成。请运行 pnpm admin:openapi:generate。
type Schema_b2064d6537846174 = {
  code: string;
  expiresAt: string;
  intervalSeconds: number;
  authorizationUrl: string;
};
type Schema_20ae4a8fa334bb60 = {
  name: string;
  expiresAt: string;
  workspaceId?: string;
  delegatedScopes?: Array<
    | "external-tools:write"
    | "skill:publish"
    | "model-providers:write"
    | "user-app:write"
    | "user-app-runs:read"
    | "validation-artifacts:read"
  >;
};
type Schema_9c5905ec93ff7ca9 = { version: "v1"; requestId: string; data: { authorized: true } };
type Schema_9bd5c6975513303b = {
  code: string;
  writeAccess: boolean;
  workspaceId?: string;
  delegatedScopes?: Array<
    | "external-tools:write"
    | "skill:publish"
    | "model-providers:write"
    | "user-app:write"
    | "user-app-runs:read"
    | "validation-artifacts:read"
  >;
};
type Schema_60fefa0026be26eb = {
  version: "v1";
  requestId: string;
  data:
    | { status: "pending" }
    | { status: "slow_down" }
    | { status: "expired" }
    | { status: "authorized"; expiresAt: string; autoRenew?: boolean };
};
type Schema_f96f516df540efa2 = {
  version: "v1";
  requestId: string;
  data: { status: "revoked" | "inactive" };
};
type Schema_96d0a790a4f592b4 = {
  canRead: boolean;
  canWrite: boolean;
  canPublish: boolean;
  expiresAt?: string;
  autoRenew?: boolean;
  workspaceId?: string;
  delegatedScopes?: Array<
    | "external-tools:write"
    | "skill:publish"
    | "model-providers:write"
    | "user-app:write"
    | "user-app-runs:read"
    | "validation-artifacts:read"
  >;
};
type Schema_6fd0f36e4a9b1e22 = {
  canManage: boolean;
  defaultHarnessPrompt: string;
  builtinToolLimit: Array<string>;
  sandboxBrowserStatus?: Schema_be60e0687602fe86;
  pinnedModelOptions: Array<Schema_0d4193c087e50a6f>;
  skillOptions: Array<Schema_e782056a3fedab2b>;
  externalToolOptions: Array<Schema_ef0ffe0c67aa6ff9>;
  items: Array<Schema_a94ff9078b076c4e>;
};
type AgentDefinitionResponse = { definition: AgentDefinitionDto; revision?: AgentRevisionDto };
type Schema_2830f5f979744ac8 = {
  id: string;
  revisionId: string;
  content: AgentRevisionContent;
  versionNotes?: string;
  expectedGeneration: number;
};
type Schema_5a934d2999d1bbb2 = {
  version: "v1";
  requestId: string;
  data: { definition: AgentDefinitionDto; items: Array<Schema_eecd3a460fc47a57> };
};
type Schema_01f6677975211724 = {
  id: string;
  definitionId: string;
  revision: number;
  status: "draft" | "published" | "revoked";
  content: AgentRevisionContent;
  versionNotes?: string;
  digest: string;
  createdAt: string;
  createdBy: string;
  createdByDisplayName?: string;
  definitionGeneration?: number;
};
type Schema_8187812f91352530 = {
  revisionId: string;
  content: AgentRevisionContent;
  versionNotes?: string;
  expectedGeneration: number;
};
type AgentRevisionDto = {
  id: string;
  definitionId: string;
  revision: number;
  status: "draft" | "published" | "revoked";
  content: AgentRevisionContent;
  versionNotes?: string;
  digest: string;
  createdAt: string;
  createdBy: string;
  createdByDisplayName?: string;
};
type Schema_b6ad1ad613d87328 = {
  version: "v1";
  requestId: string;
  data: { valid: true; definitionId: string } | Schema_1acbbbb4a60f130e;
};
type Schema_d7eb107f1806288f = {
  version: "v1";
  requestId: string;
  data: AgentDefinitionDto | { status: "pending_confirmation"; confirmationUrl: string };
};
type Schema_c908dcbf4085d6e8 = {
  outcome: "published" | "restored" | "not_published";
  reason: string;
  recordedAt: string;
};
type AgentDefinitionDto = {
  id: string;
  status: "draft" | "published" | "disabled" | "revoked";
  generation: number;
  currentRevisionId?: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_c28623d7ba2f7871 = {
  id: string;
  status: "published";
  generation: number;
  currentRevisionId: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_80cb58155caf1872 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_4f493e00e0fe55b1> };
};
type Schema_71b16b897ee5b453 = {
  revision: number;
  versionToken: number;
  status: "draft" | "active" | "retired";
  configuration: Schema_1563406f4420ced2;
  probeStatus: "untested" | "healthy" | "failed";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
  credentialStatus: "pending_credential";
  credentialSetupUrl: string;
};
type Schema_4ba54f560d85f2ec = {
  providerKey: string;
  displayName: string;
  defaultModelId: string;
  models: Array<Schema_dcdee53835cde8b4>;
  protocol?:
    | "openai-completions"
    | "openai-responses"
    | "anthropic-messages"
    | "google-generative-ai";
  baseUrl: string;
};
type Schema_4f493e00e0fe55b1 = {
  revision: number;
  versionToken: number;
  status: "draft" | "active" | "retired";
  configuration: Schema_1563406f4420ced2;
  probeStatus: "untested" | "healthy" | "failed";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
};
type Schema_ff42407c43cf8854 = {
  drafts: Array<Schema_261b4908a91317f2>;
  httpDrafts?: Array<Schema_425238ed51eb57af>;
  batches: Array<Schema_3482173e2a5b6f7b>;
};
type Schema_261b4908a91317f2 = {
  draftId: string;
  source: "mcp";
  displayName: string;
  serverName: string;
  endpoint: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write" | "destructive";
  idempotent: boolean;
  credentialConfigured: boolean;
  credentialStatus?: "pending_credential";
  credentialSetupUrl?: string;
  generation: number;
  publishedBatchCount: number;
  createdAt: string;
  updatedAt: string;
};
type Schema_49d3d1a6f8b25baa = {
  draftId: string;
  settings: Schema_c7fd46be7664ecac;
  credential?: string;
  expectedGeneration: number;
};
type Schema_c7fd46be7664ecac = {
  displayName: string;
  serverName: string;
  endpoint: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write" | "destructive";
  idempotent: boolean;
};
type Schema_0d58e61762a09266 = {
  draftId: string;
  generation: number;
  publishable: boolean;
  failure?: { code: string; message: string };
  tools: Array<
    | Schema_b9d18e775847ebaf
    | { accepted: false; remoteToolName?: string; reason: string; reasonMessage: string }
  >;
};
type Schema_3482173e2a5b6f7b = {
  batchId: string;
  draftId: string;
  sequence: number;
  displayName: string;
  source: "mcp" | "http";
  serverName: string;
  endpoint: string;
  draftGeneration: number;
  createdAt: string;
  createdBy: string;
  revoked: boolean;
  revokedAt?: string;
  revocationReason?: string;
  tools: Array<Schema_64b0ea801601380c>;
};
type SkillSubmissionPageDto = { items: Array<SkillSubmissionDto>; nextCursor?: string };
type SkillSubmissionDto = {
  submissionId: string;
  skillId?: string;
  canonicalKey: string;
  displayName: string;
  publisher: string;
  version: string;
  description: string;
  compatibility: string;
  sourceUrl: string;
  sourceRevision: string;
  licenseSpdx?: string;
  status: "draft" | "submitted" | "approved" | "rejected" | "published" | "revoked";
  securityStatus: "restricted";
  packageDigest: string;
  entrypointDigest: string;
  fileCount: number;
  totalBytes: number;
  versionToken: number;
  currentPublished?: { submissionId: string; versionToken: number };
  createdBy: string;
  reviewedBy?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
  files: Array<SkillSubmissionFileDto>;
  entrypointMarkdown: string;
};
type Schema_f7039169f6da9c01 = {
  canonicalKey: string;
  displayName: string;
  publisher: string;
  version?: string;
  description: string;
  compatibility?: string;
  sourceUrl?: string;
  sourceRevision?: string;
  licenseSpdx?: string;
  files: Array<Schema_51b80db1a27a1236>;
};
type Schema_87b0c34931ac8930 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_14abc1d7641b7b76> };
};
type Schema_885e3c21656231e5 = {
  enabled: boolean;
  agentDefinitionId: string;
  generation: number;
  agent?: AvailableAgentDto;
  agentUsesTenantSkills?: boolean;
};
type Schema_228f5e4599acb16d = {
  status: "pending_confirmation";
  agent: AvailableAgentDto;
  expectedGeneration: number;
  confirmationUrl: string;
};
type Schema_d0b62ba5d46c2fb0 = {
  generation: number;
  features: {
    teams: boolean;
    personalization: boolean;
    cloudDrive: boolean;
    scheduledTasks: boolean;
    skillCenter: boolean;
  };
  team: Schema_815bd3b0997ff871;
  mail: { configured: boolean; configurationPath: "/user-app?tab=auth" };
};
type Schema_07fd129a3f8a7703 = {
  features: {
    teams: boolean;
    personalization: boolean;
    cloudDrive: boolean;
    scheduledTasks: boolean;
    skillCenter: boolean;
  };
  team: Schema_815bd3b0997ff871;
  expectedGeneration: number;
  requestId: string;
};
type Schema_0f6d6c96ff4dd7f8 = { tenantId: string; threadId: string; runId: string };
type Schema_6a75cbd6fe3df7af = {
  definitionId: string;
  revisionId: string;
  threadId?: string;
  message: string;
  mocks?: { [key: string]: unknown };
};
type Schema_3ea75e826f0afffc = {
  version: "v1";
  requestId: string;
  data: { canCreate: boolean; items: Array<Schema_43f0fe9a60711508>; nextCursor?: string };
};
type Schema_6864d62ef90abf49 = {
  version: "v1";
  requestId: string;
  data: Schema_0e1bab839460d80a | Schema_d1d36cfd177362fd;
};
type Schema_75f7f41d77a32c03 = {
  name: string;
  description: string;
  reviewer?: { model: Schema_12adb3e6eeeca451; rubric?: string; includeToolResults?: boolean };
};
type Schema_1894d5e52b9fa27f = {
  name?: string;
  description?: string;
  reviewer?: {
    model: Schema_12adb3e6eeeca451;
    rubric?: string;
    includeToolResults?: boolean;
  } | null;
};
type Schema_fe9fc6a11f43ecf2 = {
  version: "v1";
  requestId: string;
  data: Schema_7c81bb73ad2b1d1d | Schema_4979512856b2e14f;
};
type Schema_8d5334e077a8c76b = {
  suiteId: string;
  contentVersion: number;
  changedCaseIds: Array<string>;
};
type Schema_0c4efec8f6cba131 = {
  expectedContentVersion: number;
  operations: Array<
    | { op: "add"; value: Schema_0f1049ce8763ab58 }
    | { op: "update"; caseId: string; changes: Schema_ef1641c398f1bcd8 }
    | { op: "retire"; caseId: string }
  >;
};
type Schema_f07e0676fe137000 = {
  version: "v1";
  requestId: string;
  data:
    | { contentAccess: true; models: Array<Schema_81300ffa8a2a7755> }
    | { contentAccess: false; models: Array<never> };
};
type Schema_ec8d2b064e34af66 = {
  suiteId: string;
  suiteVersion: number;
  totalCases: number;
  totalRuns: number;
  maxSimulatedReplies?: number;
  missingTools: Array<Schema_e81ce3613ab0125e>;
  estimate: Schema_8a9d941ee25df29f | null;
};
type Schema_a9de8b72f371a7e5 = {
  expectedContentVersion: number;
  targets: Array<{ definitionId: string; revisionId: string }>;
  maxConcurrency: number;
  repeats?: number;
  caseIds?: Array<string>;
};
type Schema_b5e9843fc4cfa35b = {
  batchId?: string;
  batchIds: Array<string>;
  batches: Array<Schema_6927ca1af8dd5312>;
  missingTools: Array<Schema_e81ce3613ab0125e>;
};
type Schema_19b8f6d2ca4f4e53 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_6927ca1af8dd5312>; nextCursor?: string };
};
type Schema_6927ca1af8dd5312 = {
  batchId: string;
  target: Schema_ccad6e0f7e4ae9c6;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number | null;
  averageScore?: number | null;
  suiteId: string;
  suiteVersion: number;
  maxConcurrency: number;
  sampleGroupId?: string;
  sampleGroup?: Schema_8969d73efa5a771f;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  scoredCases?: number;
  cancelledCases: number;
  finishedAt?: string;
  canCancel: boolean;
  waitReason?: { code: "user_run_limit"; limit: number };
  metrics: Schema_8a9d941ee25df29f;
};
type Schema_c88023fd79d25423 = {
  batchId: string;
  cancellation: "requested" | "already_requested" | "already_settled";
};
type Schema_603c63f0483b7910 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_0bf65df7b5823fd0>; nextCursor?: string };
};
type Schema_f6fa1acd5d84fe56 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_2e76950bd4554fc6>; nextCursor?: string };
};
type Schema_ad242fadf7a04bed = {
  baselineBatchId: string | null;
  columns: Array<Schema_4cdbf506a7852bf1>;
  rows: Array<Schema_f06f0f1fcd8a6453 | Schema_14cac9d01656cc8c>;
  nextCursor?: string;
};
type Schema_c6517f4bd24e66eb = {
  version: "v1";
  requestId: string;
  data: Schema_b90b5ab81824c586 | (Schema_ebbe88638c3ce30b | Schema_bbaaa279b924f97b);
};
type Schema_b00ccb64c1d2ae87 = {
  name: string;
  input: string;
  finalReply: string;
  turns: Array<{ input: string; finalReply: string }>;
  toolCalls: Array<Schema_e22f9d28617e573c | Schema_a7af12dba5380928>;
};
type Schema_df673f26b7dd7456 = {
  version: "v1";
  requestId: string;
  data: Schema_c8b777ee478ed0b2 | Schema_e08753920d5e9fdf;
};
type Schema_f3b3fa370a9e42e6 = {
  version: "v1";
  requestId: string;
  data: { outcome: "passed" | "failed" | "unknown" | "scored"; score?: number };
};
type Schema_bb9d22d5e20cbf8c = {
  items: Array<Schema_9d2423f76b4ced22>;
  nextCursor?: string;
  contentAccess: boolean;
  archivedHidden?: boolean;
  qualityCoverage?: { judged: number; unjudged: number };
};
type Schema_44ea740aba1b98c6 = {
  tenantId?: string;
  status?: "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  createdFrom?: string;
  createdTo?: string;
  agentDefinitionId?: string;
  agentRevisionId?: string;
  origin?: "normal" | "playground" | "evaluation" | "api" | "formal";
  excludeArchived?: boolean;
  search?: string;
  cursor?: string;
  limit?: number;
  screeningCategory?: Schema_a2a682e1b98e0817 | "has_issue";
  screeningLabel?: Schema_f7d87fb509cb200d;
  screeningStatus?:
    | "not_screened"
    | "queued"
    | "processing"
    | "completed"
    | "needs_review"
    | "cancelled"
    | "failed";
  screeningMetric?: "incomplete" | "constraint_violation" | "fact_conflict" | "better_path";
};
type Schema_e9a2b56fe582fc7e = {
  run: Schema_113a54ca4f094ee9;
  attemptId?: string;
  timeline: { records: Array<Schema_b12268890b047066>; stats: Schema_185de4a2ac798a22 };
  contentAccess: boolean;
  auditId?: string;
};
type Schema_83570085c0d45616 = {
  run: Schema_113a54ca4f094ee9;
  attemptId?: string;
  timeline: { records: Array<Schema_b12268890b047066>; stats: Schema_185de4a2ac798a22 };
  contentAccess: boolean;
  auditId: string;
};
type Schema_7a1afab113f98547 = {
  version: "v1";
  requestId: string;
  data: {
    events: Array<{ [key: string]: unknown }>;
    bytes: number;
    hasMore: boolean;
    nextCursor?: string;
  };
};
type Schema_7512661da0fadc51 = { items: Array<{ id: string; name: string; sizeBytes: number }> };
type Schema_44afb0d69b49002a = {
  matchedRuns: number;
  suspiciousRuns: number;
  plannedRuns: number;
  credentialConfigured: boolean;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  inputUsdPerMillion: number;
  windowDays: number;
  excludedRuns?: Array<Schema_2d465ba85df29fff>;
};
type Schema_ab383263a339497b = {
  tenantId: string;
  agentDefinitionIds?: Array<string>;
  agentRevisionId?: string;
  createdFrom: string;
  createdTo: string;
  origin?: "normal" | "api";
  selection?: "suspect" | "recent" | "random" | "all";
  limit?: number;
  runIds?: Array<string>;
  refresh?: true;
};
type Schema_4fc6bc28c875b8f5 = {
  id: string;
  tenantId: string;
  createdAt: string;
  status: "queued" | "running" | "completed" | "cancelled";
  scope: Schema_ab383263a339497b;
  total: number;
  processed: number;
  issues: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  historicalResults?: boolean;
  reusedRuns?: number;
  reusedFinishedAt?: string;
  categoryCounts?: Schema_e3d479ab34706f61;
};
type Schema_ef76df7d5cb24f85 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_21fd2be0624a3dec>; nextCursor?: string };
};
type Schema_1f6bb18f43ba5220 = {
  version: "v1";
  requestId: string;
  data: {
    reviewerConfigured?: boolean;
    items: Array<Schema_11dcd3c6f3fc3817 | Schema_67353f68b120e2a6>;
  };
};
type Schema_7035472565f66617 = {
  items: Array<Schema_6ca48faeb6d569f5>;
  locale?: "zh" | "en";
  timeZone?: string;
  omitPlaceholders?: boolean;
  suiteId?: string;
};
type Schema_f13c2107ec2de7df = {
  suiteId: string;
  contentVersion: number;
  reviewerConfigured: boolean;
  items: Array<Schema_6e000ecdfb2d6157 | Schema_67353f68b120e2a6>;
};
type Schema_c7f7b9f2c5d59361 = {
  tenantId: string;
  runId: string;
  name?: string;
  assertions: Array<Schema_67c4b6700f5fc22b>;
  priorTurnCount?: number;
  textOnly?: boolean;
};
type Schema_dc29785a04e88df7 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_4fc6bc28c875b8f5>; nextCursor?: string };
};
type Schema_d5c2629870020e6f = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_4e30b759e1376367>; nextCursor?: string };
};
type Schema_23da94e2e78c0d9f = {
  from: string;
  to: string;
  totalVersions: number;
  questionSetVersion: "full-context-v1" | "full-context-v2" | "full-context-v3";
  versions: Array<Schema_a29cc16d1e3206ed>;
};
type Schema_7483e2a51e38e680 = {
  displayName: string;
  serverName: string;
  endpoint: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write";
  httpSpec: Schema_d4298a2e2d4b9db1;
  draftId: string;
  generation: number;
  credentialConfigured: boolean;
  candidateVersionId: string;
  credentialSetupUrl?: string;
};
type Schema_10aa8e249a45094a = {
  draftId: string;
  expectedGeneration: number;
  settings: Schema_c12a36791e9e6575;
};
type Schema_c12a36791e9e6575 = {
  displayName: string;
  serverName: string;
  endpoint: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write";
  httpSpec: Schema_d4298a2e2d4b9db1;
};
type Schema_be60e0687602fe86 = {
  status: "ready" | "unverified" | "missing_template" | "unmanaged";
  configuredProviders: Array<"cube" | "e2b" | "tencent-ags" | "aliyun">;
  missingProviders: Array<"cube" | "e2b" | "tencent-ags" | "aliyun">;
  minMemoryMb: number;
  summary: string;
  probeFailureCode?: "BROWSER_MEMORY_INSUFFICIENT" | "BROWSER_RUNTIME_UNAVAILABLE";
};
type Schema_0d4193c087e50a6f = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  modelId: string;
};
type Schema_e782056a3fedab2b = {
  skillId: string;
  displayName: string;
  description: string;
  versions: Array<string>;
  versionLabels?: Array<{ version: string; versionLabel: string }>;
};
type Schema_ef0ffe0c67aa6ff9 = {
  toolVersionId: string;
  source: "mcp" | "http";
  modelToolName: string;
  description: string;
  batchName: string;
};
type Schema_a94ff9078b076c4e = {
  definition: AgentDefinitionDto;
  revision?: Schema_0da0578cf2295375;
  description: string;
  pendingDraftRevisionId: string | null;
  pendingDraftRevision: number | null;
};
type AgentRevisionContent = {
  displayName: string;
  description: string;
  avatarRef?: string;
  welcomeMessage?: string;
  suggestedQuestions: Array<string>;
  operatorInstructions: string;
  harnessPrompt?: string;
  model: { mode: "platform_default" } | Schema_0d4193c087e50a6f;
  tools: { mode: "platform_default" } | Schema_512f8806ed1549a9;
  skillVersions: Array<{ skillId: string; version: string }>;
  includeTenantSkills: boolean;
  sandboxTemplateId?: string;
  sandboxIdleAction: "pause" | "kill";
  browserEnabled?: boolean;
  memory: { mode: "platform_default" } | { mode: "configured"; longTermEnabled: boolean };
};
type Schema_eecd3a460fc47a57 = {
  id: string;
  definitionId: string;
  revision: number;
  status: "draft" | "published" | "revoked";
  versionNotes?: string;
  digest: string;
  createdAt: string;
  createdBy: string;
  createdByDisplayName?: string;
  displayName: string;
  changedSections?: Array<
    "instructions" | "model" | "tools" | "skills" | "sandbox" | "memory" | "display"
  >;
  isCurrent?: boolean;
  publicationDecision?: Schema_c908dcbf4085d6e8;
  hasEvaluations: boolean;
};
type Schema_1acbbbb4a60f130e = {
  valid: false;
  errors: Array<{ path: string; code: string; message: string }>;
};
type Schema_1563406f4420ced2 = {
  providerKey: string;
  displayName: string;
  protocol:
    | "openai-completions"
    | "openai-responses"
    | "anthropic-messages"
    | "google-generative-ai";
  baseUrl: string;
  credentialConfigured: boolean;
  defaultModelId: string;
  models: Array<Schema_dcdee53835cde8b4>;
};
type Schema_dcdee53835cde8b4 = {
  id: string;
  name: string;
  protocol?:
    | "openai-completions"
    | "openai-responses"
    | "anthropic-messages"
    | "google-generative-ai";
  enabled: boolean;
  reasoning: boolean;
  input: Array<"text" | "image">;
  contextWindow: number;
  maxTokens: number;
  pricing?: Schema_3b407154920b507e;
};
type Schema_425238ed51eb57af = {
  draftId: string;
  displayName: string;
  generation: number;
  credentialConfigured: boolean;
  credentialSetupUrl?: string;
};
type Schema_b9d18e775847ebaf = {
  accepted: true;
  remoteToolName: string;
  modelToolName: string;
  description: string;
  inputSchemaDigest: string;
};
type Schema_64b0ea801601380c = {
  toolVersionId: string;
  modelToolName: string;
  remoteToolName: string | null;
  description: string;
  inputSchemaDigest: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write" | "destructive";
  idempotent: boolean;
  credentialConfigured: boolean;
  revoked: boolean;
};
type SkillSubmissionFileDto = {
  path: string;
  mediaType: string;
  sizeBytes: number;
  contentDigest: string;
};
type Schema_51b80db1a27a1236 = { path: string; mediaType: string; contentBase64: string };
type Schema_14abc1d7641b7b76 = {
  tenantId: string;
  displayName: string;
  kind: "personal" | "team";
  isDefault: boolean;
  ownerName?: string;
  apiUserId?: string;
};
type AvailableAgentDto = {
  id: string;
  displayName: string;
  description: string;
  avatarRef?: string;
  welcomeMessage?: string;
  suggestedQuestions: Array<string>;
};
type Schema_815bd3b0997ff871 = {
  maxTeamsPerCreator: number;
  maxMembersPerTeam: number | null;
  creationMode: "all" | "allowlist";
  creatorUserIds: Array<string>;
};
type Schema_43f0fe9a60711508 = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_149a2236a6d600fe;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
};
type Schema_0e1bab839460d80a = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_149a2236a6d600fe;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
  permissions: { canWrite: boolean; canExport: boolean; canLaunch: boolean };
  contentAccess: true;
  reviewer: {
    model: Schema_12adb3e6eeeca451;
    rubric?: string;
    includeToolResults?: boolean;
  } | null;
};
type Schema_d1d36cfd177362fd = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_149a2236a6d600fe;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
  permissions: { canWrite: false; canExport: false; canLaunch: false };
  contentAccess: false;
};
type Schema_12adb3e6eeeca451 = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  providerDigest?: string;
  modelId: string;
};
type Schema_7c81bb73ad2b1d1d = {
  contentAccess: true;
  contentVersion: number;
  items: Array<Schema_6a40bd07d93e047a>;
  nextCursor?: string;
};
type Schema_4979512856b2e14f = {
  contentAccess: false;
  contentVersion: number;
  items: Array<
    | { caseId: string; name: string; imported: false }
    | { caseId: string; imported: true; name: "[已脱敏导入用例]" }
  >;
  nextCursor?: string;
};
type Schema_0f1049ce8763ab58 = {
  goal?: string;
  maxTurns?: number;
  name: string;
  inputText: string;
  assertions: Array<Schema_67c4b6700f5fc22b>;
  toolResponses?: Array<{ toolName: string; status: number; body: string }>;
  attachments: Array<{ kind: "artifact"; artifactId: string } | Schema_4f329bd7d2e628ed>;
};
type Schema_ef1641c398f1bcd8 = {
  goal?: string | null;
  maxTurns?: number;
  name?: string;
  inputText?: string;
  assertions?: Array<Schema_67c4b6700f5fc22b>;
  toolResponses?: Array<{ toolName: string; status: number; body: string }>;
  attachments?: Array<
    | { kind: "artifact"; artifactId: string }
    | Schema_4f329bd7d2e628ed
    | { kind: "protected_copy"; copyId: string }
  >;
};
type Schema_81300ffa8a2a7755 = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  providerDigest: string;
  modelId: string;
};
type Schema_e81ce3613ab0125e = {
  target: { definitionId: string; revisionId: string };
  toolName: string;
  affectedCaseCount: number;
};
type Schema_8a9d941ee25df29f = {
  runUsage: Schema_640122e9947b2ea1;
  reviewUsage: Schema_640122e9947b2ea1;
  averageLatencyMs: number | null;
  latencyCoverage: Schema_65a5c1c81555d9cd;
};
type Schema_ccad6e0f7e4ae9c6 = {
  definitionId: string;
  revisionId: string;
  revisionStatus: "draft" | "published" | "revoked";
};
type Schema_8969d73efa5a771f = {
  repeatCount: number;
  requiredCases: number;
  passedAtLeastOnceCases: number;
  passedEveryTimeCases: number;
};
type Schema_0bf65df7b5823fd0 = {
  batchId: string;
  suiteId: string;
  suiteVersion: number;
  target: Schema_ccad6e0f7e4ae9c6;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  totalCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  scoredCases?: number;
  passRate: number | null;
  averageScore?: number | null;
  canCancel: boolean;
  createdAt: string;
  finishedAt?: string;
  sampleGroupId?: string;
  sampleGroup?: Schema_8969d73efa5a771f;
  suiteName: string;
  revision: number;
  caseSetDigest?: string;
  samples?: Array<Schema_decef61bd0239da1>;
};
type Schema_2e76950bd4554fc6 = {
  definitionId: string;
  displayName: string;
  batchCount: number;
  latestCompletedBatch: Schema_0bf65df7b5823fd0 | null;
};
type Schema_4cdbf506a7852bf1 = {
  batchId: string;
  target: Schema_ccad6e0f7e4ae9c6;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number | null;
  averageScore?: number | null;
  suiteId: string;
  suiteVersion: number;
  maxConcurrency: number;
  sampleGroupId?: string;
  sampleGroup?: Schema_8969d73efa5a771f;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  scoredCases?: number;
  cancelledCases: number;
  finishedAt?: string;
  canCancel: boolean;
  waitReason?: { code: "user_run_limit"; limit: number };
  metrics: Schema_8a9d941ee25df29f;
  comparedCases: number | null;
  passRateDelta: number | null;
  averageScoreDelta?: number | null;
  passedToUnknownCases: number;
  suiteVersionDiffers: boolean;
  reviewerConfigDiffers: boolean;
};
type Schema_f06f0f1fcd8a6453 = {
  cells: Array<Schema_1937741d4ad4b92d>;
  sampleRates?: Array<Schema_8ff05102b22523d6>;
  caseId: string;
  name: string;
  imported: false;
};
type Schema_14cac9d01656cc8c = {
  cells: Array<Schema_1937741d4ad4b92d>;
  sampleRates?: Array<Schema_8ff05102b22523d6>;
  caseId: string;
  imported: true;
  name: "[已脱敏导入用例]";
};
type Schema_b90b5ab81824c586 = {
  caseId: string;
  name: string;
  imported: boolean;
  turnCount?: number;
  stopReason?:
    | "completed"
    | "blocked"
    | "max_turns"
    | "simulation_error"
    | "run_failed"
    | "cancelled";
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "scored" | "cancelled";
  score?: number;
  assertions: Array<Schema_fe7b252db1564133>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_95d2ee59306b6ffe;
  metrics: Schema_8a9d941ee25df29f;
  contentAccess: true;
  content: Schema_4dde986fd291a0de;
};
type Schema_ebbe88638c3ce30b = {
  turnCount?: number;
  stopReason?:
    | "completed"
    | "blocked"
    | "max_turns"
    | "simulation_error"
    | "run_failed"
    | "cancelled";
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "scored" | "cancelled";
  score?: number;
  assertions: Array<Schema_fe7b252db1564133>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_95d2ee59306b6ffe;
  metrics: Schema_8a9d941ee25df29f;
  contentAccess: false;
  caseId: string;
  name: string;
  imported: false;
};
type Schema_bbaaa279b924f97b = {
  turnCount?: number;
  stopReason?:
    | "completed"
    | "blocked"
    | "max_turns"
    | "simulation_error"
    | "run_failed"
    | "cancelled";
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "scored" | "cancelled";
  score?: number;
  assertions: Array<Schema_fe7b252db1564133>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_95d2ee59306b6ffe;
  metrics: Schema_8a9d941ee25df29f;
  contentAccess: false;
  caseId: string;
  imported: true;
  name: "[已脱敏导入用例]";
};
type Schema_e22f9d28617e573c = {
  tool: string;
  idempotencyKey: string;
  request:
    | { method: string; path: string; body: string }
    | { arguments: { [key: string]: unknown } };
  response: { status: number; body: string } | null;
};
type Schema_a7af12dba5380928 = {
  tool: string;
  configured: true;
  request?: { arguments: { [key: string]: unknown } };
  response: { status: number; body: string };
};
type Schema_c8b777ee478ed0b2 = {
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  attemptId?: string;
  nextCursor?: string;
  contentAccess: true;
  evidenceGaps?: { missingEvents: number; incompleteArguments: boolean };
  events: Array<Schema_648a1b2ccbcf588f>;
};
type Schema_e08753920d5e9fdf = {
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  attemptId?: string;
  nextCursor?: string;
  contentAccess: false;
  events: Array<Schema_0e66f5c797807cb0>;
};
type Schema_9d2423f76b4ced22 = {
  tenantId: string;
  runId: string;
  threadId: string;
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
  userSource?: "api_mapping";
  conversationCreatorEmail?: string;
  conversationCreatorDisplayName?: string;
  agentDisplayName?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  origin: string | null;
  attemptCount: number;
  latestAttemptId?: string;
  latestAttemptStatus?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  modelCalls: number;
  toolCalls: number;
  failedToolCalls: number;
  errorCount: number;
  usage: Schema_ceab36c9fda89f76;
  screening?: Schema_e9bc6901c4c9f791;
};
type Schema_a2a682e1b98e0817 =
  | "model"
  | "instructions"
  | "skill"
  | "tool"
  | "sandbox"
  | "context_memory"
  | "user_input"
  | "external"
  | "other"
  | "insufficient_evidence"
  | "no_issue";
type Schema_f7d87fb509cb200d =
  | "invalid_tool_parameters"
  | "ignored_tool_error"
  | "wrong_tool"
  | "goal_drift"
  | "lost_conversation_state"
  | "stale_memory"
  | "constraint_ignored"
  | "unapproved_write"
  | "data_misread"
  | "knowledge_gap"
  | "incomplete_task"
  | "external_service_failure"
  | "persistent_external_failure"
  | "business_rule_violation";
type Schema_113a54ca4f094ee9 = {
  tenantId: string;
  runId: string;
  threadId: string;
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
  userSource?: "api_mapping";
  conversationCreatorEmail?: string;
  conversationCreatorDisplayName?: string;
  agentDisplayName?: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  origin: string | null;
  attemptCount: number;
  latestAttemptId?: string;
  latestAttemptStatus?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  modelCalls: number;
  toolCalls: number;
  failedToolCalls: number;
  errorCount: number;
  usage: Schema_ceab36c9fda89f76;
  attempts: Array<Schema_568a6b63954d7682>;
  feedback?: Array<Schema_7e727b614e7bd3f4>;
  screening?: Schema_d30527c656bae644;
};
type Schema_b12268890b047066 = {
  id: string;
  sequence: number;
  endSequence: number;
  step?: number;
  kind: string;
  event: string;
  summary: string;
  status: string;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  detail?: { [key: string]: unknown };
};
type Schema_185de4a2ac798a22 = {
  eventCount: number;
  recordCount: number;
  modelSteps: number;
  toolCalls: number;
  failedToolCalls: number;
  errors: number;
  durationMs?: number;
};
type Schema_2d465ba85df29fff = {
  runId: string;
  origin: "playground" | "evaluation";
  reason: "unsupported_origin";
};
type Schema_e3d479ab34706f61 = {
  model?: number;
  instructions?: number;
  skill?: number;
  tool?: number;
  sandbox?: number;
  context_memory?: number;
  user_input?: number;
  external?: number;
  other?: number;
  insufficient_evidence?: number;
  no_issue?: number;
};
type Schema_21fd2be0624a3dec = {
  runId: string;
  screening: Schema_d30527c656bae644;
  snapshot?: Schema_7f06a424984f4ce4;
  run?: Schema_6afaafc6f327647c;
};
type Schema_11dcd3c6f3fc3817 = {
  tenantId: string;
  runId: string;
  status: "ready";
  threadId: string;
  threadTitle: string | null;
  runStatus: string;
  createdAt: string;
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  name: string;
  inputText: string;
  attachments: Array<Schema_66a5e9c97f3b253b>;
  originalReply?: string;
  judgement?: Schema_1931dff19e05474d;
  assertions: Array<Schema_67c4b6700f5fc22b>;
  priorTurns: Array<Schema_dc58f7208ff93c9a>;
  availablePriorTurns: number;
  suggestedPriorTurns: number;
  limitations: Array<Schema_2ae25871e82d114c>;
  existingCaseId?: string;
};
type Schema_67353f68b120e2a6 = {
  tenantId: string;
  runId: string;
  status: "failed";
  reason: Schema_63859defd60a4d22;
  errors?: Array<{ path: string; code: string; message: string }>;
};
type Schema_6ca48faeb6d569f5 = {
  tenantId: string;
  runId: string;
  priorTurnCount?: number;
  textOnly?: boolean;
};
type Schema_6e000ecdfb2d6157 = {
  tenantId: string;
  runId: string;
  status: "added" | "existing";
  caseId: string;
};
type Schema_67c4b6700f5fc22b =
  | Schema_8b97a2f1466b76e1
  | Schema_fa1a96e2d3f712c4
  | Schema_724cdc6db29d5a35
  | Schema_5f9e4c477965b6af
  | Schema_fbc8711011527ba5
  | Schema_27f06d9910f05d9d
  | Schema_ba2e3d2ba9a31a69
  | { weight?: number; required?: boolean; kind: "local_grader" };
type Schema_4e30b759e1376367 = {
  id: string;
  createdAt: string;
  status: "queued" | "running" | "completed" | "cancelled";
  scope: Schema_96d7c262c6238635;
  total: number;
  processed: number;
  issues: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  historicalResults?: boolean;
  reusedRuns?: number;
  reusedFinishedAt?: string;
  categoryCounts?: Schema_e3d479ab34706f61;
  spaces: Array<{ tenantId: string; batchId: string; total: number }>;
};
type Schema_a29cc16d1e3206ed = {
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  agentName: string | null;
  revision: number | null;
  counts: Schema_f0c16326e126ccbf;
  categories: Schema_e3d479ab34706f61;
  days: Array<Schema_a86e2aa32db5a9e8>;
};
type Schema_d4298a2e2d4b9db1 = {
  format: 1;
  method: "GET" | "POST" | "PUT" | "PATCH";
  description: string;
  pathTemplate: string;
  parameters: Array<
    | Schema_adacc25e341d5263
    | Schema_db182481251adf1f
    | Schema_06c14bab94f985e5
    | Schema_2f03668ed86b27bf
  >;
  auth: { kind: "none" | "bearer" | "hmac_v1" } | { kind: "header"; name: string };
  resultPaths: Array<string>;
};
type Schema_0da0578cf2295375 = {
  id: string;
  definitionId: string;
  revision: number;
  status: "draft" | "published" | "revoked";
  versionNotes?: string;
  digest: string;
  createdAt: string;
  createdBy: string;
  createdByDisplayName?: string;
  displayName: string;
  changedSections?: Array<
    "instructions" | "model" | "tools" | "skills" | "sandbox" | "memory" | "display"
  >;
  isCurrent?: boolean;
  publicationDecision?: Schema_c908dcbf4085d6e8;
};
type Schema_512f8806ed1549a9 = {
  mode: "configured";
  builtinTools: Array<string>;
  externalTools: Array<{ kind: "mcp" | "http"; versionId: string }>;
  clientTools: Array<Schema_1fbe28b8e03d7ed8>;
  toolCallingMode: "native" | "ptc";
};
type Schema_3b407154920b507e = {
  currency: string;
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
};
type Schema_149a2236a6d600fe = {
  batchId: string;
  target: Schema_ccad6e0f7e4ae9c6;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number | null;
  averageScore?: number | null;
};
type Schema_6a40bd07d93e047a = {
  caseId: string;
  name: string;
  imported: boolean;
  content: Schema_96bbf0a6d9f42cd0;
};
type Schema_4f329bd7d2e628ed = { kind: "resource"; resourceId: string; versionId: string };
type Schema_640122e9947b2ea1 = {
  tokens: { input: number; output: number; cacheRead: number } | null;
  tokenCoverage: Schema_65a5c1c81555d9cd;
  costs: Array<{ currency: string; amount: string }>;
  costCoverage: Schema_65a5c1c81555d9cd;
};
type Schema_65a5c1c81555d9cd = {
  state: "complete" | "partial" | "missing";
  samples: number;
  population: number;
};
type Schema_decef61bd0239da1 = {
  batchId: string;
  passedCases: number;
  totalCases: number;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
};
type Schema_1937741d4ad4b92d = {
  turnCount?: number;
  stopReason?:
    | "completed"
    | "blocked"
    | "max_turns"
    | "simulation_error"
    | "run_failed"
    | "cancelled";
  batchId: string;
  outcome:
    | ("queued" | "running" | "passed" | "failed" | "unknown" | "scored" | "cancelled")
    | "not_in_batch";
  score?: number;
  waitingForScript?: boolean;
  change: "unchanged" | "changed" | "improved" | "regressed";
  changeReason?: "status_change" | "coverage_change" | "passed_to_unknown";
  canOpenDetail: boolean;
};
type Schema_8ff05102b22523d6 = {
  sampleGroupId: string;
  selected: number;
  passed: number;
  failed: number;
  unknown: number;
  cancelled: number;
  pending: number;
  passRate: number | null;
};
type Schema_fe7b252db1564133 = {
  assertionIndex: number;
  outcome: "passed" | "failed" | "unknown";
  score?: number;
  weight?: number;
  required?: boolean;
  reasonCode?: Schema_46b459f8deef3b1c;
};
type Schema_95d2ee59306b6ffe = {
  tenantId: string;
  runId: string;
  attempts: Array<Schema_8c24888e1f651eaf>;
  modelGenerationMs: number | null;
};
type Schema_4dde986fd291a0de = {
  priorTurns?: Array<Schema_dc58f7208ff93c9a>;
  judgement?: Schema_1931dff19e05474d;
  goal?: string;
  maxTurns?: number;
  inputText: string;
  assertions: Array<Schema_67c4b6700f5fc22b>;
  toolResponses?: Array<{ toolName: string; status: number; body: string }>;
  attachments: Array<
    { kind: "artifact"; artifactId: string } | Schema_4f329bd7d2e628ed | Schema_a0b23ce733359da1
  >;
  source?: Schema_4d4ee407ef4a80cd;
  evidenceGaps?: { missingEvents: number; incompleteArguments: boolean };
  finalReply?: string;
  actualToolCalls?: Array<Schema_952f428c3cef41ec>;
  turns?: Array<{
    input: string;
    simulated: boolean;
    finalReply?: string;
    actualToolCalls: Array<Schema_952f428c3cef41ec>;
  }>;
  stopExplanation?: string;
  actualArtifacts?: Array<{ name: string; mediaType: string }>;
  replyBasis?: "judged" | "historical" | "unjudged";
  explanations: Array<{ assertionIndex: number; reason: string }>;
};
type Schema_648a1b2ccbcf588f = {
  sequence: number;
  occurredAt: string;
  lane: "run" | "model" | "tool";
  kind: string;
  callId?: string;
  content?: Schema_963b34066fe8613e;
};
type Schema_0e66f5c797807cb0 = {
  sequence: number;
  occurredAt: string;
  lane: "run" | "model" | "tool";
  kind: string;
  callId?: string;
};
type Schema_ceab36c9fda89f76 = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  generationDurationMs: number;
};
type Schema_e9bc6901c4c9f791 = {
  status:
    | "not_screened"
    | "queued"
    | "processing"
    | "completed"
    | "needs_review"
    | "cancelled"
    | "failed";
  category?: Schema_a2a682e1b98e0817;
  label?: Schema_f7d87fb509cb200d;
  source?: "decision" | "rule" | "manual";
  confidence?: number;
};
type Schema_568a6b63954d7682 = {
  attemptId: string;
  status: string;
  stage: string;
  createdAt: string;
  finishedAt?: string;
  modelFailure?: Schema_ded4b97386fcdeb8;
};
type Schema_7e727b614e7bd3f4 = {
  runId: string;
  revisionId: string;
  userId: string;
  rating: "up" | "down";
  comment?: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_d30527c656bae644 = {
  status:
    | "not_screened"
    | "queued"
    | "processing"
    | "completed"
    | "needs_review"
    | "cancelled"
    | "failed";
  category?: Schema_a2a682e1b98e0817;
  label?: Schema_f7d87fb509cb200d;
  source?: "decision" | "rule" | "manual";
  confidence?: number;
  reason?: Schema_dbdf14f1c010f4af;
  reasonText?: { zh: string; en: string };
  evidence?: { attemptId: string; sequence: number };
  metrics?: Schema_d810fd25c17877b0;
  assessment?: Schema_8a6f5482b753b438;
  candidates?: Array<{ category: Schema_a2a682e1b98e0817; probability: number }>;
  failure?: Schema_f8ca7d8fd6ef17ab;
  providerError?: Schema_9490745ca4e17e3d;
};
type Schema_7f06a424984f4ce4 = {
  profile: { mode: "summary" | "full"; redact: boolean; includeFiles: boolean };
  inputTokens: number;
  finishedAt: string;
  startedAt?: string;
  retries: number;
  reused: boolean;
};
type Schema_6afaafc6f327647c = {
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
  userSource?: "api_mapping";
  agentDisplayName?: string;
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  status: string;
  origin: string | null;
  createdAt: string;
};
type Schema_66a5e9c97f3b253b = {
  resourceId: string;
  versionId: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
};
type Schema_1931dff19e05474d = {
  category: Schema_a2a682e1b98e0817;
  label?: Schema_f7d87fb509cb200d;
  source?: "decision" | "rule" | "manual";
  completed?: boolean;
  completeness?: number;
  constraints?: "followed" | "history" | "current" | "agent";
  facts?: "supported" | "unsupported" | "conflict";
  betterPath?: "replace_tool" | "fewer_steps" | "skill" | "instructions";
  evidence?: { attemptId: string; sequence: number };
};
type Schema_dc58f7208ff93c9a = {
  runId: string;
  createdAt: string;
  userText: string;
  assistantText?: string;
  attachmentNames: Array<string>;
};
type Schema_2ae25871e82d114c =
  | "prior_tool_calls"
  | "prior_workspace"
  | "prior_reply_missing"
  | "prior_turns_omitted"
  | "prior_turns_may_be_elsewhere"
  | "personal_context"
  | "steering_inputs"
  | "external_data"
  | "environment_failure";
type Schema_63859defd60a4d22 =
  | "not_found"
  | "input_unavailable"
  | "input_too_long"
  | "attachments_unavailable"
  | "too_many_attachments"
  | "prior_turns_unavailable"
  | "prior_turns_too_long"
  | "assertion_invalid"
  | "placeholder_unfilled"
  | "suite_unavailable"
  | "unavailable";
type Schema_8b97a2f1466b76e1 = {
  weight?: number;
  required?: boolean;
  kind: "text_contains";
  value: string;
  negate?: boolean;
};
type Schema_fa1a96e2d3f712c4 = {
  weight?: number;
  required?: boolean;
  kind: "text_regex";
  pattern: string;
  negate?: boolean;
};
type Schema_724cdc6db29d5a35 = {
  weight?: number;
  required?: boolean;
  kind: "tool_called";
  toolName: string;
  negate?: boolean;
  requireSuccess?: boolean;
};
type Schema_5f9e4c477965b6af = {
  weight?: number;
  required?: boolean;
  kind: "artifact_exists";
  name?: string;
  type?: string;
};
type Schema_fbc8711011527ba5 = {
  weight?: number;
  required?: boolean;
  kind: "model_score";
  minimumScore: number;
  rubric?: string;
};
type Schema_27f06d9910f05d9d = {
  weight?: number;
  required?: boolean;
  kind: "model_check";
  statement: string;
};
type Schema_ba2e3d2ba9a31a69 = {
  weight?: number;
  required?: boolean;
  kind: "tool_called_args";
  toolName: string;
  expectedArgs: Record<string, never>;
};
type Schema_96d7c262c6238635 = {
  tenantId?: string;
  agentDefinitionIds?: Array<string>;
  createdFrom: string;
  createdTo: string;
  origin?: "normal" | "api";
  selection?: "suspect" | "recent" | "random" | "all";
  limit?: number;
};
type Schema_f0c16326e126ccbf = {
  eligible: number;
  screened: number;
  full: number;
  completionApplicable: number;
  completionJudged: number;
  completed: number;
  qualityBands: Array<number>;
  constraintsJudged: number;
  violations: number;
  factsJudged: number;
  conflicts: number;
};
type Schema_a86e2aa32db5a9e8 = {
  date: string;
  eligible: number;
  screened: number;
  full: number;
  completionApplicable: number;
  completionJudged: number;
  completed: number;
  qualityBands: Array<number>;
  constraintsJudged: number;
  violations: number;
  factsJudged: number;
  conflicts: number;
};
type Schema_adacc25e341d5263 = {
  name: string;
  location: "path" | "query" | "body";
  source: "model";
  required: boolean;
  description?: string;
  type: "string" | "number" | "integer" | "boolean";
};
type Schema_db182481251adf1f = {
  name: string;
  location: "path" | "query" | "body";
  type: "string" | "number" | "integer" | "boolean";
  source: "fixed";
  value: string | number | boolean;
};
type Schema_06c14bab94f985e5 = {
  source: "model";
  required: boolean;
  description?: string;
  name: string;
  location: "body";
  type: "object";
  fields: Array<{ name: string; required: boolean; shape: HttpBodyField }>;
};
type Schema_2f03668ed86b27bf = {
  source: "model";
  required: boolean;
  description?: string;
  name: string;
  location: "body";
  type: "array";
  items: HttpBodyItem;
};
type Schema_1fbe28b8e03d7ed8 = {
  name: string;
  description: string;
  inputSchema: { [key: string]: unknown };
  waitTimeoutMs?: number;
};
type Schema_96bbf0a6d9f42cd0 = {
  priorTurns?: Array<Schema_dc58f7208ff93c9a>;
  judgement?: Schema_1931dff19e05474d;
  goal?: string;
  maxTurns?: number;
  inputText: string;
  assertions: Array<Schema_67c4b6700f5fc22b>;
  toolResponses?: Array<{ toolName: string; status: number; body: string }>;
  attachments: Array<
    { kind: "artifact"; artifactId: string } | Schema_4f329bd7d2e628ed | Schema_a0b23ce733359da1
  >;
  source?: Schema_4d4ee407ef4a80cd;
};
type Schema_46b459f8deef3b1c =
  | "tool_missing"
  | "args_mismatch"
  | "evidence_unavailable"
  | "evidence_limit"
  | "regex_invalid"
  | "review_truncated"
  | "review_http_error"
  | "review_format_invalid"
  | "review_deadline"
  | "review_evidence_too_large"
  | "review_unavailable"
  | "local_grader_pending"
  | "run_not_succeeded"
  | "case_cancelled";
type Schema_8c24888e1f651eaf = {
  attemptId: string;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
};
type Schema_a0b23ce733359da1 = {
  kind: "protected_copy";
  copyId: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
};
type Schema_4d4ee407ef4a80cd = {
  origin: "normal" | "api";
  tenantId: string;
  threadId: string;
  runId: string;
  importedAt: string;
  importedByUserId: string;
  importAuditId: string;
};
type Schema_952f428c3cef41ec = {
  toolName: string;
  status?: "succeeded" | "failed" | "unknown";
  arguments?: { [key: string]: unknown };
};
type Schema_963b34066fe8613e = {
  text?: string;
  reasoning?: string;
  modelId?: string;
  toolName?: string;
  arguments?: { [key: string]: unknown };
  argumentStatus?: "available" | "partial" | "limit" | "not_recorded" | "not_retained";
  result?: unknown;
  fields?: { [key: string]: unknown };
};
type Schema_ded4b97386fcdeb8 = {
  category:
    | "quota_exhausted"
    | "invalid_credentials"
    | "rate_limited"
    | "provider_unavailable"
    | "timeout"
    | "request_rejected";
  httpStatus?: number;
  providerCode?: string;
  providerMessage?: string;
};
type Schema_dbdf14f1c010f4af =
  | "run_failed"
  | "negative_feedback"
  | "tool_failed"
  | "sandbox_failed"
  | "provider_failed"
  | "protocol_failed"
  | "persistence_failed"
  | "run_cancelled"
  | "reply_issue"
  | "screening_uncertain"
  | "observed_issue"
  | "insufficient_evidence"
  | "no_issue"
  | "reviewed";
type Schema_d810fd25c17877b0 = {
  questionSetVersion: "full-context-v1" | "full-context-v2" | "full-context-v3";
  verifiability?: "verifiable" | "partial" | "insufficient";
  expectedOutcome?: "deliver" | "acknowledge" | "clarify" | "refuse" | "report" | "cancelled";
  completed?: boolean;
  completeness?: { value: number; confidence: number; levels: Array<number> };
  replyQuality?: { value: number; confidence: number; levels: Array<number> };
  constraints?: "followed" | "history" | "current" | "agent";
  facts?: "supported" | "unsupported" | "conflict";
  toolEfficiency?: { value: number; confidence: number; levels: Array<number> };
  failureStage?: "understanding" | "planning" | "tool" | "runtime" | "delivery";
  outcomeEvidence?: { attemptId: string; sequence: number };
  factEvidence?: { attemptId: string; sequence: number };
  betterPath?: boolean;
  improvement?: Schema_967635edc2e242ae;
  coverage: Schema_f5f22bff2b882e85;
};
type Schema_8a6f5482b753b438 = {
  version: "summary-v1" | ("full-context-v1" | "full-context-v2" | "full-context-v3");
  questions: Array<Schema_e068fcf2dfd375d2>;
  files: Array<Schema_62ce3e9c2abc52c7>;
  coverage?: Schema_b13829afcf8843b9;
};
type Schema_f8ca7d8fd6ef17ab =
  | "configuration_changed"
  | "provider_unavailable"
  | "provider_blocked"
  | "provider_rate_limited"
  | "provider_request_rejected"
  | "provider_timeout"
  | "invalid_response"
  | "interrupted"
  | "source_unavailable";
type Schema_9490745ca4e17e3d = {
  httpStatus: number;
  code?: number | Schema_bf54b5a35481cc18;
  status?: Schema_bf54b5a35481cc18;
  type?: Schema_bf54b5a35481cc18;
};
type HttpBodyField =
  | { type: "string" | "number" | "integer" | "boolean"; description?: string }
  | Schema_15a2a6112d34a31c
  | { type: "array"; description?: string; items: HttpBodyField };
type HttpBodyItem =
  | { type: "string" | "number" | "integer" | "boolean"; description?: string }
  | Schema_2859828396d07a73
  | { type: "array"; description?: string; items: HttpBodyItem };
type Schema_967635edc2e242ae = {
  kind: "replace_tool" | "fewer_steps" | "skill" | "instructions";
  evidence: { attemptId: string; sequence: number };
};
type Schema_f5f22bff2b882e85 = {
  missing: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  reduced: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
};
type Schema_e068fcf2dfd375d2 = {
  question: Schema_f91657a46a648e9d;
  state: "accepted" | "not_applicable" | "insufficient_evidence" | "below_threshold";
  confidence?: number;
  probability?: number;
  score?: number;
  basis?: "standalone_greeting";
  distribution?: { [key: string]: number | unknown };
  evidence?: { attemptId: string; sequence: number };
};
type Schema_62ce3e9c2abc52c7 = {
  role: "attachment" | "deliverable";
  published: boolean;
  readable?: boolean;
  sent: boolean;
  reason?: "disabled" | "unsupported" | "too_large" | "unavailable" | "upload_failed" | "partial";
};
type Schema_b13829afcf8843b9 = {
  missing: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  reduced: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  causes?: Array<Schema_047bdc4a5cd35415>;
};
type Schema_bf54b5a35481cc18 =
  | "cancelled"
  | "unknown"
  | "invalid_argument"
  | "deadline_exceeded"
  | "not_found"
  | "already_exists"
  | "permission_denied"
  | "resource_exhausted"
  | "failed_precondition"
  | "aborted"
  | "out_of_range"
  | "unimplemented"
  | "internal"
  | "unavailable"
  | "data_loss"
  | "unauthenticated"
  | "invalid_request_error"
  | "invalid_request"
  | "bad_request"
  | "invalid_json"
  | "rate_limit_exceeded"
  | "server_error"
  | "authentication_error"
  | "permission_error"
  | "safety"
  | "prohibited_content"
  | "blocklist"
  | "image_safety"
  | "content_blocked";
type Schema_15a2a6112d34a31c = {
  type: "object";
  description?: string;
  fields: Array<{ name: string; required: boolean; shape: HttpBodyField }>;
};
type Schema_2859828396d07a73 = {
  type: "object";
  description?: string;
  fields: Array<{ name: string; required: boolean; shape: HttpBodyItem }>;
};
type Schema_f91657a46a648e9d =
  | "verifiable"
  | "expected"
  | "completed"
  | "completeness"
  | "quality"
  | "constraints"
  | "facts"
  | "efficiency"
  | "failure_stage"
  | "category"
  | "label"
  | "issue"
  | "outcome_evidence"
  | "evidence"
  | "better_path"
  | "better_path_step"
  | "better_path_kind";
type Schema_047bdc4a5cd35415 = {
  source:
    | "turn"
    | "history"
    | "instructions"
    | "skills"
    | "tools"
    | "attempts"
    | "feedback"
    | "files";
  reason: "unavailable" | "collection_limit" | "input_limit" | "reply_incomplete";
};
export interface Operations {
  startCliLogin: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: { name: string; proofHash: string };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_b2064d6537846174 };
  };
  inspectCliLogin: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: { code: string };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_20ae4a8fa334bb60 };
  };
  approveCliLogin: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_9bd5c6975513303b;
    query: Record<string, never>;
    response: Schema_9c5905ec93ff7ca9;
  };
  redeemCliLogin: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: { token: string };
    query: Record<string, never>;
    response: Schema_60fefa0026be26eb;
  };
  revokeCliLogin: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_f96f516df540efa2;
  };
  getAgentAccess: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_96d0a790a4f592b4 };
  };
  listAgentDefinitions: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_6fd0f36e4a9b1e22 };
  };
  createAgent: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_2830f5f979744ac8;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: AgentDefinitionResponse };
  };
  listAgentRevisions: {
    path: { definitionId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_5a934d2999d1bbb2;
  };
  saveAgentRevision: {
    path: { definitionId: string };
    headers: { "idempotency-key": string };
    body: Schema_8187812f91352530;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_01f6677975211724 };
  };
  getAgentRevision: {
    path: { definitionId: string; revisionId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: AgentRevisionDto };
  };
  exportAgentRevision: {
    path: { definitionId: string; revisionId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: string;
  };
  importAgent: {
    path: Record<string, never>;
    headers: { "idempotency-key"?: string };
    body: { yaml: string; dryRun: boolean; expectedGeneration?: number };
    query: Record<string, never>;
    response:
      | Schema_b6ad1ad613d87328
      | { version: "v1"; requestId: string; data: AgentDefinitionResponse };
  };
  importAgentRevision: {
    path: { definitionId: string };
    headers: { "idempotency-key"?: string };
    body: { yaml: string; dryRun: boolean; expectedGeneration?: number };
    query: Record<string, never>;
    response:
      | Schema_b6ad1ad613d87328
      | { version: "v1"; requestId: string; data: AgentRevisionDto };
  };
  publishAgentRevision: {
    path: { definitionId: string; revisionId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number; reason?: string };
    query: Record<string, never>;
    response: Schema_d7eb107f1806288f;
  };
  declineAgentRevision: {
    path: { definitionId: string; revisionId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number; reason: string };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_c908dcbf4085d6e8 };
  };
  deactivateAgent: {
    path: { definitionId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: AgentDefinitionDto };
  };
  restoreAgent: {
    path: { definitionId: string };
    headers: { "idempotency-key": string };
    body: { revisionId: string; expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_c28623d7ba2f7871 };
  };
  listModelProviders: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_80cb58155caf1872;
  };
  createCliModelDraft: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_4ba54f560d85f2ec;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_71b16b897ee5b453 };
  };
  probeModelProvider: {
    path: { providerKey: string; revision: number };
    headers: { "idempotency-key": string };
    body: { expectedVersionToken: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4f493e00e0fe55b1 };
  };
  listExternalTools: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_ff42407c43cf8854 };
  };
  createMcpToolDraft: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_49d3d1a6f8b25baa;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_261b4908a91317f2 };
  };
  updateMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { settings: Schema_c7fd46be7664ecac; expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_261b4908a91317f2 };
  };
  probeMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_0d58e61762a09266 };
  };
  publishMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_3482173e2a5b6f7b };
  };
  listSkillSubmissions: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number; latestOnly?: boolean };
    response: { version: "v1"; requestId: string; data: SkillSubmissionPageDto };
  };
  createSkillSubmission: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_f7039169f6da9c01;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: SkillSubmissionDto };
  };
  publishSkillSubmission: {
    path: { submissionId: string };
    headers: { "idempotency-key": string };
    body: { expectedVersionToken: number; recommended: boolean };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: SkillSubmissionDto };
  };
  listWorkspaces: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_87b0c34931ac8930;
  };
  getUserAppSettings: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_885e3c21656231e5 };
  };
  previewUserAppBinding: {
    path: { definitionId: string };
    headers: Record<string, never>;
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_228f5e4599acb16d };
  };
  getUserAppFeatures: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_d0b62ba5d46c2fb0 };
  };
  saveUserAppFeatures: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_07fd129a3f8a7703;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_d0b62ba5d46c2fb0 };
  };
  startPlaygroundRun: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_6a75cbd6fe3df7af;
    query: Record<string, never>;
    response: {
      version: "v1";
      requestId: string;
      data: Schema_0f6d6c96ff4dd7f8;
      [key: string]: unknown;
    };
  };
  listEvaluationSuites: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: {
      cursor?: string;
      limit?: number;
      search?: string;
      definitionId?: string;
      includeArchived?: boolean;
      reviewerConfigured?: boolean;
    };
    response: Schema_3ea75e826f0afffc;
  };
  createEvaluationSuite: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_75f7f41d77a32c03;
    query: Record<string, never>;
    response: Schema_6864d62ef90abf49;
  };
  getEvaluationSuite: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_6864d62ef90abf49;
  };
  updateEvaluationSuite: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: { expectedContentVersion: number; changes: Schema_1894d5e52b9fa27f };
    query: Record<string, never>;
    response: Schema_6864d62ef90abf49;
  };
  listEvaluationCases: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number; contentVersion?: number };
    response: Schema_fe9fc6a11f43ecf2;
  };
  updateEvaluationCases: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: Schema_0c4efec8f6cba131;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_8d5334e077a8c76b };
  };
  listEvaluationReviewerModels: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_f07e0676fe137000;
  };
  previewEvaluationBatch: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: Schema_a9de8b72f371a7e5;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_ec8d2b064e34af66 };
  };
  launchEvaluationBatches: {
    path: { suiteId: string };
    headers: { "idempotency-key": string };
    body: Schema_a9de8b72f371a7e5;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_b5e9843fc4cfa35b };
  };
  listEvaluationBatches: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: {
      cursor?: string;
      limit?: number;
      definitionId?: string;
      revisionId?: string;
      sampleGroupId?: string;
      status?: "queued" | "running" | "cancelled" | "completed" | "failed";
    };
    response: Schema_19b8f6d2ca4f4e53;
  };
  getEvaluationBatch: {
    path: { suiteId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_6927ca1af8dd5312 };
  };
  cancelEvaluationBatch: {
    path: { suiteId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_c88023fd79d25423 };
  };
  listAgentEvaluationBatches: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: {
      cursor?: string;
      limit?: number;
      definitionId: string;
      suiteId?: string;
      revisionId?: string;
      latestPerSuite?: boolean;
    };
    response: Schema_603c63f0483b7910;
  };
  listEvaluationSuiteAgents: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number };
    response: Schema_f6fa1acd5d84fe56;
  };
  getEvaluationMatrix: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: {
      cursor?: string;
      limit?: number;
      batchIds?: string;
      baselineBatchId?: string;
      sampleGroupId?: string;
      change?: "all" | "changed" | "regressed";
    };
    response: { version: "v1"; requestId: string; data: Schema_ad242fadf7a04bed };
  };
  getEvaluationBatchCase: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_c6517f4bd24e66eb;
  };
  getEvaluationLocalGraderEvidence: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_b00ccb64c1d2ae87 };
  };
  getEvaluationCaseTrajectory: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string; cursor?: string; limit?: number };
    response: Schema_df673f26b7dd7456;
  };
  submitEvaluationLocalGraderVerdict: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: { passed: boolean; score?: number; reason: string };
    query: Record<string, never>;
    response: Schema_f3b3fa370a9e42e6;
  };
  listRuns: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_44ea740aba1b98c6;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_bb9d22d5e20cbf8c };
  };
  getRun: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_e9a2b56fe582fc7e };
  };
  getRunContent: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_83570085c0d45616 };
  };
  getRunTrajectory: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId: string; cursor?: string };
    response: Schema_7a1afab113f98547;
  };
  listRunArtifacts: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_7512661da0fadc51 };
  };
  downloadRunArtifact: {
    path: { tenantId: string; runId: string; artifactId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Response;
  };
  listUserAppRuns: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_44ea740aba1b98c6;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_bb9d22d5e20cbf8c };
  };
  getUserAppRun: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_e9a2b56fe582fc7e };
  };
  getUserAppRunContent: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_83570085c0d45616 };
  };
  getUserAppRunTrajectory: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId: string; cursor?: string };
    response: Schema_7a1afab113f98547;
  };
  previewUserAppScreening: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_ab383263a339497b;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_44afb0d69b49002a };
  };
  launchUserAppScreening: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_ab383263a339497b;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4fc6bc28c875b8f5 };
  };
  getUserAppScreening: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4fc6bc28c875b8f5 };
  };
  listUserAppScreeningResults: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number };
    response: Schema_ef76df7d5cb24f85;
  };
  draftEvaluationImportCases: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_7035472565f66617;
    query: Record<string, never>;
    response: Schema_1f6bb18f43ba5220;
  };
  importEvaluationRunCases: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: { items: Array<Schema_c7f7b9f2c5d59361> };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_f13c2107ec2de7df };
  };
  previewScreening: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_ab383263a339497b;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_44afb0d69b49002a };
  };
  launchScreening: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_ab383263a339497b;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4fc6bc28c875b8f5 };
  };
  getScreeningBatch: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4fc6bc28c875b8f5 };
  };
  listScreeningBatches: {
    path: { tenantId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number; agentDefinitionId?: string };
    response: Schema_dc29785a04e88df7;
  };
  listScreeningGroups: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number; agentDefinitionId?: string };
    response: Schema_d5c2629870020e6f;
  };
  listScreeningResults: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number };
    response: Schema_ef76df7d5cb24f85;
  };
  cancelScreeningBatch: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_4fc6bc28c875b8f5 };
  };
  getScreeningTrends: {
    path: { tenantId: string };
    headers: Record<string, never>;
    body: never;
    query: {
      days?: number;
      agentDefinitionId?: string;
      origin?: "normal" | "api";
      questionSetVersion?: "full-context-v1" | "full-context-v2" | "full-context-v3";
    };
    response: { version: "v1"; requestId: string; data: Schema_23da94e2e78c0d9f };
  };
  createHttpToolDraft: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_10aa8e249a45094a;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_7483e2a51e38e680 };
  };
  updateHttpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number; settings: Schema_c12a36791e9e6575 };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_7483e2a51e38e680 };
  };
  publishHttpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_3482173e2a5b6f7b };
  };
}
export const routes = {
  startCliLogin: {
    method: "POST",
    path: "/v1/admin/control/cli-login/start",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
    anonymous: true,
  },
  inspectCliLogin: {
    method: "POST",
    path: "/v1/admin/control/cli-login/inspect",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  approveCliLogin: {
    method: "POST",
    path: "/v1/admin/control/cli-login/approve",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  redeemCliLogin: {
    method: "POST",
    path: "/v1/admin/control/cli-login/redeem",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
    anonymous: true,
  },
  revokeCliLogin: {
    method: "POST",
    path: "/v1/admin/control/cli-login/revoke",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getAgentAccess: {
    method: "GET",
    path: "/v1/admin/control/agent-access",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listAgentDefinitions: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  createAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listAgentRevisions: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  saveAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getAgentRevision: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  exportAgentRevision: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/export",
    accept: "application/yaml",
    owner: "admin",
    queryFields: [],
  },
  importAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/import",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  importAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/import",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  publishAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/publish",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  declineAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/decline",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  deactivateAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/deactivate",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  restoreAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/restore",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listModelProviders: {
    method: "GET",
    path: "/v1/admin/control/model-providers",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  createCliModelDraft: {
    method: "POST",
    path: "/v1/admin/control/model-providers/cli-drafts",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  probeModelProvider: {
    method: "POST",
    path: "/v1/admin/control/model-providers/{providerKey}/revisions/{revision}/probe",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listExternalTools: {
    method: "GET",
    path: "/v1/admin/control/external-tools",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  createMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  updateMcpToolDraft: {
    method: "PUT",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  probeMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}/probe",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  publishMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}/publish",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listSkillSubmissions: {
    method: "GET",
    path: "/v1/admin/skill-submissions",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "latestOnly"],
  },
  createSkillSubmission: {
    method: "POST",
    path: "/v1/admin/skill-submissions",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  publishSkillSubmission: {
    method: "POST",
    path: "/v1/admin/skill-submissions/{submissionId}/publish",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listWorkspaces: {
    method: "GET",
    path: "/v1/admin/control/integrations/tenants",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getUserAppSettings: {
    method: "GET",
    path: "/v1/admin/control/user-app",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  previewUserAppBinding: {
    method: "POST",
    path: "/v1/admin/control/user-app/cli-binding/{definitionId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getUserAppFeatures: {
    method: "GET",
    path: "/v1/admin/control/user-app/features",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  saveUserAppFeatures: {
    method: "PUT",
    path: "/v1/admin/control/user-app/features",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  startPlaygroundRun: {
    method: "POST",
    path: "/v1/playground/runs",
    accept: "application/json",
    owner: "runtime",
    queryFields: [],
  },
  listEvaluationSuites: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites",
    accept: "application/json",
    owner: "admin",
    queryFields: [
      "cursor",
      "limit",
      "search",
      "definitionId",
      "includeArchived",
      "reviewerConfigured",
    ],
  },
  createEvaluationSuite: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getEvaluationSuite: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  updateEvaluationSuite: {
    method: "PATCH",
    path: "/v1/admin/control/evaluation-suites/{suiteId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listEvaluationCases: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/cases",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "contentVersion"],
  },
  updateEvaluationCases: {
    method: "PATCH",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/cases",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listEvaluationReviewerModels: {
    method: "GET",
    path: "/v1/admin/control/evaluations/reviewer-models",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  previewEvaluationBatch: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batch-preview",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  launchEvaluationBatches: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listEvaluationBatches: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "definitionId", "revisionId", "sampleGroupId", "status"],
  },
  getEvaluationBatch: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  cancelEvaluationBatch: {
    method: "DELETE",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listAgentEvaluationBatches: {
    method: "GET",
    path: "/v1/admin/control/evaluations/batches",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "definitionId", "suiteId", "revisionId", "latestPerSuite"],
  },
  listEvaluationSuiteAgents: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/agents",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit"],
  },
  getEvaluationMatrix: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/matrix",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "batchIds", "baselineBatchId", "sampleGroupId", "change"],
  },
  getEvaluationBatchCase: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getEvaluationLocalGraderEvidence: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}/grader-evidence",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getEvaluationCaseTrajectory: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}/trajectory",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId", "cursor", "limit"],
  },
  submitEvaluationLocalGraderVerdict: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}/local-grader-verdict",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listRuns: {
    method: "POST",
    path: "/v1/admin/control/runs",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getRun: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId"],
  },
  getRunContent: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/content",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId"],
  },
  getRunTrajectory: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/trajectory",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId", "cursor"],
  },
  listRunArtifacts: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/artifacts",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  downloadRunArtifact: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/artifacts/{artifactId}/download",
    accept: "application/octet-stream",
    owner: "admin",
    queryFields: [],
  },
  listUserAppRuns: {
    method: "POST",
    path: "/v1/admin/control/user-app-runs",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getUserAppRun: {
    method: "GET",
    path: "/v1/admin/control/user-app-runs/{tenantId}/{runId}",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId"],
  },
  getUserAppRunContent: {
    method: "GET",
    path: "/v1/admin/control/user-app-runs/{tenantId}/{runId}/content",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId"],
  },
  getUserAppRunTrajectory: {
    method: "GET",
    path: "/v1/admin/control/user-app-runs/{tenantId}/{runId}/trajectory",
    accept: "application/json",
    owner: "admin",
    queryFields: ["attemptId", "cursor"],
  },
  previewUserAppScreening: {
    method: "POST",
    path: "/v1/admin/control/user-app-screenings/preview",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  launchUserAppScreening: {
    method: "POST",
    path: "/v1/admin/control/user-app-screenings",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getUserAppScreening: {
    method: "GET",
    path: "/v1/admin/control/user-app-screenings/{tenantId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listUserAppScreeningResults: {
    method: "GET",
    path: "/v1/admin/control/user-app-screenings/{tenantId}/batches/{batchId}/results",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit"],
  },
  draftEvaluationImportCases: {
    method: "POST",
    path: "/v1/admin/control/evaluations/import-sources/drafts",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  importEvaluationRunCases: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/import-cases",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  previewScreening: {
    method: "POST",
    path: "/v1/admin/control/run-screenings/preview",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  launchScreening: {
    method: "POST",
    path: "/v1/admin/control/run-screenings",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getScreeningBatch: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  listScreeningBatches: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "agentDefinitionId"],
  },
  listScreeningGroups: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/groups",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit", "agentDefinitionId"],
  },
  listScreeningResults: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}/results",
    accept: "application/json",
    owner: "admin",
    queryFields: ["cursor", "limit"],
  },
  cancelScreeningBatch: {
    method: "POST",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}/cancel",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  getScreeningTrends: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/trends",
    accept: "application/json",
    owner: "admin",
    queryFields: ["days", "agentDefinitionId", "origin", "questionSetVersion"],
  },
  createHttpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/http-drafts",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  updateHttpToolDraft: {
    method: "PUT",
    path: "/v1/admin/control/external-tools/http-drafts/{draftId}",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
  publishHttpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/http-drafts/{draftId}/publish",
    accept: "application/json",
    owner: "admin",
    queryFields: [],
  },
} as const;
