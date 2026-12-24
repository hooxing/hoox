import type { HooxAdminClient } from "@hoox/sdk/admin";

type Operation = Parameters<HooxAdminClient["request"]>[0];
const agentContent = {
  displayName: "维护通知助手",
  description: "为服务维护撰写通知",
  suggestedQuestions: [],
  operatorInstructions: "仅依据输入事实起草通知，并指出缺失的信息。",
  model: { mode: "platform_default" },
  tools: { mode: "platform_default" },
  skillVersions: [],
  includeTenantSkills: true,
  sandboxIdleAction: "pause",
  memory: { mode: "platform_default" },
};
// 固定日期照抄会得到空结果，按当天取最近 7 天。
const dayMs = 86_400_000;
const windowEnd = Math.ceil(Date.now() / dayMs) * dayMs;
const exampleWindow = {
  tenantId: "tenant_example",
  createdFrom: new Date(windowEnd - 7 * dayMs).toISOString(),
  createdTo: new Date(windowEnd).toISOString(),
};
const evaluationLaunch = {
  expectedContentVersion: 2,
  maxConcurrency: 2,
  targets: [{ definitionId: "agent_example", revisionId: "revision_example" }],
};
const mcpSettings = {
  displayName: "工单目录",
  serverName: "tickets",
  endpoint: "https://tools.example.invalid/mcp",
  timeoutMs: 10000,
  maxResponseBytes: 65536,
  sideEffect: "read_only",
  idempotent: true,
};
const skillMarkdown = "# 标准服务通知\n\n保留用户给出的时间范围。\n";
const reviewer = {
  model: {
    mode: "pinned",
    providerKey: "provider_example",
    providerRevision: 1,
    modelId: "judge-example",
  },
  rubric: "明确请用户核对时间且不自行修改时间得 1 分，否则得 0 分。",
};
export const evaluationCaseExample = {
  name: "结束时间早于开始时间",
  inputText: "维护从今晚 23:00 到 22:30。请写通知。",
  assertions: [
    { kind: "text_contains", value: "确认" },
    { kind: "text_regex", pattern: "已发布|已发送", negate: true },
    { kind: "model_score", minimumScore: 0.8 },
  ],
};
export const adminInputExamples: Partial<Record<Operation, object>> = {
  createMcpToolDraft: { draftId: "draft_example", expectedGeneration: 0, settings: mcpSettings },
  updateMcpToolDraft: { expectedGeneration: 0, settings: mcpSettings },
  probeMcpToolDraft: { expectedGeneration: 0 },
  publishMcpToolDraft: { expectedGeneration: 0 },
  createCliModelDraft: {
    providerKey: "provider_example",
    displayName: "评审服务",
    defaultModelId: "judge-example",
    baseUrl: "https://models.example.invalid/v1",
    models: [
      {
        id: "judge-example",
        name: "示例评审",
        enabled: true,
        reasoning: false,
        input: ["text"],
        contextWindow: 32768,
        maxTokens: 4096,
      },
    ],
  },
  probeModelProvider: { expectedVersionToken: 1 },
  previewUserAppBinding: { expectedGeneration: 3 },
  saveUserAppFeatures: {
    expectedGeneration: 3,
    requestId: "request_example",
    features: {
      teams: true,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: false,
      skillCenter: false,
    },
    team: { maxTeamsPerCreator: 3, maxMembersPerTeam: 50, creationMode: "all", creatorUserIds: [] },
  },
  createSkillSubmission: {
    canonicalKey: "service-notice",
    displayName: "服务通知格式",
    publisher: "示例团队",
    description: "为服务维护撰写通知。",
    files: [
      {
        path: "SKILL.md",
        mediaType: "text/markdown",
        contentBase64: Buffer.from(
          `---\nname: service-notice\ndescription: Draft service maintenance notices.\n---\n${skillMarkdown}`,
        ).toString("base64"),
      },
    ],
  },
  publishSkillSubmission: { expectedVersionToken: 0, recommended: true },
  createAgent: {
    id: "agent_example",
    revisionId: "revision_example",
    expectedGeneration: 0,
    content: agentContent,
    versionNotes: "首个版本：起草维护通知。",
  },
  saveAgentRevision: {
    revisionId: "revision_candidate",
    expectedGeneration: 2,
    content: agentContent,
    versionNotes: "结束时间早于开始时间时，先向用户确认。",
  },
  publishAgentRevision: { expectedGeneration: 3, reason: "维护通知回归用例全部通过。" },
  declineAgentRevision: { expectedGeneration: 3, reason: "缺少跨时区维护通知的覆盖。" },
  restoreAgent: { expectedGeneration: 3, revisionId: "revision_example" },
  startPlaygroundRun: {
    definitionId: "agent_example",
    revisionId: "revision_example",
    message: "为计划维护起草一份状态页通知。",
  },
  createEvaluationSuite: { name: "维护通知回归", description: "核对维护时段。", reviewer },
  updateEvaluationSuite: { expectedContentVersion: 1, changes: { reviewer } },
  updateEvaluationCases: {
    expectedContentVersion: 1,
    operations: [
      {
        op: "add",
        value: { ...evaluationCaseExample, attachments: [] },
      },
    ],
  },
  draftEvaluationImportCases: {
    items: [{ tenantId: "tenant_example", runId: "run_example" }],
    suiteId: "suite_example",
  },
  importEvaluationRunCases: {
    items: [
      {
        tenantId: "tenant_example",
        runId: "run_example",
        name: "未遵守限制",
        priorTurnCount: 3,
        assertions: [
          {
            kind: "model_score",
            minimumScore: 0.7,
            rubric: "只统计运营中的门店得 1 分，把停业门店算进去最高 0.3 分。",
          },
        ],
      },
    ],
  },
  previewEvaluationBatch: evaluationLaunch,
  launchEvaluationBatches: evaluationLaunch,
  getEvaluationMatrix: { batchIds: "batch_first,batch_second" },
  listRuns: { tenantId: exampleWindow.tenantId, limit: 20 },
  listUserAppRuns: { limit: 20 },
  getRunTrajectory: { attemptId: "attempt_example" },
  getUserAppRunTrajectory: { attemptId: "attempt_example" },
  previewUserAppScreening: { ...exampleWindow, selection: "recent", limit: 20 },
  launchUserAppScreening: { ...exampleWindow, selection: "recent", limit: 20 },
  previewScreening: { ...exampleWindow, selection: "recent", limit: 20 },
  launchScreening: { ...exampleWindow, selection: "recent", limit: 20 },
};
