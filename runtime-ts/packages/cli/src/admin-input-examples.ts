import type { HooxAdminClient } from "@hoox/sdk/admin";
import { messages } from "./i18n/index.js";

type Operation = Parameters<HooxAdminClient["request"]>[0];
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
export function adminInputExamples(): Partial<Record<Operation, object>> {
  const { examples, evaluationCase } = messages().docs;
  const agentContent = {
    displayName: examples.agent.displayName,
    description: examples.agent.description,
    suggestedQuestions: [],
    operatorInstructions: examples.agent.operatorInstructions,
    model: { mode: "platform_default" },
    tools: { mode: "platform_default" },
    skillVersions: [],
    includeTenantSkills: true,
    sandboxIdleAction: "pause",
    memory: { mode: "platform_default" },
  };
  const mcpSettings = {
    displayName: examples.toolName,
    serverName: "tickets",
    endpoint: "https://tools.example.invalid/mcp",
    timeoutMs: 10000,
    maxResponseBytes: 65536,
    sideEffect: "read_only",
    idempotent: true,
  };
  const httpSettings = {
    displayName: examples.toolName,
    serverName: "tickets",
    endpoint: "https://example.com",
    timeoutMs: 10000,
    maxResponseBytes: 65536,
    sideEffect: "read_only",
    httpSpec: {
      format: 1,
      method: "GET",
      description: examples.httpToolDescription,
      pathTemplate: "/tickets/{id}",
      parameters: [
        { name: "id", location: "path", source: "model", type: "string", required: true },
      ],
      auth: { kind: "none" },
      resultPaths: [],
    },
  };
  const reviewer = {
    model: {
      mode: "pinned",
      providerKey: "provider_example",
      providerRevision: 1,
      providerDigest: "a".repeat(64),
      modelId: "judge-example",
    },
    rubric: examples.rubric,
  };
  return {
    createMcpToolDraft: { draftId: "draft_example", expectedGeneration: 0, settings: mcpSettings },
    updateMcpToolDraft: { expectedGeneration: 0, settings: mcpSettings },
    probeMcpToolDraft: { expectedGeneration: 0 },
    publishMcpToolDraft: { expectedGeneration: 0 },
    createHttpToolDraft: {
      draftId: "draft_example",
      expectedGeneration: 0,
      settings: httpSettings,
    },
    updateHttpToolDraft: { expectedGeneration: 0, settings: httpSettings },
    publishHttpToolDraft: { expectedGeneration: 0 },
    createCliModelDraft: {
      providerKey: "provider_example",
      displayName: examples.providerName,
      defaultModelId: "judge-example",
      baseUrl: "https://models.example.invalid/v1",
      models: [
        {
          id: "judge-example",
          name: examples.modelName,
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
      team: {
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: 50,
        creationMode: "all",
        creatorUserIds: [],
      },
    },
    createSkillSubmission: {
      canonicalKey: "service-notice",
      displayName: examples.skill.displayName,
      publisher: examples.skill.publisher,
      description: examples.skill.description,
      files: [
        {
          path: "SKILL.md",
          mediaType: "text/markdown",
          contentBase64: Buffer.from(
            `---\nname: service-notice\ndescription: Draft service maintenance notices.\n---\n${examples.skill.markdown}`,
          ).toString("base64"),
        },
      ],
    },
    publishSkillSubmission: { expectedVersionToken: 0, recommended: true },
    createAgent: {
      id: "agent_example",
      revisionId: "revision_example",
      expectedGeneration: 0,
      content: {
        ...agentContent,
        tools: {
          mode: "configured",
          builtinTools: [],
          externalTools: [{ kind: "http", versionId: "tool_version_example" }],
          clientTools: [],
          toolCallingMode: "native",
        },
      },
      versionNotes: examples.agent.versionNotes,
    },
    saveAgentRevision: {
      revisionId: "revision_candidate",
      expectedGeneration: 2,
      content: agentContent,
      versionNotes: examples.candidateNotes,
    },
    publishAgentRevision: { expectedGeneration: 3, reason: examples.publishReason },
    declineAgentRevision: { expectedGeneration: 3, reason: examples.declineReason },
    deactivateAgent: { expectedGeneration: 3 },
    restoreAgent: { expectedGeneration: 3, revisionId: "revision_example" },
    startPlaygroundRun: {
      definitionId: "agent_example",
      revisionId: "revision_example",
      message: examples.playgroundMessage,
      mocks: {
        // 客户端工具用 name，HTTP 和 MCP 工具用版本 ID。
        lookup_order: { found: true, status: "shipped" },
        tool_version_example: { found: true },
      },
    },
    createEvaluationSuite: { ...examples.suite, reviewer },
    updateEvaluationSuite: { expectedContentVersion: 1, changes: { reviewer } },
    updateEvaluationCases: {
      expectedContentVersion: 1,
      operations: [
        {
          op: "add",
          value: { ...evaluationCase, attachments: [] },
        },
      ],
    },
    draftEvaluationImportCases: {
      items: [{ tenantId: "tenant_example", runId: "run_example" }],
      suiteId: "suite_example",
      locale: examples.runCase.locale,
    },
    importEvaluationRunCases: {
      items: [
        {
          tenantId: "tenant_example",
          runId: "run_example",
          name: examples.runCase.name,
          priorTurnCount: 3,
          assertions: [{ kind: "model_score", minimumScore: 0.7, rubric: examples.runCase.rubric }],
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
}
