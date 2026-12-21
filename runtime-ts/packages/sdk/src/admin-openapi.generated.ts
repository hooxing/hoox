// 此文件由管理 OpenAPI 生成。请运行 pnpm admin:openapi:generate。
type Schema_b85644065ea32ea4 = {
  version: "v1";
  requestId: string;
  data: { canRead: boolean; canWrite: boolean; canPublish: boolean };
};
type Schema_f395e6c387797081 = {
  canManage: boolean;
  defaultHarnessPrompt: string;
  builtinToolLimit: Array<string>;
  sandboxBrowserStatus?: Schema_40317a9ae7fc33a0;
  pinnedModelOptions: Array<Schema_919df715b3a141c1>;
  skillOptions: Array<Schema_56b908bbd029b6b0>;
  externalToolOptions: Array<Schema_b1f6b60c4b9e488a>;
  items: Array<{ definition: AgentDefinitionDto; revision?: Schema_dab84892a3955217 }>;
};
type AgentDefinitionResponse = { definition: AgentDefinitionDto; revision?: AgentRevisionDto };
type Schema_1338a81e971e0926 = {
  id: string;
  revisionId: string;
  content: AgentRevisionContent;
  versionNotes?: string;
  expectedGeneration: number;
};
type Schema_59f4f31eec17e131 = {
  version: "v1";
  requestId: string;
  data: { definition: AgentDefinitionDto; items: Array<Schema_dab84892a3955217> };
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
type Schema_4c0591fc5a6a98c6 = {
  revisionId: string;
  content: AgentRevisionContent;
  versionNotes?: string;
  expectedGeneration: number;
};
type Schema_f629f3eb52b3d39f = {
  version: "v1";
  requestId: string;
  data: { valid: true; definitionId: string } | Schema_8cc85defe51b0939;
};
type AgentDefinitionDto = {
  id: string;
  status: "draft" | "published" | "disabled" | "revoked";
  generation: number;
  currentRevisionId?: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_1eb22ed2fe8b6761 = {
  id: string;
  status: "published";
  generation: number;
  currentRevisionId: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_3d33b1a4e4a458db = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_1fbde75c4503e8f9> };
};
type Schema_7e51b7327f76aaba = {
  version: "v1";
  requestId: string;
  data: { drafts: Array<Schema_ed82c531a55bc135>; batches: Array<Schema_fbb38ab5af89782d> };
};
type Schema_ed82c531a55bc135 = {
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
  generation: number;
  publishedBatchCount: number;
  createdAt: string;
  updatedAt: string;
};
type Schema_3f669bf32fedc932 = {
  draftId: string;
  settings: Schema_f4a8648daf8a58e0;
  credential?: string;
  expectedGeneration: number;
};
type Schema_f4a8648daf8a58e0 = {
  displayName: string;
  serverName: string;
  endpoint: string;
  timeoutMs: number;
  maxResponseBytes: number;
  sideEffect: "read_only" | "write" | "destructive";
  idempotent: boolean;
};
type Schema_8f6268d97024def9 = {
  draftId: string;
  generation: number;
  publishable: boolean;
  failure?: { code: string; message: string };
  tools: Array<
    | Schema_e3241d3af0b207cb
    | { accepted: false; remoteToolName?: string; reason: string; reasonMessage: string }
  >;
};
type Schema_fbb38ab5af89782d = {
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
  tools: Array<Schema_7bf2f2ee4d7cd18a>;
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
type Schema_9dc6d1847307e2d5 = {
  canonicalKey: string;
  displayName: string;
  publisher: string;
  version?: string;
  description: string;
  compatibility?: string;
  sourceUrl?: string;
  sourceRevision?: string;
  licenseSpdx?: string;
  files: Array<Schema_d6847573402c1f86>;
};
type Schema_328170bce87d7b4e = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_edb261bf6b75b92d> };
};
type Schema_d898d894c909b53b = { tenantId: string; threadId: string; runId: string };
type Schema_2b7090296243288d = {
  definitionId: string;
  revisionId: string;
  message: string;
  mocks?: { [key: string]: unknown };
};
type Schema_924d15c53e0562db = {
  version: "v1";
  requestId: string;
  data: { canCreate: boolean; items: Array<Schema_1e0854211d6b6662>; nextCursor?: string };
};
type Schema_99cf908037a67321 = {
  version: "v1";
  requestId: string;
  data: Schema_732c353609da4403 | Schema_e86aee05d86da1fa;
};
type Schema_8bcc48362898b8b4 = {
  name: string;
  description: string;
  reviewer?: { model: Schema_79358b7261dc2351; rubric: string };
};
type Schema_53b58cc6a3c26a79 = {
  version: "v1";
  requestId: string;
  data: Schema_862ffdc1b503c4ea | Schema_6fe6e398040e20da;
};
type Schema_fa14cf9b75592a72 = {
  suiteId: string;
  contentVersion: number;
  changedCaseIds: Array<string>;
};
type Schema_b92c902cee67c5e2 = {
  expectedContentVersion: number;
  operations: Array<
    | { op: "add"; value: Schema_579a9c11d7ff6923 }
    | { op: "update"; caseId: string; changes: Schema_f7513665d0da69c9 }
    | { op: "retire"; caseId: string }
  >;
};
type Schema_08306aaf7dca3401 = {
  version: "v1";
  requestId: string;
  data:
    | { contentAccess: true; models: Array<Schema_e413e103001e76dc> }
    | { contentAccess: false; models: Array<never> };
};
type Schema_9aa7c20196d011f0 = {
  suiteId: string;
  suiteVersion: number;
  totalCases: number;
  totalRuns: number;
  missingTools: Array<Schema_5f9e521317d39791>;
  estimate: Schema_783570b46c810f58 | null;
};
type Schema_4c2a23bc356ad03c = {
  expectedContentVersion: number;
  targets: Array<{ definitionId: string; revisionId: string }>;
  maxConcurrency: number;
};
type Schema_b3680ac2993d3424 = {
  version: "v1";
  requestId: string;
  data: { batches: Array<Schema_2c5a6d85fa6fcb50>; missingTools: Array<Schema_5f9e521317d39791> };
};
type Schema_2c5a6d85fa6fcb50 = {
  batchId: string;
  target: Schema_2abbdfe3ef18cfd8;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number;
  suiteId: string;
  suiteVersion: number;
  maxConcurrency: number;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  cancelledCases: number;
  finishedAt?: string;
  canCancel: boolean;
  metrics: Schema_783570b46c810f58;
};
type Schema_913543cfe41e4ed1 = {
  batchId: string;
  cancellation: "requested" | "already_requested" | "already_settled";
};
type Schema_3602d38acc19895f = {
  baselineBatchId: string | null;
  columns: Array<Schema_6888df04eb5e0c5b>;
  rows: Array<Schema_a18e170422df2fa7 | Schema_2965a3f53ba999dd>;
  nextCursor?: string;
};
type Schema_6e5d78beea61386a = {
  version: "v1";
  requestId: string;
  data: Schema_a4b2c7b7b589d023 | (Schema_f3b77eec9374d190 | Schema_bd7a5e0c5bd5021e);
};
type Schema_e6d7e80d62fcde6a = {
  version: "v1";
  requestId: string;
  data: Schema_434c01ede5e1e103 | Schema_02a7a63c93618d49;
};
type Schema_33e5b7dff6ffa05d = {
  items: Array<Schema_66b3c348b274327b>;
  nextCursor?: string;
  contentAccess: boolean;
  qualityCoverage?: { judged: number; unjudged: number };
};
type Schema_fb9b8e39106ef5ad = {
  tenantId?: string;
  status?: "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  createdFrom?: string;
  createdTo?: string;
  agentDefinitionId?: string;
  agentRevisionId?: string;
  origin?: "normal" | "playground" | "evaluation" | "api";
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
type Schema_c528b8a605b6fb8e = {
  run: Schema_827c43b09ac009f6;
  attemptId?: string;
  timeline: { records: Array<Schema_299363e6050d2269>; stats: Schema_df02f061624f97fd };
  contentAccess: boolean;
  auditId?: string;
};
type Schema_c3637650e6921168 = {
  run: Schema_827c43b09ac009f6;
  attemptId?: string;
  timeline: { records: Array<Schema_299363e6050d2269>; stats: Schema_df02f061624f97fd };
  contentAccess: boolean;
  auditId: string;
};
type Schema_0e82c14286ae8614 = {
  version: "v1";
  requestId: string;
  data: {
    events: Array<{ [key: string]: unknown }>;
    bytes: number;
    hasMore: boolean;
    nextCursor?: string;
  };
};
type Schema_087eac4b9032272f = {
  matchedRuns: number;
  suspiciousRuns: number;
  plannedRuns: number;
  credentialConfigured: boolean;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  inputUsdPerMillion: number;
  windowDays: number;
};
type Schema_6682c461b90a580e = {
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
type Schema_bfe079741322e364 = {
  id: string;
  tenantId: string;
  createdAt: string;
  status: "queued" | "running" | "completed" | "cancelled";
  scope: Schema_6682c461b90a580e;
  total: number;
  processed: number;
  issues: number;
  failed: number;
  cancelled: number;
  inputTokens: number;
  historicalResults?: boolean;
  categoryCounts?: Schema_3df2965a2d528673;
};
type Schema_8f6c44bb3bab39b9 = {
  version: "v1";
  requestId: string;
  data: { items: Array<Schema_d0ecde441886588a>; nextCursor?: string };
};
type Schema_b11096233ba95230 = {
  from: string;
  to: string;
  totalVersions: number;
  questionSetVersion: "full-context-v1" | "full-context-v2";
  versions: Array<Schema_b50feed6831dc63f>;
};
type Schema_40317a9ae7fc33a0 = {
  status: "ready" | "unverified" | "missing_template" | "unmanaged";
  configuredProviders: Array<"cube" | "e2b" | "tencent-ags">;
  missingProviders: Array<"cube" | "e2b" | "tencent-ags">;
  minMemoryMb: number;
  summary: string;
  probeFailureCode?: "BROWSER_MEMORY_INSUFFICIENT" | "BROWSER_RUNTIME_UNAVAILABLE";
};
type Schema_919df715b3a141c1 = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  modelId: string;
};
type Schema_56b908bbd029b6b0 = {
  skillId: string;
  displayName: string;
  description: string;
  versions: Array<string>;
  versionLabels?: Array<{ version: string; versionLabel: string }>;
};
type Schema_b1f6b60c4b9e488a = {
  toolVersionId: string;
  source: "mcp" | "http";
  modelToolName: string;
  description: string;
  batchName: string;
};
type Schema_dab84892a3955217 = {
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
};
type AgentRevisionContent = {
  displayName: string;
  description: string;
  avatarRef?: string;
  welcomeMessage?: string;
  suggestedQuestions: Array<string>;
  operatorInstructions: string;
  harnessPrompt?: string;
  model: { mode: "platform_default" } | Schema_919df715b3a141c1;
  tools: { mode: "platform_default" } | Schema_b72c15143931531f;
  skillVersions: Array<{ skillId: string; version: string }>;
  includeTenantSkills: boolean;
  sandboxTemplateId?: string;
  sandboxIdleAction: "pause" | "kill";
  browserEnabled?: boolean;
  memory: { mode: "platform_default" } | { mode: "configured"; longTermEnabled: boolean };
};
type Schema_8cc85defe51b0939 = {
  valid: false;
  errors: Array<{ path: string; code: string; message: string }>;
};
type Schema_1fbde75c4503e8f9 = {
  revision: number;
  versionToken: number;
  status: "draft" | "active" | "retired";
  configuration: Schema_57b314d6b83f25b4;
  probeStatus: "untested" | "healthy" | "failed";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
};
type Schema_e3241d3af0b207cb = {
  accepted: true;
  remoteToolName: string;
  modelToolName: string;
  description: string;
  inputSchemaDigest: string;
};
type Schema_7bf2f2ee4d7cd18a = {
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
type Schema_d6847573402c1f86 = { path: string; mediaType: string; contentBase64: string };
type Schema_edb261bf6b75b92d = {
  tenantId: string;
  displayName: string;
  kind: "personal" | "team";
  isDefault: boolean;
};
type Schema_1e0854211d6b6662 = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_983712efb4300949;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
};
type Schema_732c353609da4403 = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_983712efb4300949;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
  permissions: { canWrite: boolean; canExport: boolean; canLaunch: boolean };
  contentAccess: true;
  reviewer: { model: Schema_79358b7261dc2351; rubric: string } | null;
};
type Schema_e86aee05d86da1fa = {
  name: string;
  description: string;
  suiteId: string;
  contentVersion: number;
  status: "active" | "archived";
  caseCount: number;
  recentBatch?: Schema_983712efb4300949;
  usedDefinitionIds: Array<string>;
  updatedAt: string;
  permissions: { canWrite: false; canExport: false; canLaunch: false };
  contentAccess: false;
};
type Schema_79358b7261dc2351 = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  providerDigest?: string;
  modelId: string;
};
type Schema_862ffdc1b503c4ea = {
  contentAccess: true;
  contentVersion: number;
  items: Array<Schema_ce8a04d91efcd580>;
  nextCursor?: string;
};
type Schema_6fe6e398040e20da = {
  contentAccess: false;
  contentVersion: number;
  items: Array<
    | { caseId: string; name: string; imported: false }
    | { caseId: string; imported: true; name: "[已脱敏导入用例]" }
  >;
  nextCursor?: string;
};
type Schema_579a9c11d7ff6923 = {
  name: string;
  inputText: string;
  assertions: Array<Schema_db37e7076c39bf2a>;
  attachments: Array<{ kind: "artifact"; artifactId: string } | Schema_78ff5f4bee8da003>;
};
type Schema_f7513665d0da69c9 = {
  name?: string;
  inputText?: string;
  assertions?: Array<Schema_db37e7076c39bf2a>;
  attachments?: Array<
    | { kind: "artifact"; artifactId: string }
    | Schema_78ff5f4bee8da003
    | { kind: "protected_copy"; copyId: string }
  >;
};
type Schema_e413e103001e76dc = {
  mode: "pinned";
  providerKey: string;
  providerRevision: number;
  providerDigest: string;
  modelId: string;
};
type Schema_5f9e521317d39791 = {
  target: { definitionId: string; revisionId: string };
  toolName: string;
  affectedCaseCount: number;
};
type Schema_783570b46c810f58 = {
  runUsage: Schema_84f77297d1f1d77d;
  reviewUsage: Schema_84f77297d1f1d77d;
  averageLatencyMs: number | null;
  latencyCoverage: Schema_af56861ddd8237d2;
};
type Schema_2abbdfe3ef18cfd8 = {
  definitionId: string;
  revisionId: string;
  revisionStatus: "draft" | "published" | "revoked";
};
type Schema_6888df04eb5e0c5b = {
  batchId: string;
  target: Schema_2abbdfe3ef18cfd8;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number;
  suiteId: string;
  suiteVersion: number;
  maxConcurrency: number;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  unknownCases: number;
  cancelledCases: number;
  finishedAt?: string;
  canCancel: boolean;
  metrics: Schema_783570b46c810f58;
  passRateDelta: number | null;
  suiteVersionDiffers: boolean;
  reviewerConfigDiffers: boolean;
};
type Schema_a18e170422df2fa7 = {
  cells: Array<Schema_89032dada7fff87b>;
  caseId: string;
  name: string;
  imported: false;
};
type Schema_2965a3f53ba999dd = {
  cells: Array<Schema_89032dada7fff87b>;
  caseId: string;
  imported: true;
  name: "[已脱敏导入用例]";
};
type Schema_a4b2c7b7b589d023 = {
  caseId: string;
  name: string;
  imported: boolean;
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "cancelled";
  score?: number;
  assertions: Array<Schema_490102886a5fbc8c>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_0b172a00acd45a77;
  metrics: Schema_783570b46c810f58;
  contentAccess: true;
  content: Schema_74eb44fc1540b953;
};
type Schema_f3b77eec9374d190 = {
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "cancelled";
  score?: number;
  assertions: Array<Schema_490102886a5fbc8c>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_0b172a00acd45a77;
  metrics: Schema_783570b46c810f58;
  contentAccess: false;
  caseId: string;
  name: string;
  imported: false;
};
type Schema_bd7a5e0c5bd5021e = {
  batchId: string;
  suiteId: string;
  outcome: "queued" | "running" | "passed" | "failed" | "unknown" | "cancelled";
  score?: number;
  assertions: Array<Schema_490102886a5fbc8c>;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  run?: Schema_0b172a00acd45a77;
  metrics: Schema_783570b46c810f58;
  contentAccess: false;
  caseId: string;
  imported: true;
  name: "[已脱敏导入用例]";
};
type Schema_434c01ede5e1e103 = {
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  attemptId?: string;
  nextCursor?: string;
  contentAccess: true;
  events: Array<Schema_bf7b61dc65ebb808>;
};
type Schema_02a7a63c93618d49 = {
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
  attemptId?: string;
  nextCursor?: string;
  contentAccess: false;
  events: Array<Schema_1d7ca02c8e68658d>;
};
type Schema_66b3c348b274327b = {
  tenantId: string;
  runId: string;
  threadId: string;
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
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
  usage: Schema_f840cb042a7cf568;
  screening?: Schema_a1e6c107770a0b22;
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
type Schema_827c43b09ac009f6 = {
  tenantId: string;
  runId: string;
  threadId: string;
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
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
  usage: Schema_f840cb042a7cf568;
  attempts: Array<{
    attemptId: string;
    status: string;
    stage: string;
    createdAt: string;
    finishedAt?: string;
  }>;
  feedback?: Array<Schema_7c2fbf6f2fc1ee07>;
  screening?: Schema_2bbe19bc48799f23;
};
type Schema_299363e6050d2269 = {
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
type Schema_df02f061624f97fd = {
  eventCount: number;
  recordCount: number;
  modelSteps: number;
  toolCalls: number;
  failedToolCalls: number;
  errors: number;
  durationMs?: number;
};
type Schema_3df2965a2d528673 = {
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
type Schema_d0ecde441886588a = {
  runId: string;
  screening: Schema_2bbe19bc48799f23;
  snapshot?: Schema_9e42ab5f99db70eb;
  run?: Schema_2485b9e834bc8ea8;
};
type Schema_b50feed6831dc63f = {
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  agentName: string | null;
  revision: number | null;
  counts: Schema_78ae301af95eea63;
  categories: Schema_3df2965a2d528673;
  days: Array<Schema_e69052b0bc28a81b>;
};
type Schema_b72c15143931531f = {
  mode: "configured";
  builtinTools: Array<string>;
  externalTools: Array<{ kind: "mcp" | "http"; versionId: string }>;
  clientTools: Array<Schema_71c24c90eeb8cf29>;
  toolCallingMode: "native" | "ptc";
};
type Schema_57b314d6b83f25b4 = {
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
  models: Array<Schema_c3eeb72909ce54be>;
};
type Schema_983712efb4300949 = {
  batchId: string;
  target: Schema_2abbdfe3ef18cfd8;
  createdAt: string;
  status: "queued" | "running" | "cancelled" | "completed" | "failed";
  passRate: number;
};
type Schema_ce8a04d91efcd580 = {
  caseId: string;
  name: string;
  imported: boolean;
  content: Schema_3d00377b62d1b158;
};
type Schema_db37e7076c39bf2a =
  | { kind: "text_contains"; value: string; negate?: boolean }
  | { kind: "text_regex"; pattern: string; negate?: boolean }
  | { kind: "tool_called"; toolName: string; negate?: boolean }
  | { kind: "artifact_exists"; name?: string; type?: string }
  | { kind: "model_score"; minimumScore: number }
  | Schema_8a5460b8939d3d3b;
type Schema_78ff5f4bee8da003 = { kind: "resource"; resourceId: string; versionId: string };
type Schema_84f77297d1f1d77d = {
  tokens: { input: number; output: number; cacheRead: number } | null;
  tokenCoverage: Schema_af56861ddd8237d2;
  costs: Array<{ currency: string; amount: string }>;
  costCoverage: Schema_af56861ddd8237d2;
};
type Schema_af56861ddd8237d2 = {
  state: "complete" | "partial" | "missing";
  samples: number;
  population: number;
};
type Schema_89032dada7fff87b = {
  batchId: string;
  outcome: ("queued" | "running" | "passed" | "failed" | "unknown" | "cancelled") | "not_in_batch";
  score?: number;
  change: "unchanged" | "changed" | "improved" | "regressed";
  changeReason?: "status_change" | "score_drop" | "score_gain" | "coverage_change";
  canOpenDetail: boolean;
};
type Schema_490102886a5fbc8c = {
  assertionIndex: number;
  outcome: "passed" | "failed" | "unknown";
  score?: number;
  reasonCode?: Schema_2f1c037162b339cf;
};
type Schema_0b172a00acd45a77 = {
  tenantId: string;
  runId: string;
  attempts: Array<Schema_4f5576874df7c13b>;
  modelGenerationMs: number | null;
};
type Schema_74eb44fc1540b953 = {
  inputText: string;
  assertions: Array<Schema_db37e7076c39bf2a>;
  attachments: Array<
    { kind: "artifact"; artifactId: string } | Schema_78ff5f4bee8da003 | Schema_7374a703d31b7dfe
  >;
  source?: Schema_57174c9b9259acb7;
  finalReply?: string;
  actualToolCalls?: Array<{ toolName: string; arguments?: { [key: string]: unknown } }>;
  actualArtifacts?: Array<{ name: string; mediaType: string }>;
  replyBasis?: "judged" | "historical" | "unjudged";
  explanations: Array<{ assertionIndex: number; reason: string }>;
};
type Schema_bf7b61dc65ebb808 = {
  sequence: number;
  occurredAt: string;
  lane: "run" | "model" | "tool";
  kind: string;
  callId?: string;
  content?: {
    text?: string;
    reasoning?: string;
    modelId?: string;
    toolName?: string;
    arguments?: { [key: string]: unknown };
    result?: unknown;
    fields?: { [key: string]: unknown };
  };
};
type Schema_1d7ca02c8e68658d = {
  sequence: number;
  occurredAt: string;
  lane: "run" | "model" | "tool";
  kind: string;
  callId?: string;
};
type Schema_f840cb042a7cf568 = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  generationDurationMs: number;
};
type Schema_a1e6c107770a0b22 = {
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
type Schema_7c2fbf6f2fc1ee07 = {
  runId: string;
  revisionId: string;
  userId: string;
  rating: "up" | "down";
  comment?: string;
  createdAt: string;
  updatedAt: string;
};
type Schema_2bbe19bc48799f23 = {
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
  metrics?: Schema_85ea13e572bdbdee;
  assessment?: Schema_8db8aad9d2455e1b;
  candidates?: Array<{ category: Schema_a2a682e1b98e0817; probability: number }>;
  failure?: Schema_f8ca7d8fd6ef17ab;
};
type Schema_9e42ab5f99db70eb = {
  profile: { mode: "summary" | "full"; redact: boolean; includeFiles: boolean };
  inputTokens: number;
  finishedAt: string;
  startedAt?: string;
  retries: number;
  reused: boolean;
};
type Schema_2485b9e834bc8ea8 = {
  threadTitle: string;
  userInput?: string;
  userEmail?: string;
  userDisplayName?: string;
  agentDisplayName?: string;
  agentDefinitionId: string | null;
  agentRevisionId: string | null;
  status: string;
  origin: string | null;
  createdAt: string;
};
type Schema_78ae301af95eea63 = {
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
type Schema_e69052b0bc28a81b = {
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
type Schema_71c24c90eeb8cf29 = {
  name: string;
  description: string;
  inputSchema: { [key: string]: unknown };
  waitTimeoutMs?: number;
};
type Schema_c3eeb72909ce54be = {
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
  pricing?: Schema_c0e49a197cf19f16;
};
type Schema_3d00377b62d1b158 = {
  inputText: string;
  assertions: Array<Schema_db37e7076c39bf2a>;
  attachments: Array<
    { kind: "artifact"; artifactId: string } | Schema_78ff5f4bee8da003 | Schema_7374a703d31b7dfe
  >;
  source?: Schema_57174c9b9259acb7;
};
type Schema_8a5460b8939d3d3b = {
  kind: "tool_called_args";
  toolName: string;
  expectedArgs: Record<string, never>;
};
type Schema_2f1c037162b339cf =
  | "tool_missing"
  | "args_mismatch"
  | "evidence_unavailable"
  | "evidence_limit"
  | "review_truncated"
  | "review_http_error"
  | "review_format_invalid"
  | "review_deadline"
  | "review_evidence_too_large"
  | "review_unavailable"
  | "run_not_succeeded";
type Schema_4f5576874df7c13b = {
  attemptId: string;
  evidenceStatus: "available" | "partial" | "not_recorded" | "expired" | "not_started" | "redacted";
};
type Schema_7374a703d31b7dfe = {
  kind: "protected_copy";
  copyId: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
};
type Schema_57174c9b9259acb7 = {
  origin: "normal" | "api";
  tenantId: string;
  threadId: string;
  runId: string;
  importedAt: string;
  importedByUserId: string;
  importAuditId: string;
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
type Schema_85ea13e572bdbdee = {
  questionSetVersion: "full-context-v1" | "full-context-v2";
  verifiability?: "verifiable" | "partial" | "insufficient";
  expectedOutcome?: "deliver" | "clarify" | "refuse" | "report" | "cancelled";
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
  improvement?: Schema_d72bbd2f1533e433;
  coverage: Schema_23e5f010f11cba4a;
};
type Schema_8db8aad9d2455e1b = {
  version: "summary-v1" | "full-context-v1" | "full-context-v2";
  questions: Array<Schema_2cce6c731e1f4660>;
  files: Array<Schema_21e4b207b9b9dd25>;
  coverage?: Schema_a79ffbe6fc5e1a53;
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
type Schema_c0e49a197cf19f16 = {
  currency: string;
  inputPerMillion?: number;
  outputPerMillion?: number;
  cacheReadPerMillion?: number;
};
type Schema_d72bbd2f1533e433 = {
  kind: "replace_tool" | "fewer_steps" | "skill" | "instructions";
  evidence: { attemptId: string; sequence: number };
};
type Schema_23e5f010f11cba4a = {
  missing: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  reduced: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
};
type Schema_2cce6c731e1f4660 = {
  question: Schema_f91657a46a648e9d;
  state: "accepted" | "not_applicable" | "insufficient_evidence" | "below_threshold";
  confidence?: number;
  probability?: number;
  score?: number;
  distribution?: { [key: string]: number | unknown };
  evidence?: { attemptId: string; sequence: number };
};
type Schema_21e4b207b9b9dd25 = {
  role: "attachment" | "deliverable";
  published: boolean;
  readable?: boolean;
  sent: boolean;
  reason?: "disabled" | "unsupported" | "too_large" | "unavailable" | "upload_failed" | "partial";
};
type Schema_a79ffbe6fc5e1a53 = {
  missing: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  reduced: Array<
    "turn" | "history" | "instructions" | "skills" | "tools" | "attempts" | "feedback" | "files"
  >;
  causes?: Array<Schema_028e3fd4160ca50e>;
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
type Schema_028e3fd4160ca50e = {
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
  getAgentAccess: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_b85644065ea32ea4;
  };
  listAgentDefinitions: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_f395e6c387797081 };
  };
  createAgent: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_1338a81e971e0926;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: AgentDefinitionResponse };
  };
  listAgentRevisions: {
    path: { definitionId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_59f4f31eec17e131;
  };
  saveAgentRevision: {
    path: { definitionId: string };
    headers: { "idempotency-key": string };
    body: Schema_4c0591fc5a6a98c6;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: AgentRevisionDto };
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
      | Schema_f629f3eb52b3d39f
      | { version: "v1"; requestId: string; data: AgentDefinitionResponse };
  };
  importAgentRevision: {
    path: { definitionId: string };
    headers: { "idempotency-key"?: string };
    body: { yaml: string; dryRun: boolean; expectedGeneration?: number };
    query: Record<string, never>;
    response:
      | Schema_f629f3eb52b3d39f
      | { version: "v1"; requestId: string; data: AgentRevisionDto };
  };
  publishAgentRevision: {
    path: { definitionId: string; revisionId: string };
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
    response: { version: "v1"; requestId: string; data: Schema_1eb22ed2fe8b6761 };
  };
  listModelProviders: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_3d33b1a4e4a458db;
  };
  listExternalTools: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_7e51b7327f76aaba;
  };
  createMcpToolDraft: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_3f669bf32fedc932;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_ed82c531a55bc135 };
  };
  updateMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { settings: Schema_f4a8648daf8a58e0; expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_ed82c531a55bc135 };
  };
  probeMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_8f6268d97024def9 };
  };
  publishMcpToolDraft: {
    path: { draftId: string };
    headers: { "idempotency-key": string };
    body: { expectedGeneration: number };
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_fbb38ab5af89782d };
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
    body: Schema_9dc6d1847307e2d5;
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
    response: Schema_328170bce87d7b4e;
  };
  startPlaygroundRun: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_2b7090296243288d;
    query: Record<string, never>;
    response: {
      version: "v1";
      requestId: string;
      data: Schema_d898d894c909b53b;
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
    };
    response: Schema_924d15c53e0562db;
  };
  createEvaluationSuite: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_8bcc48362898b8b4;
    query: Record<string, never>;
    response: Schema_99cf908037a67321;
  };
  getEvaluationSuite: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_99cf908037a67321;
  };
  listEvaluationCases: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number; contentVersion?: number };
    response: Schema_53b58cc6a3c26a79;
  };
  updateEvaluationCases: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: Schema_b92c902cee67c5e2;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_fa14cf9b75592a72 };
  };
  listEvaluationReviewerModels: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_08306aaf7dca3401;
  };
  previewEvaluationBatch: {
    path: { suiteId: string };
    headers: Record<string, never>;
    body: Schema_4c2a23bc356ad03c;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_9aa7c20196d011f0 };
  };
  launchEvaluationBatches: {
    path: { suiteId: string };
    headers: { "idempotency-key": string };
    body: Schema_4c2a23bc356ad03c;
    query: Record<string, never>;
    response: Schema_b3680ac2993d3424;
  };
  getEvaluationBatch: {
    path: { suiteId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_2c5a6d85fa6fcb50 };
  };
  cancelEvaluationBatch: {
    path: { suiteId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_913543cfe41e4ed1 };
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
      change?: "all" | "changed" | "regressed";
    };
    response: { version: "v1"; requestId: string; data: Schema_3602d38acc19895f };
  };
  getEvaluationBatchCase: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: Schema_6e5d78beea61386a;
  };
  getEvaluationCaseTrajectory: {
    path: { suiteId: string; batchId: string; caseId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string; cursor?: string; limit?: number };
    response: Schema_e6d7e80d62fcde6a;
  };
  listRuns: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_fb9b8e39106ef5ad;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_33e5b7dff6ffa05d };
  };
  getRun: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_c528b8a605b6fb8e };
  };
  getRunContent: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId?: string };
    response: { version: "v1"; requestId: string; data: Schema_c3637650e6921168 };
  };
  getRunTrajectory: {
    path: { tenantId: string; runId: string };
    headers: Record<string, never>;
    body: never;
    query: { attemptId: string; cursor?: string };
    response: Schema_0e82c14286ae8614;
  };
  previewScreening: {
    path: Record<string, never>;
    headers: Record<string, never>;
    body: Schema_6682c461b90a580e;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_087eac4b9032272f };
  };
  launchScreening: {
    path: Record<string, never>;
    headers: { "idempotency-key": string };
    body: Schema_6682c461b90a580e;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_bfe079741322e364 };
  };
  getScreeningBatch: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_bfe079741322e364 };
  };
  listScreeningResults: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: { cursor?: string; limit?: number };
    response: Schema_8f6c44bb3bab39b9;
  };
  cancelScreeningBatch: {
    path: { tenantId: string; batchId: string };
    headers: Record<string, never>;
    body: never;
    query: Record<string, never>;
    response: { version: "v1"; requestId: string; data: Schema_bfe079741322e364 };
  };
  getScreeningTrends: {
    path: { tenantId: string };
    headers: Record<string, never>;
    body: never;
    query: {
      days?: number;
      agentDefinitionId?: string;
      origin?: "normal" | "api";
      questionSetVersion?: "full-context-v1" | "full-context-v2";
    };
    response: { version: "v1"; requestId: string; data: Schema_b11096233ba95230 };
  };
}
export const routes = {
  getAgentAccess: {
    method: "GET",
    path: "/v1/admin/control/agent-access",
    accept: "application/json",
    owner: "admin",
  },
  listAgentDefinitions: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions",
    accept: "application/json",
    owner: "admin",
  },
  createAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions",
    accept: "application/json",
    owner: "admin",
  },
  listAgentRevisions: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions",
    accept: "application/json",
    owner: "admin",
  },
  saveAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions",
    accept: "application/json",
    owner: "admin",
  },
  getAgentRevision: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}",
    accept: "application/json",
    owner: "admin",
  },
  exportAgentRevision: {
    method: "GET",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/export",
    accept: "application/yaml",
    owner: "admin",
  },
  importAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/import",
    accept: "application/json",
    owner: "admin",
  },
  importAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/import",
    accept: "application/json",
    owner: "admin",
  },
  publishAgentRevision: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/revisions/{revisionId}/publish",
    accept: "application/json",
    owner: "admin",
  },
  restoreAgent: {
    method: "POST",
    path: "/v1/admin/control/agent-definitions/{definitionId}/restore",
    accept: "application/json",
    owner: "admin",
  },
  listModelProviders: {
    method: "GET",
    path: "/v1/admin/control/model-providers",
    accept: "application/json",
    owner: "admin",
  },
  listExternalTools: {
    method: "GET",
    path: "/v1/admin/control/external-tools",
    accept: "application/json",
    owner: "admin",
  },
  createMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts",
    accept: "application/json",
    owner: "admin",
  },
  updateMcpToolDraft: {
    method: "PUT",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}",
    accept: "application/json",
    owner: "admin",
  },
  probeMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}/probe",
    accept: "application/json",
    owner: "admin",
  },
  publishMcpToolDraft: {
    method: "POST",
    path: "/v1/admin/control/external-tools/mcp-drafts/{draftId}/publish",
    accept: "application/json",
    owner: "admin",
  },
  listSkillSubmissions: {
    method: "GET",
    path: "/v1/admin/skill-submissions",
    accept: "application/json",
    owner: "admin",
  },
  createSkillSubmission: {
    method: "POST",
    path: "/v1/admin/skill-submissions",
    accept: "application/json",
    owner: "admin",
  },
  publishSkillSubmission: {
    method: "POST",
    path: "/v1/admin/skill-submissions/{submissionId}/publish",
    accept: "application/json",
    owner: "admin",
  },
  listWorkspaces: {
    method: "GET",
    path: "/v1/admin/control/integrations/tenants",
    accept: "application/json",
    owner: "admin",
  },
  startPlaygroundRun: {
    method: "POST",
    path: "/v1/playground/runs",
    accept: "application/json",
    owner: "runtime",
  },
  listEvaluationSuites: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites",
    accept: "application/json",
    owner: "admin",
  },
  createEvaluationSuite: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites",
    accept: "application/json",
    owner: "admin",
  },
  getEvaluationSuite: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}",
    accept: "application/json",
    owner: "admin",
  },
  listEvaluationCases: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/cases",
    accept: "application/json",
    owner: "admin",
  },
  updateEvaluationCases: {
    method: "PATCH",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/cases",
    accept: "application/json",
    owner: "admin",
  },
  listEvaluationReviewerModels: {
    method: "GET",
    path: "/v1/admin/control/evaluations/reviewer-models",
    accept: "application/json",
    owner: "admin",
  },
  previewEvaluationBatch: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batch-preview",
    accept: "application/json",
    owner: "admin",
  },
  launchEvaluationBatches: {
    method: "POST",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches",
    accept: "application/json",
    owner: "admin",
  },
  getEvaluationBatch: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
  },
  cancelEvaluationBatch: {
    method: "DELETE",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
  },
  getEvaluationMatrix: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/matrix",
    accept: "application/json",
    owner: "admin",
  },
  getEvaluationBatchCase: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}",
    accept: "application/json",
    owner: "admin",
  },
  getEvaluationCaseTrajectory: {
    method: "GET",
    path: "/v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}/trajectory",
    accept: "application/json",
    owner: "admin",
  },
  listRuns: {
    method: "POST",
    path: "/v1/admin/control/runs",
    accept: "application/json",
    owner: "admin",
  },
  getRun: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}",
    accept: "application/json",
    owner: "admin",
  },
  getRunContent: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/content",
    accept: "application/json",
    owner: "admin",
  },
  getRunTrajectory: {
    method: "GET",
    path: "/v1/admin/control/runs/{tenantId}/{runId}/trajectory",
    accept: "application/json",
    owner: "admin",
  },
  previewScreening: {
    method: "POST",
    path: "/v1/admin/control/run-screenings/preview",
    accept: "application/json",
    owner: "admin",
  },
  launchScreening: {
    method: "POST",
    path: "/v1/admin/control/run-screenings",
    accept: "application/json",
    owner: "admin",
  },
  getScreeningBatch: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}",
    accept: "application/json",
    owner: "admin",
  },
  listScreeningResults: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}/results",
    accept: "application/json",
    owner: "admin",
  },
  cancelScreeningBatch: {
    method: "POST",
    path: "/v1/admin/control/run-screenings/{tenantId}/batches/{batchId}/cancel",
    accept: "application/json",
    owner: "admin",
  },
  getScreeningTrends: {
    method: "GET",
    path: "/v1/admin/control/run-screenings/{tenantId}/trends",
    accept: "application/json",
    owner: "admin",
  },
} as const;
